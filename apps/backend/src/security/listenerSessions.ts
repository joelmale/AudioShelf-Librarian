import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { absMediaProgressSchema } from '../modules/curator/core/types.js';
import { ABSClient } from '../modules/curator/core/absClient.js';

export const identity = z.object({
  id: z.string().min(1), username: z.string().min(1),
  type: z.string().optional(),
  isActive: z.literal(true), isLocked: z.boolean().optional(),
});
export const loginResult = z.object({ user: z.object({
  id: z.string().min(1), accessToken: z.string().min(1), refreshToken: z.string().min(1),
  type: z.string().optional(),
}) });
export const credentials = z.object({
  username: z.string().trim().min(1).max(256), password: z.string().min(1).max(2048),
}).strict();
export const lifetime = 12 * 60 * 60 * 1000;
export const LISTENER_COOKIE = '__Host-audioshelf-listener';
const LISTENER_COOKIE_PATTERN = /(?:^|;\s*)__Host-audioshelf-listener=([a-f0-9]{64})(?:;|$)/;
const DEFAULT_ROOT_VERIFY_TTL_MS = 15_000;

export function readListenerCookie(cookieHeader: string | undefined): string {
  return cookieHeader?.match(LISTENER_COOKIE_PATTERN)?.[1] ?? '';
}

export function normalizeAbsListenerServer(absUrl: string): string {
  const url = new URL(absUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('ABS listener mode requires an HTTPS ABS_URL without embedded credentials');
  }
  return url.href.replace(/\/+$/, '');
}

export class SignInRequired extends Error {}
export class RootOperatorSessionError extends Error {}

export type ListenerSessionsOptions = {
  rootVerifyTtlMs?: number;
  onLogout?: (key: string) => void;
};

type Session = {
  userId: string;
  username: string;
  isRoot: boolean;
  rootVerifiedAt?: number;
  access: string;
  refresh: string;
  expires: number;
  binding: string;
  renewing?: Promise<void>;
};

// Only opaque random session IDs leave this process. Restarting it signs
// everybody out. No password or ABS token goes into SQLite or browser storage.
export class ListenerSessions {
  private readonly sessions = new Map<string, Session>();
  private readonly rootVerifyTtlMs: number;
  private readonly onLogout?: (key: string) => void;

  constructor(
    private readonly url: string,
    private readonly request: typeof fetch = fetch,
    options: ListenerSessionsOptions = {},
  ) {
    this.rootVerifyTtlMs = options.rootVerifyTtlMs ?? DEFAULT_ROOT_VERIFY_TTL_MS;
    this.onLogout = options.onLogout;
  }

  private async call(path: string, init: RequestInit) {
    const res = await this.request(this.url + path, {
      ...init, redirect: 'error', signal: AbortSignal.timeout(12000),
    });
    if ([401, 403].includes(res.status)) throw new SignInRequired();
    if (!res.ok) throw new Error('ABS unavailable');
    return res.json() as Promise<unknown>;
  }

  private dropSession(key: string) {
    if (this.sessions.delete(key)) {
      this.onLogout?.(key);
    }
  }

