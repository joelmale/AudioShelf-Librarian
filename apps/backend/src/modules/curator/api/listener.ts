import { randomUUID } from 'node:crypto';
import { json, Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {
  LISTENER_COOKIE,
  ListenerSessions,
  RootOperatorSessionError,
  SignInRequired,
  credentials,
  lifetime,
  normalizeAbsListenerServer,
  readListenerCookie,
} from '../../../security/listenerSessions.js';
import { listenerDesk } from '../core/feedback/listenerDesk.js';
import { deskRequest } from '../core/feedback/listenerDeskStore.js';
import { changeSchema } from '../core/feedback/listenerStore.js';
import { buildGenreAliasLookup } from '../core/feedback/genreMatching.js';
import type { ListenerScheduler } from '../core/feedback/listenerScheduler.js';
import { planListenerImport } from '../core/feedback/listenerImport.js';
import { listenerShelf } from '../core/feedback/listenerShelf.js';
import { rankScout, resolveScoutVotes, scoutSearch, scoutVote } from '../core/feedback/listenerScout.js';
import { discoverScout, interpretScout } from '../core/feedback/scoutIntent.js';
import {
  buildListenerCharts,
  createListenerChartsProvider,
  type ChartFeedFetcher,
} from '../core/feedback/listenerCharts.js';
import { createScoutMetadata } from '../core/scoutAppleMetadata.js';
import { searchScoutCatalog } from '../core/externalAudiobookLookup.js';
import { ABSAuthError } from '../core/errors.js';
import { SettingsStore } from '../../../config/settings.js';
import type { ApiServices } from './services.js';

const options = { secure: true, httpOnly: true, sameSite: 'strict' as const, path: '/' };
const key = (req: Request) => readListenerCookie(req.headers.cookie);
const empty = z.object({}).strict();
const confirmImport = z.object({ previewId: z.string().uuid() }).strict();
const scheduleInput = z.discriminatedUnion('enabled', [
  z.object({ enabled: z.literal(false) }).strict(),
  z.object({ enabled: z.literal(true), password: credentials.shape.password,
    hours: z.union([z.literal(6), z.literal(24), z.literal(168)]) }).strict(),
]);
const shownSchema = z.object({ slateId: z.string().uuid() }).strict();

export function listenerRouter(
  services: Pick<ApiServices, 'db' | 'config'>,
  request: typeof fetch = fetch,
  sharedSessions?: ListenerSessions,
  chartOptions?: { fetchCharts?: ChartFeedFetcher; chartsTtlMs?: number },
  scheduler?: ListenerScheduler,
) {
  const { db, config } = services;
  const server = normalizeAbsListenerServer(config.absUrl);
  const sessions = sharedSessions ?? new ListenerSessions(server, request);
  // One outstanding review per login. Session expiry or logout drops its key.
  const previews = new WeakMap<object, { id: string; digest: string; expires: number }>();
  const enrichScout = createScoutMetadata(request);
  const chartsProvider = createListenerChartsProvider({
    db,
    fetchFeeds: chartOptions?.fetchCharts,
    ttlMs: chartOptions?.chartsTtlMs,
    getNytApiKey: () => {
      try {
        return SettingsStore.getInstance().getSettings().nytApiKey;
      } catch {
        return undefined;
      }
    },
  });
  const router = Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    // Require a same-origin JS request even for login/logout. No CORS.
    if (req.get('x-audioshelf-listener') !== '1' || req.get('sec-fetch-site') === 'cross-site'
        || req.method !== 'POST' || !req.is('application/json')) {
      res.sendStatus(403);
      return;
    }
    next();
  });
  router.use(json({ limit: '48kb' }));
  router.post('/login', rateLimit({ windowMs: 60_000, limit: 20, skipSuccessfulRequests: true }), async (req, res) => {
    const input = credentials.safeParse(req.body);
    if (!input.success) { res.sendStatus(400); return; }
    const id = await sessions.login(input.data);
    await sessions.logout(key(req));
    if (sessions.isRoot(id)) res.set('X-Audioshelf-Operator', '1');
    res.cookie(LISTENER_COOKIE, id, { ...options, maxAge: lifetime }).sendStatus(204);
  });
  router.post('/logout', async (req, res) => {
    const id = key(req);
    const binding = req.get('x-listener-binding');
    if (binding) sessions.check(id, binding);
    await sessions.logout(id);
    res.clearCookie(LISTENER_COOKIE, options).sendStatus(204);
  });

  router.post('/schedule', rateLimit({
    windowMs: 60_000, limit: 6, skip: req => req.body?.enabled === false,
  }), async (req, res) => {
    const input = scheduleInput.safeParse(req.body);
    if (!input.success) { res.sendStatus(400); return; }
    const id = key(req);
    const binding = req.get('x-listener-binding') ?? '';
    // A valid, bound local session can surrender its own grant even when
    // ABS cannot be reached. Enabling still needs live identity checks.
    const local = sessions.check(id, binding);
    if (local.isRoot) throw new RootOperatorSessionError();
    if (!scheduler) { res.sendStatus(409); return; }
    if (!input.data.enabled) {
      await scheduler.disable(local.userId);
    } else {
      const { id: user, username } = await sessions.verify(id, binding);
      const { password, hours } = input.data;
      let enabled;
      try {
        enabled = await scheduler.enable(user, username, password, hours, () => sessions.check(id, binding));
      } catch (error) {
        sessions.check(id, binding);
        if (error instanceof SignInRequired) { res.sendStatus(422); return; }
        throw error;
      }
      if (!enabled) { res.sendStatus(409); return; }
    }
    sessions.check(id, binding);
    res.sendStatus(204);
  });

  type SearchContext = {
    input: z.infer<typeof scoutSearch>;
    session: Awaited<ReturnType<ListenerSessions['verify']>>;
  };
  const catalogLimit = rateLimit({
    windowMs: 60_000, limit: 12,
    keyGenerator: (_req, res) => (res.locals.search as SearchContext).session.id,
  });
  router.post('/scout', async (req, res, next) => {
    const input = scoutSearch.safeParse(req.body);
    if (!input.success) { res.sendStatus(400); return; }
    const id = key(req);
    const session = await sessions.verify(id, req.get('x-listener-binding') ?? '');
    res.locals.search = { input: input.data, session } satisfies SearchContext;
    next();
  }, catalogLimit, async (req, res) => {
    const id = key(req);
    const { input, session } = res.locals.search as SearchContext;
    const { client, id: user, binding } = session;
    const plan = 'mode' in input ? interpretScout([...(input.previous ?? []), input]) : undefined;
    if (plan && 'clarification' in plan) { res.status(422).json(plan); return; }
    const search = async (terms: string) => {
      const results = await searchScoutCatalog(terms, request);
      sessions.check(id, binding);
      return results;
    };
    let catalog;
    let interpretation: string[] | undefined;
    let referenceGenre: string | undefined;
    try {
      if (plan) {
        const discovery = await discoverScout(plan, search);
        if ('clarification' in discovery) { res.status(422).json(discovery); return; }
        ({ catalog, interpretation, referenceGenre } = discovery);
      } else {
        catalog = await search(input.query);
      }
    } catch {
      sessions.check(id, binding);
      res.sendStatus(503);
      return;
    }
    catalog = await enrichScout(catalog);
    sessions.check(id, binding);
    const visible = await client.visibleBookIds();
    sessions.check(id, binding);
    const books = db.getAllBooks().filter(book => visible.has(book.id));
    const store = db.listener(server, user);
    const state = resolveScoutVotes(books, store.read(new Set(books.map(b => b.id)), visible), store.scout.votes());
    const now = Date.now();
    const filters = plan ?? input;
    const picks = rankScout(catalog, books, state, filters, now, buildGenreAliasLookup(db),
      plan && { ...plan, referenceGenre });
    res.json({ ...store.scout.issue(picks, now),
      interpretation, missingRuntimes: filters.maxHours !== undefined && catalog.some(b => b.durationSeconds === null) });
  });

  router.post(['/scout/history', '/scout/forget'], async (req, res) => {
    const forget = req.path === '/scout/forget'
      ? scoutVote.pick({ slateId: true, providerId: true }).safeParse(req.body) : null;
    if (!(forget ?? empty.safeParse(req.body)).success) { res.sendStatus(400); return; }
    const { id: user } = await sessions.verify(key(req), req.get('x-listener-binding') ?? '');
    const { scout } = db.listener(server, user);
    if (forget?.success) scout.forget(forget.data.slateId, forget.data.providerId);
    res.json(scout.history());
  });

  router.post('/scout/vote', async (req, res) => {
    const input = scoutVote.safeParse(req.body);
    if (!input.success) { res.sendStatus(400); return; }
    const id = key(req);
    const { id: user, binding } = await sessions.verify(id, req.get('x-listener-binding') ?? '');
    sessions.check(id, binding);
    const { slateId, providerId, verdict } = input.data;
    res.sendStatus(db.listener(server, user).scout.vote(slateId, providerId, verdict, Date.now()) ? 204 : 404);
  });

  type VerifiedListenerSession = Awaited<ReturnType<ListenerSessions['verify']>>;
  const chartsLimit = rateLimit({
    windowMs: 60_000, limit: 12,
    keyGenerator: (_req, res) => (res.locals.chartsSession as VerifiedListenerSession).id,
  });
  router.post('/scout/charts', async (req, res, next) => {
    if (!empty.safeParse(req.body).success) { res.sendStatus(400); return; }
    const session = await sessions.verify(key(req), req.get('x-listener-binding') ?? '');
    res.locals.chartsSession = session;
    next();
  }, chartsLimit, async (req, res) => {
    const id = key(req);
    const { client, id: user, binding } = res.locals.chartsSession as VerifiedListenerSession;
    let loaded: Awaited<ReturnType<typeof chartsProvider.load>>;
    try {
      loaded = await chartsProvider.load();
    } catch {
      sessions.check(id, binding);
      res.sendStatus(503);
      return;
    }
    const visible = await client.visibleBookIds();
    sessions.check(id, binding);
    const books = db.getAllBooks().filter(book => visible.has(book.id));
    const store = db.listener(server, user);
    const state = resolveScoutVotes(books, store.read(new Set(books.map(b => b.id)), visible), store.scout.votes());
    res.json(buildListenerCharts(loaded.feeds, books, state, Date.now(), loaded.fetchedAt));
  });

  router.post(['/open', '/sync/preview', '/sync', '/refresh', '/change', '/shown', '/desk'], async (req, res) => {
    const id = key(req);
    const binding = req.path === '/open' ? undefined : req.get('x-listener-binding') ?? '';
    const change = req.path === '/change' ? changeSchema.safeParse(req.body) : null;
    const shown = req.path === '/shown' ? shownSchema.safeParse(req.body) : null;
    const confirmation = req.path === '/sync' ? confirmImport.safeParse(req.body) : null;
    const desk = req.path === '/desk' ? deskRequest.safeParse(req.body) : null;
    const parsed = desk ?? change ?? shown ?? confirmation ?? empty.safeParse(req.body);
    if (!parsed.success) { res.sendStatus(400); return; }
    const { client, id: user, username, binding: current, progress } = await sessions.verify(id, binding);
    // Recheck visibility after fetching history, immediately before use.
    const history = req.path === '/sync/preview' || confirmation?.success
      ? await client.getListeningSessions() : null;
    const visible = await client.visibleBookIds();
    // getAllBooks([]) means ALL books. Always intersect explicitly, even on zero access.
    const books = db.getAllBooks().filter(book => visible.has(book.id));
    const allowed = new Set(books.map(book => book.id));
    const store = db.listener(server, user);
    sessions.check(id, current);
    if (desk?.success) {
      const { status, body } = listenerDesk(desk.data, db, store, books, visible, config.embeddingModel);
      res.status(status).json(body);
      return;
    }
    if (shown?.success) {
      res.sendStatus(store.markShown(shown.data.slateId, allowed, Date.now()) ? 204 : 404);
      return;
    }
    if (change?.success) {
      if ('bookId' in change.data && !allowed.has(change.data.bookId)) { res.sendStatus(404); return; }
      if (!store.change(change.data, Date.now())) { res.sendStatus(404); return; }
    } else if (history) {
      const session = sessions.check(id, current);
      const plan = planListenerImport(store, books, visible, progress, history);
      const pending = previews.get(session);
      const now = Date.now();
      if (!confirmation?.success || !pending || pending.expires <= now
          || pending.id !== confirmation.data.previewId || pending.digest !== plan.digest) {
        const previewId = randomUUID();
        previews.set(session, { id: previewId, digest: plan.digest, expires: now + 5 * 60_000 });
        res.status(confirmation ? 409 : 200).json({ previewId, ...plan.preview });
        return;
      }
      previews.delete(session);
      store.sync(plan.progress, plan.sessions, now, plan.gaps);
    }
    // The snapshot and counts must describe the same sync, even if ABS
    // reports new activity when verifying a vote or a preference change.
    const state = resolveScoutVotes(books, store.read(allowed, visible), store.scout.votes());
    const now = Date.now();
    const { recommendations, ...shelf } = listenerShelf(db, state, books, config.embeddingModel, now);
    const slateId = store.recordSlate(recommendations, now);
    res.json({ username, binding: current, sync: state.sync, schedule: scheduler?.status(user), ...shelf, slateId,
      recommendations: recommendations.map(({ id, reason }) => ({ id, reason })) });
  });
  router.use((_req, res) => { res.sendStatus(404); });
  // Never forward raw upstream errors, login payloads or response bodies to logs.
  router.use((error: unknown, _req: Request, res: import('express').Response, _next: import('express').NextFunction) => {
    if (error instanceof SyntaxError) { res.sendStatus(400); return; }
    if ((error as { status?: number })?.status === 413) { res.sendStatus(413); return; }
    // A downstream permission failure can leave the ABS login valid. Keep
    // logout available to the user even when library enumeration is denied.
    if (error instanceof RootOperatorSessionError) { res.sendStatus(403); return; }
    if (error instanceof ABSAuthError) { res.sendStatus(403); return; }
    res.sendStatus(error instanceof SignInRequired ? 401 : 502);
  });
  return router;
}
