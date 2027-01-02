import express from 'express';
import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import { afterEach, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { CuratorDb } from '../core/db.js';
import type { ApiServices } from './services.js';
import { ListenerScheduler } from '../core/feedback/listenerScheduler.js';
import { listenerRouter } from './listener.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(fn => fn()));
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function setup(scheduleKey: Buffer | null = null) {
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
  const lastUpdate = Date.now();
  const flags = { onHistory: () => {}, gapsOnly: false, sixth: false, nearFinish: false, revokeFirst: false, extra: false, missing: false, locked: false, fail: false, expired: false, empty: false, name: 'Alice', rotateTo: 'a' };
  const tokens = (id: string, suffix = '') => Response.json({ user: {
    id, accessToken: 'access-' + id + suffix, refreshToken: 'refresh-' + id,
  } });
  const catalog = { pages: new Map<string, string>(), results: [] as unknown[], calls: [] as { url: URL; init?: RequestInit }[] };
  const upstream = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (new URL(String(url)).origin === 'https://books.apple.com') {
      const data = catalog.pages.get(path);
      if (!data) return new Response(null, { status: 404 });
      return new Response('<script id="shoebox-media-api-cache-amp-books">' + data + '</script>');
    }
    if (path === '/search') {
      catalog.calls.push({ url: new URL(String(url)), init });
      return Response.json({ results: catalog.results });
    }
    const headers = new Headers(init?.headers);
    if (path === '/login') {
      const { username, password } = JSON.parse(String(init?.body));
      if (password !== 'fixture') return new Response(null, { status: 401 });
      return tokens(username === 'Alice' ? 'a' : username === 'Bob' ? 'b' : username);
    }
    if (path === '/auth/refresh') return tokens(flags.rotateTo, '2');
    if (path === '/logout') return Response.json({});
    const auth = headers.get('authorization');
    if (flags.expired && auth === 'Bearer access-a') return new Response(null, { status: 401 });
    const a = auth === 'Bearer access-a' || auth === 'Bearer access-a2';
    if (!a && auth !== 'Bearer access-b') throw new Error('Unexpected account');
    if (path === '/api/me') return Response.json({
      id: a ? 'a' : 'b', username: a ? flags.name : 'Bob', isActive: !flags.locked,
      mediaProgress: flags.missing ? undefined : flags.gapsOnly ? ['unmirrored'].map(libraryItemId => ({ libraryItemId, progress: 0.5, lastUpdate }))
        : ids.slice(0, a ? (flags.sixth ? 6 : 5) : 1)
        .concat(flags.extra ? ['one', 'unmirrored', 'restricted'] : []).map(libraryItemId => ({
        libraryItemId, progress: a ? 1 : flags.nearFinish ? 0.95 : 0.2, isFinished: a, lastUpdate,
      })),
    });
    if (path === '/api/libraries') return Response.json({
      libraries: flags.empty ? [] : [{ id: 'lib', name: 'Books', mediaType: 'book' }],
    });
    if (path === '/api/libraries/lib/items') {
      if (flags.fail) return new Response(null, { status: 500 });
      const page = Number(new URL(String(url)).searchParams.get('page'));
      const visible = a ? ids.slice(0, -1) : [...ids];
      if (flags.revokeFirst) visible.splice(visible.indexOf('one'), 1);
      if (flags.extra) visible.push('unmirrored');
      return Response.json({ page, total: visible.length,
        results: visible.slice(page * 4, page * 4 + 4).map(id => ({ id })) });
    }
    if (path === '/api/me/listening-sessions') {
      flags.onHistory();
      return Response.json({ sessions: flags.gapsOnly ? [] : [{ id: 's', libraryItemId: 'one', startedAt: 1 }] });
    }
    throw new Error('Unexpected call');
  });
  const app = express();
  const charts = {
    handler: async () => [] as import('../../librarian/services/bestsellers.js').SourceFetchResult[],
  };

  const clock = { now: Date.now() };
  const scheduler = new ListenerScheduler(db, 'https://abs.test', scheduleKey, upstream, () => clock.now);
  app.use('/api/listener', listenerRouter({
    db, config: { absUrl: 'https://abs.test', embeddingModel: 'test' } as ApiServices['config'],
  }, upstream, undefined, { fetchCharts: () => charts.handler(), chartsTtlMs: 0 }, scheduler));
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
  const sync = async (key: string, binding: string) => {
    const preview = await post('sync/preview', key, {}, binding);
    expect(preview.status).toBe(200);
    const { previewId } = await preview.json();
    const response = await post('sync', key, { previewId }, binding);
    expect(response.status).toBe(200);
    return response.json();
  };
  const login = async (username: string, importHistory = true) => {
    const result = await post('login', '', { username, password: 'fixture' });
    expect(result.status).toBe(204);
    const cookie = result.headers.get('set-cookie')!;
    expect(cookie).toMatch(/HttpOnly; Secure; SameSite=Strict/);
    expect(cookie).not.toContain('access-');
    const key = cookie.split(';')[0]!;
    const open = await post('open', key);
    expect(open.status).toBe(200);
    const initial = await open.json();
    const shelf = importHistory ? await sync(key, initial.binding) : initial;
    return { key, shelf, sync: () => sync(key, shelf.binding), change: (body: object) => post('change', key, body, shelf.binding) };
  };
  return { post, login, db, flags, upstream, base, catalog, charts, scheduler, clock };
}

const item = (collectionId: number, collectionName: string, artistName: string, primaryGenreName = 'Mystery') => ({
  wrapperType: 'audiobook', collectionId, collectionName, artistName, primaryGenreName,
  trackTimeMillis: 28_800_000, collectionExplicitness: 'notExplicit',
});

it('carries a private Scout vote onto an imported work once, respects local choices and follows access', async () => {
  const { login, post, catalog, db, flags } = await setup();
  const a = await login('a');
  const b = await login('b');
  const send = (user: typeof a, path: string, body = {}) => post(path, user.key, body, user.shelf.binding);
  const shelf = async (user: typeof a, path = 'sync') => path === 'sync' ? user.sync() : (await send(user, path)).json();
  const search = async (user: typeof a) => (await send(user, 'scout', { query: 'harbor' })).json();
  const imported = 'unmirrored';
  catalog.results = [item(99, 'Hárbor (Unabridged)', 'Reef')];
  for (const [user, verdict] of [[a, 'rejected'], [b, 'accepted']] as const) {
    const { slateId } = await search(user);
    expect((await send(user, 'scout/vote', { slateId, providerId: 99, verdict })).status).toBe(204);
  }
  for (const bookId of ['one', 'two', 'three', 'four']) {
    expect((await b.change({ type: 'vote', bookId, verdict: 'accepted' })).status).toBe(200);
  }
  const preferences = { authors: ['Reef'], genres: ['Mystery'], avoid: [], hideFinished: false };
  await a.change({ type: 'preferences', preferences });
  db.upsertBook({ ...db.getBook('moon')!, id: imported, title: 'HARBOR', author: 'Reef', genres: ['Fiction'] });
  db.upsertBookEmbedding({ bookId: imported, model: 'test', cardHash: 'import', vector: new Float32Array([0, 1]) });
  // The book exists in the shared mirror but neither account can see it yet.
  expect((await shelf(b)).taste).toMatchObject({ available: false, liked: 4 });
  expect((await search(b)).results[0]).toMatchObject({ providerId: 99, verdict: 'accepted' });

  flags.extra = true;
  const hidden = await shelf(a);
  expect(hidden.books).toContainEqual(expect.objectContaining({ id: imported, verdict: 'rejected', fromScout: true }));
  expect(hidden.recommendations).not.toContainEqual(expect.objectContaining({ id: imported }));
  expect(hidden.preferences).toEqual({ ...preferences, narrators: [], avoidNarrators: [], language: null, abridged: null });
  for (let i = 0; i < 2; i++) {
    const s = await shelf(b);
    expect(s.books).toContainEqual(expect.objectContaining({ id: imported, verdict: 'accepted', fromScout: true }));
    expect(s.taste).toMatchObject({ available: true, liked: 5, positives: 5 });
  }
  expect((await search(b)).results).toEqual([]);
  catalog.results = [item(100, 'West', 'Wave'), item(101, 'East', 'Reef')];
  expect((await search(b)).results[0]).toMatchObject({ providerId: 101, reason: 'You liked this author' });
  // Keep the original Scout genre despite ABS only supplying a broad label.
  catalog.results = [item(102, 'Valley', 'Wave', 'Fiction'), item(103, 'Ridge', 'Bay')];
  expect((await search(b)).results[0]).toMatchObject({ providerId: 103, reason: 'You liked books in Mystery' });
  catalog.results = [item(100, 'West', 'Wave'), item(101, 'East', 'Reef')];
  const saved = await (await b.change({ type: 'save', bookId: imported, saved: true })).json();
  expect(saved.books).toContainEqual(expect.objectContaining({ id: imported, fromScout: true, saved: true }));

  flags.extra = false;
  expect((await shelf(b)).taste).toMatchObject({ available: false, liked: 4 });
  flags.extra = true;
  expect((await shelf(b, 'refresh')).taste.liked).toBe(5);
  const vote = { type: 'vote', bookId: imported, verdict: 'rejected' };
  const override = await (await b.change(vote)).json();
  expect(override.books).toContainEqual(expect.objectContaining({ id: imported, verdict: 'rejected', fromScout: false }));
  expect(override.taste.liked).toBe(4);
  await b.change({ ...vote, verdict: null });
  const cleared = await shelf(b);
  expect(cleared.books).toContainEqual(expect.objectContaining({ id: imported, verdict: null, fromScout: false, saved: true }));
  expect(cleared.taste.liked).toBe(4);
  expect((await search(b)).results[0].providerId).toBe(100);
  const [original] = await (await send(a, 'scout/history')).json();
  const forgotten = await send(a, 'scout/forget', { slateId: original.slateId, providerId: 99 });
  expect(await forgotten.json()).toEqual([]);
  const restored = await shelf(a, 'refresh');
  expect(restored.recommendations).toContainEqual(expect.objectContaining({ id: imported, reason: 'Favorite author' }));
  expect(restored.books).toContainEqual(expect.objectContaining({ id: imported, verdict: null, fromScout: false }));
  expect(db.getRecFeedback()).toEqual([]);
});

