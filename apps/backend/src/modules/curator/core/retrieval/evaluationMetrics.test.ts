import { describe, expect, it } from 'vitest';

import type { Book, BookTag, TagCategory, TagSource } from '../types.js';
import {
  comparePersonalizationImpact,
  detectDuplicateEditions,
  detectHardFilterViolations,
  detectSeriesOrderMistakes,
  evaluateRankingConfigurations,
  measureAuthorDiversity,
  measureRelevanceMetrics,
  type HardFilterSpec,
} from './evaluationMetrics.js';

function makeBook(overrides: Partial<Book> & { id: string }): Book {
  return {
    title: overrides.id,
    author: 'Author One',
    series: null,
    seriesSequence: null,
    durationSeconds: 36000,
    publishedYear: 2020,
    genres: ['Fiction'],
    description: 'Description',
    coverPath: null,
    absAddedAt: 1,
    lastSyncedAt: 1,
    ...overrides,
  };
}

function makeTag(
  bookId: string,
  tag: string,
  category: TagCategory = 'genre',
  source: TagSource = 'vocab',
  id = 1
): BookTag {
  return { id, bookId, tag, category, confidence: 0.9, taggedAt: 1, source };
}

describe('detectHardFilterViolations', () => {
  it('returns zero violations when no hard filters are configured', () => {
    const result = detectHardFilterViolations([makeBook({ id: 'b1' })], new Map(), undefined);
    expect(result).toEqual({ violationCount: 0, violations: [] });
  });

  it('returns zero violations for compliant books', () => {
    const book = makeBook({
      id: 'b1',
      author: 'Jane Doe',
      durationSeconds: 10 * 3600,
      publishedYear: 1975,
      series: null,
    });
    const tags = new Map<string, BookTag[]>([
      ['b1', [makeTag('b1', 'fantasy', 'genre', 'vocab', 1), makeTag('b1', 'time-travel', 'theme', 'vocab', 2)]],
    ]);
    const result = detectHardFilterViolations([book], tags, {
      author: 'jane',
      allTags: [{ tag: 'fantasy', category: 'genre' }],
      anyTags: [{ tag: 'time-travel' }, { tag: 'ai', category: 'theme' }],
      excludeTags: [{ tag: 'chosen-one', category: 'trope' }],
      trustedOnly: true,
      minDurationHours: 5,
      maxDurationHours: 12,
      series: 'standalone',
      publishedFrom: 1970,
      publishedTo: 1979,
    });
    expect(result.violationCount).toBe(0);
  });

  it.each<readonly [string, Book, BookTag[], HardFilterSpec, string]>([
    [
      'author mismatch',
      makeBook({ id: 'b1', author: 'Other Writer' }),
      [],
      { author: 'Jane' },
      'author',
    ],
    [
      'null author',
      makeBook({ id: 'b1', author: null }),
      [],
      { author: 'Jane' },
      'author',
    ],
    [
      'missing allTags',
      makeBook({ id: 'b1' }),
      [makeTag('b1', 'mystery', 'genre')],
      { allTags: [{ tag: 'fantasy', category: 'genre' }] },
      'allTags',
    ],
    [
      'trustedOnly rejects llm-open allTags',
      makeBook({ id: 'b1' }),
      [makeTag('b1', 'time-travel', 'trope', 'llm-open')],
      { allTags: [{ tag: 'time-travel' }], trustedOnly: true },
      'allTags',
    ],
    [
      'missing anyTags',
      makeBook({ id: 'b1' }),
      [makeTag('b1', 'space-opera', 'genre')],
      { anyTags: [{ tag: 'first-contact', category: 'theme' }, { tag: 'ai', category: 'theme' }] },
      'anyTags',
    ],
    [
      'excludeTags catches vocab',
      makeBook({ id: 'b1' }),
      [makeTag('b1', 'chosen-one', 'trope', 'vocab')],
      { excludeTags: [{ tag: 'chosen-one', category: 'trope' }] },
      'excludeTags',
    ],
    [
      'excludeTags catches llm-open even when trustedOnly is true',
      makeBook({ id: 'b1' }),
      [makeTag('b1', 'time-travel', 'trope', 'llm-open')],
      { excludeTags: [{ tag: 'time-travel' }], trustedOnly: true },
      'excludeTags',
    ],
    [
      'below minDurationHours',
      makeBook({ id: 'b1', durationSeconds: 2 * 3600 }),
      [],
      { minDurationHours: 5 },
      'minDurationHours',
    ],
    [
      'null duration fails maxDurationHours',
      makeBook({ id: 'b1', durationSeconds: null }),
      [],
      { maxDurationHours: 12 },
      'maxDurationHours',
    ],
    [
      'exceeds maxDurationHours',
      makeBook({ id: 'b1', durationSeconds: 13 * 3600 }),
      [],
      { maxDurationHours: 12 },
      'maxDurationHours',
    ],
    [
      'in-series fails standalone',
      makeBook({ id: 'b1', series: 'Saga', seriesSequence: 1 }),
      [],
      { series: 'standalone' },
      'series',
    ],
    [
      'standalone fails in-series',
      makeBook({ id: 'b1', series: null }),
      [],
      { series: 'in-series' },
      'series',
    ],
    [
      'published before publishedFrom',
      makeBook({ id: 'b1', publishedYear: 1960 }),
      [],
      { publishedFrom: 1970 },
      'publishedFrom',
    ],
    [
      'null publishedYear fails publishedTo',
      makeBook({ id: 'b1', publishedYear: null }),
      [],
      { publishedTo: 1979 },
      'publishedTo',
    ],
    [
      'published after publishedTo',
      makeBook({ id: 'b1', publishedYear: 1980 }),
      [],
      { publishedTo: 1979 },
      'publishedTo',
    ],
  ])('detects %s', (_label, book, tags, hardFilters, expectedRule) => {
    const map = new Map<string, BookTag[]>([[book.id, tags]]);
    const report = detectHardFilterViolations([book], map, hardFilters);
    expect(report.violationCount).toBe(1);
    expect(report.violations[0]!.rule).toBe(expectedRule);
    expect(report.violations[0]!.rank).toBe(1);
  });
});

