import { BestsellersService, type BestsellerBook, type BestsellerSource, type SourceFetchResult } from '../../../librarian/services/bestsellers.js';
import type { CuratorDb } from '../db.js';
import { externalBookKey, normalizeForMatching } from '../externalKey.js';
import type { Book } from '../types.js';
import type { resolveScoutVotes } from './listenerScout.js';
import { deriveImplicitSignal } from './listeningSignals.js';

export type ChartSourceId = BestsellerSource;

export interface ListenerChartBook {
  rank: number;
  title: string;
  author: string;
  coverUrl: string | null;
  description: string | null;
  storeUrl: string | null;
  inLibrary: boolean;
  finished: boolean;
  note: string | null;
}

export interface ListenerChartSource {
  id: ChartSourceId;
  label: string;
  status: 'ready' | 'stale' | 'unavailable' | 'empty';
  attributionUrl: string;
  publicationDate: string | null;
  books: ListenerChartBook[];
}

export interface ListenerChartsResponse {
  fetchedAt: number;
  sources: ListenerChartSource[];
}

export type ChartFeedFetcher = () => Promise<SourceFetchResult[]>;

const SOURCE_LABELS: Record<ChartSourceId, string> = {
  audible: 'Audible',
  audiobooksnow: 'AudiobooksNow',
  apple: 'Apple Books',
  'nyt-fiction': 'NYT Audio Fiction',
  'nyt-nonfiction': 'NYT Audio Nonfiction',
};

const SOURCE_ORDER: readonly ChartSourceId[] = [
  'audible',
  'audiobooksnow',
  'apple',
  'nyt-fiction',
  'nyt-nonfiction',
];

const SOURCE_ATTRIBUTION_URLS: Record<ChartSourceId, string> = {
  audible: 'https://www.audible.com/charts/best',
  audiobooksnow: 'https://www.audiobooksnow.com/bestsellers/',
  apple: 'https://books.apple.com/us/charts/audiobooks',
  'nyt-fiction': 'https://www.nytimes.com/books/best-sellers/audio-fiction/',
  'nyt-nonfiction': 'https://www.nytimes.com/books/best-sellers/audio-nonfiction/',
};

const DEFAULT_CHARTS_TTL_MS = 30 * 60 * 1000;
const DEFAULT_STALE_TTL_MS = 60 * 1000;
const DEFAULT_SOURCE_TIMEOUT_MS = 10_000;
const MAX_DESCRIPTION_CHARS = 320;
const MAX_URL_CHARS = 2048;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  mdash: '—',
  ndash: '–',
  hellip: '…',
};

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower in NAMED_ENTITIES) return NAMED_ENTITIES[lower]!;
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return match;
  });
}

function losesLetters(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text.normalize('NFKD').replace(/[\p{Script=Latin}0-9]/gu, ''));
}

export function safeHttpsUrl(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_CHARS) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.href.length <= MAX_URL_CHARS ? url.href : null;
  } catch {
    return null;
  }
}

export function sanitizeDescription(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const stripped = raw
    .replace(/<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/<[^>]*$/, ' ');
  const cleaned = decodeHtmlEntities(stripped).replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  const points = Array.from(cleaned);
  if (points.length <= MAX_DESCRIPTION_CHARS) return cleaned;
  return points.slice(0, MAX_DESCRIPTION_CHARS - 1).join('').trimEnd() + '…';
}

function workKey(title: string, author: string | null | undefined): string | null {
  if (!author || !normalizeForMatching(title) || !normalizeForMatching(author)) return null;
  return externalBookKey(title, author);
}

const normalizeTerm = (value: string) => value.trim().toLowerCase();

function parseSnapshotBooks(snapshotJson: string | null | undefined): BestsellerBook[] | null {
  if (!snapshotJson || snapshotJson === '[]') return null;
  try {
    const parsed: unknown = JSON.parse(snapshotJson);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const valid = parsed.filter(
      (entry): entry is BestsellerBook =>
        Boolean(entry) &&
        typeof entry === 'object' &&
        typeof (entry as BestsellerBook).title === 'string' &&
        typeof (entry as BestsellerBook).author === 'string' &&
        (entry as BestsellerBook).title.trim().length > 0 &&
        (entry as BestsellerBook).author.trim().length > 0,
    );
    return valid.length > 0 ? valid : null;
  } catch {
    return null;
  }
}

function withSourceTimeout(
  source: ChartSourceId,
  task: Promise<SourceFetchResult>,
  timeoutMs: number,
): Promise<SourceFetchResult> {
  return new Promise<SourceFetchResult>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({
        source,
        books: [],
        status: 'failed',
        errorMessage: null,
        attributionUrl: SOURCE_ATTRIBUTION_URLS[source],
      });
    }, timeoutMs);
    task.then(
      (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          source,
          books: [],
          status: 'failed',
          errorMessage: null,
          attributionUrl: SOURCE_ATTRIBUTION_URLS[source],
        });
      },
    );
  });
}

