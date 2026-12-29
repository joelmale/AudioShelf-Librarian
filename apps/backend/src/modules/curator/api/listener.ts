import { json, Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { ListenerSessions, credentials, lifetime, SignInRequired } from '../../../security/listenerSessions.js';
import { changeSchema } from '../core/feedback/listenerStore.js';
import { listenerShelf } from '../core/feedback/listenerShelf.js';
import { ABSAuthError } from '../core/errors.js';
import type { ApiServices } from './services.js';

const cookie = '__Host-audioshelf-listener';
const options = { secure: true, httpOnly: true, sameSite: 'strict' as const, path: '/' };
const key = (req: Request) => req.headers.cookie?.match(/(?:^|;\s*)__Host-audioshelf-listener=([a-f0-9]{64})(?:;|$)/)?.[1] ?? '';
const empty = z.object({}).strict();
const shownSchema = z.object({ slateId: z.string().uuid() }).strict();

export function listenerRouter(services: Pick<ApiServices, 'db' | 'config'>, request: typeof fetch = fetch) {
  const { db, config } = services;
  const url = new URL(config.absUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('ABS listener mode requires an HTTPS ABS_URL without embedded credentials');
  }
  const server = url.href.replace(/\/+$/, '');
  const sessions = new ListenerSessions(server, request);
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
    res.cookie(cookie, id, { ...options, maxAge: lifetime }).sendStatus(204);
  });
  router.post('/logout', async (req, res) => {
    const id = key(req);
    const binding = req.get('x-listener-binding');
    if (binding) sessions.check(id, binding);
    await sessions.logout(id);
    res.clearCookie(cookie, options).sendStatus(204);
  });

  router.post(['/open', '/sync', '/change', '/shown'], async (req, res) => {
    const id = key(req);
    const binding = req.path === '/open' ? undefined : req.get('x-listener-binding') ?? '';
    const change = req.path === '/change' ? changeSchema.safeParse(req.body) : null;
    const shown = req.path === '/shown' ? shownSchema.safeParse(req.body) : null;
    const parsed = change ?? shown ?? empty.safeParse(req.body);
    if (!parsed.success) { res.sendStatus(400); return; }
    const { client, id: user, username, binding: current, progress } = await sessions.verify(id, binding);
    const visible = await client.visibleBookIds();
    // getAllBooks([]) means ALL books. Always intersect explicitly, even on zero access.
    const books = db.getAllBooks().filter(book => visible.has(book.id));
    const allowed = new Set(books.map(book => book.id));
    const store = db.listener(server, user);
    sessions.check(id, current);
    if (shown?.success) {
      res.sendStatus(store.markShown(shown.data.slateId, allowed, Date.now()) ? 204 : 404);
      return;
    }
    if (change?.success) {
      if ('bookId' in change.data && !allowed.has(change.data.bookId)) { res.sendStatus(404); return; }
      if (!store.change(change.data, Date.now())) { res.sendStatus(404); return; }
    } else {
      const history = await client.getListeningSessions();
      sessions.check(id, current);
      const gaps = new Set(progress.map(p => p.bookId).filter(book => visible.has(book) && !allowed.has(book)));
      store.sync(progress.filter(row => allowed.has(row.bookId)),
        history.filter(row => allowed.has(row.bookId)), Date.now(), gaps);
    }
    // The snapshot and counts must describe the same sync, even if ABS
    // reports new activity when verifying a vote or a preference change.
    const state = store.read(allowed, visible);
    const now = Date.now();
    const { recommendations, ...shelf } = listenerShelf(db, state, books, config.embeddingModel, now);
    const slateId = store.recordSlate(recommendations, now);
    res.json({ username, binding: current, sync: state.sync, ...shelf, slateId,
      recommendations: recommendations.map(({ id, reason }) => ({ id, reason })) });
  });
  router.use((_req, res) => { res.sendStatus(404); });
  // Never forward raw upstream errors, login payloads or response bodies to logs.
  router.use((error: unknown, _req: Request, res: import('express').Response, _next: import('express').NextFunction) => {
    if (error instanceof SyntaxError) { res.sendStatus(400); return; }
    if ((error as { status?: number })?.status === 413) { res.sendStatus(413); return; }
    // A downstream permission failure can leave the ABS login valid. Keep
    // logout available to the user even when library enumeration is denied.
    if (error instanceof ABSAuthError) { res.sendStatus(403); return; }
    res.sendStatus(error instanceof SignInRequired ? 401 : 502);
  });
  return router;
}
