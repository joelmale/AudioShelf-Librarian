import express from 'express';
import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import { afterEach, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { CuratorDb } from '../core/db.js';
import type { ApiServices } from './services.js';
import { listenerRouter } from './listener.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(fn => fn()));
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function setup() {
  const db = new CuratorDb(':memory:');
  const ids = ['one', 'two', 'three', 'four', 'five', 'garden', 'moon', 'restricted'];
  for (const [i, id] of ids.entries()) {
    db.upsertBook({
      id, title: id, author: id === 'moon' ? 'Aster' : 'Leaf', series: null, seriesSequence: null,
      genres: [id === 'moon' ? 'Sci-Fi' : 'Nature'], durationSeconds: null, publishedYear: null,
      description: null, coverPath: null, absAddedAt: i, lastSyncedAt: 1,
    });
    db.upsertBookEmbedding({ bookId: id, cardHash: 'test', model: 'test',
      vector: new Float32Array(id === 'moon' ? [0, 1] : [1, 0]) });
  }
  const flags = { missing: false, locked: false, fail: false, expired: false, empty: false, name: 'Alice', rotateTo: 'a' };
  const tokens = (id: string, suffix = '') => Response.json({ user: {
    id, accessToken: 'access-' + id + suffix, refreshToken: 'refresh-' + id,
  } });
  const upstream = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const headers = new Headers(init?.headers);
    if (path === '/login') {
      const { username, password } = JSON.parse(String(init?.body));
      if (password !== 'fixture') return new Response(null, { status: 401 });
      return tokens(username);
    }
    if (path === '/auth/refresh') return tokens(flags.rotateTo, '2');
    if (path === '/logout') return Response.json({});
    const auth = headers.get('authorization');
    if (flags.expired && auth === 'Bearer access-a') return new Response(null, { status: 401 });
    const a = auth === 'Bearer access-a' || auth === 'Bearer access-a2';
    if (!a && auth !== 'Bearer access-b') throw new Error('Unexpected account');
    if (path === '/api/me') return Response.json({
      id: a ? 'a' : 'b', username: a ? flags.name : 'Bob', isActive: !flags.locked,
      mediaProgress: flags.missing ? undefined : ids.slice(0, a ? 5 : 1).map(libraryItemId => ({
        libraryItemId, progress: a ? 1 : 0.2, isFinished: a, lastUpdate: Date.now(),
      })),
    });
    if (path === '/api/libraries') return Response.json({
      libraries: flags.empty ? [] : [{ id: 'lib', name: 'Books', mediaType: 'book' }],
    });
    if (path === '/api/libraries/lib/items') {
      if (flags.fail) return new Response(null, { status: 500 });
      const page = Number(new URL(String(url)).searchParams.get('page'));
      const visible = a ? ids.slice(0, -1) : ids;
      return Response.json({ page, total: visible.length,
        results: visible.slice(page * 4, page * 4 + 4).map(id => ({ id })) });
    }
    if (path === '/api/me/listening-sessions') {
      return Response.json({ sessions: [{ id: 's', libraryItemId: 'one', startedAt: 1 }] });
    }
    throw new Error('Unexpected call');
  });
  const app = express();

  app.use('/api/listener', listenerRouter({
    db, config: { absUrl: 'https://abs.test', embeddingModel: 'test' } as ApiServices['config'],
  }, upstream));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  cleanups.push(async () => {
    db.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/listener/';
  const post = (path: string, cookie = '', body = {}, binding = '', marker = '1') => fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-audioshelf-listener': marker,
      'x-listener-binding': binding, cookie }, body: JSON.stringify(body),
  });
  const login = async (username: string) => {
    const result = await post('login', '', { username, password: 'fixture' });
    expect(result.status).toBe(204);
    const cookie = result.headers.get('set-cookie')!;
    expect(cookie).toMatch(/HttpOnly; Secure; SameSite=Strict/);
    expect(cookie).not.toContain('access-');
    const key = cookie.split(';')[0]!;
    const open = await post('open', key);
    expect(open.status).toBe(200);
    const shelf = await open.json();
    return { key, shelf, change: (body: object) => post('change', key, body, shelf.binding) };
  };
  return { post, login, db, flags, upstream, base };
}

it('isolates profiles, playback, preferences, saves and votes on the same books', async () => {
  const { login, post, db, flags } = await setup();
  const a = await login('a');
  const b = await login('b');
  expect(a.shelf.taste).toMatchObject({ available: true, positives: 5, finished: 5 });
  expect(a.shelf.recommendations[0].id).toBe('garden');
  expect(b.shelf.taste.available).toBe(false);
  expect(b.shelf.books).toContainEqual(expect.objectContaining({ id: 'one', progress: 0.2 }));
  expect(JSON.stringify(a.shelf)).not.toMatch(/restricted|refresh-|access-|fixture/);
  expect(b.shelf.books).toHaveLength(8);
  expect((await a.change({ type: 'save', bookId: 'garden', saved: true })).status).toBe(200);
  const down = await a.change({ type: 'vote', bookId: 'garden', verdict: 'rejected' });
  expect((await down.json()).recommendations[0].id).toBe('moon');
  const up = await b.change({ type: 'vote', bookId: 'garden', verdict: 'accepted' });
  expect((await up.json()).books).toContainEqual(expect.objectContaining({ id: 'garden', saved: false, verdict: 'accepted' }));
  const prefs = { genres: ['Sci-Fi'], authors: ['Aster'], avoid: ['Nature'], hideFinished: false };
  const changed = await b.change({ type: 'preferences', preferences: prefs });
  expect((await changed.json()).recommendations).toEqual([{ id: 'moon', reason: 'Favorite author' }]);
  flags.name = 'Renamed';
  const again = await (await post('sync', a.key, {}, a.shelf.binding)).json();
  expect(again.username).toBe('Renamed');
  expect(again.preferences.genres).toEqual([]);
  expect(again.taste.positives).toBe(5);
  expect(again.books).toContainEqual(expect.objectContaining({ id: 'garden', saved: true, verdict: 'rejected' }));
  expect((await login('b')).shelf.preferences).toEqual(prefs);
  expect(db.listener('https://elsewhere.test', 'b').read(new Set(['garden'])).votes).toEqual([]);
  expect(db.getAllListeningProgress()).toEqual([]);
  expect(db.getRecFeedback()).toEqual([]);
});