describe('detectDuplicateEditions', () => {
  it('detects normalized title/author duplicates as confirmed even when IDs are missing or match', () => {
    const books = [
      makeBook({ id: 'a', title: 'Salt & Alibi', author: 'Élodie Penn', asin: 'B0SAME' }),
      makeBook({ id: 'b', title: 'Distinct Book', author: 'Other Author' }),
      makeBook({ id: 'c', title: 'salt and alibi', author: 'Other' }),
      makeBook({ id: 'd', title: 'Salt & Alibi (Unabridged)', author: 'Elodie Penn', asin: 'B0SAME' }),
    ];
    const report = detectDuplicateEditions(books, 5);
    expect(report.duplicateCount).toBe(1);
    expect(report.confirmedCount).toBe(1);
    expect(report.maybeCount).toBe(0);
    expect(report.pairs[0]).toMatchObject({
      firstBookId: 'a',
      firstRank: 1,
      secondBookId: 'd',
      secondRank: 4,
      confidence: 'confirmed',
      matchedSignals: ['normalized-title-author', 'asin'],
      reason: 'normalized-title-author',
    });
  });

  it('detects normalized title/author duplicates as confirmed with missing IDs and upgrades maybe to confirmed', () => {
    const missingIdBooks = [
      makeBook({ id: 'm1', title: 'Quiet Harbor', author: 'A. Writer', asin: null, isbn: null }),
      makeBook({ id: 'm2', title: 'Quiet Harbor (Abridged)', author: 'A. Writer', asin: null, isbn: null }),
    ];
    const missingIdReport = detectDuplicateEditions(missingIdBooks, 5);
    expect(missingIdReport.duplicateCount).toBe(1);
    expect(missingIdReport.confirmedCount).toBe(1);
    expect(missingIdReport.maybeCount).toBe(0);
    expect(missingIdReport.pairs[0]).toMatchObject({
      confidence: 'confirmed',
      matchedSignals: ['normalized-title-author'],
    });

    // Rank 3 shares ISBN with rank 1 (maybe) AND title/author with rank 2 (confirmed) -> must pick confirmed.
    const upgradeBooks = [
      makeBook({ id: 'u1', title: 'Different Title', author: 'Other', isbn: '9780000000001' }),
      makeBook({ id: 'u2', title: 'Target Book', author: 'Same Author', isbn: null }),
      makeBook({ id: 'u3', title: 'Target Book (Unabridged)', author: 'Same Author', isbn: '9780000000001' }),
    ];
    const upgradeReport = detectDuplicateEditions(upgradeBooks, 5);
    expect(upgradeReport.duplicateCount).toBe(1);
    expect(upgradeReport.maybeCount).toBe(0);
    expect(upgradeReport.pairs[0]).toMatchObject({
      firstBookId: 'u2',
      secondBookId: 'u3',
      confidence: 'confirmed',
      matchedSignals: ['normalized-title-author'],
    });
  });

  it('flags ASIN and ISBN collisions on distinct titles as maybe and deduplicates canonical pairs', () => {
    const books = [
      makeBook({ id: 'asin-1', title: 'Title Alpha', author: 'One', asin: 'B0123-XYZ' }),
      makeBook({ id: 'asin-2', title: 'Title Beta', author: 'Two', asin: 'b0123xyz' }),
      makeBook({ id: 'isbn-1', title: 'Title Gamma', author: 'Three', isbn: '978-0-123456-78-9' }),
      makeBook({ id: 'isbn-2', title: 'Title Delta', author: 'Four', isbn: '9780123456789' }),
    ];
    const report = detectDuplicateEditions(books, 5);
    expect(report.duplicateCount).toBe(0);
    expect(report.confirmedCount).toBe(0);
    expect(report.maybeCount).toBe(2);
    expect(report.pairs.map((pair) => pair.reason)).toEqual(['asin', 'isbn']);
    expect(report.pairs.every((pair) => pair.confidence === 'maybe')).toBe(true);

    // Degenerate repeated book IDs must not repeat the same canonical pair.
    const degenerate = [
      makeBook({ id: 'a', title: 'Same', author: 'Author' }),
      makeBook({ id: 'b', title: 'Same (Unabridged)', author: 'Author' }),
      makeBook({ id: 'a', title: 'Same', author: 'Author' }),
      makeBook({ id: 'b', title: 'Same (Unabridged)', author: 'Author' }),
    ];
    expect(detectDuplicateEditions(degenerate, 5).pairs).toHaveLength(1);
  });

  it('ignores duplicate editions beyond topN boundary', () => {
    const books = [
      makeBook({ id: '1', title: 'One', author: 'A' }),
      makeBook({ id: '2', title: 'Two', author: 'B' }),
      makeBook({ id: '3', title: 'Three', author: 'C' }),
      makeBook({ id: '4', title: 'Four', author: 'D' }),
      makeBook({ id: '5', title: 'Five', author: 'E' }),
      makeBook({ id: '6', title: 'One (Unabridged)', author: 'A' }),
    ];
    expect(detectDuplicateEditions(books, 5)).toEqual({
      duplicateCount: 0,
      confirmedCount: 0,
      maybeCount: 0,
      pairs: [],
    });
    expect(detectDuplicateEditions(books, 6).duplicateCount).toBe(1);
  });

  it('handles distinct works and non-Latin titles without throwing', () => {
    const books = [
      makeBook({ id: 'jp-1', title: '三体', author: '劉慈欣' }),
      makeBook({ id: 'jp-2', title: 'こころ', author: '夏目漱石' }),
    ];
    expect(detectDuplicateEditions(books, 5)).toEqual({
      duplicateCount: 0,
      confirmedCount: 0,
      maybeCount: 0,
      pairs: [],
    });
  });
});