  async login(input: z.infer<typeof credentials>) {
    for (const [id, session] of this.sessions) {
      if (session.expires <= Date.now()) this.dropSession(id);
    }
    if (this.sessions.size >= 500) throw new Error('Session limit reached');
    const result = await this.call('/login', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-return-tokens': 'true' },
      body: JSON.stringify(input),
    });
    const { user } = loginResult.parse(result);
    const key = randomBytes(32).toString('hex');
    const session: Session = {
      access: user.accessToken, refresh: user.refreshToken, userId: user.id,
      username: '', isRoot: user.type === 'root',
      expires: Date.now() + lifetime, binding: randomBytes(16).toString('hex'),
    };
    this.sessions.set(key, session);
    try {
      const { payload, parsed } = await this.fetchMe(key);
      // Authoritatively rely on ABS /api/me user.type === 'root', never username.
      session.isRoot = parsed.type === 'root';
      session.username = parsed.username;
      if (session.isRoot) {
        session.rootVerifiedAt = Date.now();
      } else {
        z.object({ mediaProgress: z.array(absMediaProgressSchema) }).parse(payload);
      }
      return key;
    } catch (error) {
      await this.logout(key);
      throw error;
    }
  }

  isRoot(key: string): boolean {
    const session = this.sessions.get(key);
    return Boolean(session && session.expires > Date.now() && session.isRoot);
  }

  private async renew(session: Session) {
    const { user } = loginResult.parse(await this.call('/auth/refresh', {
      method: 'POST', headers: { 'x-refresh-token': session.refresh },
    }));
    if (user.id !== session.userId) throw new SignInRequired();
    session.access = user.accessToken;
    session.refresh = user.refreshToken;
  }

  // A per-tab binding prevents a stale form in another tab writing to a
  // different account after the browser replaces the shared session cookie.
  check(key: string, binding?: string) {
    const session = this.sessions.get(key);
    if (!session || session.expires <= Date.now() ||
        (binding !== undefined && binding !== session.binding)) throw new SignInRequired();
    return session;
  }

  private async fetchMe(key: string, binding?: string) {
    const session = this.check(key, binding);
    const me = () => this.call('/api/me', { headers: { authorization: 'Bearer ' + session.access } });
    const previous = session.access;
    try {
      let payload: unknown;
      try {
        payload = await me();
      } catch (error) {
        if (!(error instanceof SignInRequired)) throw error;
        if (session.access === previous) {
          session.renewing ??= this.renew(session).finally(() => { session.renewing = undefined; });
          await session.renewing;
        }
        payload = await me();
      }
      const parsed = identity.safeParse(payload);
      if (!parsed.success || parsed.data.id !== session.userId || parsed.data.isLocked) throw new SignInRequired();
      this.check(key, binding);
      return { session, payload, parsed: parsed.data };
    } catch (error) {
      if (error instanceof SignInRequired) this.dropSession(key);
      throw error;
    }
  }

  async verify(key: string, binding?: string) {
    const current = this.check(key, binding);
    // Root is an operator identity, never a listening user. Keep the session intact.
    if (current.isRoot) throw new RootOperatorSessionError('Root account is operator-only');
    const { session, payload, parsed } = await this.fetchMe(key, binding);
    try {
      const client = new ABSClient(this.url, session.access, {
        fetchImpl: (url, init) => this.request(url, { ...init, redirect: 'error' }),
      });
      const snapshot = z.object({ mediaProgress: z.array(absMediaProgressSchema) }).parse(payload);
      const progress = client.mapProgress(snapshot.mediaProgress, Date.now());
      return { progress, id: session.userId, username: parsed.username, binding: session.binding, client };
    } catch (error) {
      if (error instanceof SignInRequired) this.dropSession(key);
      throw error;
    }
  }

  async verifyRoot(key: string, opts?: { force?: boolean }): Promise<{ id: string; username: string } | null> {
    if (!key) return null;
    const session = this.sessions.get(key);
    if (!session || !session.isRoot) return null;
    if (session.expires <= Date.now()) {
      this.dropSession(key);
      return null;
    }
    if (!opts?.force && session.rootVerifiedAt !== undefined && Date.now() - session.rootVerifiedAt < this.rootVerifyTtlMs) {
      return { id: session.userId, username: session.username };
    }
    try {
      const { parsed } = await this.fetchMe(key);
      if (parsed.type !== 'root') {
        this.dropSession(key);
        return null;
      }
      session.rootVerifiedAt = Date.now();
      session.username = parsed.username;
      return { id: session.userId, username: session.username };
    } catch {
      // fetchMe already dropped the session on SignInRequired; fail closed on transient errors too.
      return null;
    }
  }

  async logout(key: string) {
    const session = this.sessions.get(key);
    if (!session) return;
    this.dropSession(key);
    // Local revocation takes effect even if the upstream server is offline.
    try {
      await session.renewing;
      await this.request(this.url + '/logout', {
        method: 'POST', headers: { 'x-refresh-token': session.refresh, authorization: 'Bearer ' + session.access },
        redirect: 'error', signal: AbortSignal.timeout(3000),
      });
    } catch { /* the discarded session cannot be used again here */ }
  }
}