it('reranks the same public catalog privately and ties changes to a real result and listener', async () => {
  const { login, post, catalog, db, flags } = await setup();
  catalog.results = [item(10, 'Blue tide', 'Wave'), item(20, 'Harbor', 'Leaf'), item(30, 'Pier', 'Bay')];
  const a = await login('a');
  const b = await login('b');
  const search = async (account: typeof a) => {
    const res = await post('scout', account.key, { query: 'coastal & mystery' }, account.shelf.binding);
    expect(res.status).toBe(200);
    return res.json();
  };
  const first = await search(a);
  const second = await search(b);
  expect(first.results[0]).toMatchObject({ providerId: 20, reason: 'You listened to this author' });
  expect(second.results[0]).toMatchObject({ providerId: 10, reason: 'Catalog match' });
  expect(catalog.calls).toHaveLength(2);
  for (const { url, init } of catalog.calls) {
    expect(url.origin + url.pathname).toBe('https://itunes.apple.com/search');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      term: 'coastal & mystery', media: 'audiobook', limit: '40', explicit: 'No',
    });
    expect(init?.headers).toBeUndefined();
    expect(init?.body).toBeUndefined();
    expect(init?.redirect).toBe('error');
  }
  const vote = { slateId: second.slateId, providerId: 30, verdict: 'accepted' };
  const send = (data: object) => post('scout/vote', b.key, data, b.shelf.binding);
  expect((await post('scout/vote', a.key, vote, a.shelf.binding)).status).toBe(404);
  expect((await send({ ...vote, providerId: 99 })).status).toBe(404);
  expect((await send({ ...vote, rank: 0, title: 'Forged' })).status).toBe(400);
  expect((await send(vote)).status).toBe(204);
  catalog.results = [item(10, 'Blue tide', 'Wave'), item(20, 'Harbor', 'Leaf'), item(31, 'Pier II', 'Bay')];
  expect((await search(b)).results[0]).toMatchObject({ providerId: 31, reason: 'You liked this author' });
  expect((await search(a)).results[0].providerId).toBe(20);
  expect((await send({ ...vote, verdict: 'rejected' })).status).toBe(204);
  catalog.results = [item(30, 'Pier revised', 'Bay'), item(32, 'Pier (Unabridged)', 'Bay')];
  expect((await search(b)).results).toEqual([]);
  expect((await search(a)).results).toHaveLength(2);
  expect((await send({ ...vote, verdict: null })).status).toBe(204);
  expect((await search(b)).results).toHaveLength(2);
  expect(db.getRecFeedback()).toEqual([]);
  flags.empty = true;
  catalog.results = [item(10, 'Blue tide', 'Wave'), item(20, 'Harbor', 'Leaf')];
  expect((await search(a)).results[0].providerId).toBe(10);
});

it('enforces hard filters before preferences, drops unsafe metadata and collapses editions', async () => {
  const { login, post, catalog } = await setup();
  const a = await login('a');
  await a.change({ type: 'preferences', preferences: {
    authors: ['Bay'], genres: ['Horror'], avoid: ['Horror'], hideFinished: false,
  } });
  catalog.results = [
    item(1, 'Garden (Unabridged)', 'Leaf'), item(2, 'Night', 'Bay', 'Horror'),
    { ...item(3, 'Long', 'Bay'), trackTimeMillis: 28_800_001 },
    { ...item(4, 'Unknown', 'Bay'), trackTimeMillis: undefined },
    { ...item(5, 'Song', 'Bay'), wrapperType: 'track' },
    { ...item(6, 'Explicit', 'Bay'), collectionExplicitness: 'explicit' },
    item(7, '!!!', 'Bay'), null, item(8, 'Other', 'Reef'),
    { ...item(9, 'Sun', 'Bay'), collectionViewUrl: 'https://bad.test', description: 'raw' },
    item(10, 'SUN (Unabridged)', 'BAY'), item(9, 'Sunrise', 'Bay'),
  ];
  const result = await post('scout', a.key, { query: 'sea', maxHours: 8 }, a.shelf.binding);
  const { results } = await result.json();
  expect(results).toHaveLength(2);
  expect(results[0]).toEqual({ title: 'Sun', author: 'Bay', providerId: 9, genre: 'Mystery',
    language: null, abridged: null, durationSeconds: 28800, reason: 'Favorite author', verdict: null });
  expect(results[1].providerId).toBe(8);
});

it('limits searches per verified account and tolerates excess provider rows without ranking them', async () => {
  const { login, post, catalog, db } = await setup();
  const a = await login('a');
  const b = await login('b');
  db.upsertBook({ ...db.getBook('garden')!, author: null });
  catalog.results = [item(1, 'Garden (Unabridged)', 'New attribution'), item(2, 'Harbor', 'Bay'),
    ...Array(38).fill(null), item(41, 'Beyond the limit', 'Leaf')];
  const search = (user: typeof a, binding = user.shelf.binding) => post('scout', user.key, { query: 'bay' }, binding);
  for (let i = 0; i < 12; i++) expect((await search(a, 'stale')).status).toBe(401);
  for (let i = 0; i < 12; i++) {
    const res = await search(a);
    expect(res.status).toBe(200);
    expect((await res.json()).results).toEqual([expect.objectContaining({ providerId: 2 })]);
  }
  expect((await search(a)).status).toBe(429);
  expect((await search(b)).status).toBe(200);
  expect(catalog.calls).toHaveLength(13);
});

it('restores a hidden work from private vote history after leaving a search', async () => {
  const { login, post, catalog } = await setup();
  const a = await login('a');
  const b = await login('b');
  catalog.results = [{ ...item(30, 'Pier', 'Bay'), trackTimeMillis: undefined }];
  const call = async (path: string, body = {}, account = a) =>
    (await post(path, account.key, body, account.shelf.binding)).json();
  expect(await call('scout', { query: 'sea', maxHours: 8 })).toMatchObject({ results: [], missingRuntimes: true });
  const search = () => call('scout', { query: 'sea' });
  const ref = { slateId: (await search()).slateId, providerId: 30 };
  const vote = { ...ref, verdict: 'rejected' };
  expect((await post('scout/vote', a.key, vote, a.shelf.binding)).status).toBe(204);
  expect((await search()).results).toEqual([]);
  expect(await call('scout/forget', ref, b)).toEqual([]);
  expect(await call('scout/history')).toEqual([{ ...vote, title: 'Pier', author: 'Bay' }]);
  expect(await call('scout/forget', ref)).toEqual([]);
  expect((await search()).results).toHaveLength(1);
});

