import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { CuratorDb } from '../db.js';
import { ListenerOffline, listenerSyncKey } from '../../../../security/listenerOffline.js';
import { ListenerScheduler } from './listenerScheduler.js';

const server = 'https://library.test';
const key = Buffer.alloc(32, 23);
const hour = 3600000;
const dirs: string[] = [];
const databases = new Set<CuratorDb>();
afterEach(() => {
  for (const db of databases) db.close();
  databases.clear();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

function setup(file = ':memory:') {
  let now = 1_000_000;
  let db = new CuratorDb(file);
  databases.add(db);
  db.upsertBook({ id: 'book', title: 'Title', author: 'Author', series: null, seriesSequence: null,
    genres: [], durationSeconds: null, publishedYear: null, description: null, coverPath: null,
    absAddedAt: 1, lastSyncedAt: 1 });
  const store = () => db.listener(server, 'user');
  store().sync([], [], now);
  const flags = { disabled: false, locked: false, root: false, different: false, malformed: false, error: false,
    deny: false, rotateUser: false, slow: async (_signal?: AbortSignal | null) => {}, beforeRotate: async () => {} };
  let rotation = 0;
  const refreshes: string[] = [];
  const revoked: string[] = [];
  const tokens = (id = 'user') => Response.json({ user: { id, accessToken: 'access-secret-' + rotation,
    refreshToken: 'offline-secret-' + rotation } });
  const request = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const route = new URL(String(url)).pathname;
    const headers = new Headers(init?.headers);
    if (route === '/login') return tokens();
    if (route === '/auth/refresh') {
      refreshes.push(headers.get('x-refresh-token')!);
      await flags.beforeRotate();
      if (flags.deny) return new Response(null, { status: 401 });
      rotation++;
      return tokens(flags.rotateUser ? 'other' : 'user');
    }
    if (route === '/logout') {
      revoked.push(headers.get('x-refresh-token')!);
      return Response.json({});
    }
    if (headers.get('authorization') !== 'Bearer access-secret-' + rotation) throw new Error('Wrong access');
    if (route === '/api/me') return Response.json({
      id: flags.different ? 'other' : 'user', type: flags.root ? 'root' : 'user',
      username: 'Test', isActive: !flags.disabled, isLocked: flags.locked,
      mediaProgress: flags.malformed ? undefined : [{ libraryItemId: 'book', progress: 1, isFinished: true }],
    });
    if (route === '/api/me/listening-sessions') {
      await flags.slow(init?.signal);
      if (flags.error) return new Response('private failure', { status: 503 });
      return Response.json({ sessions: [{ id: 'first', libraryItemId: 'book', startedAt: 1 }] });
    }
    if (route === '/api/libraries') return Response.json({ libraries: [{ id: 'lib', name: 'Test', mediaType: 'book' }] });
    if (route === '/api/libraries/lib/items') return Response.json({ page: 0, total: 1, results: [{ id: 'book' }] });
    throw new Error('Unexpected route');
  });
  const create = (secret: Buffer | null = key) => new ListenerScheduler(db, server, secret, request, () => now);
  const scheduler = create();
  return {
    scheduler, request, refreshes, revoked, flags, store, create, advance: (hours = 6) => { now += hours * hour; },
    enable: () => scheduler.enable('user', 'Test', 'fixture-password', 6, () => {}),
    schedule: () => db.listenerSchedules(server).get('user'),
    restart() {
      db.close();
      databases.delete(db);
      db = new CuratorDb(file);
      databases.add(db);
      return create();
    },
  };
}

it('persists only an encrypted grant, survives restart and resumes with rotated tokens', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'listener-sync-'));
  dirs.push(dir);
  const f = setup(path.join(dir, 'test.db'));
  expect(await f.enable()).toBe(true);
  const row = f.schedule()!;
  expect(row.credential!.includes('offline-secret')).toBe(false);
  expect(row.credential!.includes('fixture-password')).toBe(false);
  const scheduler = f.restart();
  await scheduler.runDue();
  expect(f.refreshes).toEqual([]);
  f.advance();
  await scheduler.runDue();
  expect(f.schedule()!.credential).not.toEqual(row.credential);
  expect(f.store().read(new Set(['book'])).progress).toHaveLength(1);
  f.advance();
  await scheduler.runDue();
  expect(f.refreshes).toEqual(['offline-secret-0', 'offline-secret-1']);
  expect(f.request.mock.calls.every(([, init]) => init?.redirect === 'error')).toBe(true);
  expect(JSON.stringify(scheduler.status('user'))).not.toMatch(/secret|credential|password|revision/);
  await scheduler.disable('user');
  expect(f.revoked).toEqual(['offline-secret-2']);
  expect(f.schedule()).toBeUndefined();
});

it.each(['disabled', 'locked', 'root', 'different', 'rotateUser', 'deny'] as const)(
  'stops on %s, forgets access and never retries until reauthorized', async reason => {
    const f = setup();
    await f.enable();
    f.flags[reason] = true;
    f.advance();
    await f.scheduler.runDue();
    expect(f.schedule()).toMatchObject({ state: 'reconnect', credential: null, next_run: null });
    f.advance(500);
    await f.scheduler.runDue();
    expect(f.refreshes).toHaveLength(1);
    expect(f.store().syncedAt).toBe(1_000_000);
  });

