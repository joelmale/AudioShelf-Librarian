/**
 * Audiobookshelf REST API client.
 *
 * Design constraints (MADP-FULL, adversarial cases B1–B5, D1–D3):
 *  - Every request carries `Authorization: Bearer <token>` and a bounded timeout
 *    (AbortSignal) so a dead ABS host fails fast with a typed connection error
 *    instead of hanging (B2).
 *  - 401/403 → ABSAuthError, surfaced clearly and NEVER retried blindly (B1).
 *  - All JSON is Zod-validated; validation failure is a typed ValidationError.
 *  - getLibraryItems fetches every page, even when ABS omits the item count.
 *  - No promise is left unhandled; every await is inside try/catch mapping to a
 *    typed AppError (D1–D3).
 */
import { z } from 'zod';
import { readArray, readNumber, readString } from '@audioshelf/shared';

import {
  ABSAuthError,
  ABSConnectionError,
  ABSRequestError,
  AppError,
  EncodeError,
  ValidationError,
} from './errors.js';
import { nullLogger, type Logger } from './logger.js';
import {
  absCollectionSchema,
  absCollectionsResponseSchema,
  absLibrariesResponseSchema,
  absLibraryItemSchema,
  absLibraryItemsResponseSchema,
  absListeningSessionsResponseSchema,
  absMeResponseSchema,
  type ABSCollection,
  type ABSLibrary,
  type ABSLibraryItem,
  type ListeningProgress,
  type ListeningSession,
} from './types.js';

const PAGE_LIMIT = 100;
const DEFAULT_TIMEOUT_MS = 15_000;

export interface ABSClientOptions {
  timeoutMs?: number;
  logger?: Logger;
  /** Injectable fetch for testing; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

interface CreateCollectionInput {
  libraryId: string;
  name: string;
  description?: string | null;
  bookIds: string[];
}

export class ABSClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly logger: Logger;
  private readonly fetchImpl: typeof fetch;
  /**
   * Lazily-probed ABS server version. `undefined` = not probed yet; a string
   * = the version ABS reported. A failed probe is deliberately NOT cached —
   * see {@link getServerVersion}.
   */
  private serverVersion: string | undefined = undefined;