it('fails closed before catalog access and keeps upstream failures private', async () => {
  const { login, post, catalog } = await setup();
  const a = await login('a');
  expect((await post('scout', a.key, { query: 'test' }, 'stale')).status).toBe(401);
  for (const body of [{ query: ' ' }, { query: 'test', maxHours: -1 }, { query: 'test', user: 'b' }]) {
    expect((await post('scout', a.key, body, a.shelf.binding)).status).toBe(400);
  }
  expect(catalog.calls).toHaveLength(0);
  catalog.results = Array(201).fill('private upstream response');
  const res = await post('scout', a.key, { query: 'test' }, a.shelf.binding);
  expect(res.status).toBe(503);
  expect(await res.text()).not.toMatch(/private|upstream/);
});

it('isolates profiles, playback, preferences, saves and votes on the same books', async () => {
  const { login, db, flags } = await setup();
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
  const again = await a.sync();
  expect(again.username).toBe('Renamed');
  expect(again.preferences.genres).toEqual([]);
  expect(again.taste.positives).toBe(5);
  expect(again.books).toContainEqual(expect.objectContaining({ id: 'garden', saved: true, verdict: 'rejected' }));
  expect((await login('b')).shelf.preferences).toEqual({ ...prefs, narrators: [], avoidNarrators: [], language: null, abridged: null });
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

it('counts unique visible progress and eligible sources across sync and votes', async () => {
  const { login, flags } = await setup();
  flags.extra = true;
  const a = await login('a');
  expect(a.shelf.sync).toEqual({ matched: 5, unmatched: 1 });
  expect(a.shelf.taste).toMatchObject({ liked: 0, fromListening: 5, positives: 5 });
  const voted = await (await a.change({ type: 'vote', bookId: 'one', verdict: 'accepted' })).json();
  expect(voted.taste).toMatchObject({ liked: 1, fromListening: 4, positives: 5 });
  const synced = await a.sync();
  expect(synced.taste).toEqual(voted.taste);
  expect(synced.sync).toEqual(a.shelf.sync);
  expect(JSON.stringify(synced)).not.toMatch(/unmirrored|restricted/);
  flags.empty = true;
  const hidden = await a.sync();
  expect(hidden.sync).toEqual({ matched: 0, unmatched: 0 });
  expect(hidden.taste).toMatchObject({ liked: 0, fromListening: 0 });
});

it('keeps profile and readiness on the same snapshot until the next sync', async () => {
  const { login, flags } = await setup();
  const a = await login('a');
  flags.extra = true;
  flags.sixth = true;
  const saved = await (await a.change({ type: 'save', bookId: 'moon', saved: true })).json();
  expect(saved.syncedAt).toBe(a.shelf.syncedAt);
  expect(saved.taste.finished).toBe(5);
  expect(saved.sync).toEqual({ matched: 5, unmatched: 0 });
  const refreshed = await a.sync();
  expect(refreshed.taste.finished).toBe(6);
  expect(refreshed.sync).toEqual({ matched: 6, unmatched: 1 });
  flags.empty = true;
  const hidden = await (await a.change({ type: 'preferences', preferences: refreshed.preferences })).json();
  expect(hidden.sync).toEqual({ matched: 0, unmatched: 0 });
});

it('validates slate ownership, membership and current visibility on shows and votes', async () => {
  const { login, post, flags, db } = await setup();
  const a = await login('a');
  const b = await login('b');
  const slateId = a.shelf.slateId;
  const vote = { type: 'vote', bookId: 'garden', verdict: 'accepted', slateId };
  const show = (who: typeof a) => post('shown', who.key, { slateId }, who.shelf.binding);
  expect((await show(b)).status).toBe(404);
  expect((await b.change(vote)).status).toBe(404);
  expect((await a.change({ ...vote, bookId: 'one' })).status).toBe(404);
  expect((await a.change({ ...vote, rank: 1 })).status).toBe(400);
  expect((await a.change({ type: 'save', bookId: 'garden', saved: true, slateId })).status).toBe(400);
  expect((await post('shown', a.key, { slateId }, b.shelf.binding)).status).toBe(401);
  expect((await show(a)).status).toBe(204);
  expect((await show(a)).status).toBe(204);
  expect(db.listener('https://abs.test', 'a').read(new Set(['garden', 'one'])).votes).toEqual([]);
  const result = await (await a.change(vote)).json();
  expect(result.slateId).not.toEqual(slateId);
  expect(result.taste).toMatchObject({ liked: 1, fromListening: 5 });
  flags.empty = true;
  expect((await show(a)).status).toBe(404);
  expect((await a.change({ ...vote, verdict: 'rejected' })).status).toBe(404);
  expect(db.listener('https://abs.test', 'a').read(new Set(['garden'])).votes[0]?.verdict).toBe('accepted');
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

it('normalizes genre synonyms, colloquial terms, compounds, curator tags and aliases across shelf and Scout', async () => {
  const { login, post, catalog, db } = await setup();
  // Add a custom curator alias and book tags on visible and restricted books.
  db.upsertTagAlias('eerie-fiction', 'horror', 'genre');
  db.replaceBookTags('garden', [
    { tag: 'cosmic-horror', category: 'genre', confidence: 0.9, source: 'vocab' },
  ], 1000);
  db.replaceBookTags('restricted', [
    { tag: 'hard-sci-fi', category: 'genre', confidence: 0.95, source: 'vocab' },
  ], 1000);
  db.upsertBook({ ...db.getBook('moon')!, genres: ['Sci-Fi & Fantasy'] });

  const a = await login('a');
  const preferSciFi = await (await a.change({
    type: 'preferences',
    preferences: { genres: ['Science Fiction'], authors: [], avoid: [], hideFinished: false },
  })).json();
  expect(preferSciFi.recommendations[0]).toMatchObject({ id: 'moon', reason: 'Matches Sci-Fi & Fantasy' });

  // Colloquial preference 'Scary' matches curator genre tag 'cosmic-horror' on visible book 'garden'
  const preferScary = await (await a.change({
    type: 'preferences',
    preferences: { genres: ['Scary'], authors: [], avoid: [], hideFinished: false },
  })).json();
  expect(preferScary.recommendations[0]).toMatchObject({ id: 'garden', reason: 'Matches Horror' });

  // Avoid 'eerie-fiction' (custom DB alias -> horror) excludes 'garden' on shelf
  const avoidEerie = await (await a.change({
    type: 'preferences',
    preferences: { genres: ['Science Fiction'], authors: [], avoid: ['eerie-fiction'], hideFinished: false },
  })).json();
  expect(avoidEerie.recommendations.map((r: { id: string }) => r.id)).not.toContain('garden');
  expect(JSON.stringify(avoidEerie)).not.toContain('restricted');

  // Scout matches Science Fiction preference against 'Sci-Fi & Fantasy' and avoids 'Horror' when avoiding 'Scary'
  await a.change({
    type: 'preferences',
    preferences: { genres: ['Science Fiction'], authors: [], avoid: ['Scary'], hideFinished: false },
  });
  catalog.results = [
    item(201, 'Quiet Woods', 'Wave', 'Fiction'),
    item(202, 'Haunted Manor', 'Wave', 'Horror'),
    item(203, 'Star Bridge', 'Wave', 'Sci-Fi & Fantasy'),
  ];
  const scoutRes = await post('scout', a.key, { query: 'star' }, a.shelf.binding);
  const { results } = await scoutRes.json();
  expect(results.map((r: { providerId: number }) => r.providerId)).toEqual([203, 201]);
  expect(results[0]).toMatchObject({ providerId: 203, reason: 'Matches Sci-Fi & Fantasy' });
});

it('verifies Describe constraints on the returned catalog before votes or personalization', async () => {
  const { login, post, catalog } = await setup();
  const a = await login('a');
  const search = (query: string, extra = {}) =>
    post('scout', a.key, { mode: 'describe', query, ...extra }, a.shelf.binding);
  catalog.results = [
    item(1, 'Favorite', 'Leaf'), item(2, 'Valid', 'John Grisham'),
    { ...item(3, 'Unknown', 'John Grisham'), trackTimeMillis: undefined },
    { ...item(4, 'Boundary', 'John Grisham'), trackTimeMillis: 36_000_000 },
    item(5, 'Wrong name', 'John Grisham Jr'),
  ];
  const response = await search('By John Grisham, under ten hours');
  expect(response.status).toBe(200);
  const slate = await response.json();
  expect(slate.results).toEqual([expect.objectContaining({ providerId: 2 })]);
  expect(slate.interpretation).toEqual(['By John Grisham', 'Under 10 hours']);
  expect(catalog.calls.map(c => c.url.searchParams.get('term'))).toEqual(['John Grisham']);
  expect((await post('scout/vote', a.key, {
    slateId: slate.slateId, verdict: 'accepted', providerId: 1,
  }, a.shelf.binding)).status).toBe(404);
  const inclusive = await (await search('By John Grisham, at most 10 hours')).json();
  expect(inclusive.results.map((r: { providerId: number }) => r.providerId)).toEqual([2, 4]);
});

it('isolates explicit refinements and drops excluded and unknown genres without changing preferences', async () => {
  const { login, post, catalog } = await setup();
  const a = await login('a');
  const b = await login('b');
  const body = { mode: 'describe', query: 'Make it lighter, still no horror',
    previous: [{ query: 'Gritty mystery, no romance under 9 hours' }] };
  catalog.results = [
    item(1, 'Haunted', 'Leaf', 'Gothic Horror'), item(2, 'Safe', 'Reef'),
    item(3, 'Romantic', 'Sea', 'Romance'), { ...item(4, 'Unknown', 'Sky'), primaryGenreName: undefined },
    { ...item(5, 'Too long', 'Hawk'), trackTimeMillis: 36_000_000 },
  ];
  const result = await (await post('scout', a.key, body, a.shelf.binding)).json();
  expect(result.results).toEqual([expect.objectContaining({ providerId: 2 })]);
  expect(catalog.calls.map(c => c.url.searchParams.get('term'))).toEqual(['lighthearted mystery', 'mystery']);
  expect((await (await post('refresh', a.key, {}, a.shelf.binding)).json()).preferences).toEqual(a.shelf.preferences);
  for (const user of [a, b]) {
    const fresh = await post('scout', user.key, { mode: 'describe', query: 'mystery' }, user.shelf.binding);
    expect((await fresh.json()).results).toHaveLength(5);
  }
});

it('rejects unsupported descriptions and invalid history before any catalog request', async () => {
  const { login, post, catalog } = await setup();
  const a = await login('a');
  const body = { mode: 'describe', query: 'A book narrated by Jane' };
  const response = await post('scout', a.key, body, a.shelf.binding);
  expect(response.status).toBe(422);
  expect(await response.json()).toHaveProperty('clarification');
  expect((await post('scout', a.key, body, 'stale')).status).toBe(401);
  for (const previous of [Array(4).fill({ query: 'mystery' }), [{ query: 'x', user: 'b' }]]) {
    expect((await post('scout', a.key, { ...body, previous }, a.shelf.binding)).status).toBe(400);
  }
  expect(catalog.calls).toHaveLength(0);
});

it('ranks description and reference evidence on a fixed pool and keeps negative terms out of search', async () => {
  const { login, post, catalog } = await setup();
  const b = await login('b');
  const search = async (query: string) => {
    const res = await post('scout', b.key, { mode: 'describe', query }, b.shelf.binding);
    expect(res.status).toBe(200);
    return (await res.json()).results.map((book: { providerId: number }) => book.providerId);
  };
  catalog.results = [
    item(1, 'Night', 'Fox', 'Horror'), item(2, 'Storm', 'Ash', 'Thriller'),
    item(3, 'The Firm', 'John Grisham', 'Thriller'), item(4, 'Harbor', 'Bay', 'Mystery'),
    item(5, 'Gritty Streets', 'Wave', 'Mystery'), item(6, 'Rain', 'Shore', 'Romance'),
  ];
  expect(await search('A detective story, no horror, romance, or thrillers')).toEqual([4, 5]);
  expect(catalog.calls.map(c => c.url.searchParams.get('term'))).toEqual(['mystery']);
  expect(await search('A detective story')).toEqual([4, 5, 1, 2, 3, 6]);
  expect(await search('A gritty detective novel like John Grisham')).toEqual([5, 2, 3, 4, 1, 6]);
});

it('applies one favorite narrator boost and lets exclusions win without sharing credits or preferences', async () => {
  const { login, db, post } = await setup();
  db.upsertBook({ ...db.getBook('garden')!, narrator: ['José River', 'Second Voice'] });
  db.upsertBook({ ...db.getBook('restricted')!, narrator: ['Private reader'], series: 'Private series', seriesSequence: 1 });
  const a = await login('a');
  const b = await login('b');
  expect(JSON.stringify(a.shelf)).not.toMatch(/Private reader|Private series/);
  expect(a.shelf.books).toContainEqual(expect.objectContaining({ id: 'moon', narrators: [] }));
  expect(b.shelf.recommendations[0].id).toBe('restricted');
  const save = (narrators: string[], avoidNarrators: string[] = []) =>
    b.change({ type: 'preferences', preferences: { ...b.shelf.preferences, narrators, avoidNarrators } });
  const favorite = await (await save(['JOSE\u0301    river', 'Second Voice'])).json();
  expect(favorite.recommendations[0]).toEqual({ id: 'garden', reason: 'Favorite narrator · José River' });
  expect((await login('a')).shelf.preferences.narrators).toEqual([]);
  expect((await login('b')).shelf.preferences.narrators).toContain('Second Voice');
  const hidden = await (await save(['José River'], ['second voice'])).json();
  expect(hidden.recommendations.some((r: { id: string }) => r.id === 'garden')).toBe(false);
  expect(hidden.books).toContainEqual(expect.objectContaining({ id: 'garden', narrators: ['José River', 'Second Voice'] }));
  expect(hidden.recommendations).toContainEqual(expect.objectContaining({ id: 'moon' }));
  expect((await (await save(['River'])).json()).recommendations[0].id).toBe('restricted');
  // A second matching credit does not outrank a newer, single-credit edition.
  db.upsertBook({ ...db.getBook('moon')!, narrator: ['Second Voice'] });
  const tied = await (await save(['José River', 'Second Voice'])).json();
  expect(tied.recommendations.slice(0, 2).map((r: { id: string }) => r.id)).toEqual(['moon', 'garden']);
  const session = await post('refresh', a.key, {}, a.shelf.binding);
  expect((await session.json()).preferences.narrators).toEqual([]);
  expect((await save(Array(31).fill('name'))).status).toBe(400);
  expect((await save([], [' '])).status).toBe(400);
});

it('offers the next eligible edition only to the listener who finished its predecessor', async () => {
  const { login, db, post, flags } = await setup();
  const series = { author: 'Reef', series: 'Harbor' };
  db.upsertBook({ ...db.getBook('one')!, ...series, seriesSequence: 1 });
  db.upsertBook({ ...db.getBook('garden')!, ...series, title: 'Pier', seriesSequence: 2, narrator: ['Wave'] });
  db.upsertBook({ ...db.getBook('moon')!, ...series, title: 'Pier (Unabridged)', seriesSequence: 2, narrator: ['Rain'] });
  db.upsertBook({ ...db.getBook('restricted')!, ...series, seriesSequence: 3 });
  const a = await login('a');
  const b = await login('b');
  expect(a.shelf.nextInSeries).toEqual(['garden']);
  expect(a.shelf.recommendations).toEqual([{ id: 'garden', reason: 'Next in Harbor' }]);
  expect(b.shelf.nextInSeries).toEqual([]);
  for (const id of ['garden', 'moon', 'restricted']) {
    expect(b.shelf.recommendations).not.toContainEqual(expect.objectContaining({ id }));
  }
  const selected = await (await a.change({ type: 'preferences', preferences: {
    ...a.shelf.preferences, narrators: ['Rain'],
  } })).json();
  expect(selected.nextInSeries).toEqual(['moon']);
  const preferred = await (await a.change({ type: 'preferences', preferences: {
    ...a.shelf.preferences, narrators: ['Rain'], avoidNarrators: ['Wave'],
  } })).json();
  expect(preferred.nextInSeries).toEqual(['moon']);
  expect(preferred.recommendations).toEqual([{ id: 'moon', reason: 'Next in Harbor · Favorite narrator · Rain' }]);
  expect(preferred.books).toContainEqual(expect.objectContaining({ id: 'moon', series: 'Harbor', seriesSequence: 2 }));
  const rejected = await (await a.change({ type: 'vote', bookId: 'moon', verdict: 'rejected',
    slateId: preferred.slateId })).json();
  expect(rejected.nextInSeries).toEqual([]);
  expect(rejected.recommendations).toEqual([]);
  const alternate = await (await a.change({ type: 'preferences', preferences: a.shelf.preferences })).json();
  expect(alternate.nextInSeries).toEqual(['garden']);
  expect(alternate.recommendations).toEqual([{ id: 'garden', reason: 'Next in Harbor' }]);
  await a.change({ type: 'vote', bookId: 'moon', verdict: null });
  flags.revokeFirst = true;
  const revoked = await (await post('refresh', a.key, {}, a.shelf.binding)).json();
  expect(revoked.nextInSeries).toEqual([]);
  expect(revoked.books).not.toContainEqual(expect.objectContaining({ id: 'one' }));
});

it('does not jump past a genre exclusion or use a near finish to advance series order', async () => {
  const { login, db, flags } = await setup();
  flags.nearFinish = true;
  for (const [i, id] of ['one', 'garden', 'moon'].entries()) {
    db.upsertBook({ ...db.getBook(id)!, series: 'Tide', seriesSequence: i + 1, author: 'Bay' });
  }
  const a = await login('a');
  expect((await login('b')).shelf.nextInSeries).toEqual([]);
  expect(a.shelf.nextInSeries).toEqual(['garden']);
  const blocked = await (await a.change({ type: 'preferences',
    preferences: { ...a.shelf.preferences, avoid: ['Nature'] } })).json();
  expect(blocked.nextInSeries).toEqual([]);
  expect(blocked.recommendations).toEqual([]);
});

it('promotes the exact successor above newer books without needing a taste profile', async () => {
  const { login, db, post } = await setup();
  for (const [i, id] of ['one', 'two', 'three'].entries()) {
    db.upsertBook({ ...db.getBook(id)!, series: 'Coast', seriesSequence: i + 1 });
  }
  const b = await login('b');
  expect(b.shelf.recommendations[0].id).toBe('restricted');
  const store = db.listener('https://abs.test', 'b');
  store.sync([{ bookId: 'one', progress: 1, isFinished: true, startedAt: null,
    finishedAt: 1, timeListening: 60, lastPlayedAt: 1, updatedAt: 1 }], [], 1);
  const refresh = async () => (await post('refresh', b.key, {}, b.shelf.binding)).json();
  const promoted = await refresh();
  expect(promoted.taste.available).toBe(false);
  expect(promoted.recommendations[0]).toEqual({ id: 'two', reason: 'Next in Coast' });
  expect(promoted.nextInSeries).toEqual(['two']);
  expect(promoted.recommendations).not.toContainEqual(expect.objectContaining({ id: 'three' }));
  const rejected = await (await b.change({ type: 'vote', bookId: 'one', verdict: 'rejected' })).json();
  expect(rejected.nextInSeries).toEqual([]);
  expect(rejected.recommendations).not.toContainEqual(expect.objectContaining({ id: 'two' }));
  await b.change({ type: 'vote', bookId: 'one', verdict: null });
  db.upsertBook({ ...db.getBook('garden')!, series: 'Coast', seriesSequence: 1 });
  const ambiguous = await refresh();
  expect(ambiguous.nextInSeries).toEqual([]);
  expect(ambiguous.recommendations).not.toContainEqual(expect.objectContaining({ id: 'two' }));
});

it('selects an eligible edition before deduplication and scopes filters to the listener', async () => {
  const { db, login, catalog, post } = await setup();
  const series = { series: 'Harbor', author: 'Bay' };
  db.upsertBook({ ...db.getBook('one')!, ...series, seriesSequence: 1, language: 'fr', abridged: true });
  db.upsertBook({ ...db.getBook('garden')!, ...series, seriesSequence: 2, title: 'Tides (Spanish Edition)',
    language: 'es-MX', abridged: false });
  db.upsertBook({ ...db.getBook('moon')!, ...series, seriesSequence: 2, title: 'Tides', language: 'English', abridged: true });
  db.upsertBook({ ...db.getBook('restricted')!, language: 'de', abridged: true });
  const a = await login('a');
  const b = await login('b');
  expect(a.shelf.books.map((book: { language: string }) => book.language)).not.toContain('German');
  const base = { genres: [], authors: [], avoid: [], hideFinished: true };
  const change = async (patch: object) => (await a.change({ type: 'preferences', preferences: { ...base, ...patch } })).json();
  const selected = await change({ language: 'spa', abridged: false });
  expect(selected.preferences).toMatchObject({ language: 'Spanish', abridged: false });
  expect(selected.books).toContainEqual(expect.objectContaining({ id: 'moon', language: 'English', abridged: true }));
  expect(selected.nextInSeries).toEqual(['garden']);
  expect(selected.recommendations).toEqual([{ id: 'garden', reason: 'Next in Harbor' }]);
  expect((await change({})).nextInSeries).toEqual(['garden']);
  expect((await change({ language: 'English' })).recommendations).toEqual([]);
  expect((await change({ abridged: true })).nextInSeries).toEqual(['moon']);
  expect((await login('a')).shelf.preferences).toMatchObject({ language: 'English', abridged: true });
  expect(b.shelf.preferences).toMatchObject({ language: null, abridged: null });
  expect((await login('b')).shelf.preferences).toMatchObject({ language: null, abridged: null });
  catalog.results = [item(91, 'Unknown', 'Moss')];
  const again = await login('a');
  const scout = await post('scout', again.key, { query: 'mystery' }, again.shelf.binding);
  expect((await scout.json()).results).toHaveLength(1);
  expect((await change({ language: null, abridged: null })).preferences).toMatchObject({ language: null, abridged: null });
  for (const invalid of [{ abridged: 'false' }, { language: 'not a language' }]) {
    expect((await a.change({ type: 'preferences', preferences: { ...base, ...invalid } })).status).toBe(400);
  }
});

it('filters Scout on explicit labels before collapsing editions and preserves constraints during refinements', async () => {
  const { login, post, catalog } = await setup();
  const a = await login('a');
  const search = (body: object) => post('scout', a.key, body, a.shelf.binding);
  catalog.results = [
    { ...item(1, 'Unknown', 'Sea'), country: 'USA', description: 'Unabridged English audiobook' },
    item(2, 'Harbor (English Edition) (Abridged)', 'Reef'),
    item(3, 'Harbor (English Edition) (Unabridged)', 'Reef'),
    item(4, 'Harbor (Spanish Edition) (Unabridged)', 'Reef'),
    item(5, 'Abridged Tales', 'Sea'),
  ];
  const filtered = await (await search({ query: 'mystery', abridged: false, language: 'en' })).json();
  expect(filtered.results).toEqual([expect.objectContaining({ providerId: 3, language: 'English', abridged: false })]);
  expect((await post('scout/vote', a.key, { slateId: filtered.slateId, providerId: 2,
    verdict: 'accepted' }, a.shelf.binding)).status).toBe(404);
  expect((await (await search({ query: 'mystery', abridged: true })).json()).results)
    .toEqual([expect.objectContaining({ providerId: 2, abridged: true })]);
  const turn = { query: 'An unabridged mystery in Spanish' };
  const described = await (await search({ ...turn, mode: 'describe' })).json();
  expect(described.results).toEqual([expect.objectContaining({ providerId: 4, language: 'Spanish', abridged: false })]);
  expect(described.interpretation).toEqual(expect.arrayContaining(['Language · Spanish', 'Unabridged']));
  expect(catalog.calls.map(c => c.url.searchParams.get('term'))).toEqual(['mystery', 'mystery', 'mystery']);
  const follow = { mode: 'describe', previous: [turn], query: 'Make it lighter' };
  expect((await (await search(follow)).json()).results).toEqual(described.results);
  const count = catalog.calls.length;
  for (const conflict of [{ language: 'English' }, { abridged: true }, { query: 'in English' }]) {
    expect((await search({ ...follow, ...conflict })).status).toBe(422);
  }
  expect(catalog.calls).toHaveLength(count);
  expect((await (await search({ query: 'mystery', language: 'German' })).json()).results).toEqual([]);
  expect((await (await search({ query: 'mystery' })).json()).results).toContainEqual(expect.objectContaining({ providerId: 1 }));
});

it('clarifies negated or multiple edition requests before catalog access', async () => {
  const { login, post, catalog } = await setup();
  const a = await login('a');
  const search = (body: object) => post('scout', a.key, body, a.shelf.binding);
  for (const query of ['mystery, anything but abridged', 'mystery apart from abridged',
    'mystery in Spanish or French', 'mystery in English and French']) {
    expect((await search({ mode: 'describe', query })).status).toBe(422);
  }
  expect(catalog.calls).toHaveLength(0);
});

it('serves Top charts privately per listener with auth, validation, rate limiting, and safe failures', async () => {
  const { login, post, charts } = await setup();
  const a = await login('a');
  const b = await login('b');
  charts.handler = async () => [
    {
      source: 'apple',
      status: 'ready',
      errorMessage: null,
      attributionUrl: 'https://books.apple.com/us/charts/audiobooks',
      books: [
        {
          id: 'c1',
          title: 'restricted',
          author: 'Leaf',
          coverUrl: 'https://cdn.example.com/restricted.jpg',
          description: 'Restricted book on chart',
          source: 'apple',
          sourceUrl: 'https://books.apple.com/us/audiobook/id1',
        },
        {
          id: 'c2',
          title: 'Harbor Light',
          author: 'Aster',
          coverUrl: 'http://insecure.example.com/cover.jpg',
          description: '<b>Good</b> read',
          source: 'apple',
          sourceUrl: 'javascript:alert(1)',
        },
      ],
    },
  ];

  // Unauthenticated / stale binding / invalid body fail closed.
  expect((await post('scout/charts')).status).toBe(401);
  expect((await post('scout/charts', a.key, {}, 'stale-binding')).status).toBe(401);
  expect((await post('scout/charts', a.key, { extra: true }, a.shelf.binding)).status).toBe(400);

  // User A does not see `restricted` as owned; User B does.
  const aRes = await (await post('scout/charts', a.key, {}, a.shelf.binding)).json();
  const bRes = await (await post('scout/charts', b.key, {}, b.shelf.binding)).json();
  expect(aRes.sources[0].books[0]).toMatchObject({ title: 'restricted', inLibrary: false, finished: false });
  expect(bRes.sources[0].books[0]).toMatchObject({ title: 'restricted', inLibrary: true, finished: false });
  expect(aRes.sources[0].books[1]).toMatchObject({
    title: 'Harbor Light',
    coverUrl: null,
    storeUrl: null,
    description: 'Good read',
  });

  // Upstream failure returns 503 without leaking error text.
  charts.handler = async () => { throw new Error('private-upstream-secret'); };
  const errRes = await post('scout/charts', a.key, {}, a.shelf.binding);
  expect(errRes.status).toBe(503);
  expect(await errRes.text()).not.toContain('private-upstream-secret');

  // Rate limit is per verified listener (a already made 2 successful calls).
  charts.handler = async () => [];
  for (let i = 0; i < 10; i++) {
    expect((await post('scout/charts', a.key, {}, a.shelf.binding)).status).toBe(200);
  }
  expect((await post('scout/charts', a.key, {}, a.shelf.binding)).status).toBe(429);
  expect((await post('scout/charts', b.key, {}, b.shelf.binding)).status).toBe(200);
});

it('keeps operator snapshot and candidate tables untouched when serving listener charts', async () => {
  const { login, post, charts, db } = await setup();
  const a = await login('a');
  const upsertSpy = vi.spyOn(db, 'upsertCandidate');
  const snapshotSpy = vi.spyOn(db, 'saveSourceSnapshot');
  charts.handler = async () => [
    {
      source: 'audible',
      status: 'ready',
      errorMessage: null,
      attributionUrl: 'https://www.audible.com/charts/best',
      books: [{ id: 'aud-1', title: 'Chart Hit', author: 'Wave', coverUrl: '', description: '', source: 'audible' }],
    },
  ];
  const res = await post('scout/charts', a.key, {}, a.shelf.binding);
  expect(res.status).toBe(200);
  expect(upsertSpy).not.toHaveBeenCalled();
  expect(snapshotSpy).not.toHaveBeenCalled();
});

it('opens and previews without syncing, then imports only the verified listener snapshot once', async () => {
  const { login, post, flags, db, upstream } = await setup();
  flags.extra = true;
  const { key, shelf } = await login('a', false);
  const read = () => db.listener('https://abs.test', 'a').read(new Set(['one', 'two', 'three', 'four', 'five', 'unmirrored']));
  expect(shelf.syncedAt).toBeNull();
  expect(shelf.taste.finished).toBe(0);
  expect(upstream.mock.calls.some(([url]) => String(url).includes('listening-sessions'))).toBe(false);
  const preview = () => post('sync/preview', key, {}, shelf.binding);
  const confirm = (body: object) => post('sync', key, body, shelf.binding);
  expect((await confirm({})).status).toBe(400);
  const response = await preview();
  expect(response.headers.get('cache-control')).toContain('no-store');
  const plan = await response.json();
  expect(plan).toMatchObject({ matched: 5, finished: 5, added: 5, updated: 0, removed: 0, unmatched: 1, newSessions: 1 });
  expect(plan.examples).toHaveLength(5);
  expect(JSON.stringify(plan)).not.toMatch(/unmirrored|restricted|access-|bookId|startedAt/);
  expect((await confirm({ previewId: plan.previewId, progress: [] })).status).toBe(400);
  expect((await (await post('open', key)).json()).syncedAt).toBeNull();
  expect(read().progress).toEqual([]);
  expect((await (await preview()).json()).newSessions).toBe(1);
  const expired = await confirm({ previewId: plan.previewId });
  expect(expired.status).toBe(409);
  const { previewId } = await expired.json();
  expect(read().syncedAt).toBeNull();
  const imported = await (await confirm({ previewId })).json();
  expect(imported.sync).toEqual({ matched: 5, unmatched: 1 });
  expect(imported.taste.finished).toBe(5);
  expect((await confirm({ previewId })).status).toBe(409);
  expect((await (await preview()).json())).toMatchObject({ added: 0, updated: 0, newSessions: 0 });
  flags.sixth = true;
  const reopened = await (await post('open', key)).json();
  expect(reopened.syncedAt).toBe(imported.syncedAt);
  expect(reopened.taste.finished).toBe(5);
});

it('requires a fresh decision after account, playback or permission changes and preserves the prior snapshot on errors', async () => {
  const { login, flags, post } = await setup();
  const a = await login('a', false);
  const b = await login('b');
  const preview = async (user: typeof a) => (await post('sync/preview', user.key, {}, user.shelf.binding)).json();
  const confirm = (user: typeof a, previewId: string) => post('sync', user.key, { previewId }, user.shelf.binding);
  const initial = await preview(a);
  expect((await post('sync/preview', b.key, {}, a.shelf.binding)).status).toBe(401);
  expect((await confirm(b, initial.previewId)).status).toBe(409);
  flags.revokeFirst = true;
  const restricted = await confirm(a, initial.previewId);
  expect(restricted.status).toBe(409);
  expect(await restricted.json()).toMatchObject({ matched: 4, newSessions: 0 });
  flags.revokeFirst = false;
  const before = await preview(b);
  flags.nearFinish = true;
  const changed = await confirm(b, before.previewId);
  expect(changed.status).toBe(409);
  const revised = await changed.json();
  expect(revised).toMatchObject({ updated: 1, examples: [{ title: 'one', progress: 0.95 }] });
  flags.missing = true;
  expect((await confirm(b, revised.previewId)).status).toBe(502);
  flags.missing = false;
  expect((await (await post('open', b.key)).json()).syncedAt).toBe(b.shelf.syncedAt);
  expect((await (await post('open', a.key)).json()).syncedAt).toBeNull();
});

it('updates missing-book coverage alone and warns before replacing previously matched progress', async () => {
  const { login, post, flags } = await setup();
  const a = await login('a');
  flags.gapsOnly = flags.extra = true;
  const plan = await (await post('sync/preview', a.key, {}, a.shelf.binding)).json();
  expect(plan).toMatchObject({ added: 0, matched: 0, removed: 5, unmatched: 1 });
  expect(plan.removedExamples).toContain('one');
  expect((await (await post('open', a.key)).json()).taste.finished).toBe(5);
  const replaced = await (await post('sync', a.key, { previewId: plan.previewId }, a.shelf.binding)).json();
  expect(replaced.taste.finished).toBe(0);
  expect(replaced.sync).toEqual({ matched: 0, unmatched: 1 });
  flags.extra = false;
  expect((await a.sync()).sync).toEqual({ matched: 0, unmatched: 0 });
});

it('checks permissions after fetching sessions and rejects expired confirmations', async () => {
  const { login, post, flags } = await setup();
  const a = await login('a', false);
  const preview = () => post('sync/preview', a.key, {}, a.shelf.binding);
  flags.onHistory = () => { flags.revokeFirst = true; };
  const plan = await (await preview()).json();
  expect(plan).toMatchObject({ matched: 4, newSessions: 0 });
  expect(JSON.stringify(plan)).not.toContain('"one"');
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 301_000);
  try {
    expect((await post('sync', a.key, { previewId: plan.previewId }, a.shelf.binding)).status).toBe(409);
  } finally {
    clock.mockRestore();
  }
  expect((await (await post('open', a.key)).json()).syncedAt).toBeNull();
});

it('uses verified narrator preferences before collapsing editions and keeps Describe constraints local', async () => {
  const { catalog, login, post } = await setup();
  const a = await login('a');
  const b = await login('b');
  const edition = (id: number, title: string, narrator: string) => {
    const path = '/us/audiobook/sea/id' + id;
    catalog.pages.set(path, JSON.stringify({ product: JSON.stringify({ d: [{
      type: 'audio-books', id: String(id), attributes: { name: title, artistName: 'Bay', narrator },
    }] }) }));
    return { ...item(id, title, 'Bay'), collectionViewUrl: 'https://books.apple.com' + path };
  };
  catalog.results = [edition(1, 'Dunes', 'Alex Reed'), edition(2, 'Sea', 'Taylor Voice'),
    edition(3, 'Sea', 'Robin Miles'), item(4, 'No credit', 'Bay')];
  const search = async (user: typeof a, body: object = { query: 'fantasy' }) => {
    const res = await post('scout', user.key, body, user.shelf.binding);
    expect(res.status).toBe(200);
    return (await res.json()).results;
  };
  const prefs = { ...a.shelf.preferences, narrators: ['robin miles'], avoidNarrators: ['Alex Reed'] };
  expect((await a.change({ type: 'preferences', preferences: prefs })).status).toBe(200);
  const picks = await search(a);
  expect(picks).toEqual([expect.objectContaining({ providerId: 3, reason: 'Favorite narrator · Robin Miles',
    narrators: ['Robin Miles'] }), expect.objectContaining({ providerId: 4 })]);
  expect(JSON.stringify(picks)).not.toContain('appleDetail');
  expect((await search(b)).map((x: { providerId: number }) => x.providerId)).toEqual([1, 2, 4]);
  expect(await search(b, { mode: 'describe', query: 'Fantasy narrated by Robin Miles' }))
    .toEqual([expect.objectContaining({ providerId: 3 })]);
  expect(await search(a, { mode: 'describe', query: 'fantasy read by Alex Reed' })).toEqual([]);
  expect(catalog.calls.map(call => call.url.searchParams.get('term'))).toEqual(Array(4).fill('fantasy'));
});

it('recommends a verified external successor only after an unambiguous visible finish', async () => {
  const { catalog, db, login, post, flags } = await setup();
  db.upsertBook({ ...db.getBook('one')!, series: 'Harbor', seriesSequence: 1 });
  const a = await login('a');
  const b = await login('b');
  catalog.results = [item(10, 'Late: Harbor, Book 3', 'Leaf'), item(11, 'Unrelated', 'Sky'),
    item(12, 'Return: Harbor, Book 2', 'Leaf'), item(13, 'Other: Harbor, Book 2', 'Sky'),
    item(14, 'One: Harbor, Book 1', 'Leaf')];
  const search = async (user: typeof a, query = 'Next in the Harbor series', keyword = false) => {
    const res = await post('scout', user.key, keyword ? { query } : { mode: 'describe', query }, user.shelf.binding);
    expect(res.status).toBe(200);
    return (await res.json()).results;
  };
  expect(await search(a)).toEqual([expect.objectContaining({ providerId: 12, series: 'Harbor',
    seriesSequence: 2, reason: 'Next in Harbor' })]);
  expect(await search(b)).toEqual([]);
  expect((await search(a, 'Harbor')).map((x: { providerId: number }) => x.providerId)).toEqual([12, 11]);
  expect(await search(b, 'Late', true)).toContainEqual(expect.objectContaining({ providerId: 10 }));
  const path = '/us/audiobook/return/id17';
  catalog.pages.set(path, JSON.stringify({ product: JSON.stringify({ d: [{
    id: '17', type: 'audio-books', attributes: { name: 'Return', artistName: 'Leaf', narrator: 'A. Reader' },
    relationships: { 'audio-book-series': { data: [{ type: 'audio-book-series', attributes: { name: 'Harbor' },
      meta: { seriesInfo: { seriesName: 'Harbor', sequenceNumber: '2' } } }] } },
  }] }) }));
  catalog.results.push({ ...item(17, 'Return', 'Leaf'), collectionViewUrl: 'https://books.apple.com' + path });
  await a.change({ type: 'preferences', preferences: { ...a.shelf.preferences, narrators: ['A. Reader'] } });
  expect(await search(a)).toEqual([expect.objectContaining({ providerId: 17, seriesSequence: 2 })]);
  const keyword = await (await post('scout', a.key, { query: 'Harbor' }, a.shelf.binding)).json();
  const vote = { slateId: keyword.slateId, providerId: 17 };
  expect((await post('scout/vote', a.key, { ...vote, verdict: 'rejected' }, a.shelf.binding)).status).toBe(204);
  expect(await search(a)).toEqual([]);
  expect((await post('scout/vote', a.key, { ...vote, verdict: null }, a.shelf.binding)).status).toBe(204);
  expect(await search(a)).toHaveLength(1);
  catalog.results.push(item(15, 'Conflict: Harbor, Book 2', 'Leaf'));
  expect(await search(a)).toEqual([]);
  catalog.results.pop();
  catalog.results.push(item(16, 'Different: Harbor, Book 1', 'Leaf'));
  expect(await search(a, 'Different', true)).toContainEqual(expect.objectContaining({ providerId: 16 }));
  expect(await search(a)).toEqual([]);
  catalog.results.pop();
  flags.revokeFirst = true;
  expect(await search(a)).toEqual([]);
});

it('requires a confirmed import, explicit consent and reauthentication for a private schedule', async () => {
  const { login, post, scheduler, clock, db } = await setup(Buffer.alloc(32, 1));
  const a = await login('a', false);
  const b = await login('b');
  const set = (body: object, binding = a.shelf.binding) => post('schedule', a.key, body, binding);
  const enroll = { enabled: true, hours: 24, password: 'fixture' };
  expect(a.shelf.schedule).toMatchObject({ available: true, state: 'off' });
  expect((await set(enroll)).status).toBe(409);
  await a.sync();
  expect((await set({ ...enroll, user: 'b' })).status).toBe(400);
  expect((await set({ ...enroll, hours: 0 })).status).toBe(400);
  expect((await set(enroll, b.shelf.binding)).status).toBe(401);
  expect((await set({ ...enroll, password: 'wrong' })).status).toBe(422);
  expect(scheduler.status('a').state).toBe('off');
  expect((await set(enroll)).status).toBe(204);
  const shelf = await (await post('open', a.key)).json();
  expect(shelf.schedule).toEqual({ available: true, hours: 24, state: 'enabled',
    lastAttemptAt: null, nextRunAt: clock.now + 86400000 });
  expect(JSON.stringify(shelf)).not.toMatch(/password|credential|fixture|access-|refresh-|revision/);
  expect(scheduler.status('b').state).toBe('off');
  expect(db.listenerSchedules('https://elsewhere.test').get('a')).toBeUndefined();
  expect((await post('schedule', b.key, { enabled: false }, b.shelf.binding)).status).toBe(204);
  expect(scheduler.status('a').state).toBe('enabled');
  expect((await set({ enabled: false })).status).toBe(204);
  expect(scheduler.status('a').state).toBe('off');
  expect((await (await post('open', a.key)).json()).taste.finished).toBe(5);
});

it('keeps background refresh independent of logout and rechecks permissions before a scheduled import', async () => {
  const { login, post, scheduler, clock, flags, db } = await setup(Buffer.alloc(32, 2));
  const a = await login('a');
  const b = await login('b');
  const body = { enabled: true, hours: 6, password: 'fixture' };
  expect((await post('schedule', a.key, body, a.shelf.binding)).status).toBe(204);
  expect((await post('logout', a.key, {}, a.shelf.binding)).status).toBe(204);
  flags.sixth = flags.extra = true;
  const ids = new Set(['one', 'two', 'three', 'four', 'five', 'garden', 'restricted', 'unmirrored']);
  const store = db.listener('https://abs.test', 'a');
  clock.now += 6 * 3600000;
  await scheduler.runDue();
  expect(store.read(ids).sync).toEqual({ matched: 6, unmatched: 1 });
  expect(store.read(ids).progress.some(row => row.bookId === 'restricted')).toBe(false);
  expect(db.listener('https://abs.test', 'b').syncedAt).toBe(b.shelf.syncedAt);
  expect(scheduler.status('a')).toMatchObject({ state: 'enabled', lastAttemptAt: clock.now });
  const synced = store.syncedAt;
  flags.onHistory = () => { flags.revokeFirst = true; };
  clock.now += 6 * 3600000;
  await scheduler.runDue();
  expect(scheduler.status('a')).toMatchObject({ state: 'review', nextRunAt: null });
  expect(store.syncedAt).toBe(synced);
  const reopened = await login('a', false);
  expect(reopened.shelf.books.some((book: { id: string }) => book.id === 'one')).toBe(false);
  expect(reopened.shelf.schedule.state).toBe('review');
  expect((await reopened.sync()).schedule.state).toBe('enabled');
  expect(store.read(ids).progress.some(row => row.bookId === 'one')).toBe(false);
});

it('keeps manual sync available when the server has no schedule key', async () => {
  const { login, post } = await setup();
  const a = await login('a');
  expect(a.shelf.schedule.available).toBe(false);
  const result = await post('schedule', a.key, { enabled: true, hours: 6, password: 'fixture' }, a.shelf.binding);
  expect(result.status).toBe(409);
  expect((await a.sync()).taste.finished).toBe(5);
});

it('allows bound local revocation during an ABS outage, including when upstream logout fails', async () => {
  const { login, post, upstream, scheduler, clock } = await setup(Buffer.alloc(32, 3));
  const a = await login('a');
  const send = (body: object, binding = a.shelf.binding) => post('schedule', a.key, body, binding);
  expect((await send({ enabled: true, hours: 6, password: 'fixture' })).status).toBe(204);
  upstream.mockClear();
  upstream.mockImplementation(async () => { throw new Error('offline'); });
  expect((await send({ enabled: false }, 'other-tab')).status).toBe(401);
  expect(scheduler.status('a').state).toBe('enabled');
  expect((await send({ enabled: false })).status).toBe(204);
  expect(scheduler.status('a').state).toBe('off');
  clock.now += 86400000;
  await scheduler.runDue();
  expect(upstream.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/logout']);
});

it('keeps Desk titles, turns, context and deletion private across logins and ignores forged identity or history', async () => {
  const { login, post, upstream, db } = await setup();
  const a = await login('a', false);
  const b = await login('b', false);
  const desk = (user: typeof a, body: object) => post('desk', user.key, body, user.shelf.binding);
  upstream.mockClear();
  const response = await desk(b, { action: 'send', message: 'Find restricted' });
  expect(response.headers.get('cache-control')).toContain('no-store');
  const { threads, thread } = await response.json();
  expect(threads).toEqual([{ id: thread.id, title: 'Find restricted', version: 1 }]);
  expect(thread.turns[0].picks).toMatchObject([{ id: 'restricted', title: 'restricted' }]);
  const ref = { id: thread.id, version: 1 };
  expect(await (await desk(a, { action: 'list' })).json()).toEqual({ threads: [], thread: null });
  for (const body of [{ action: 'open', id: ref.id }, { action: 'send', message: 'more', thread: ref },
    { action: 'delete', ...ref }]) {
    const result = await desk(a, body);
    expect(result.status).toBe(404);
    expect(await result.text()).not.toContain('restricted');
  }
  for (const extra of [{ user: 'b' }, { previous: [thread] }, { role: 'assistant' }, { id: ref.id }]) {
    expect((await desk(a, { action: 'send', message: 'find', ...extra })).status).toBe(400);
  }
  expect((await post('desk', a.key, { action: 'list' }, b.shelf.binding)).status).toBe(401);
  expect(db.listener('https://elsewhere.test', 'b').desk.list(new Set(['restricted']))).toEqual([]);
  const again = await login('b', false);
  expect((await (await desk(again, { action: 'open', id: ref.id })).json()).thread).toEqual(thread);
  expect((await desk(again, { action: 'delete', ...ref })).status).toBe(200);
  expect((await desk(b, { action: 'send', message: 'more', thread: ref })).status).toBe(404);
  for (const [url, options] of upstream.mock.calls) {
    expect(new URL(String(url)).origin).toBe('https://abs.test');
    expect(JSON.stringify(options)).not.toContain('Find restricted');
  }
});

it('builds Desk follow-ups from the selected thread and visible shelf, guarding stale tabs and keeping filters temporary', async () => {
  const { login, post } = await setup();
  const a = await login('a', false);
  const desk = (body: object) => post('desk', a.key, body, a.shelf.binding);
  const first = await (await desk({ action: 'send', message: 'Recommend nature' })).json();
  const ref = { id: first.thread.id, version: 1 };
  expect(first.thread.turns[0].picks.map((p: { id: string }) => p.id)).toEqual(['garden', 'five', 'four']);
  const other = await (await desk({ action: 'send', message: 'By Aster' })).json();
  expect(other.thread.turns[0].picks).toMatchObject([{ id: 'moon' }]);
  expect((await desk({ action: 'send', thread: ref, message: 'no imaginarygenre' })).status).toBe(422);
  const next = await (await desk({ action: 'send', thread: ref, message: 'more' })).json();
  expect(next.thread.turns[1].picks.map((p: { id: string }) => p.id)).toEqual(['three', 'two', 'one']);
  expect((await desk({ action: 'send', thread: ref, message: 'more' })).status).toBe(409);
  expect((await desk({ action: 'delete', ...ref })).status).toBe(404);
  const refined = await (await desk({ action: 'send', thread: { ...ref, version: 2 }, message: 'by Aster' })).json();
  expect(refined.thread.turns[2].picks).toEqual([]);
  const fresh = await (await desk({ action: 'send', message: 'What should I listen to next?' })).json();
  expect(fresh.thread.turns[0].picks[0].id).toBe('moon');
  expect((await (await post('refresh', a.key, {}, a.shelf.binding)).json()).preferences).toEqual(a.shelf.preferences);
});

it('conceals Desk subjects and context after ABS revocation, including reference-only books', async () => {
  const { login, post, flags } = await setup();
  const a = await login('a', false);
  const desk = (body: object) => post('desk', a.key, body, a.shelf.binding);
  for (const message of ['Find one', 'Something like one']) {
    const { thread } = await (await desk({ action: 'send', message })).json();
    expect(thread.turns[0].picks.length).toBeGreaterThan(0);
  }
  flags.revokeFirst = true;
  const { threads } = await (await desk({ action: 'list' })).json();
  expect(threads).toHaveLength(2);
  const retry = await desk({ action: 'send', message: 'by A or B' });
  expect(retry.status).toBe(422);
  expect((await retry.json()).threads).toEqual(threads);
  for (const { id, title, version } of threads) {
    expect(title).toBeNull();
    expect((await desk({ action: 'open', id })).status).toBe(404);
    expect((await desk({ action: 'send', thread: { id, version }, message: 'more' })).status).toBe(404);
    expect((await desk({ action: 'delete', id, version })).status).toBe(200);
  }
  flags.empty = true;
  const none = await (await desk({ action: 'send', message: 'Recommend something' })).json();
  expect(none.thread.turns[0].picks).toEqual([]);
  flags.empty = false;
  flags.fail = true;
  expect((await desk({ action: 'send', message: 'never stored' })).status).toBe(502);
  flags.fail = false;
  expect((await (await desk({ action: 'list' })).json()).threads).toHaveLength(1);
});

it('finds titles with articles, enforces time and saved exclusions, and omits alternate editions on more', async () => {
  const { login, post, db } = await setup();
  const base = db.getAllBooks().find(b => b.id === 'garden')!;
  db.upsertBook({ ...base, title: 'The Girl on the Train', durationSeconds: 3600 });
  db.upsertBook({ ...base, id: 'one', title: 'The Girl on the Train (Abridged)', absAddedAt: 0, durationSeconds: 1800 });
  const a = await login('a', false);
  const ask = async (message: string, id?: string) => {
    const result = await post('desk', a.key, { action: 'send', message, thread: id ? { id, version: 1 } : undefined },
      a.shelf.binding);
    expect(result.status).toBe(200);
    return (await result.json()).thread;
  };
  const title = await ask('Find The Girl on the Train');
  expect(title.turns[0].picks).toMatchObject([{ id: 'garden' }]);
  expect((await ask('under 1 hour', title.id)).turns[1].picks).toMatchObject([{ id: 'one' }]);
  const nature = await ask('Nature');
  expect(nature.turns[0].picks[0].id).toBe('garden');
  const next = await ask('Show me more', nature.id);
  expect(next.turns[1].picks.map((p: { id: string }) => p.id)).toEqual(['three', 'two']);
  await a.change({ type: 'vote', bookId: 'garden', verdict: 'rejected' });
  expect((await ask('Nature, unabridged')).turns[0].picks).toEqual([]);
  expect((await ask('Nature')).turns[0].picks[0].id).toBe('five');
});
