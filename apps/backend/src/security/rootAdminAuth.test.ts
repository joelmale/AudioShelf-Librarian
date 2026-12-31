import express from 'express';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CuratorDb } from '../modules/curator/core/db.js';
import type { ApiServices } from '../modules/curator/api/services.js';
import { listenerRouter } from '../modules/curator/api/listener.js';
import {
  ListenerSessions,
  RootOperatorSessionError,
  readListenerCookie,
} from './listenerSessions.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((fn) => fn()));
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function setupRootHarness(options?: { rootVerifyTtlMs?: number }) {
  vi.stubEnv('ABS_LISTENER_ENABLED', 'true');
  vi.stubEnv('AUTH_ENABLED', 'false');
  vi.resetModules();

  const auth = await import('./auth.js');
  const { attachWebSocket } = await import('../websocket/index.js');

  const tempDir = mkdtempSync(path.join(tmpdir(), 'audioshelf-root-auth-'));
  const dbPath = path.join(tempDir, 'curator.db');
  const db = new CuratorDb(dbPath);
  const listenerSpy = vi.spyOn(db, 'listener');
  const state = {
    loginRootType: 'root',
    rootType: 'root',
    rootActive: true,
    rootLocked: false,
    rootExpiredToken: false,
    meStatus: 200,
    meCalls: 0,
    usernameNamedRootType: 'user',
    meGate: null as null | (() => Promise<void>),
  };

  const upstream = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === '/login') {
      const { username, password } = JSON.parse(String(init?.body)) as { username: string; password: string };
      if (password !== 'secret') return new Response(null, { status: 401 });
      if (username === 'abs-root-user') {
        return Response.json({
          user: { id: 'root-1', accessToken: 'tok-root', refreshToken: 'ref-root', type: state.loginRootType },
        });
      }
      if (username === 'root') {
        // Deliberate trap: username is "root", but ABS user type is "user".
        return Response.json({
          user: { id: 'imp-1', accessToken: 'tok-imp', refreshToken: 'ref-imp', type: state.usernameNamedRootType },
        });
      }
      return Response.json({
        user: { id: 'user-1', accessToken: 'tok-user', refreshToken: 'ref-user', type: 'user' },
      });
    }
    if (path === '/auth/refresh') {
      return Response.json({
        user: { id: 'root-1', accessToken: 'tok-root-2', refreshToken: 'ref-root-2', type: state.rootType },
      });
    }
    if (path === '/logout') return Response.json({});
    if (path === '/api/me') {
      state.meCalls += 1;
      if (state.meGate) await state.meGate();
      const bearer = new Headers(init?.headers).get('authorization');
      if (bearer === 'Bearer tok-root' && state.rootExpiredToken) {
        return new Response(null, { status: 401 });
      }
      if (bearer === 'Bearer tok-root' || bearer === 'Bearer tok-root-2') {
        if (state.meStatus !== 200) return new Response(null, { status: state.meStatus });
        return Response.json({
          id: 'root-1',
          username: 'admin-root',
          type: state.rootType,
          isActive: state.rootActive,
          isLocked: state.rootLocked,
        });
      }
      if (bearer === 'Bearer tok-imp') {
        return Response.json({
          id: 'imp-1',
          username: 'root',
          type: state.usernameNamedRootType,
          isActive: true,
          mediaProgress: [],
        });
      }
      if (bearer === 'Bearer tok-user') {
        return Response.json({
          id: 'user-1',
          username: 'alice',
          type: 'user',
          isActive: true,
          mediaProgress: [],
        });
      }
      return new Response(null, { status: 401 });
    }
    throw new Error(`Unexpected upstream path: ${path}`);
  });

  const app = express();
  const server = createServer(app);
  const ws = attachWebSocket(server);
  const sessions = new ListenerSessions('https://abs.test', upstream, {
    rootVerifyTtlMs: options?.rootVerifyTtlMs ?? 60_000,
    onLogout: (key) => ws.disconnectSession(key),
  });
  auth.setRootSessionVerifier((cookieHeader, opts) => {
    const key = readListenerCookie(cookieHeader);
    return key ? sessions.verifyRoot(key, opts) : Promise.resolve(null);
  });

  app.get('/api/listener/mode', async (req, res) => {
    let operator = false;
    let authSource: 'oidc' | 'abs-root' | 'none' = 'none';
    if (req.get('sec-fetch-site') !== 'cross-site') {
      const rootUser = await auth.verifyRootSession(req.headers.cookie, { force: true });
      if (rootUser) {
        operator = true;
        authSource = 'abs-root';
      }
    }
    res.json({ enabled: true, operator, authSource });
  });
  app.use('/api/listener', listenerRouter({
    db,
    config: { absUrl: 'https://abs.test', embeddingModel: 'test' } as ApiServices['config'],
  }, upstream, sessions));

  const api = express.Router();
  api.use(auth.authenticate);
  api.use(auth.authorizeApi);
  api.get('/admin/ping', (req, res) => res.json({ principal: req.principal }));
  api.post('/admin/action', (req, res) => res.json({ ok: true, principal: req.principal }));
  app.use('/api', api);
  app.use('/mcp', auth.authenticate, (req, res) => res.json({ mcp: true, principal: req.principal }));

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(async () => {
    auth.setRootSessionVerifier(null);
    ws.close();
    db.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tempDir, { recursive: true, force: true });
  });

  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}`;

  const login = async (username: string) => {
    const res = await fetch(`${base}/api/listener/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-audioshelf-listener': '1' },
      body: JSON.stringify({ username, password: 'secret' }),
    });
    const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    return { res, cookie, key: readListenerCookie(cookie) };
  };

  return { base, wsBase, db, dbPath, listenerSpy, state, sessions, auth, ws, login };
}