  constructor(baseUrl: string, token: string, options: ABSClientOptions = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.token = token;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.logger = options.logger ?? nullLogger;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  // ── Public API ───────────────────────────────────────────────────────────

  async getLibraries(): Promise<ABSLibrary[]> {
    const data = await this.request('GET', '/api/libraries', absLibrariesResponseSchema);
    return data.libraries;
  }

  /** ABS applies the current listener's library, tag and explicit-content
   * permissions before returning items. Never query with the mirror token. */
  async visibleBookIds(): Promise<Set<string>> {
    const ids = new Set<string>();
    const schema = z.object({
      results: z.array(z.object({ id: z.string().min(1) })),
      page: z.number(), total: z.number().optional(),
    });
    for (const library of await this.getLibraries()) {
      if (library.mediaType !== 'book') continue;
      let count = 0;
      for (let page = 0; ; page++) {
        const path = '/api/libraries/' + encodeURIComponent(library.id) +
          '/items?minified=1&limit=500&page=' + page;
        const data = await this.request('GET', path, schema);
        if (data.page !== page || page > 1000) throw new ValidationError('Invalid ABS page');
        for (const item of data.results) ids.add(item.id);
        count += data.results.length;
        if (!data.results.length || (data.total !== undefined && count >= data.total)) break;
      }
    }
    return ids;
  }

  /** Fetch ALL pages of items for a library (adversarial B3). */
  async getLibraryItems(libraryId: string): Promise<ABSLibraryItem[]> {
    const items: ABSLibraryItem[] = [];
    const maxPages = 100_000;

    for (let page = 0; page < maxPages; page += 1) {
      const path = `/api/libraries/${encodeURIComponent(libraryId)}/items?limit=${PAGE_LIMIT}&page=${page}`;
      const data = await this.request('GET', path, absLibraryItemsResponseSchema);
      if (data.page !== page) {
        throw new ValidationError('Audiobookshelf returned an unexpected library item page', {
          libraryId, requestedPage: page, returnedPage: data.page,
        });
      }
      items.push(...data.results);

      // A full page can have a successor even when its reported total is stale.
      if (data.results.length === 0
        || (data.results.length < PAGE_LIMIT && data.total !== undefined && items.length >= data.total)) {
        this.logger.debug('Fetched library items', { libraryId, count: items.length, total: data.total });
        return items;
      }
    }

    throw new ValidationError('Audiobookshelf library item pagination exceeded the page limit', { libraryId, maxPages });
  }

  /**
   * Every media-progress row for the authenticated user (plan §6, Phase 5).
   *
   * `/api/me` returns the whole set in one response — there is no per-item
   * fetch to page through, and no pagination on this endpoint. Rows are
   * mapped to {@link ListeningProgress}, dropping any entry ABS reports
   * without a resolvable progress fraction rather than guessing one: a wrong
   * progress value becomes a wrong abandon verdict downstream.
   */
  async getListeningProgress(now: number): Promise<ListeningProgress[]> {
    const data = await this.request('GET', '/api/me', absMeResponseSchema);
    return this.mapProgress(data.mediaProgress ?? [], now);
  }

  /** Map the already verified /me response without a second account lookup. */
  mapProgress(rows: NonNullable<z.infer<typeof absMeResponseSchema>['mediaProgress']>, now: number): ListeningProgress[] {
    const out: ListeningProgress[] = [];
    for (const row of rows) {
      // ABS reports `progress` as a 0..1 fraction, but older rows sometimes
      // carry only currentTime/duration. Derive rather than skip when we can.
      const explicit = typeof row.progress === 'number' ? row.progress : null;
      const derived =
        typeof row.currentTime === 'number' && typeof row.duration === 'number' && row.duration > 0
          ? row.currentTime / row.duration
          : null;
      const progress = explicit ?? derived;
      if (progress === null || !Number.isFinite(progress)) continue;
      out.push({
        bookId: row.libraryItemId,
        progress: Math.min(1, Math.max(0, progress)),
        isFinished: row.isFinished === true,
        startedAt: row.startedAt ?? null,
        finishedAt: row.finishedAt ?? null,
        timeListening: Math.max(0, Math.round(row.timeListening ?? 0)),
        lastPlayedAt: row.lastUpdate ?? null,
        updatedAt: now,
      });
    }
    this.logger.debug('Fetched listening progress', { count: out.length, reported: rows.length });
    return out;
  }

  /**
   * Recent listening sessions, newest first, bounded by `limit`.
   *
   * Sessions are append-only and keyed by the ABS session id, so re-fetching
   * an overlapping window is idempotent (`db.insertListeningSessions` uses
   * `INSERT OR IGNORE`). A session with no `libraryItemId` is dropped — it
   * cannot be attributed to a book.
   */
  async getListeningSessions(limit = 500): Promise<ListeningSession[]> {
    const bounded = Math.max(1, Math.min(1000, Math.floor(limit)));
    const data = await this.request(
      'GET',
      `/api/me/listening-sessions?itemsPerPage=${bounded}&page=0`,
      absListeningSessionsResponseSchema
    );
    const sessions = data.sessions ?? [];
    const out: ListeningSession[] = [];
    for (const session of sessions) {
      if (!session.libraryItemId) continue;
      const startedAt = session.startedAt ?? session.updatedAt;
      if (typeof startedAt !== 'number') continue;
      const device = session.deviceInfo?.deviceType ?? session.deviceInfo?.model ?? null;
      out.push({
        id: session.id,
        bookId: session.libraryItemId,
        startedAt,
        duration: Math.max(0, Math.round(session.timeListening ?? 0)),
        playbackSpeed: typeof session.playbackSpeed === 'number' ? session.playbackSpeed : null,
        device,
      });
    }
    this.logger.debug('Fetched listening sessions', { count: out.length, reported: sessions.length });
    return out;
  }

  /** Fetch indexed audio file metadata without modifying library items. */
  async getBookAudioFiles(ids: string[]) {
    const schema = z.object({
      libraryItems: z.array(z.object({
        id: z.string(),
        media: z.object({ audioFiles: z.unknown() }).nullish(),
      })),
    });
    const { libraryItems } = await this.request('POST', '/api/items/batch/get', schema, { libraryItemIds: ids });
    return libraryItems;
  }

  async getBook(bookId: string): Promise<ABSLibraryItem> {
    return this.request(
      'GET',
      `/api/items/${encodeURIComponent(bookId)}`,
      absLibraryItemSchema
    );
  }

  /**
   * The version string this ABS reports (e.g. `'2.17.4'`), or `null` when it
   * does not report one or could not be reached.
   *
   * Probed from `GET /status`, which ABS serves without authentication.
   * The result is cached for the client's lifetime because a server's version
   * cannot change without restarting it.
   *
   * A FAILED probe is not cached. Caching `null` would mean one blip while ABS
   * restarts permanently downgrades every later version check for the life of
   * the process — the next call retries instead.
   */
  async getServerVersion(): Promise<string | null> {
    if (this.serverVersion !== undefined) return this.serverVersion;
    const probed = await this.probeServerVersion();
    if (probed !== null) this.serverVersion = probed;
    return probed;
  }

  private async probeServerVersion(): Promise<string | null> {
    try {
      const raw = await this.execute('GET', '/status');
      if (!raw || typeof raw !== 'object') return null;
      // ABS has spelled this both ways across releases; take either.
      const body = raw as Record<string, unknown>;
      const reported = body.serverVersion ?? body.version;
      if (typeof reported !== 'string' || reported.trim() === '') return null;
      const version = reported.trim();
      this.logger.debug('Probed ABS server version', { version });
      return version;
    } catch (err) {
      this.logger.warn('Could not read the ABS server version from /status', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  /**
   * Triggers the native ABS encoder for a specific library item.
   *
   * The version gate exists because `/api/tools/item/:id/encode-m4b` is a 2.x
   * endpoint. It asks ABS what it is rather than reading an environment
   * variable: the previous `ABS_COMPAT_VERSION` check was set nowhere — not in
   * compose, not in the Dockerfile, not in config — so it read `''` in every
   * deployment and threw before issuing a single request. Every queued encode
   * failed instantly and was filed to history as an error, which looked
   * like the queue doing nothing at all.
   *
   * Only a version we successfully read AND that is below 2 blocks the call.
   * An unknown version proceeds: if the endpoint really is missing, ABS's own
   * 404 is a better answer than us guessing, and it cannot be mistaken for the
   * feature being switched off.
   */
  async encodeBookToM4b(bookId: string): Promise<void> {
    const version = await this.getServerVersion();
    const major = version === null ? Number.NaN : Number.parseInt(version.split('.')[0] ?? '', 10);
    if (Number.isFinite(major) && major < 2) {
      throw new EncodeError(
        `ABS at ${this.baseUrl} reports version ${version}; native m4b encoding needs 2.x or newer.`,
        { serverVersion: version }
      );
    }
    await this.requestVoid('POST', `/api/tools/item/${encodeURIComponent(bookId)}/encode-m4b`);
  }

  /** Update a book's tags in Audiobookshelf */
  async updateBookTags(bookId: string, tags: string[]): Promise<void> {
    await this.requestVoid('PATCH', `/api/items/${encodeURIComponent(bookId)}/media`, { tags });
  }

  /**
   * Write catalogue metadata back to ABS.
   *
   * The ONLY way to change a book's title durably: ABS owns `books.title` and
   * every sync overwrites the local copy from it, so a local-only edit is
   * erased on the next pull. There is no undo on the ABS side — the previous
   * value survives only in the local `title_parse` JSON, which is what makes a
   * revert scriptable.
   *
   * Only the supplied keys are sent, because PATCH .../media merges: sending a
   * partial `metadata` object leaves the fields it omits untouched, while
   * sending `title: undefined` would serialise away and sending `null` would
   * clear it. Callers pass exactly what they intend to change.
   */
  async updateBookMetadata(
    bookId: string,
    metadata: { title?: string; subtitle?: string; author?: string; series?: string; sequence?: string }
  ): Promise<void> {
    const { series, sequence, ...flat } = metadata;
    const payload: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(flat)) {
      if (typeof value === 'string' && value.length > 0) payload[key] = value;
    }

    /**
     * Series is an ARRAY of `{ name, sequence }` — the shape `absBookMetadataSchema`
     * declares and `sync.ts` reads back. This used to send a bare string plus a
     * sibling `sequence` key, neither of which ABS models, and the result was
     * the worst kind of failure: ABS answered 200, kept the title, subtitle and
     * author from the same payload, and silently discarded the series. A push
     * of 23 books reported 23 successes and set the series on 5.
     *
     * Sending the array REPLACES the book's series list rather than adding to
     * it, which is also what repairs a book that ended up in two series.
     */
    if (series && series.length > 0) {
      payload.series = [sequence ? { name: series, sequence } : { name: series }];
    }

    if (Object.keys(payload).length === 0) return;
    await this.requestVoid('PATCH', `/api/items/${encodeURIComponent(bookId)}/media`, {
      metadata: payload,
    });
  }

  /** Returns the new ABS collection id. */
  async createCollection(input: CreateCollectionInput): Promise<string> {
    const created = await this.request('POST', '/api/collections', absCollectionSchema, {
      libraryId: input.libraryId,
      name: input.name,
      description: input.description ?? '',
      books: input.bookIds,
    });
    return created.id;
  }

  /**
   * Replace the membership (and optionally name/description) of an existing ABS
   * collection. Uses PATCH /api/collections/{id} per the project's ABS API
   * reference.
   */
  async updateCollection(
    collectionId: string,
    bookIds: string[],
    meta?: { name?: string; description?: string | null }
  ): Promise<void> {
    const body: Record<string, unknown> = { books: bookIds };
    if (meta?.name !== undefined) body.name = meta.name;
    if (meta?.description !== undefined) body.description = meta.description ?? '';
    await this.requestVoid('PATCH', `/api/collections/${encodeURIComponent(collectionId)}`, body);
  }

  async deleteCollection(collectionId: string): Promise<void> {
    await this.requestVoid('DELETE', `/api/collections/${encodeURIComponent(collectionId)}`);
  }

  /**
   * Fetch ABS's active background task list. Returns an empty array if the
   * endpoint doesn't exist on this ABS version (older builds).
   * Shape: { id, action, data: { libraryItemId? }, progress?, error? }
   */
  async getActiveTasks(): Promise<unknown[]> {
    try {
      const raw = await this.execute('GET', '/api/tasks');
      if (Array.isArray(raw)) return raw;
      const tasks = readArray(raw, 'tasks');
      if (tasks) return tasks;
      return [];
    } catch (error) {
      const status = readNumber(error, 'httpStatus') ?? readNumber(error, 'status');
      if (status !== 404) throw error;
      // Endpoint may not exist on older ABS versions — fail silently.
      return [];
    }
  }

  /**
   * Fetch a library item and return true if its audio files already include
   * an .m4b. Used by the recovery path to detect items that finished encoding
   * in ABS but whose socket event was missed.
   */
  async isItemEncoded(bookId: string): Promise<boolean> {
    try {
      const item = await this.getBook(bookId);
      const audioFiles =
        readArray(item, 'media', 'audioFiles') ?? readArray(item, 'media', 'tracks') ?? [];
      return audioFiles.some(
        (f) => readString(f, 'metadata', 'ext')?.toLowerCase() === '.m4b'
      );
    } catch {
      return false;
    }
  }

  /**
   * Ask ABS to rescan a library so newly-encoded `.m4b` files are picked up.
   * Used by the encoder's optional `rescanAfter`. Fire-and-forget on the ABS
   * side (it scans asynchronously); we only surface a failed trigger.
   */
  async triggerLibraryScan(libraryId: string): Promise<void> {
    await this.requestVoid('POST', `/api/libraries/${encodeURIComponent(libraryId)}/scan`);
  }

  /** Existing collections in a library — used for name-conflict detection (B4). */
  async getCollections(libraryId: string): Promise<ABSCollection[]> {
    const data = await this.request(
      'GET',
      `/api/libraries/${encodeURIComponent(libraryId)}/collections`,
      absCollectionsResponseSchema
    );
    return data.collections;
  }

  /** Lightweight reachability + auth probe used by /health and settings test. */
  async testConnection(): Promise<{ ok: boolean; libraryCount: number }> {
    const libraries = await this.getLibraries();
    return { ok: true, libraryCount: libraries.length };
  }

  // ── Internal request plumbing ────────────────────────────────────────────

  private async request<T>(
    method: string,
    path: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    body?: unknown
  ): Promise<T> {
    const raw = await this.execute(method, path, body);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      this.logger.error('ABS response failed validation', {
        path,
        issues: parsed.error.issues,
      });
      throw new ValidationError(`ABS response for ${path} did not match expected shape`, {
        issues: parsed.error.issues,
      });
    }
    return parsed.data;
  }

  private async requestVoid(method: string, path: string, body?: unknown): Promise<void> {
    await this.execute(method, path, body);
  }

  private async execute(method: string, path: string, body?: unknown): Promise<unknown> {
    const url = `${this.baseUrl}${path}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      // Network down, DNS failure, or timeout — all map to a typed connection error (B2).
      const isTimeout = err instanceof Error && err.name === 'TimeoutError';
      const message = isTimeout
        ? `ABS request to ${path} timed out after ${this.timeoutMs}ms`
        : `Could not reach ABS at ${this.baseUrl} (${path})`;
      throw new ABSConnectionError(message, err);
    }

    if (!res.ok) {
      const detail = await this.readErrorBody(res);
      if (res.status === 401 || res.status === 403) {
        throw new ABSAuthError(
          `ABS rejected the API token (HTTP ${res.status}). The token may be invalid or expired.`,
          detail
        );
      }
      throw new ABSRequestError(res.status, `ABS request to ${path} failed (HTTP ${res.status})`, detail);
    }

    // Successful but possibly empty body (DELETE / 204) or plain text OK.
    const text = await res.text();
    const trimmed = text.trim();
    if (trimmed === '' || trimmed === 'OK') return undefined;
    try {
      return JSON.parse(text) as unknown;
    } catch (err) {
      throw new ABSRequestError(res.status, `ABS returned non-JSON for ${path}`, {
        bodyPreview: text.slice(0, 500),
        cause: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async readErrorBody(res: Response): Promise<unknown> {
    try {
      const text = await res.text();
      if (text.trim() === '') return undefined;
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return text.slice(0, 500);
      }
    } catch (err) {
      // Never let body-reading failure mask the original HTTP error.
      return err instanceof AppError ? err.toPayload() : undefined;
    }
  }
}
