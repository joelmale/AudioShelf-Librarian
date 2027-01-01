import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { ABSClient } from '../modules/curator/core/absClient.js';
import { absMediaProgressSchema } from '../modules/curator/core/types.js';
import { identity, loginResult, SignInRequired } from './listenerSessions.js';

export function listenerSyncKey(encoded?: string) {
  if (!encoded || !/^[a-zA-Z0-9+/]{43}=$/.test(encoded)) return null;
  const key = Buffer.from(encoded, 'base64');
  return key.length === 32 && key.toString('base64') === encoded ? key : null;
}

// A separate ABS login keeps browser logout and background revocation
// independent. Only the rotating refresh token is retained between runs.
export class ListenerOffline {
  constructor(private readonly server: string, private readonly key: Buffer, private readonly request: typeof fetch) {}

  seal(user: string, revision: string, token: string) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([this.server, user, revision])));
    const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
  }

  open(user: string, revision: string, sealed: Buffer) {
    try {
      const cipher = createDecipheriv('aes-256-gcm', this.key, sealed.subarray(0, 12), { authTagLength: 16 });
      cipher.setAAD(Buffer.from(JSON.stringify([this.server, user, revision])));
      cipher.setAuthTag(sealed.subarray(12, 28));
      return Buffer.concat([cipher.update(sealed.subarray(28)), cipher.final()]).toString('utf8');
    } catch {
      throw new SignInRequired();
    }
  }

  private async call(path: string, init: RequestInit) {
    const response = await this.request(this.server + path, {
      ...init, redirect: 'error', signal: init.signal
        ? AbortSignal.any([init.signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000),
    });
    if (response.status === 401 || response.status === 403) throw new SignInRequired();
    if (!response.ok) throw new Error('ABS unavailable');
    return response.json() as Promise<unknown>;
  }

  async authorize(user: string, username: string, password: string) {
    const result = loginResult.parse(await this.call('/login', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-return-tokens': 'true' },
      body: JSON.stringify({ username, password }),
    }));
    try {
      if (result.user.id !== user) throw new SignInRequired();
      await this.verify(user, result.user.accessToken);
      return result.user.refreshToken;
    } catch (error) {
      await this.revoke(result.user.refreshToken);
      throw error;
    }
  }

  async renew(user: string, refresh: string) {
    const result = loginResult.parse(await this.call('/auth/refresh', {
      method: 'POST', headers: { 'x-refresh-token': refresh },
    }));
    if (result.user.id !== user) {
      await this.revoke(result.user.refreshToken);
      throw new SignInRequired();
    }
    return result.user;
  }

  async verify(user: string, access: string, signal?: AbortSignal) {
    const data = await this.call('/api/me', { signal, headers: { authorization: 'Bearer ' + access } });
    const parsed = identity.safeParse(data);
    if (!parsed.success || parsed.data.id !== user || parsed.data.isLocked || parsed.data.type === 'root') {
      throw new SignInRequired();
    }
    const { mediaProgress } = z.object({ mediaProgress: z.array(absMediaProgressSchema) }).parse(data);
    const client = new ABSClient(this.server, access, {
      fetchImpl: (url, init) => this.request(url, {
        ...init, redirect: 'error',
        signal: signal && init?.signal ? AbortSignal.any([signal, init.signal]) : signal ?? init?.signal,
      }),
    });
    return { client, progress: client.mapProgress(mediaProgress, Date.now()) };
  }

  async revoke(refresh: string) {
    try {
      await this.request(this.server + '/logout', {
        method: 'POST', headers: { 'x-refresh-token': refresh },
        redirect: 'error', signal: AbortSignal.timeout(3000),
      });
    } catch { /* Local revocation is authoritative even when ABS is offline. */ }
  }
}