describe('detectSeriesOrderMistakes', () => {
  it('flags non-entry starting point when no volumes are completed', () => {
    const books = [
      makeBook({ id: 'standalone', series: null, seriesSequence: null }),
      makeBook({ id: 'b17', title: 'Book 17', series: 'Long Series', seriesSequence: 17 }),
    ];
    const report = detectSeriesOrderMistakes(books, { topN: 5 });
    expect(report.mistakeCount).toBe(1);
    expect(report.mistakes[0]).toMatchObject({
      bookId: 'b17',
      rank: 2,
      reason: 'non-entry-starting-point',
      expectedNextSequence: 1,
    });
  });

  it('clears book 2 and flags skipped book 4 when book 1 is completed', () => {
    const completed = [makeBook({ id: 's1', series: 'Harbor', seriesSequence: 1 })];
    const ranked = [
      makeBook({ id: 's2', series: 'Harbor', seriesSequence: 2 }),
      makeBook({ id: 's4', series: 'Harbor', seriesSequence: 4 }),
    ];
    const report = detectSeriesOrderMistakes(ranked, { topN: 5, completedBooks: completed });
    expect(report.mistakeCount).toBe(1);
    expect(report.mistakes[0]).toMatchObject({
      bookId: 's4',
      reason: 'skipped-prior-volumes',
      expectedNextSequence: 3,
    });
  });

  it('uses floor(completedMax) + 1 after a fractional novella', () => {
    const completed = [makeBook({ id: 's1.5', series: 'Harbor', seriesSequence: 1.5 })];
    const ranked = [
      makeBook({ id: 's2', series: 'Harbor', seriesSequence: 2 }),
      makeBook({ id: 's3', series: 'Harbor', seriesSequence: 3 }),
    ];
    const report = detectSeriesOrderMistakes(ranked, { topN: 5, completedBooks: completed });
    expect(report.mistakes).toEqual([]);
  });

  it('skips episodic series (including out-of-order pairs) while still flagging strict sequential series', () => {
    const ranked = [
      makeBook({ id: 'kw10', title: 'Tropical Swap', series: 'Key West Capers', seriesSequence: 10 }),
      makeBook({ id: 'kw2', title: 'Scavenger Reef', series: 'Key West Capers', seriesSequence: 2 }),
      makeBook({ id: 'ev4', title: 'The Swarm', series: 'Enderverse', seriesSequence: 4 }),
    ];
    const report = detectSeriesOrderMistakes(ranked, {
      topN: 5,
      episodicSeries: ['key west capers'],
    });
    expect(report.mistakeCount).toBe(1);
    expect(report.mistakes[0]).toMatchObject({
      bookId: 'ev4',
      reason: 'non-entry-starting-point',
      expectedNextSequence: 1,
    });
  });

  it('flags a later volume outranking an earlier volume within top-N', () => {
    const ranked = [
      makeBook({ id: 's3', series: 'Kestrel', seriesSequence: 3 }),
      makeBook({ id: 's1', series: 'Kestrel', seriesSequence: 1 }),
    ];
    const report = detectSeriesOrderMistakes(ranked, { topN: 5 });
    expect(report.mistakes.some((item) => item.reason === 'later-volume-outranks-earlier')).toBe(true);
    expect(report.mistakes.some((item) => item.reason === 'non-entry-starting-point')).toBe(true);
  });
});

