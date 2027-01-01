import { randomUUID } from 'node:crypto';
import { ListenerOffline } from '../../../../security/listenerOffline.js';
import { normalizeAbsListenerServer, SignInRequired } from '../../../../security/listenerSessions.js';
import type { CuratorDb } from '../db.js';
import { ABSAuthError } from '../errors.js';
import { planListenerImport } from './listenerImport.js';
import type { ListenerScheduleStore } from './listenerScheduleStore.js';

export class ListenerScheduler {
  private readonly server: string;
  private readonly schedules: ListenerScheduleStore;
  private readonly offline: ListenerOffline | null;
  private readonly pending = new Map<string, string>();
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private readonly shutdown = new AbortController();
  private reading?: { revision: string; cancel: AbortController };

  constructor(private readonly db: CuratorDb, url: string, key: Buffer | null,
    request: typeof fetch = fetch, private readonly now: () => number = Date.now) {
    this.server = normalizeAbsListenerServer(url);
    this.schedules = db.listenerSchedules(this.server);
    this.offline = key && new ListenerOffline(this.server, key, (url, init) => {
      const stop = this.shutdown.signal;
      return request(url, { ...init, signal: init?.signal ? AbortSignal.any([stop, init.signal]) : stop });
    });
  }

  status(user: string) {
    const row = this.schedules.get(user);
    return {
      available: !!this.offline, state: row?.state ?? 'off',
      hours: row?.hours ?? null, nextRunAt: this.offline ? row?.next_run ?? null : null,
      lastAttemptAt: row?.last_attempt ?? null,
    };
  }

  async enable(user: string, username: string, password: string, hours: number, checkBinding: () => void) {
    const offline = this.offline;
    if (!offline || this.shutdown.signal.aborted || this.pending.has(user) || this.schedules.get(user)
        || this.db.listener(this.server, user).syncedAt === null) return false;
    const revision = randomUUID();
    this.pending.set(user, revision);
    let token: string | undefined;
    try {
      token = await offline.authorize(user, username, password);
      checkBinding();
      if (this.shutdown.signal.aborted || this.pending.get(user) !== revision) return false;
      const saved = this.schedules.enable(user, revision, offline.seal(user, revision, token), hours, this.now());
      if (saved) token = undefined;
      return saved;
    } finally {
      if (this.pending.get(user) === revision) this.pending.delete(user);
      if (token) await offline.revoke(token);
    }
  }

  async disable(user: string) {
    this.pending.delete(user);
    const row = this.schedules.get(user);
    this.schedules.remove(user);
    if (this.reading && this.reading.revision === row?.revision) this.reading.cancel.abort();
    if (!row?.credential || !this.offline) return;
    try {
      await this.offline.revoke(this.offline.open(user, row.revision, row.credential));
    } catch { /* The key may have been replaced. Local access is already removed. */ }
  }

  start() {
    if (!this.offline || this.timer || this.shutdown.signal.aborted) return;
    const tick = () => { void this.runDue().catch(() => console.warn('Listener sync scheduler unavailable')); };
    this.timer = setInterval(tick, 60_000);
    this.timer.unref();
    tick();
  }

  async stop() {
    this.shutdown.abort();
    clearInterval(this.timer);
    await this.running;
  }

  runDue() {
    if (!this.offline || this.shutdown.signal.aborted) return Promise.resolve();
    this.running ??= this.drain().finally(() => { this.running = undefined; });
    return this.running;
  }

  private async drain() {
    for (const { user } of this.schedules.due(this.now())) {
      if (this.shutdown.signal.aborted) break;
      await this.run(user);
    }
  }

  private async run(user: string) {
    const offline = this.offline;
    const row = this.schedules.get(user);
    if (!offline || !row?.credential || row.next_run === null || row.next_run > this.now()) return;
    const { revision } = row;
    const current = () => {
      const live = this.schedules.get(user);
      return !this.shutdown.signal.aborted && live?.revision === revision && live.synced_at === row.synced_at
        && live.next_run === row.next_run;
    };
    let refresh: string | undefined;
    try {
      refresh = offline.open(user, revision, row.credential);
      const renewed = await offline.renew(user, refresh);
      refresh = renewed.refreshToken;
      // Retain the rotated token even when a later read fails or a concurrent
      // manual sync wins. A disabled or replaced schedule cannot reclaim it.
      if (!this.schedules.rotate(revision, offline.seal(user, revision, refresh))) {
        await offline.revoke(refresh);
        return;
      }
      if (!current()) return;
      const cancel = new AbortController();
      this.reading = { revision, cancel };
      const { client, progress } = await offline.verify(user, renewed.accessToken, cancel.signal);
      if (!current()) return;
      const history = await client.getListeningSessions();
      if (!current()) return;
      const visible = await client.visibleBookIds();
      if (!current()) return;
      const books = this.db.getAllBooks().filter(book => visible.has(book.id));
      const store = this.db.listener(this.server, user);
      const plan = planListenerImport(store, books, visible, progress, history);
      const now = this.now();
      // Include newly invisible or missing books in the removal guard, but
      // never reveal their titles or counts to a listener without access.
      if (store.wouldClearProgress(plan.progress)) {
        this.schedules.pause(revision, 'review', now);
        return;
      }
      store.sync(plan.progress, plan.sessions, now, plan.gaps);
      this.schedules.attempted(revision, now);
    } catch (error) {
      if (error instanceof SignInRequired || error instanceof ABSAuthError) {
        this.schedules.pause(revision, 'reconnect', this.now());
        if (refresh) await offline.revoke(refresh);
      } else if (current()) {
        this.schedules.pause(revision, 'retry', this.now());
      }
    } finally {
      this.reading = undefined;
    }
  }
}