it('retries transient outages and incomplete responses with the latest refresh token', async () => {
  const f = setup();
  await f.enable();
  f.advance();
  f.flags.error = true;
  await f.scheduler.runDue();
  expect(f.schedule()?.state).toBe('retry');
  expect(f.store().syncedAt).toBe(1_000_000);
  expect(JSON.stringify(f.scheduler.status('user'))).not.toContain('private failure');
  await f.scheduler.runDue();
  expect(f.refreshes).toHaveLength(1);
  f.advance(1);
  f.flags.error = false;
  f.flags.malformed = true;
  await f.scheduler.runDue();
  expect(f.store().syncedAt).toBe(1_000_000);
  f.advance(1);
  f.flags.malformed = false;
  await f.scheduler.runDue();
  expect(f.refreshes).toEqual(['offline-secret-0', 'offline-secret-1', 'offline-secret-2']);
  expect(f.schedule()?.state).toBe('enabled');
});

it('honors opt-out during token rotation and revokes the late token without restoring the job', async () => {
  const f = setup();
  await f.enable();
  f.advance();
  f.flags.beforeRotate = () => f.scheduler.disable('user');
  await Promise.all([f.scheduler.runDue(), f.scheduler.runDue()]);
  expect(f.refreshes).toHaveLength(1);
  expect(f.revoked).toEqual(['offline-secret-0', 'offline-secret-1']);
  expect(f.store().syncedAt).toBe(1_000_000);
  expect(f.schedule()).toBeUndefined();
});

it('does not overwrite a manual sync or a re-enrollment during an in-flight import', async () => {
  const f = setup();
  await f.enable();
  f.advance();
  f.flags.slow = async () => { f.store().sync([], [], 99_000_000); };
  await f.scheduler.runDue();
  expect(f.store().syncedAt).toBe(99_000_000);
  expect(f.schedule()?.last_attempt).toBeNull();
  f.advance(50);
  f.flags.slow = async () => {
    await f.scheduler.disable('user');
    await f.enable();
  };
  await f.scheduler.runDue();
  expect(f.store().syncedAt).toBe(99_000_000);
  expect(f.schedule()?.state).toBe('enabled');
  expect(f.schedule()?.last_attempt).toBeNull();
});

it('uses a single timer and stops polling when the backend shuts down', async () => {
  vi.useFakeTimers();
  const f = setup();
  await f.enable();
  f.scheduler.start();
  f.scheduler.start();
  f.advance();
  await vi.advanceTimersByTimeAsync(60000);
  expect(f.refreshes).toHaveLength(1);
  await f.scheduler.stop();
  f.advance();
  await vi.advanceTimersByTimeAsync(120000);
  expect(f.refreshes).toHaveLength(1);
});

it('binds grants to server, user and enrollment and fails closed on missing or replaced keys', async () => {
  expect(listenerSyncKey('invalid')).toBeNull();
  expect(listenerSyncKey(key.toString('base64'))).toEqual(key);
  const f = setup();
  await f.enable();
  const { revision, credential } = f.schedule()!;
  const offline = new ListenerOffline(server, key, f.request);
  expect(() => offline.open('other', revision, credential!)).toThrow();
  expect(() => offline.open('user', 'other', credential!)).toThrow();
  expect(() => new ListenerOffline('https://other.test', key, f.request).open('user', revision, credential!)).toThrow();
  f.advance();
  await f.create(null).runDue();
  expect(f.schedule()?.state).toBe('enabled');
  await f.create(Buffer.alloc(32, 44)).runDue();
  expect(f.refreshes).toEqual([]);
  expect(f.schedule()).toMatchObject({ credential: null, state: 'reconnect' });
});

it.each(['stop', 'disable'])('aborts stalled history reads on %s without importing data', async action => {
  const f = setup();
  await f.enable();
  f.advance();
  let ready!: () => void;
  const reading = new Promise<void>(resolve => { ready = resolve; });
  let aborted = false;
  f.flags.slow = signal => new Promise<void>((_, reject) => {
    signal!.addEventListener('abort', () => {
      aborted = true;
      reject(new Error('cancelled'));
    }, { once: true });
    ready();
  });
  const pending = f.scheduler.runDue();
  await reading;
  if (action === 'stop') await f.scheduler.stop();
  else await f.scheduler.disable('user');
  await pending;
  expect(aborted).toBe(true);
  expect(f.store().syncedAt).toBe(1_000_000);
  expect(f.schedule()?.state).toBe(action === 'stop' ? 'enabled' : undefined);
});

it('drops a delayed enrollment if the bound browser session changes before authorization finishes', async () => {
  const f = setup();
  await expect(f.scheduler.enable('user', 'Test', 'fixture', 6, () => { throw new Error('logout'); }))
    .rejects.toThrow('logout');
  expect(f.schedule()).toBeUndefined();
  expect(f.revoked).toEqual(['offline-secret-0']);
});