describe('measureAuthorDiversity', () => {
  it('computes diversity ratio and repeated author counts while ignoring null authors', () => {
    const books = [
      makeBook({ id: '1', author: 'Marlowe Penn' }),
      makeBook({ id: '2', author: 'marlowe penn ' }),
      makeBook({ id: '3', author: 'Nora Halcyon' }),
      makeBook({ id: '4', author: null }),
    ];
    const result = measureAuthorDiversity(books, 5);
    expect(result).toEqual({
      evaluatedCount: 4,
      knownAuthorCount: 3,
      uniqueAuthors: 2,
      diversityRatio: 0.6667,
      maxBooksBySingleAuthor: 2,
      repeatedAuthors: [{ author: 'Marlowe Penn', count: 2, bookIds: ['1', '2'] }],
    });
  });

  it('returns ratio 1 for empty list or all-null authors', () => {
    expect(measureAuthorDiversity([], 5).diversityRatio).toBe(1);
    expect(measureAuthorDiversity([makeBook({ id: '1', author: null })], 5).diversityRatio).toBe(1);
  });
});

describe('measureRelevanceMetrics', () => {
  it('returns pending null metrics when no judgments exist', () => {
    const result = measureRelevanceMetrics(['a', 'b', 'c'], undefined, { topN: 5 });
    expect(result).toEqual({
      status: 'pending-human-judgment',
      topN: 5,
      relevanceAt5: null,
      ndcgAt5: null,
      precisionAt5: null,
      firstAppealingRank: null,
      mrr: null,
      unjudgedInTop5: 3,
    });
  });

  it('computes exact Relevance@5, NDCG@5, Precision@5, first appealing rank, and MRR', () => {
    const grades = { a: 0 as const, b: 2 as const, c: 3 as const, d: 1 as const };
    const result = measureRelevanceMetrics(['a', 'b', 'c', 'd', 'unjudged'], grades, {
      topN: 5,
      judgmentSource: 'human-reviewed',
    });
    expect(result.status).toBe('human-reviewed');
    expect(result.relevanceAt5).toBeCloseTo(6 / 5, 4);
    expect(result.precisionAt5).toBeCloseTo(2 / 5, 4);
    expect(result.firstAppealingRank).toBe(2);
    expect(result.mrr).toBe(0.5);
    expect(result.unjudgedInTop5).toBe(1);
    const expectedDcg =
      (2 ** 0 - 1) / Math.log2(2) +
      (2 ** 2 - 1) / Math.log2(3) +
      (2 ** 3 - 1) / Math.log2(4) +
      (2 ** 1 - 1) / Math.log2(5) +
      (2 ** 0 - 1) / Math.log2(6);
    const expectedIdcg =
      (2 ** 3 - 1) / Math.log2(2) +
      (2 ** 2 - 1) / Math.log2(3) +
      (2 ** 1 - 1) / Math.log2(4) +
      (2 ** 0 - 1) / Math.log2(5);
    expect(result.ndcgAt5).toBeCloseTo(expectedDcg / expectedIdcg, 4);
  });

  it('supports 0.5-step grades with exact non-ideal Relevance@5, Precision@5, and NDCG@5 math', () => {
    const grades = { a: 0.5 as const, b: 2 as const, c: 1.5 as const, d: 1 as const, e: 0 as const };
    const result = measureRelevanceMetrics(['a', 'b', 'c', 'd', 'e'], grades, {
      topN: 5,
      judgmentSource: 'human-reviewed',
    });
    const expectedDcg =
      (2 ** 0.5 - 1) / Math.log2(2) +
      (2 ** 2 - 1) / Math.log2(3) +
      (2 ** 1.5 - 1) / Math.log2(4) +
      (2 ** 1 - 1) / Math.log2(5) +
      (2 ** 0 - 1) / Math.log2(6);
    const expectedIdcg =
      (2 ** 2 - 1) / Math.log2(2) +
      (2 ** 1.5 - 1) / Math.log2(3) +
      (2 ** 1 - 1) / Math.log2(4) +
      (2 ** 0.5 - 1) / Math.log2(5) +
      (2 ** 0 - 1) / Math.log2(6);
    expect(result.relevanceAt5).toBeCloseTo(1.0, 4);
    expect(result.precisionAt5).toBeCloseTo(0.2, 4);
    expect(result.firstAppealingRank).toBe(2);
    expect(result.mrr).toBe(0.5);
    expect(result.ndcgAt5).toBeCloseTo(expectedDcg / expectedIdcg, 4);
  });

  it('returns null ndcgAt5 and null firstAppealingRank when all graded books score 0', () => {
    const result = measureRelevanceMetrics(['a', 'b'], { a: 0, b: 0 }, { topN: 5 });
    expect(result.ndcgAt5).toBeNull();
    expect(result.firstAppealingRank).toBeNull();
    expect(result.mrr).toBe(0);
  });
});