export interface ListenerChartsProviderOptions {
  db: Pick<CuratorDb, 'getSourceSnapshot'>;
  fetchFeeds?: ChartFeedFetcher;
  ttlMs?: number;
  staleTtlMs?: number;
  sourceTimeoutMs?: number;
  getNytApiKey?: () => string | undefined;
  now?: () => number;
}

export interface ListenerChartsProvider {
  load(): Promise<{ feeds: SourceFetchResult[]; fetchedAt: number }>;
}

/**
 * Loads public audiobook chart feeds with bounded per-source timeouts,
 * in-memory caching (with short backoff when all sources are stale), and
 * single-flight deduplication. Never writes to operator tables.
 */
export function createListenerChartsProvider(options: ListenerChartsProviderOptions): ListenerChartsProvider {
  const ttlMs = options.ttlMs ?? DEFAULT_CHARTS_TTL_MS;
  const staleTtlMs = options.staleTtlMs ?? Math.min(ttlMs, DEFAULT_STALE_TTL_MS);
  const sourceTimeoutMs = options.sourceTimeoutMs ?? DEFAULT_SOURCE_TIMEOUT_MS;
  const clock = options.now ?? Date.now;
  const service = options.fetchFeeds ? null : new BestsellersService();

  let cached: { feeds: SourceFetchResult[]; fetchedAt: number; expiresAt: number } | null = null;
  let inflight: Promise<{ feeds: SourceFetchResult[]; fetchedAt: number }> | null = null;

  const fetchDefaultFeeds = async (): Promise<SourceFetchResult[]> => {
    const nytKey = options.getNytApiKey?.()?.trim() || undefined;
    const tasks: Promise<SourceFetchResult>[] = [
      withSourceTimeout('audible', service!.fetchAudibleBestsellersDetailed(), sourceTimeoutMs),
      withSourceTimeout('audiobooksnow', service!.fetchAudiobooksNowBestsellersDetailed(), sourceTimeoutMs),
      withSourceTimeout('apple', service!.fetchAppleBestsellersDetailed(), sourceTimeoutMs),
    ];
    if (nytKey) {
      tasks.push(
        withSourceTimeout('nyt-fiction', service!.fetchNytBestsellersDetailed(nytKey, 'audio-fiction'), sourceTimeoutMs),
        withSourceTimeout('nyt-nonfiction', service!.fetchNytBestsellersDetailed(nytKey, 'audio-nonfiction'), sourceTimeoutMs),
      );
    }
    return Promise.all(tasks);
  };

  const resolveStaleFallback = (item: SourceFetchResult): SourceFetchResult => {
    if (item.status !== 'failed') return item;
    const prev = options.db.getSourceSnapshot(item.source);
    const snapshotBooks = parseSnapshotBooks(prev?.snapshotJson);
    if (!snapshotBooks) {
      return {
        ...item,
        books: [],
        status: 'failed',
        errorMessage: null,
      };
    }
    return {
      source: item.source,
      books: snapshotBooks,
      status: 'stale',
      errorMessage: null,
      attributionUrl: item.attributionUrl || prev?.attributionUrl || SOURCE_ATTRIBUTION_URLS[item.source],
      publicationDate: prev?.publicationDate ?? item.publicationDate ?? null,
    };
  };

  return {
    async load() {
      const now = clock();
      if (cached && now < cached.expiresAt) {
        return { feeds: cached.feeds, fetchedAt: cached.fetchedAt };
      }
      if (inflight) {
        return inflight;
      }
      inflight = (async () => {
        try {
          const rawFeeds = await (options.fetchFeeds ?? fetchDefaultFeeds)();
          const feeds = rawFeeds.map(resolveStaleFallback);
          const fetchedAt = clock();
          const hasFreshSource = feeds.some((feed) => feed.status === 'ready' || feed.status === 'empty');
          const hasStaleSource = feeds.some((feed) => feed.status === 'stale');
          if (hasFreshSource) {
            cached = { feeds, fetchedAt, expiresAt: fetchedAt + ttlMs };
          } else if (hasStaleSource) {
            cached = { feeds, fetchedAt, expiresAt: fetchedAt + staleTtlMs };
          }
          return { feeds, fetchedAt };
        } finally {
          inflight = null;
        }
      })();
      return inflight;
    },
  };
}

/**
 * Projects public chart feeds strictly through one listener's visible books
 * and private preferences/votes/listening history.
 */
