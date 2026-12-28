import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { absMediaProgressSchema } from '../modules/curator/core/types.js';
import { ABSClient } from '../modules/curator/core/absClient.js';

const identity = z.object({
  id: z.string().min(1), username: z.string().min(1),
  isActive: z.literal(true), isLocked: z.boolean().optional(),
});
const loginResult = z.object({ user: z.object({
  id: z.string().min(1), accessToken: z.string().min(1), refreshToken: z.string().min(1),
}) });
export const credentials = z.object({
  username: z.string().trim().min(1).max(256), password: z.string().min(1).max(2048),
}).strict();
export const lifetime = 12 * 60 * 60 * 1000;
export class SignInRequired extends Error {}

type Session = {
  userId: string;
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
  constructor(private readonly url: string, private readonly request: typeof fetch = fetch) {}

  private async call(path: string, init: RequestInit) {
    const res = await this.request(this.url + path, {
      ...init, redirect: 'error', signal: AbortSignal.timeout(12000),
    });
    if ([401, 403].includes(res.status)) throw new SignInRequired();
    if (!res.ok) throw new Error('ABS unavailable');
    return res.json() as Promise<unknown>;
  }

  async login(input: z.infer<typeof credentials>) {
    for (const [id, session] of this.sessions) {
      if (session.expires <= Date.now()) this.sessions.delete(id);
    }
    if (this.sessions.size >= 500) throw new Error('Session limit reached');
    const result = await this.call('/login', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-return-tokens': 'true' },
      body: JSON.stringify(input),
    });
    const { user } = loginResult.parse(result);
    const key = randomBytes(32).toString('hex');
    this.sessions.set(key, {
      access: user.accessToken, refresh: user.refreshToken, userId: user.id,
      expires: Date.now() + lifetime, binding: randomBytes(16).toString('hex'),
    });
    try {
      await this.verify(key);
      return key;
    } catch (error) {
      await this.logout(key);
      throw error;
    }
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

  async verify(key: string, binding?: string) {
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
      const client = new ABSClient(this.url, session.access, {
        fetchImpl: (url, init) => this.request(url, { ...init, redirect: 'error' }),
      });
      const snapshot = z.object({ mediaProgress: z.array(absMediaProgressSchema) }).parse(payload);
      const progress = client.mapProgress(snapshot.mediaProgress, Date.now());
      return { progress, id: session.userId, username: parsed.data.username, binding: session.binding, client };
    } catch (error) {
      if (error instanceof SignInRequired) this.sessions.delete(key);
      throw error;
    }
  }

  async logout(key: string) {
    const session = this.sessions.get(key);
    if (!session) return;
    this.sessions.delete(key);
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