describe('comparePersonalizationImpact', () => {
  it('computes overlap, jaccard, top-1 change, rank shifts, and detects mismatched pools', () => {
    const samePool = comparePersonalizationImpact(['a', 'b', 'c'], ['b', 'a', 'd'], {
      queryId: 'q1',
      baselineConfigId: 'base',
      personalizedConfigId: 'pers',
      topN: 3,
      baselineCandidateIds: ['a', 'b', 'c', 'd'],
      personalizedCandidateIds: ['a', 'b', 'c', 'd'],
      baselineRelevance: measureRelevanceMetrics(['a', 'b', 'c'], { a: 2, b: 3, c: 1, d: 3 }, { topN: 3 }),
      personalizedRelevance: measureRelevanceMetrics(['b', 'a', 'd'], { a: 2, b: 3, c: 1, d: 3 }, { topN: 3 }),
    });
    expect(samePool.sameCandidatePool).toBe(true);
    expect(samePool.top1Changed).toBe(true);
    expect(samePool.topNOverlapCount).toBe(2);
    expect(samePool.topNJaccard).toBe(0.5);
    expect(samePool.changedPositionsCount).toBe(3);
    expect(samePool.meanAbsRankShift).toBe(1);
    expect(samePool.relevanceAt5Delta).toBeCloseTo(0.6667, 3);

    const diffPool = comparePersonalizationImpact(['a', 'b'], ['a', 'c'], {
      queryId: 'q2',
      baselineConfigId: 'base',
      personalizedConfigId: 'pers',
      baselineCandidateIds: ['a', 'b'],
      personalizedCandidateIds: ['a', 'c'],
    });
    expect(diffPool.sameCandidatePool).toBe(false);
  });
});

