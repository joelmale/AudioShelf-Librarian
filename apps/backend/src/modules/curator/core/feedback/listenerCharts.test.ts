import { describe, expect, it, vi } from 'vitest';
import type { SourceFetchResult } from '../../../librarian/services/bestsellers.js';
import { CuratorDb } from '../db.js';
import { externalBookKey } from '../externalKey.js';
import { resolveScoutVotes } from './listenerScout.js';
import {
  buildListenerCharts,
  createListenerChartsProvider,
  safeHttpsUrl,
  sanitizeDescription,
} from './listenerCharts.js';
import type { Book } from '../types.js';

function makeBook(overrides: Partial<Book> & { id: string; title: string }): Book {
  return {
    author: 'Default Author',
    series: null,
    seriesSequence: null,
    genres: ['Fiction'],
    durationSeconds: 3600,
    publishedYear: 2024,
    description: null,
    coverPath: null,
    absAddedAt: 1,
    lastSyncedAt: 1,
    ...overrides,
  };
}

function makeFeed(overrides: Partial<SourceFetchResult> & { source: SourceFetchResult['source'] }): SourceFetchResult {
  return {
    books: [],
    status: 'ready',
    errorMessage: null,
    attributionUrl: 'https://example.com/chart',
    publicationDate: null,
    ...overrides,
  };
}

