import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrganizationAction } from '@audioshelf/shared';
import type { WsRouter } from '../../websocket/index.js';
import { SettingsStore } from '../../config/settings.js';
import { createLibrarianRouter } from './index.js';
import { IngestStore } from './ingestStore.js';
import { AudiobookOrganizer } from './services/organizer.js';
import { QBittorrentService } from './services/qbittorrent.js';

vi.mock('node-cron', () => ({ default: { schedule: vi.fn(() => ({ stop: vi.fn() })) } }));

describe('recheck import listing', () => {
  let dir: string;
  let file: string;
  let action: OrganizationAction;
  let store: IngestStore | undefined;
  let server: Server | undefined;
  let stop: (() => Promise<void>) | undefined;
  let itemId: string;
  let url: string;
  const getLibraryItems = vi.fn();
  const triggerLibraryScan = vi.fn();

  async function launch() {
    store = new IngestStore(path.join(dir, 'curator.db'));
    const app = express();
    app.use((req, _res, next) => {
      req.principal = { subject: 'fixture', role: 'administrator', libraries: [], claims: {} };
      next();
    });
    app.use(createLibrarianRouter({ PORT: 0 }, { broadcast: vi.fn() } as unknown as WsRouter, {
      ingestStore: store,
      createListingClient: () => ({ getLibraryItems, triggerLibraryScan }),
      onShutdown: hook => { stop = hook; },
    }));
    const listening = app.listen(0, '127.0.0.1');
    server = listening;
    await new Promise<void>(resolve => listening.once('listening', resolve));
    url = `http://127.0.0.1:${(listening.address() as AddressInfo).port}`;
  }

  async function close() {
    await stop?.();
    stop = undefined;
    const listening = server;
    if (listening) await new Promise<void>(resolve => listening.close(() => resolve()));
    server = undefined;
    store?.close();
    store = undefined;
  }

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audioshelf-listing-route-'));
    file = path.join(dir, 'library', 'sample.m4b');
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, 'sample audio');
    vi.stubEnv('DATA_DIR', dir);
    vi.stubEnv('DB_PATH', path.join(dir, 'curator.db'));
    vi.stubEnv('ABS_URL', 'https://abs.invalid');
    vi.stubEnv('ABS_TOKEN', 'fixture');
    vi.stubEnv('ABS_LIBRARY_ID', 'sample-books');
    vi.stubEnv('ABB_OFFLINE', 'true');
    vi.spyOn(SettingsStore, 'getInstance').mockReturnValue(new SettingsStore(dir));
    vi.spyOn(QBittorrentService.prototype, 'getTorrents').mockResolvedValue([]);
    getLibraryItems.mockReset();
    triggerLibraryScan.mockReset();
    await launch();
    action = {
      action_type: 'move', source_path: path.join(dir, 'inbox', 'sample.m4b'), target_path: file,
      book: { title: 'Sample' }, reason: '', executed: false, success: false,
    } as OrganizationAction;
    const job = store!.create(action.source_path);
    itemId = store!.addItem(job, action);
    store!.transitionItem(itemId, 'complete', 'Other warning', null, { listing: 'unconfirmed' });
  });

  afterEach(async () => {
    await close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const check = (id = itemId) => fetch(`${url}/intake/${id}/recheck-listing`, { method: 'POST' });

  it('reviews only the specified hold and blocks retry when the target has appeared', async () => {
    const move = vi.spyOn(AudiobookOrganizer.prototype, 'executeAction');
    fs.mkdirSync(path.dirname(action.source_path));
    fs.writeFileSync(action.source_path, 'incoming');
    const target = path.join(dir, 'library', 'other.m4b');
    const id = store!.addItem(store!.create(dir), { ...action, action_type: 'duplicate', target_path: target });
    const base = `${url}/ingest/items/`;
    expect((await fetch(base + itemId + '/review')).status).toBe(404);
    const review = await (await fetch(base + id + '/review')).json();
    expect(review.data).toMatchObject({ id, target, source: action.source_path, canImport: true, duplicate: true });
    fs.writeFileSync(target, 'occupied');
    expect((await fetch(base + id + '/import', { method: 'POST' })).status).toBe(409);
    expect(fs.readFileSync(target, 'utf8')).toBe('occupied');
    expect(fs.readFileSync(action.source_path, 'utf8')).toBe('incoming');
    expect(move).not.toHaveBeenCalled();
  });

  it('keeps the original import intact through an outage, restart, and repeated checks', async () => {
    const move = vi.spyOn(AudiobookOrganizer.prototype, 'executeAction');
    const before = store!.getItem(itemId)!;
    getLibraryItems.mockRejectedValueOnce(new Error('Fixture outage'));
    const outage = await check();
    expect(outage.status).toBe(200);
    expect((await outage.json()).data).toMatchObject({ listing: 'unconfirmed', recheckItemId: itemId });
    await close();
    await launch();
    getLibraryItems.mockResolvedValueOnce([{ id: 'listed-sample', path: file }]);
    const match = await check();
    expect((await match.json()).data).toEqual({
      listing: 'verified', label: 'Listed in Audiobookshelf', absUrl: 'https://abs.invalid/item/listed-sample', warning: 'Other warning',
    });
    expect((await (await check()).json()).data.listing).toBe('verified');
    expect(getLibraryItems.mock.calls).toEqual([['sample-books'], ['sample-books']]);
    expect(store!.getItem(itemId)).toMatchObject({ attempts: before.attempts, state: 'complete', updatedAt: before.updatedAt, absItemId: 'listed-sample' });
    expect(fs.readFileSync(file, 'utf8')).toBe('sample audio');
    expect(move).not.toHaveBeenCalled();
    expect(triggerLibraryScan).not.toHaveBeenCalled();
  });

  it('does not relink an import changed by rollback during lookup', async () => {
    getLibraryItems.mockImplementationOnce(async () => {
      store!.discardItemsBySourcePath(action.source_path);
      return [{ id: 'no-longer-imported', path: file }];
    });
    expect((await check()).status).toBe(409);
    expect(store!.getItem(itemId)).toMatchObject({ state: 'discarded', absItemId: null });
    expect(triggerLibraryScan).not.toHaveBeenCalled();
  });

  it('does not query the provider for failed or plan-only items', async () => {
    const failed = store!.addItem(store!.create(action.source_path), action);
    store!.transitionItem(failed, 'failed');
    expect((await check(failed)).status).toBe(409);
    const planOnly = store!.addItem(store!.create(action.source_path, undefined, true), action);
    store!.transitionItem(planOnly, 'complete');
    expect((await check(planOnly)).status).toBe(404);
    expect(getLibraryItems).not.toHaveBeenCalled();
  });
});