describe('evaluateRankingConfigurations', () => {
  it('throws when snapshot has no embeddings for the configured model', () => {
    expect(() =>
      evaluateRankingConfigurations({
        snapshot: { books: [makeBook({ id: 'b1' })], tags: [], embeddings: [] },
        queryFile: {
          version: 1,
          embeddingModel: 'missing-model',
          topK: 5,
          weightGrid: [{ semantic: 1, tag: 0, reception: 0 }],
          queries: [{ id: 'q1', query: 'test', queryVector: [1, 0] }],
        },
        configs: [
          {
            id: 'only',
            label: 'Only',
            weights: { semantic: 1, tag: 0, reception: 0, taste: 0 },
            useReceptionPrior: false,
            useTastePrior: false,
          },
        ],
      })
    ).toThrow('snapshot has no embeddings for model missing-model');
  });

  it('throws when query vector dimension mismatches stored embeddings', () => {
    expect(() =>
      evaluateRankingConfigurations({
        snapshot: {
          books: [makeBook({ id: 'b1' })],
          tags: [],
          embeddings: [{ bookId: 'b1', model: 'm', cardHash: 'h', vector: Float32Array.from([1, 0]) }],
        },
        queryFile: {
          version: 1,
          embeddingModel: 'm',
          topK: 5,
          weightGrid: [{ semantic: 1, tag: 0, reception: 0 }],
          queries: [{ id: 'q1', query: 'test', queryVector: [1, 0, 0] }],
        },
        configs: [
          {
            id: 'only',
            label: 'Only',
            weights: { semantic: 1, tag: 0, reception: 0, taste: 0 },
            useReceptionPrior: false,
            useTastePrior: false,
          },
        ],
      })
    ).toThrow('wrong query vector dimension for q1');
  });

  it('reports inactive taste profile when feedback is empty and derives completedBooks from progress', () => {
    const report = evaluateRankingConfigurations({
      snapshot: {
        books: [
          makeBook({ id: 's1', series: 'Saga', seriesSequence: 1 }),
          makeBook({ id: 's2', series: 'Saga', seriesSequence: 2 }),
          makeBook({ id: 's4', series: 'Saga', seriesSequence: 4 }),
        ],
        tags: [],
        embeddings: [
          { bookId: 's1', model: 'm', cardHash: 'h1', vector: Float32Array.from([1, 0]) },
          { bookId: 's2', model: 'm', cardHash: 'h2', vector: Float32Array.from([0.9, 0.1]) },
          { bookId: 's4', model: 'm', cardHash: 'h4', vector: Float32Array.from([0.8, 0.2]) },
        ],
      },
      queryFile: {
        version: 1,
        embeddingModel: 'm',
        topK: 5,
        weightGrid: [{ semantic: 1, tag: 0, reception: 0 }],
        queries: [{ id: 'q1', query: 'saga', queryVector: [1, 0] }],
      },
      configs: [
        {
          id: 'semantic',
          label: 'Semantic',
          weights: { semantic: 1, tag: 0, reception: 0, taste: 0 },
          useReceptionPrior: false,
          useTastePrior: true,
        },
      ],
      progress: [
        {
          bookId: 's1',
          progress: 1,
          isFinished: true,
          startedAt: 1,
          finishedAt: 2,
          timeListening: 3600,
          lastPlayedAt: 2,
          updatedAt: 2,
        },
      ],
    });
    expect(report.tasteProfileSummary).toEqual({
      active: false,
      modeCount: 0,
      positiveCount: 0,
      negativeCount: 0,
    });
    expect(report.configs[0]!.queries[0]!.automated.seriesOrderMistakes.mistakes).toMatchObject([
      { bookId: 's4', reason: 'skipped-prior-volumes', expectedNextSequence: 3 },
    ]);
  });
});

describe('effective standalone hard-filter violation detection', () => {
  it('accepts self-titled standalones and flags self-titled Book 1s when multiBookSeries is provided', () => {
    const solo = makeBook({ id: 'solo', title: 'Solaris', series: 'Solaris', seriesSequence: null });
    const dune1 = makeBook({ id: 'dune-1', title: 'Dune', series: 'Dune', seriesSequence: null });
    const dune2 = makeBook({ id: 'dune-2', title: 'Dune Messiah', series: 'Dune', seriesSequence: 2 });
    const tags = new Map<string, BookTag[]>();
    const multiBookSeries = new Set(['dune']);

    // Even when rankedBooks omits dune-2, explicit multiBookSeries catches dune-1.
    const standaloneReport = detectHardFilterViolations([solo, dune1], tags, { series: 'standalone' }, multiBookSeries);
    expect(standaloneReport.violations.map((v) => v.bookId)).toEqual(['dune-1']);

    const inSeriesReport = detectHardFilterViolations([solo, dune1, dune2], tags, { series: 'in-series' }, multiBookSeries);
    expect(inSeriesReport.violations.map((v) => v.bookId)).toEqual(['solo']);
  });
});