describe('listenerCharts sanitization helpers', () => {
  it('permits only clean https URLs up to 2048 chars', () => {
    expect(safeHttpsUrl('https://books.apple.com/us/audiobook/id123')).toBe('https://books.apple.com/us/audiobook/id123');
    expect(safeHttpsUrl('http://insecure.example.com/book')).toBeNull();
    expect(safeHttpsUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpsUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(safeHttpsUrl('https://user:pass@example.com/book')).toBeNull();
    expect(safeHttpsUrl('not-a-url')).toBeNull();
    expect(safeHttpsUrl('https://example.com/' + 'a'.repeat(2050))).toBeNull();
    expect(safeHttpsUrl(null)).toBeNull();
  });

  it('strips HTML tags, collapses whitespace, and caps description length', () => {
    expect(sanitizeDescription('<p>A <b>thrilling</b>\n\n tale.</p>')).toBe('A thrilling tale.');
    expect(sanitizeDescription('   ')).toBeNull();
    const long = 'Word '.repeat(100);
    const cleaned = sanitizeDescription(long)!;
    expect(cleaned.length).toBeLessThanOrEqual(320);
    expect(cleaned.endsWith('…')).toBe(true);
  });
});

describe('createListenerChartsProvider', () => {
  it('caches within TTL, deduplicates concurrent calls, and uses read-only stale snapshot fallback', async () => {
    const db = new CuratorDb(':memory:');
    try {
      db.saveSourceSnapshot({
        source: 'audible',
        status: 'ready',
        lastSuccessAt: 1000,
        lastAttemptAt: 1000,
        errorMessage: null,
        attributionUrl: 'https://www.audible.com/charts/best',
        publicationDate: '2026-12-01',
        itemCount: 1,
        snapshotJson: JSON.stringify([
          {
            id: 'aud-1',
            title: 'Cached Tide',
            author: 'Ocean Writer',
            coverUrl: 'https://m.media-amazon.com/cover.jpg',
            description: 'Stored chart blurb',
            source: 'audible',
            sourceUrl: 'https://www.audible.com/pd/B000000001',
          },
        ]),
        updatedAt: 1000,
      });

      let now = 5_000;
      const fetchFeeds = vi.fn(async () => [
        makeFeed({
          source: 'audible',
          status: 'failed',
          errorMessage: 'Internal socket secret error',
          attributionUrl: 'https://www.audible.com/charts/best',
        }),
        makeFeed({
          source: 'apple',
          status: 'ready',
          attributionUrl: 'https://books.apple.com/us/charts/audiobooks',
          books: [
            {
              id: 'app-1',
              title: 'Fresh Harbor',
              author: 'Bay Author',
              coverUrl: 'https://is1-ssl.mzstatic.com/cover.jpg',
              description: '',
              source: 'apple',
              sourceUrl: 'https://books.apple.com/us/audiobook/id42',
            },
          ],
        }),
      ]);

      const provider = createListenerChartsProvider({
        db,
        fetchFeeds,
        ttlMs: 30_000,
        now: () => now,
      });

      // Concurrent requests share one upstream call.
      const [first, second] = await Promise.all([provider.load(), provider.load()]);
      expect(fetchFeeds).toHaveBeenCalledTimes(1);
      expect(first.feeds).toEqual(second.feeds);

      const audible = first.feeds.find((f) => f.source === 'audible')!;
      expect(audible.status).toBe('stale');
      expect(audible.errorMessage).toBeNull();
      expect(audible.books[0]?.title).toBe('Cached Tide');
      expect(audible.publicationDate).toBe('2026-12-01');

      // Within TTL returns cached data without refetching.
      now += 10_000;
      await provider.load();
      expect(fetchFeeds).toHaveBeenCalledTimes(1);

      // Past TTL refetches.
      now += 25_000;
      await provider.load();
      expect(fetchFeeds).toHaveBeenCalledTimes(2);
    } finally {
      db.close();
    }
  });

  it('does not cache when every source fails without a snapshot', async () => {
    const db = new CuratorDb(':memory:');
    try {
      const fetchFeeds = vi.fn(async () => [
        makeFeed({ source: 'audible', status: 'failed', errorMessage: 'Upstream boom' }),
      ]);
      const provider = createListenerChartsProvider({ db, fetchFeeds, ttlMs: 60_000, now: () => 10_000 });

      const first = await provider.load();
      expect(first.feeds[0]?.status).toBe('failed');
      expect(first.feeds[0]?.errorMessage).toBeNull();

      await provider.load();
      expect(fetchFeeds).toHaveBeenCalledTimes(2);
    } finally {
      db.close();
    }
  });
});

describe('buildListenerCharts', () => {
  it('filters hidden Scout works, scopes ownership/finished per listener, ranks notes, dedupes, and omits not-configured', () => {
    const db = new CuratorDb(':memory:');
    try {
      const now = Date.now();
      const books = [
        makeBook({ id: 'owned-1', title: 'Owned Book', author: 'Known Author' }),
        makeBook({ id: 'fin-1', title: 'Finished Book', author: 'Heard Author' }),
        makeBook({ id: 'liked-1', title: 'Earlier Book', author: 'Liked Author' }),
        makeBook({ id: 'no-author', title: 'Mystery Title', author: null }),
      ];
      const store = db.listener('https://abs.test', 'u1');
      store.change({
        type: 'preferences',
        preferences: {
          genres: [],
          authors: ['Fav Author'],
          avoid: [],
          hideFinished: false,
        },
      }, now);
      store.sync(
        [
          {
            bookId: 'fin-1',
            progress: 1,
            isFinished: true,
            startedAt: now - 3600_000,
            finishedAt: now,
            timeListening: 3600,
            lastPlayedAt: now,
            updatedAt: now,
          },
        ],
        [],
        now,
      );
      store.change({ type: 'vote', bookId: 'liked-1', verdict: 'accepted' }, now);

      const scoutSlate = store.scout.issue(
        [
          {
            providerId: 77,
            title: 'Hidden Book',
            author: 'Skip Author',
            genre: 'Mystery',
            durationSeconds: 3600,
            work: externalBookKey('Hidden Book', 'Skip Author'),
            score: 1,
            reason: 'Catalog match',
            verdict: null,
          },
        ],
        now,
      );
      store.scout.vote(scoutSlate.slateId, 77, 'rejected', now);

      const state = resolveScoutVotes(
        books,
        store.read(new Set(books.map((b) => b.id))),
        store.scout.votes(),
      );

      const feeds: SourceFetchResult[] = [
        makeFeed({
          source: 'nyt-fiction',
          status: 'not-configured',
          errorMessage: 'NYT Books API key is not configured in Settings',
        }),
        makeFeed({
          source: 'apple',
          status: 'ready',
          attributionUrl: 'https://books.apple.com/us/charts/audiobooks',
          books: [
            { id: '1', title: 'Hidden Book', author: 'Skip Author', coverUrl: '', description: '', source: 'apple' },
            { id: '2', title: 'Owned Book (Unabridged)', author: 'Known Author', coverUrl: 'http://bad.test/c.jpg', description: '<b>Nice</b>', source: 'apple', sourceUrl: 'javascript:alert(1)' },
            { id: '3', title: 'Owned Book', author: 'Known Author', coverUrl: '', description: 'Duplicate edition', source: 'apple' },
            { id: '4', title: 'Finished Book', author: 'Heard Author', coverUrl: 'https://cdn.example.com/a.jpg', description: '', source: 'apple', sourceUrl: 'https://books.apple.com/us/audiobook/id4' },
            { id: '5', title: 'New From Fav', author: 'Fav Author', coverUrl: '', description: '', source: 'apple' },
            { id: '6', title: 'New From Liked', author: 'Liked Author', coverUrl: '', description: '', source: 'apple' },
            { id: '7', title: 'New From Heard', author: 'Heard Author', coverUrl: '', description: '', source: 'apple' },
            { id: '8', title: 'Mystery Title', author: 'Some Author', coverUrl: '', description: '', source: 'apple' },
          ],
        }),
        makeFeed({
          source: 'audible',
          status: 'failed',
          errorMessage: 'Internal stack trace',
          attributionUrl: 'https://www.audible.com/charts/best',
        }),
      ];

      const result = buildListenerCharts(feeds, books, state, now, now);
      expect(result.sources.map((s) => s.id)).toEqual(['audible', 'apple']);

      const audible = result.sources[0]!;
      expect(audible.status).toBe('unavailable');
      expect(audible.books).toEqual([]);
      expect(JSON.stringify(result)).not.toContain('Internal stack trace');
      expect(JSON.stringify(result)).not.toContain('not configured');

      const apple = result.sources[1]!;
      expect(apple.status).toBe('ready');
      expect(apple.books.map((b) => b.title)).toEqual([
        'Owned Book (Unabridged)',
        'Finished Book',
        'New From Fav',
        'New From Liked',
        'New From Heard',
        'Mystery Title',
      ]);
      expect(apple.books.map((b) => b.rank)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(apple.books[0]).toMatchObject({
        inLibrary: true,
        finished: false,
        coverUrl: null,
        storeUrl: null,
        description: 'Nice',
      });
      expect(apple.books[1]).toMatchObject({
        inLibrary: true,
        finished: true,
        coverUrl: 'https://cdn.example.com/a.jpg',
        storeUrl: 'https://books.apple.com/us/audiobook/id4',
        note: 'You listened to this author',
      });
      expect(apple.books[2]?.note).toBe('Favorite author');
      expect(apple.books[3]?.note).toBe('You liked this author');
      expect(apple.books[4]?.note).toBe('You listened to this author');
      expect(apple.books[5]?.inLibrary).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe('listenerCharts edge cases and hardening', () => {
  it('uses short staleTtlMs backoff when all sources are stale, resets inflight on rejection, and handles malformed snapshots', async () => {
    const db = new CuratorDb(':memory:');
    try {
      db.saveSourceSnapshot({
        source: 'audible',
        status: 'ready',
        lastSuccessAt: 1000,
        lastAttemptAt: 1000,
        errorMessage: null,
        attributionUrl: 'https://www.audible.com/charts/best',
        publicationDate: '2026-12-01',
        itemCount: 1,
        snapshotJson: JSON.stringify([{ id: '1', title: 'Stale Book', author: 'Old Author', coverUrl: '', description: '', source: 'audible' }]),
        updatedAt: 1000,
      });
      db.saveSourceSnapshot({
        source: 'apple',
        status: 'ready',
        lastSuccessAt: 1000,
        lastAttemptAt: 1000,
        errorMessage: null,
        attributionUrl: 'https://books.apple.com/us/charts/audiobooks',
        publicationDate: null,
        itemCount: 1,
        snapshotJson: '{not-json',
        updatedAt: 1000,
      });

      let now = 10_000;
      let shouldThrow = false;
      const fetchFeeds = vi.fn(async () => {
        if (shouldThrow) throw new Error('boom');
        return [
          makeFeed({ source: 'audible', status: 'failed' }),
          makeFeed({ source: 'apple', status: 'failed' }),
        ];
      });
      const provider = createListenerChartsProvider({
        db,
        fetchFeeds,
        ttlMs: 30 * 60_000,
        staleTtlMs: 60_000,
        now: () => now,
      });

      const first = await provider.load();
      expect(first.feeds.find((f) => f.source === 'audible')?.status).toBe('stale');
      expect(first.feeds.find((f) => f.source === 'apple')?.status).toBe('failed');

      // Within staleTtlMs (60s) uses cached stale fallback.
      now += 30_000;
      await provider.load();
      expect(fetchFeeds).toHaveBeenCalledTimes(1);

      // Past staleTtlMs (60s) retries even though fresh ttlMs (30m) has not elapsed.
      now += 31_000;
      shouldThrow = true;
      await expect(provider.load()).rejects.toThrow('boom');
      expect(fetchFeeds).toHaveBeenCalledTimes(2);

      // inflight is reset after rejection so subsequent call retries cleanly.
      shouldThrow = false;
      await provider.load();
      expect(fetchFeeds).toHaveBeenCalledTimes(3);
    } finally {
      db.close();
    }
  });

  it('decodes HTML entities, strips unclosed tags, and truncates without splitting surrogate pairs', () => {
    expect(sanitizeDescription('Tom &amp; Jerry &#39;s &ldquo;Tale&rdquo; <script>alert(1)')).toBe('Tom & Jerry \'s “Tale”');
    expect(safeHttpsUrl('https://user@example.com/book')).toBeNull();
    expect(safeHttpsUrl('https://:pass@example.com/book')).toBeNull();
    const emojiText = '😀'.repeat(350);
    const truncated = sanitizeDescription(emojiText)!;
    expect(Array.from(truncated)).toHaveLength(320);
    expect(truncated.endsWith('…')).toBe(true);
    // No unpaired surrogate halves.
    expect(truncated).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });

  it('prevents mixed-script collisions, preserves unknown-author finished status, and enforces author-vote tie rules', () => {
    const db = new CuratorDb(':memory:');
    try {
      const now = Date.now();
      const books = [
        makeBook({ id: 'no-author-fin', title: 'Anonymous Classic', author: null }),
        makeBook({ id: 'tie-up', title: 'Tie Up', author: 'Mixed Author' }),
        makeBook({ id: 'tie-down', title: 'Tie Down', author: 'Mixed Author' }),
        makeBook({ id: 'heard-mixed', title: 'Heard Mixed', author: 'Mixed Author' }),
        makeBook({ id: 'rej-heard', title: 'Rej Heard', author: 'Disliked Author' }),
        makeBook({ id: 'jp-1', title: '東京 Vol 1', author: '作家' }),
      ];
      const store = db.listener('https://abs.test', 'u2');
      store.sync(
        [
          { bookId: 'no-author-fin', progress: 1, isFinished: true, startedAt: now - 1000, finishedAt: now, timeListening: 1000, lastPlayedAt: now, updatedAt: now },
          { bookId: 'heard-mixed', progress: 1, isFinished: true, startedAt: now - 1000, finishedAt: now, timeListening: 1000, lastPlayedAt: now, updatedAt: now },
          { bookId: 'rej-heard', progress: 1, isFinished: true, startedAt: now - 1000, finishedAt: now, timeListening: 1000, lastPlayedAt: now, updatedAt: now },
        ],
        [],
        now,
      );
      store.change({ type: 'vote', bookId: 'tie-up', verdict: 'accepted' }, now);
      store.change({ type: 'vote', bookId: 'tie-down', verdict: 'rejected' }, now);
      store.change({ type: 'vote', bookId: 'rej-heard', verdict: 'rejected' }, now);

      const state = resolveScoutVotes(books, store.read(new Set(books.map((b) => b.id))), store.scout.votes());
      const result = buildListenerCharts(
        [
          makeFeed({
            source: 'apple',
            status: 'ready',
            books: [
              { id: '1', title: 'Anonymous Classic', author: 'Anyone', coverUrl: '', description: '', source: 'apple' },
              { id: '2', title: 'New Mixed', author: 'Mixed Author', coverUrl: '', description: '', source: 'apple' },
              { id: '3', title: 'New Disliked', author: 'Disliked Author', coverUrl: '', description: '', source: 'apple' },
              { id: '4', title: '大阪 Vol 1', author: '別作家', coverUrl: '', description: '', source: 'apple' },
            ],
          }),
        ],
        books,
        state,
        now,
        now,
      );

      const list = result.sources[0]!.books;
      expect(list[0]).toMatchObject({ title: 'Anonymous Classic', inLibrary: true, finished: true });
      // Net 0 explicit score still overrides implicit finished listening.
      expect(list[1]).toMatchObject({ title: 'New Mixed', note: null });
      expect(list[2]).toMatchObject({ title: 'New Disliked', note: null });
      // Mixed-script entry must not collide with unrelated owned non-Latin book.
      expect(list[3]).toMatchObject({ title: '大阪 Vol 1', inLibrary: false, finished: false });
    } finally {
      db.close();
    }
  });
});