it('fails closed on missing credentials, stale tabs, forged identities, access changes and logout', async () => {
  const { login, post, flags } = await setup();
  expect((await post('open')).status).toBe(401);
  expect((await post('login', '', { username: 'a', password: 'bad' })).status).toBe(401);
  expect((await post('login', '', {}, '', '')).status).toBe(403);
  const a = await login('a');
  const b = await login('b');
  const vote = { type: 'vote', bookId: 'restricted', verdict: 'accepted' };
  expect((await a.change(vote)).status).toBe(404);
  expect((await b.change({ ...vote, userId: 'a' })).status).toBe(400);
  expect((await post('change', b.key, vote, a.shelf.binding)).status).toBe(401);
  flags.fail = true;
  expect((await b.change(vote)).status).toBe(502);
  flags.fail = false;
  flags.empty = true;
  expect((await (await post('open', b.key)).json()).books).toEqual([]);
  expect((await b.change(vote)).status).toBe(404);
  expect((await post('logout', b.key, {}, b.shelf.binding)).status).toBe(204);
  expect((await post('open', b.key)).status).toBe(401);
  flags.locked = true;
  expect((await post('open', a.key)).status).toBe(401);
  flags.locked = false;
  expect((await post('open', a.key)).status).toBe(401);
});

it('keeps the last verified snapshot when /me lacks progress and rejects malformed JSON privately', async () => {
  const { login, flags, post, db, base } = await setup();
  const a = await login('a');
  flags.missing = true;
  expect((await post('open', a.key)).status).toBe(502);
  expect(db.listener('https://abs.test', 'a').read(new Set(['one'])).progress).toHaveLength(1);
  const result = await fetch(base + 'login', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-audioshelf-listener': '1' },
    body: '{"password":"private-value",',
  });
  expect(result.status).toBe(400);
  expect(await result.text()).not.toContain('private-value');
});

it('reranks the same candidates when the fifth positive activates taste', async () => {
  const { login } = await setup();
  const b = await login('b');
  const prefs = { genres: [], authors: [], avoid: [], hideFinished: true };
  const vote = (bookId: string) => b.change({ type: 'vote', bookId, verdict: 'accepted' });
  await b.change({ type: 'preferences', preferences: prefs });
  for (const id of ['one', 'two', 'three']) await vote(id);
  const before = await (await vote('four')).json();
  const after = await (await vote('five')).json();
  const order = (s: { recommendations: { id: string }[] }) => s.recommendations.map(r => r.id);
  expect(before.taste.available).toBe(false);
  expect(after.taste.available).toBe(true);
  expect(order(before).sort()).toEqual(order(after).sort());
  expect(order(before).indexOf('moon')).toBeLessThan(order(before).indexOf('garden'));
  expect(order(after).indexOf('moon')).toBeGreaterThan(order(after).indexOf('garden'));
});

it('refreshes only for the original ABS identity', async () => {
  const { login, post, flags } = await setup();
  const a = await login('a');
  flags.expired = true;
  expect((await post('open', a.key)).status).toBe(200);
  flags.rotateTo = 'b';
  expect((await post('login', '', { username: 'a', password: 'fixture' })).status).toBe(401);
});

it('denies listener sockets before any operator events can be received', async () => {
  vi.stubEnv('ABS_LISTENER_ENABLED', 'true');
  vi.stubEnv('AUTH_ENABLED', 'false');
  vi.resetModules();
  const { attachWebSocket } = await import('../../../websocket/index.js');
  const server = createServer();
  const hub = attachWebSocket(server);
  server.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  cleanups.push(async () => {
    hub.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const socket = new WebSocket('ws://127.0.0.1:' + (server.address() as AddressInfo).port + '/api');
  const receive = vi.fn();
  socket.on('message', receive);
  const code = await new Promise<number>(resolve => socket.once('close', resolve));
  expect(code).toBe(1008);
  expect(receive).not.toHaveBeenCalled();
});

it('blocks legacy global API and MCP middleware even when OIDC is off', async () => {
  vi.stubEnv('ABS_LISTENER_ENABLED', 'true');
  vi.stubEnv('AUTH_ENABLED', 'false');
  vi.resetModules();
  const { authenticate } = await import('../../../security/auth.js');
  const next = vi.fn();
  const sendStatus = vi.fn();
  await authenticate({ path: '/feedback' } as express.Request, { sendStatus } as unknown as express.Response, next);
  expect(sendStatus).toHaveBeenCalledWith(403);
  expect(next).not.toHaveBeenCalled();
});