export function buildListenerCharts(
  feeds: ReadonlyArray<SourceFetchResult>,
  books: ReadonlyArray<Pick<Book, 'id' | 'title' | 'author'>>,
  state: ReturnType<typeof resolveScoutVotes>,
  now: number,
  fetchedAt: number,
): ListenerChartsResponse {
  const { preferences, progress, scout: scoutVotes, votes, fromScout } = state;

  const finishedIds = new Set<string>();
  const finishedAuthors = new Set<string>();
  const bookAuthorById = new Map<string, string>();
  for (const book of books) {
    if (book.author?.trim()) {
      bookAuthorById.set(book.id, normalizeTerm(book.author));
    }
  }
  for (const row of progress) {
    if (row.isFinished || row.progress >= 0.9) {
      finishedIds.add(row.bookId);
    }
    const signal = deriveImplicitSignal(row, now);
    if (signal?.verdict === 'finished') {
      const author = bookAuthorById.get(row.bookId);
      if (author) finishedAuthors.add(author);
    }
  }

  const ownedByWork = new Map<string, string[]>();
  const unknownAuthorTitles = new Set<string>();
  const unknownAuthorFinishedTitles = new Set<string>();
  for (const book of books) {
    if (book.author?.trim()) {
      if (losesLetters(book.title) || losesLetters(book.author)) continue;
      const key = workKey(book.title, book.author);
      if (key) {
        const list = ownedByWork.get(key) ?? [];
        list.push(book.id);
        ownedByWork.set(key, list);
      }
    } else if (!losesLetters(book.title)) {
      const normTitle = normalizeForMatching(book.title);
      unknownAuthorTitles.add(normTitle);
      if (finishedIds.has(book.id)) {
        unknownAuthorFinishedTitles.add(normTitle);
      }
    }
  }

  const favoriteAuthors = new Set(preferences.authors.map(normalizeTerm));
  const authorScores = new Map<string, number>();
  for (const vote of votes) {
    if (!vote.bookId || fromScout.has(vote.bookId)) continue;
    const author = bookAuthorById.get(vote.bookId);
    if (author) {
      authorScores.set(author, (authorScores.get(author) ?? 0) + (vote.verdict === 'accepted' ? 1 : -1));
    }
  }

  const rejectedWorks = new Set<string>();
  for (const vote of scoutVotes) {
    const author = normalizeTerm(vote.author);
    if (author) {
      authorScores.set(author, (authorScores.get(author) ?? 0) + (vote.verdict === 'accepted' ? 1 : -1));
    }
    if (vote.verdict === 'rejected' && !losesLetters(vote.title) && !losesLetters(vote.author)) {
      rejectedWorks.add(vote.work);
    }
  }

  const byId = new Map<ChartSourceId, SourceFetchResult>();
  for (const feed of feeds) {
    if (feed.status === 'not-configured') continue;
    byId.set(feed.source, feed);
  }

  const sources: ListenerChartSource[] = [];
  for (const sourceId of SOURCE_ORDER) {
    const feed = byId.get(sourceId);
    if (!feed) continue;

    const status: ListenerChartSource['status'] =
      feed.status === 'failed'
        ? 'unavailable'
        : feed.status === 'ready' || feed.status === 'stale' || feed.status === 'empty'
          ? feed.status
          : 'unavailable';

    const seenWorks = new Set<string>();
    const chartBooks: ListenerChartBook[] = [];
    for (const raw of feed.books) {
      const title = raw.title.trim();
      const author = raw.author.trim();
      if (!title || !author) continue;
      const unsafeKey = losesLetters(title) || losesLetters(author);
      const key = unsafeKey ? `raw:${normalizeTerm(title)}|${normalizeTerm(author)}` : workKey(title, author);
      if (!key || seenWorks.has(key)) continue;
      if (!unsafeKey && rejectedWorks.has(key)) continue;
      seenWorks.add(key);

      const normTitle = normalizeForMatching(title);
      const matchedIds = unsafeKey ? [] : (ownedByWork.get(key) ?? []);
      const inLibrary = matchedIds.length > 0 || (!unsafeKey && unknownAuthorTitles.has(normTitle));
      const finished =
        matchedIds.some((bookId) => finishedIds.has(bookId)) ||
        (!unsafeKey && unknownAuthorFinishedTitles.has(normTitle));
      const normAuthor = normalizeTerm(author);

      const note = favoriteAuthors.has(normAuthor)
        ? 'Favorite author'
        : (authorScores.get(normAuthor) ?? 0) > 0
          ? 'You liked this author'
          : !authorScores.has(normAuthor) && finishedAuthors.has(normAuthor)
            ? 'You listened to this author'
            : null;

      chartBooks.push({
        rank: chartBooks.length + 1,
        title,
        author,
        coverUrl: safeHttpsUrl(raw.coverUrl),
        description: sanitizeDescription(raw.description),
        storeUrl: safeHttpsUrl(raw.sourceUrl),
        inLibrary,
        finished,
        note,
      });
    }

    const effectiveStatus: ListenerChartSource['status'] =
      status === 'ready' && chartBooks.length === 0 ? 'empty' : status;

    sources.push({
      id: sourceId,
      label: SOURCE_LABELS[sourceId],
      status: effectiveStatus,
      attributionUrl: safeHttpsUrl(feed.attributionUrl) ?? '',
      publicationDate: feed.publicationDate ?? null,
      books: status === 'unavailable' ? [] : chartBooks,
    });
  }

  return { fetchedAt, sources };
}