describe('ABS root operator authentication', () => {
  it('authenticates verified type=root as operator without creating a listener profile', async () => {
    const { base, dbPath, listenerSpy, sessions, login } = await setupRootHarness();
    const { res, cookie, key } = await login('abs-root-user');

    expect(res.status).toBe(204);
    expect(res.headers.get('x-audioshelf-operator')).toBe('1');
    expect(sessions.isRoot(key)).toBe(true);

    // Root is never a listening user: /open returns 403 and preserves the session.
    const openRes = await fetch(`${base}/api/listener/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-audioshelf-listener': '1', cookie },
      body: '{}',
    });
    expect(openRes.status).toBe(403);
    await expect(sessions.verify(key)).rejects.toBeInstanceOf(RootOperatorSessionError);
    expect(sessions.isRoot(key)).toBe(true);

    expect(listenerSpy).not.toHaveBeenCalled();
    const roDb = new Database(dbPath, { readonly: true });
    try {
      const profileRows = roDb.prepare('SELECT COUNT(*) AS count FROM listener_profiles').get() as { count: number };
      expect(profileRows.count).toBe(0);
    } finally {
      roDb.close();
    }

    // Mode endpoint recognizes the root operator cookie.
    const modeRes = await fetch(`${base}/api/listener/mode`, { headers: { cookie } });
    expect(await modeRes.json()).toEqual({ enabled: true, operator: true, authSource: 'abs-root' });

    // /api and /mcp accept verified root as administrator.
    const getRes = await fetch(`${base}/api/admin/ping`, { headers: { cookie } });
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toMatchObject({
      principal: { subject: 'abs-root:root-1', role: 'administrator' },
    });

    const postRes = await fetch(`${base}/api/admin/action`, {
      method: 'POST',
      headers: { cookie, 'x-audioshelf-operator': '1', origin: base },
    });
    expect(postRes.status).toBe(200);

    const mcpRes = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { cookie, 'x-audioshelf-operator': '1', origin: base },
    });
    expect(mcpRes.status).toBe(200);
  });

  it('never trusts username="root" when ABS user type is not root', async () => {
    const { base, wsBase, sessions, login } = await setupRootHarness();
    const { res, cookie, key } = await login('root');

    expect(res.status).toBe(204);
    expect(res.headers.get('x-audioshelf-operator')).toBeNull();
    expect(sessions.isRoot(key)).toBe(false);

    expect((await fetch(`${base}/api/admin/ping`, { headers: { cookie } })).status).toBe(403);
    expect((await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { cookie, 'x-audioshelf-operator': '1', origin: base },
    })).status).toBe(403);

    const mode = await (await fetch(`${base}/api/listener/mode`, { headers: { cookie } })).json();
    expect(mode).toEqual({ enabled: true, operator: false, authSource: 'none' });

    const socket = new WebSocket(`${wsBase}/api`, { headers: { cookie, origin: base } });
    const code = await new Promise<number>((resolve) => socket.once('close', resolve));
    expect(code).toBe(1008);
  });

  it('enforces same-origin CSRF checks on root cookie requests', async () => {
    const { base, login } = await setupRootHarness();
    const { cookie } = await login('abs-root-user');

    // Cross-site fetch metadata rejected.
    expect((await fetch(`${base}/api/admin/ping`, {
      headers: { cookie, 'sec-fetch-site': 'cross-site' },
    })).status).toBe(403);

    // Mismatched Origin rejected.
    expect((await fetch(`${base}/api/admin/ping`, {
      headers: { cookie, origin: 'https://evil.example.test' },
    })).status).toBe(403);

    // Mutating request without X-Audioshelf-Operator header rejected.
    expect((await fetch(`${base}/api/admin/action`, {
      method: 'POST',
      headers: { cookie, origin: base },
    })).status).toBe(403);

    // Same-origin POST with operator header succeeds.
    expect((await fetch(`${base}/api/admin/action`, {
      method: 'POST',
      headers: { cookie, origin: base, 'x-audioshelf-operator': '1' },
    })).status).toBe(200);
  });

  it('validates Origin on WebSocket upgrades and disconnects root sockets on logout', async () => {
    const { base, wsBase, login } = await setupRootHarness();
    const { cookie } = await login('abs-root-user');

    // Missing Origin rejected.
    const noOrigin = new WebSocket(`${wsBase}/api`, { headers: { cookie } });
    expect(await new Promise<number>((resolve) => noOrigin.once('close', resolve))).toBe(1008);

    // Mismatched Origin rejected.
    const badOrigin = new WebSocket(`${wsBase}/api`, { headers: { cookie, origin: 'https://evil.example.test' } });
    expect(await new Promise<number>((resolve) => badOrigin.once('close', resolve))).toBe(1008);

    // Cross-site Sec-Fetch-Site rejected.
    const crossSite = new WebSocket(`${wsBase}/api`, {
      headers: { cookie, origin: base, 'sec-fetch-site': 'cross-site' },
    });
    expect(await new Promise<number>((resolve) => crossSite.once('close', resolve))).toBe(1008);

    // Same-origin upgrade succeeds and closes immediately when root logs out.
    const valid = new WebSocket(`${wsBase}/api`, { headers: { cookie, origin: base } });
    await new Promise<void>((resolve, reject) => {
      valid.once('open', () => resolve());
      valid.once('error', reject);
    });
    const closed = new Promise<number>((resolve) => valid.once('close', resolve));

    const logoutRes = await fetch(`${base}/api/listener/logout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-audioshelf-listener': '1', cookie },
      body: '{}',
    });
    expect(logoutRes.status).toBe(204);
    expect(await closed).toBe(1008);
    expect((await fetch(`${base}/api/admin/ping`, { headers: { cookie } })).status).toBe(403);
  });

  it('revokes root sessions when locked, deactivated, downgraded, or ABS fails', async () => {
    const { base, state, sessions, login } = await setupRootHarness({ rootVerifyTtlMs: 0 });

    // Locked root.
    let session = await login('abs-root-user');
    state.rootLocked = true;
    expect((await fetch(`${base}/api/admin/ping`, { headers: { cookie: session.cookie } })).status).toBe(403);
    expect(sessions.isRoot(session.key)).toBe(false);
    state.rootLocked = false;

    // Deactivated root.
    session = await login('abs-root-user');
    state.rootActive = false;
    expect((await fetch(`${base}/api/admin/ping`, { headers: { cookie: session.cookie } })).status).toBe(403);
    expect(sessions.isRoot(session.key)).toBe(false);
    state.rootActive = true;

    // Downgraded from root to user.
    session = await login('abs-root-user');
    state.rootType = 'user';
    expect((await fetch(`${base}/api/admin/ping`, { headers: { cookie: session.cookie } })).status).toBe(403);
    expect(sessions.isRoot(session.key)).toBe(false);
    state.rootType = 'root';

    // Transient upstream failure fails closed without granting access.
    session = await login('abs-root-user');
    state.meStatus = 500;
    expect((await fetch(`${base}/api/admin/ping`, { headers: { cookie: session.cookie } })).status).toBe(403);
    state.meStatus = 200;
  });

  it('caches verifyRoot within TTL and forces re-check when requested', async () => {
    const { state, sessions, login } = await setupRootHarness({ rootVerifyTtlMs: 60_000 });
    const { key } = await login('abs-root-user');
    const callsAfterLogin = state.meCalls;

    expect(await sessions.verifyRoot(key)).toEqual({ id: 'root-1', username: 'admin-root' });
    expect(state.meCalls).toBe(callsAfterLogin);

    expect(await sessions.verifyRoot(key, { force: true })).toEqual({ id: 'root-1', username: 'admin-root' });
    expect(state.meCalls).toBe(callsAfterLogin + 1);
  });

  it('rejects malformed origin/host headers in same-origin helper functions', async () => {
    const { auth } = await setupRootHarness();
    expect(auth.isSameOriginWebSocketUpgrade({ origin: 'not-a-url', host: '127.0.0.1:80' })).toBe(false);
    expect(auth.isSameOriginWebSocketUpgrade({ origin: ['http://a', 'http://b'], host: 'a' })).toBe(false);
    expect(auth.isSameOriginWebSocketUpgrade({ origin: 'http://127.0.0.1:80', host: '127.0.0.1:80' })).toBe(true);
    expect(auth.isSameOriginWebSocketUpgrade({ origin: 'https://127.0.0.1:443', host: '127.0.0.1' })).toBe(true);
    expect(auth.isSameOriginWebSocketUpgrade({ origin: 'http://127.0.0.1:8080', host: '127.0.0.1:80' })).toBe(false);
    expect(auth.isSameOriginWebSocketUpgrade({ origin: 'ftp://127.0.0.1', host: '127.0.0.1' })).toBe(false);
    expect(auth.isSameOriginWebSocketUpgrade({ origin: 'https://good.com', host: 'evil.com@good.com' })).toBe(false);
    expect(auth.isSameOriginWebSocketUpgrade({ origin: 'https://good.com', host: 'good.com/foo' })).toBe(false);
    const getHeader = ((name: string) =>
      ({ origin: 'not-a-url', host: '127.0.0.1:80' }[name.toLowerCase()])) as express.Request['get'];
    expect(auth.isSameOriginOperatorRequest({
      headers: {},
      method: 'GET',
      get: getHeader,
    })).toBe(false);
  });

  it('rejects /login claiming type=root when authoritative /api/me returns type=user', async () => {
    const { state, sessions, login } = await setupRootHarness();
    state.loginRootType = 'root';
    state.rootType = 'user';
    const { res, key } = await login('abs-root-user');
    // Without mediaProgress, /login fails closed for non-root user.
    expect(res.status).not.toBe(204);
    expect(res.headers.get('x-audioshelf-operator')).toBeNull();
    expect(sessions.isRoot(key)).toBe(false);
  });

  it('refreshes an expired root token and disconnects open WS on downgrade detected via HTTP', async () => {
    const { base, wsBase, state, sessions, login } = await setupRootHarness({ rootVerifyTtlMs: 0 });
    const { cookie, key } = await login('abs-root-user');
    const socket = new WebSocket(`${wsBase}/api`, { headers: { cookie, origin: base } });
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });
    const closed = new Promise<number>((resolve) => socket.once('close', resolve));

    state.rootExpiredToken = true;
    expect(await sessions.verifyRoot(key, { force: true })).toEqual({ id: 'root-1', username: 'admin-root' });

    state.rootType = 'user';
    expect((await fetch(`${base}/api/admin/ping`, { headers: { cookie } })).status).toBe(403);
    expect(await closed).toBe(1008);
  });

  it('closes a WebSocket if logout occurs while verifyRootSession is in flight', async () => {
    const { base, wsBase, state, sessions, login } = await setupRootHarness({ rootVerifyTtlMs: 0 });
    const { cookie, key } = await login('abs-root-user');

    let releaseMe!: () => void;
    let enteredMe!: () => void;
    const meEntered = new Promise<void>((resolve) => { enteredMe = resolve; });
    state.meGate = async () => {
      enteredMe();
      await new Promise<void>((resolve) => { releaseMe = resolve; });
    };

    const socket = new WebSocket(`${wsBase}/api`, { headers: { cookie, origin: base } });
    const closed = new Promise<number>((resolve) => socket.once('close', resolve));
    await meEntered;

    // Logout happens while WS auth is paused inside /api/me.
    await sessions.logout(key);
    releaseMe();
    expect(await closed).toBe(1008);
  });

  it('rejects cross-site logout CSRF without dropping the active root session', async () => {
    const { base, sessions, login } = await setupRootHarness();
    const { cookie, key } = await login('abs-root-user');
    const csrfLogout = await fetch(`${base}/api/listener/logout`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-audioshelf-listener': '1',
        'sec-fetch-site': 'cross-site',
        cookie,
      },
      body: '{}',
    });
    expect(csrfLogout.status).toBe(403);
    expect(sessions.isRoot(key)).toBe(true);
  });

  it('evicts expired root sessions inside verifyRoot', async () => {
    vi.useFakeTimers();
    try {
      const { sessions, login } = await setupRootHarness({ rootVerifyTtlMs: 0 });
      const { key } = await login('abs-root-user');
      expect(sessions.isRoot(key)).toBe(true);
      vi.advanceTimersByTime(12 * 60 * 60 * 1000 + 1);
      expect(await sessions.verifyRoot(key)).toBeNull();
      expect(sessions.isRoot(key)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
