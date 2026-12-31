import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CuratorDb } from '../db.js';
import type { Book } from '../types.js';
import { EmbeddingStore } from './embeddings.js';
import { composeBookCardFromDb } from './bookCard.js';
import { FIXTURE_BOOKS, FIXTURE_NOW, fixtureBook, seedFixtureLibrary } from './fixtures/library.js';
import { stubEmbed } from './fixtures/stubEmbedder.js';
import { DEFAULT_WEIGHTS, rankBooks, type PreferredTag, type RankedBook } from './ranker.js';

const tempDirs: string[] = [];
let db: CuratorDb;

beforeEach(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audioshelf-ranker-'));
  tempDirs.push(dir);
  db = new CuratorDb(path.join(dir, 'test.db'));
  seedFixtureLibrary(db);
});

afterEach(() => {
  db.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** Every seeded fixture book, keyed by id. */
function allBooksById(): Map<string, Book> {
  return new Map(db.queryBooks({ limit: 500 }).books.map((b) => [b.id, b]));
}

/** Look up specific fixture books by id, in the order requested. */
function pickBooks(ids: readonly string[]): Book[] {
  const byId = allBooksById();
  return ids.map((id) => {
    const book = byId.get(id);
    if (!book) throw new Error(`expected a seeded book for ${id}`);
    return book;
  });
}

/** Compose + embed a fixture book's card through the real bookCard/stubEmbed
 *  pipeline (never a hand-rolled vector), so the vector is exactly what
 *  production would produce for it. `skipIds` simulates a book that was
 *  never embedded. */
function buildRealisticStore(skipIds: ReadonlySet<string> = new Set()): EmbeddingStore {
  const entries = FIXTURE_BOOKS.filter((b) => !skipIds.has(b.id)).map((b) => {
    const card = composeBookCardFromDb(db, b.id);
    if (!card) throw new Error(`expected a card for ${b.id}`);
    return { bookId: b.id, model: 'stub', cardHash: card.hash, vector: stubEmbed(card.text) };
  });
  return new EmbeddingStore(entries);
}

function ids(results: readonly RankedBook[]): string[] {
  return results.map((r) => r.book.id);
}

describe('rankBooks', () => {
  it('semantic-only: no preferred tags, ranks the vibe-cluster fixture books by cosine', () => {
    const store = buildRealisticStore();
    const candidates = pickBooks(FIXTURE_BOOKS.map((b) => b.id));

    const results = rankBooks({ candidates, queryVector: stubEmbed('melancholic coastal autumn'), store }, db);

    expect(results).toHaveLength(candidates.length);
    const byId = new Map(results.map((r) => [r.book.id, r]));
    // fx-01 matches all three facets, fx-02 is missing autumn, fx-03 is missing melancholic.
    expect(byId.get('fx-01')!.components.semantic).toBeGreaterThan(byId.get('fx-02')!.components.semantic);
    expect(byId.get('fx-02')!.components.semantic).toBeGreaterThan(byId.get('fx-03')!.components.semantic);
    expect(results[0]!.book.id).toBe('fx-01');

    // No preferredTags supplied at all -> tag component is 0 for every book.
    for (const r of results) expect(r.components.tag).toBe(0);
  });

  it('tag-only: no query vector, semantic contributes 0 and tag ordering follows confidence', () => {
    const preferredTags: PreferredTag[] = [
      { tag: 'melancholic', category: 'mood' },
      { tag: 'coastal-town', category: 'setting' },
      { tag: 'autumn', category: 'setting' },
    ];
    const candidates = pickBooks(FIXTURE_BOOKS.map((b) => b.id));

    const results = rankBooks({ candidates, preferredTags }, db);

    for (const r of results) expect(r.components.semantic).toBe(0);
    expect(results[0]!.book.id).toBe('fx-01');
    expect(results[0]!.components.tag).toBeGreaterThan(0);

    const fx01 = results.find((r) => r.book.id === 'fx-01')!;
    // fx-01 carries all three; ordering exactly matches the confidence-weighted formula.
    expect(fx01.matchedTags).toEqual(['autumn', 'coastal-town', 'melancholic']);
  });

  it('blend changes the winner versus either signal alone', () => {
    // Three hand-controlled books on a 2D toy embedding space (exact cosine
    // arithmetic, not the fixture library's lexical overlap) plus one
    // controlled tag each, so every component below is an exact, predictable
    // number instead of an emergent property of the stub embedder.
    //   A (fx-06): semantic 1.0, tag 0    (wins on semantic alone)
    //   B (fx-19): semantic 0.0, tag 1.0  (wins on tag alone)
    //   C (fx-29): semantic 0.8, tag 0.8  (strong on both, wins the blend)
    db.replaceBookTags('fx-19', [{ tag: 'blend-test', category: 'theme', confidence: 1.0, source: 'vocab' }], FIXTURE_NOW);
    db.replaceBookTags('fx-29', [{ tag: 'blend-test', category: 'theme', confidence: 0.8, source: 'vocab' }], FIXTURE_NOW);

    const candidates = pickBooks(['fx-06', 'fx-19', 'fx-29']);
    const store = new EmbeddingStore([
      { bookId: 'fx-06', model: 'test', cardHash: 'h1', vector: new Float32Array([1, 0]) },
      { bookId: 'fx-19', model: 'test', cardHash: 'h2', vector: new Float32Array([0, 1]) },
      { bookId: 'fx-29', model: 'test', cardHash: 'h3', vector: new Float32Array([4, 3]) }, // normalizes to [0.8, 0.6]
    ]);
    const queryVector = new Float32Array([1, 0]);
    const preferredTags: PreferredTag[] = [{ tag: 'blend-test', category: 'theme' }];

    const semanticOnly = rankBooks(
      { candidates, queryVector, store, preferredTags, weights: { semantic: 1, tag: 0, reception: 0 } },
      db
    );
    const tagOnly = rankBooks(
      { candidates, queryVector, store, preferredTags, weights: { semantic: 0, tag: 1, reception: 0 } },
      db
    );
    const blended = rankBooks({ candidates, queryVector, store, preferredTags }, db); // DEFAULT_WEIGHTS

    expect(ids(semanticOnly)).toEqual(['fx-06', 'fx-29', 'fx-19']); // A, C, B
    expect(ids(tagOnly)).toEqual(['fx-19', 'fx-29', 'fx-06']); // B, C, A
    // C wins the blend outright — a winner neither pure ranking picked.
    expect(ids(blended)[0]).toBe('fx-29');
    expect(ids(blended)[0]).not.toBe(ids(semanticOnly)[0]);
    expect(ids(blended)[0]).not.toBe(ids(tagOnly)[0]);
  });

  it('llm-open tags are weighted below trusted ones by the documented factor', () => {
    // fx-07 carries time-travel as llm-open (confidence 0.6); fx-11 carries
    // the same tag as vocab (confidence 0.75) — see fixtures/library.ts's
    // "Provenance pairing" note.
    expect(fixtureBook('fx-07').tags.find((t) => t.tag === 'time-travel')!.source).toBe('llm-open');
    expect(fixtureBook('fx-11').tags.find((t) => t.tag === 'time-travel')!.source).toBe('vocab');

    const candidates = pickBooks(['fx-07', 'fx-11']);
    const results = rankBooks({ candidates, preferredTags: [{ tag: 'time-travel', category: 'trope' }] }, db);

    const fx07 = results.find((r) => r.book.id === 'fx-07')!;
    const fx11 = results.find((r) => r.book.id === 'fx-11')!;
    // 0.6 * 0.5 (llm-open factor) = 0.3; 0.75 * 1 (vocab, full weight) = 0.75.
    expect(fx07.components.tag).toBeCloseTo(0.3, 10);
    expect(fx11.components.tag).toBeCloseTo(0.75, 10);
    expect(results[0]!.book.id).toBe('fx-11');
  });

  it('softExcludeTags demote a book without removing it from the results', () => {
    // fx-07 carries genre:science-fiction (0.85, vocab) and genre:thriller
    // (0.88, vocab).
    const candidates = pickBooks(['fx-07']);
    const preferredTags: PreferredTag[] = [{ tag: 'science-fiction', category: 'genre' }];
    const softExcludeTags: PreferredTag[] = [{ tag: 'thriller', category: 'genre' }];

    const withoutExclude = rankBooks({ candidates, preferredTags }, db);
    const withExclude = rankBooks({ candidates, preferredTags, softExcludeTags }, db);

    // Never removed — both calls still return the one candidate.
    expect(ids(withoutExclude)).toEqual(['fx-07']);
    expect(ids(withExclude)).toEqual(['fx-07']);

    expect(withoutExclude[0]!.components.tag).toBeCloseTo(0.85, 10);
    // 0.85 (preferred) - 0.88 (excluded) would be negative; clamped to the floor, 0.
    expect(withExclude[0]!.components.tag).toBe(0);
  });

  it('softExcludeTags only partially demote a book that partially matches the excluded facets', () => {
    // fx-16 "Nine Missed Calls" carries thriller (0.86, vocab) and horror
    // (0.72, llm-open) — matching only one of two soft-excluded tags at full
    // strength keeps some of the preferred-tag score intact.
    const candidates = pickBooks(['fx-16']);
    const preferredTags: PreferredTag[] = [{ tag: 'thriller', category: 'genre' }];
    const softExcludeTags: PreferredTag[] = [{ tag: 'dread', category: 'mood' }]; // 0.85, vocab

    const results = rankBooks({ candidates, preferredTags, softExcludeTags }, db);
    // preferred: 0.86; excluded: 0.85 -> clamp(0.86 - 0.85, 0, 1) = 0.01, not 0 and not 0.86.
    expect(results[0]!.components.tag).toBeCloseTo(0.01, 10);
  });

  it('unknown reception is neutral: a null prior does not rank below a poor one, all else equal', () => {
    const candidates = pickBooks(['fx-04', 'fx-05', 'fx-19']);
    const priors = new Map<string, number>([
      ['fx-05', 0.1], // poor
      ['fx-19', 1.5], // out of range, clamps to 1
      // fx-04 intentionally absent -> null
    ]);

    const results = rankBooks({ candidates, receptionPrior: (book) => priors.get(book.id) ?? null }, db);
    const byId = new Map(results.map((r) => [r.book.id, r]));

    expect(byId.get('fx-04')!.components.reception).toBe(0.5); // neutral, not 0
    expect(byId.get('fx-05')!.components.reception).toBeCloseTo(0.1, 10);
    expect(byId.get('fx-19')!.components.reception).toBe(1); // clamped

    // All else equal (no queryVector, no preferredTags): the neutral book
    // must not rank below the poor one.
    const rankOf = (id: string) => results.findIndex((r) => r.book.id === id);
    expect(rankOf('fx-04')).toBeLessThan(rankOf('fx-05'));
  });

  it('unknown reception is neutral even when receptionPrior is omitted entirely', () => {
    const candidates = pickBooks(['fx-04', 'fx-05']);
    const results = rankBooks({ candidates }, db);
    for (const r of results) expect(r.components.reception).toBe(0.5);
  });

  it('normalisation invariance: adding more (unmatched) preferred tags shrinks, never inflates, the tag score', () => {
    const candidates = pickBooks(['fx-01']);
    const exact: PreferredTag[] = [
      { tag: 'melancholic', category: 'mood' },
      { tag: 'coastal-town', category: 'setting' },
      { tag: 'autumn', category: 'setting' },
    ];
    // Same three matching tags, plus five fx-01 does not carry.
    const padded: PreferredTag[] = [
      ...exact,
      { tag: 'space-opera', category: 'genre' },
      { tag: 'horror', category: 'genre' },
      { tag: 'cozy', category: 'mood' },
      { tag: 'found-family', category: 'theme' },
      { tag: 'relentless', category: 'pacing' },
    ];

    const exactResult = rankBooks({ candidates, preferredTags: exact }, db)[0]!;
    const paddedResult = rankBooks({ candidates, preferredTags: padded }, db)[0]!;

    expect(exactResult.components.tag).toBeGreaterThan(0);
    expect(exactResult.components.tag).toBeLessThanOrEqual(1);
    expect(paddedResult.components.tag).toBeLessThan(exactResult.components.tag);
    expect(paddedResult.components.tag).toBeGreaterThanOrEqual(0);
  });

  it('a candidate absent from the embedding store is never dropped, just scored 0 semantically', () => {
    const store = buildRealisticStore(new Set(['fx-01']));
    expect(store.has('fx-01')).toBe(false);

    const candidates = pickBooks(['fx-01', 'fx-02']);
    const results = rankBooks({ candidates, queryVector: stubEmbed('melancholic coastal autumn'), store }, db);

    expect(results).toHaveLength(2);
    const fx01 = results.find((r) => r.book.id === 'fx-01')!;
    expect(fx01.components.semantic).toBe(0);
  });

  it('deterministic tiebreak: equal scores sort by book.id codepoint ASC, regardless of input order', () => {
    // No queryVector, no preferredTags/softExcludeTags, no receptionPrior:
    // every candidate scores an identical constant (weights.reception * 0.5).
    const forward = pickBooks(FIXTURE_BOOKS.map((b) => b.id));
    const reversed = [...forward].reverse();

    const forwardResult = rankBooks({ candidates: forward }, db);
    const reversedResult = rankBooks({ candidates: reversed }, db);

    const expectedIds = FIXTURE_BOOKS.map((b) => b.id)
      .slice()
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    expect(ids(forwardResult)).toEqual(expectedIds);
    expect(ids(reversedResult)).toEqual(expectedIds);
  });

  it('empty candidates returns an empty result without touching the db or throwing', () => {
    const results = rankBooks({ candidates: [] }, db);
    expect(results).toEqual([]);
  });

  it('DEFAULT_WEIGHTS matches the documented, justified values', () => {
    // `taste: 0` is load-bearing, not incidental: personalization is opt-in,
    // so an install with no feedback ranks exactly as it did before Phase 5.
    expect(DEFAULT_WEIGHTS).toEqual({ semantic: 0.55, tag: 0.35, reception: 0.1, taste: 0 });
  });
});

describe('mood synonym alignment without denominator inflation', () => {
  it('credits mood:philosophical for mood:meditative at 0.85 without diluting exact matches or crossing categories', () => {
    const db = new CuratorDb(':memory:');
    try {
      const exact = { id: 'exact', title: 'Exact', author: null, series: null, seriesSequence: null, durationSeconds: null, publishedYear: null, genres: [], description: null, coverPath: null, absAddedAt: null, lastSyncedAt: 1 };
      const syn = { ...exact, id: 'syn', title: 'Synonym' };
      const both = { ...exact, id: 'both', title: 'Both' };
      const wrongCat = { ...exact, id: 'wrong', title: 'Wrong Category' };
      const openSyn = { ...exact, id: 'open-syn', title: 'Open Synonym' };
      for (const b of [exact, syn, both, wrongCat, openSyn]) db.upsertBook(b);

      db.replaceBookTags('exact', [{ tag: 'meditative', category: 'mood', confidence: 1, source: 'vocab' }], 1);
      db.replaceBookTags('syn', [{ tag: 'philosophical', category: 'mood', confidence: 1, source: 'vocab' }], 1);
      db.replaceBookTags('both', [
        { tag: 'meditative', category: 'mood', confidence: 1, source: 'vocab' },
        { tag: 'philosophical', category: 'mood', confidence: 1, source: 'vocab' },
      ], 1);
      db.replaceBookTags('wrong', [{ tag: 'philosophical', category: 'genre', confidence: 1, source: 'vocab' }], 1);
      db.replaceBookTags('open-syn', [{ tag: 'philosophical', category: 'mood', confidence: 1, source: 'llm-open' }], 1);

      const ranked = rankBooks(
        {
          candidates: [exact, syn, both, wrongCat, openSyn],
          preferredTags: [{ tag: 'meditative', category: 'mood', weight: 1 }],
          weights: { semantic: 0, tag: 1, reception: 0, taste: 0 },
        },
        db,
      );

      const byId = new Map(ranked.map((r) => [r.book.id, r]));
      expect(byId.get('exact')!.components.tag).toBeCloseTo(1, 6);
      expect(byId.get('both')!.components.tag).toBeCloseTo(1, 6);
      expect(byId.get('syn')!.components.tag).toBeCloseTo(0.85, 6);
      expect(byId.get('syn')!.matchedTags).toEqual(['philosophical']);
      expect(byId.get('open-syn')!.components.tag).toBeCloseTo(0.425, 6);
      expect(byId.get('wrong')!.components.tag).toBe(0);

      // Unqualified query tag still must NOT credit non-mood category synonyms.
      const unqualified = rankBooks(
        {
          candidates: [wrongCat, syn],
          preferredTags: [{ tag: 'meditative', weight: 1 }],
          weights: { semantic: 0, tag: 1, reception: 0, taste: 0 },
        },
        db,
      );
      const unqById = new Map(unqualified.map((r) => [r.book.id, r]));
      expect(unqById.get('wrong')!.components.tag).toBe(0);
      expect(unqById.get('syn')!.components.tag).toBeCloseTo(0.85, 6);

      // Multiple synonyms pick the highest-value match without double counting.
      const multiSyn = { ...exact, id: 'multi-syn', title: 'Multi Syn' };
      db.upsertBook(multiSyn);
      db.replaceBookTags('multi-syn', [
        { tag: 'reflective', category: 'mood', confidence: 0.4, source: 'vocab' },
        { tag: 'philosophical', category: 'mood', confidence: 0.9, source: 'vocab' },
      ], 1);
      const multiRanked = rankBooks(
        {
          candidates: [multiSyn],
          preferredTags: [{ tag: 'meditative', category: 'mood', weight: 1 }],
          softExcludeTags: [{ tag: 'meditative', category: 'mood', weight: 0.5 }],
          weights: { semantic: 0, tag: 1, reception: 0, taste: 0 },
        },
        db,
      );
      expect(multiRanked[0]!.matchedTags).toEqual(['philosophical']);
      expect(multiRanked[0]!.components.tag).toBe(0);
    } finally {
      db.close();
    }
  });
});

describe('rankBooks opt-in diversity and seriesOrder', () => {
  function seedCustomBook(overrides: Partial<Book> & Pick<Book, 'id' | 'title'>): Book {
    const book: Book = {
      author: null,
      series: null,
      seriesSequence: null,
      durationSeconds: null,
      publishedYear: null,
      genres: [],
      description: null,
      coverPath: null,
      absAddedAt: null,
      lastSyncedAt: FIXTURE_NOW,
      ...overrides,
    };
    db.upsertBook(book);
    return book;
  }

  it('omitting diversity and seriesOrder preserves baseline ordering and scores', () => {
    const a1 = seedCustomBook({ id: 'a1', title: 'A1', author: 'Author A', series: 'Saga', seriesSequence: 2 });
    const a2 = seedCustomBook({ id: 'a2', title: 'A2', author: 'Author A', series: 'Saga', seriesSequence: 3 });
    const b1 = seedCustomBook({ id: 'b1', title: 'B1', author: 'Author B', series: null, seriesSequence: null });
    const store = new EmbeddingStore([
      { bookId: 'a1', model: 'm', cardHash: 'h1', vector: new Float32Array([1, 0]) },
      { bookId: 'a2', model: 'm', cardHash: 'h2', vector: new Float32Array([0.99, Math.sqrt(1 - 0.99 * 0.99)]) },
      { bookId: 'b1', model: 'm', cardHash: 'h3', vector: new Float32Array([0.96, Math.sqrt(1 - 0.96 * 0.96)]) },
    ]);

    const results = rankBooks(
      { candidates: [a1, a2, b1], queryVector: new Float32Array([1, 0]), store },
      db
    );
    expect(ids(results)).toEqual(['a1', 'a2', 'b1']);
  });

  it('diversity spreads repeated authors and series without dropping candidates or altering scores', () => {
    const a1 = seedCustomBook({ id: 'a1', title: 'A1', author: 'Author A', series: 'Saga', seriesSequence: 1 });
    const a2 = seedCustomBook({ id: 'a2', title: 'A2', author: 'Author A', series: 'Saga', seriesSequence: 2 });
    const a3 = seedCustomBook({ id: 'a3', title: 'A3', author: 'Author A', series: 'Other', seriesSequence: 1 });
    const b1 = seedCustomBook({ id: 'b1', title: 'B1', author: 'Author B', series: 'Saga', seriesSequence: 3 });
    const c1 = seedCustomBook({ id: 'c1', title: 'C1', author: 'Author C', series: null, seriesSequence: null });
    const store = new EmbeddingStore([
      { bookId: 'a1', model: 'm', cardHash: 'h1', vector: new Float32Array([1, 0]) },
      { bookId: 'a2', model: 'm', cardHash: 'h2', vector: new Float32Array([0.98, Math.sqrt(1 - 0.98 * 0.98)]) },
      { bookId: 'a3', model: 'm', cardHash: 'h3', vector: new Float32Array([0.97, Math.sqrt(1 - 0.97 * 0.97)]) },
      { bookId: 'b1', model: 'm', cardHash: 'h4', vector: new Float32Array([0.96, Math.sqrt(1 - 0.96 * 0.96)]) },
      { bookId: 'c1', model: 'm', cardHash: 'h5', vector: new Float32Array([0.95, Math.sqrt(1 - 0.95 * 0.95)]) },
    ]);
    const candidates = [a1, a2, a3, b1, c1];
    const baseline = rankBooks({ candidates, queryVector: new Float32Array([1, 0]), store }, db);
    const diversified = rankBooks(
      {
        candidates,
        queryVector: new Float32Array([1, 0]),
        store,
        diversity: { authorPenalty: 0.05, seriesPenalty: 0.07, windowSize: 5 },
      },
      db
    );

    expect(diversified).toHaveLength(candidates.length);
    // Author C (no author/series conflict) jumps ahead of Author A and Saga duplicates.
    // Then a3 (authorPenalty 0.05) beats b1 (seriesPenalty 0.07) because seriesPenalty > authorPenalty.
    expect(ids(diversified)).toEqual(['a1', 'c1', 'a3', 'b1', 'a2']);
    // Honest base scores remain intact (never overwritten by the diversity penalty).
    const baseScores = new Map(baseline.map((r) => [r.book.id, r.score]));
    for (const r of diversified) expect(r.score).toBe(baseScores.get(r.book.id));
  });

  it('diversity.episodicSeries exempts episodic series from series repetition penalty', () => {
    const e1 = seedCustomBook({ id: 'e1', title: 'E1', author: 'Author 1', series: 'Key West Capers', seriesSequence: 1 });
    const e2 = seedCustomBook({ id: 'e2', title: 'E2', author: 'Author 2', series: 'key west capers', seriesSequence: 2 });
    const s1 = seedCustomBook({ id: 's1', title: 'S1', author: 'Author 3', series: null, seriesSequence: null });
    const store = new EmbeddingStore([
      { bookId: 'e1', model: 'm', cardHash: 'h1', vector: new Float32Array([1, 0]) },
      { bookId: 'e2', model: 'm', cardHash: 'h2', vector: new Float32Array([0.99, Math.sqrt(1 - 0.99 * 0.99)]) },
      { bookId: 's1', model: 'm', cardHash: 'h3', vector: new Float32Array([0.95, Math.sqrt(1 - 0.95 * 0.95)]) },
    ]);

    const results = rankBooks(
      {
        candidates: [e1, e2, s1],
        queryVector: new Float32Array([1, 0]),
        store,
        diversity: { authorPenalty: 0, seriesPenalty: 0.07, episodicSeries: ['Key West Capers'] },
      },
      db
    );
    expect(ids(results)).toEqual(['e1', 'e2', 's1']);
  });

  it('seriesOrder favors Book 1 for unstarted series, next unread for started series, and exempts episodic series', () => {
    const b1 = seedCustomBook({ id: 's-1', title: 'Book 1', series: 'Chronicle', seriesSequence: 1 });
    const b2 = seedCustomBook({ id: 's-2', title: 'Book 2', series: 'Chronicle', seriesSequence: 2 });
    const b3 = seedCustomBook({ id: 's-3', title: 'Book 3', series: 'Chronicle', seriesSequence: 3 });
    const b0 = seedCustomBook({ id: 's-0', title: 'Prequel', series: 'Chronicle', seriesSequence: 0.5 });
    const b4 = seedCustomBook({ id: 's-4', title: 'Book 4', series: 'Chronicle', seriesSequence: 4 });
    const ep = seedCustomBook({ id: 'ep-9', title: 'Ep 9', series: 'Discworld', seriesSequence: 9 });

    const unstarted = rankBooks(
      {
        candidates: [b3, b0, b1, ep],
        seriesOrder: { entryBonus: 0.015, lateEntryPenalty: 0.035, episodicSeries: ['discworld'] },
      },
      db
    );
    // All equal base scores (0.05): Book 1 gets +0.015 (0.065), prequel & episodic stay 0.05, Book 3 gets -0.035 (0.015).
    expect(ids(unstarted)).toEqual(['s-1', 'ep-9', 's-0', 's-3']);

    const started = rankBooks(
      {
        candidates: [b1, b2, b3, b4],
        seriesOrder: {
          entryBonus: 0.015,
          lateEntryPenalty: 0.035,
          completedBooks: [b1, b2],
        },
      },
      db
    );
    // Completed 1 & 2 -> next unread is 3 (+0.015), 1 & 2 are neutral (0), 4 is late (-0.035).
    expect(ids(started)).toEqual(['s-3', 's-1', 's-2', 's-4']);
  });

  it('diversity handles edge cases: windowSize 0, zero/negative/NaN penalties, null authors, and deterministic tiebreaks', () => {
    const a1 = seedCustomBook({ id: 'z-1', title: 'Z1', author: '   ', series: null, seriesSequence: null });
    const a2 = seedCustomBook({ id: 'a-1', title: 'A1', author: 'Same', series: 'S', seriesSequence: null });
    const a3 = seedCustomBook({ id: 'b-1', title: 'B1', author: 'Same', series: 'S', seriesSequence: null });
    const candidates = [a1, a2, a3];

    const zeroWindow = rankBooks({ candidates, diversity: { windowSize: 0 } }, db);
    expect(ids(zeroWindow)).toEqual(['a-1', 'b-1', 'z-1']);

    const zeroPenalty = rankBooks({ candidates, diversity: { authorPenalty: 0, seriesPenalty: 0 } }, db);
    expect(ids(zeroPenalty)).toEqual(['a-1', 'b-1', 'z-1']);

    const negativePenalty = rankBooks(
      { candidates, diversity: { authorPenalty: -1, seriesPenalty: -2 } },
      db
    );
    expect(ids(negativePenalty)).toEqual(['a-1', 'b-1', 'z-1']);

    // Non-finite seriesPenalty falls back to DEFAULT_SERIES_PENALTY (0.07), still spreading series S.
    const nanPenalty = rankBooks(
      { candidates, diversity: { authorPenalty: -1, seriesPenalty: Number.NaN } },
      db
    );
    expect(ids(nanPenalty)).toEqual(['a-1', 'z-1', 'b-1']);

    // Blank authors (`z-1`, `z-2`) are never penalized for matching another blank author.
    const z2 = seedCustomBook({ id: 'z-2', title: 'Z2', author: '', series: null, seriesSequence: null });
    const spread = rankBooks({ candidates: [a1, a2, a3, z2], diversity: { authorPenalty: 0.05, seriesPenalty: 0.07 } }, db);
    expect(ids(spread)).toEqual(['a-1', 'z-1', 'z-2', 'b-1']);
  });

  it('seriesOrder clamps negative/zero/fractional completed sequences and honors episodicSeries on started series', () => {
    const b1 = seedCustomBook({ id: 'sq-1', title: 'Book 1', series: 'Arc', seriesSequence: 1 });
    const b2 = seedCustomBook({ id: 'sq-2', title: 'Book 2', series: 'Arc', seriesSequence: 2 });
    const b3 = seedCustomBook({ id: 'sq-3', title: 'Book 3', series: 'Arc', seriesSequence: 3 });
    const negPrequel = seedCustomBook({ id: 'sq-neg', title: 'Neg', series: 'Arc', seriesSequence: -1 });
    const ep1 = seedCustomBook({ id: 'ep-1', title: 'Ep 1', series: '  Episodic  ', seriesSequence: 1 });
    const ep4 = seedCustomBook({ id: 'ep-4', title: 'Ep 4', series: 'episodic', seriesSequence: 4 });

    // Negative completed sequence clamps to 0 -> next unread is Book 1 (never penalizes Book 1).
    const afterNeg = rankBooks(
      { candidates: [b1, b2], seriesOrder: { completedBooks: [negPrequel] } },
      db
    );
    expect(ids(afterNeg)).toEqual(['sq-1', 'sq-2']);

    // Fractional completed sequence 1.5 -> floor(1.5)+1 = 2.
    const b15 = seedCustomBook({ id: 'sq-15', title: 'Book 1.5', series: 'Arc', seriesSequence: 1.5 });
    const afterFrac = rankBooks(
      { candidates: [b1, b2, b3], seriesOrder: { completedBooks: [b15] } },
      db
    );
    expect(ids(afterFrac)).toEqual(['sq-2', 'sq-1', 'sq-3']);

    // Completed 0 -> floor(0)+1 = 1.
    const b0 = seedCustomBook({ id: 'sq-0', title: 'Book 0', series: 'Arc', seriesSequence: 0 });
    const afterZero = rankBooks(
      { candidates: [b1, b2], seriesOrder: { completedBooks: [b0] } },
      db
    );
    expect(ids(afterZero)).toEqual(['sq-1', 'sq-2']);

    // Episodic series stays neutral even after a completed volume and with whitespace padding.
    const afterEp = rankBooks(
      {
        candidates: [ep1, ep4],
        seriesOrder: { completedBooks: [ep1], episodicSeries: ['  EPISODIC '] },
      },
      db
    );
    expect(afterEp[0]!.score).toBe(afterEp[1]!.score);
    expect(ids(afterEp)).toEqual(['ep-1', 'ep-4']);
  });

  it('diversifyRanked breaks equal effective-score ties by higher raw score before book.id', () => {
    const a1 = seedCustomBook({ id: 't-a1', title: 'A1', author: 'Same', series: null, seriesSequence: null });
    const b1 = seedCustomBook({ id: 't-b1', title: 'B1', author: 'Other', series: null, seriesSequence: null });
    // t-a1: score 1.0, z-a2: score 0.55, t-b1: score 0.50; authorPenalty 0.05 -> z-a2 effective 0.50 === t-b1 effective 0.50.
    // z-a2 has higher raw score (0.55 > 0.50), so it wins the tiebreak even though its id sorts after t-b1.
    const a2Late = seedCustomBook({ id: 'z-a2', title: 'A2 Late', author: 'Same', series: null, seriesSequence: null });
    const results = rankBooks(
      {
        candidates: [a1, a2Late, b1],
        weights: { semantic: 0, tag: 0, reception: 1, taste: 0 },
        receptionPrior: (b) => (b.id === 't-a1' ? 1 : b.id === 'z-a2' ? 0.55 : 0.5),
        diversity: { authorPenalty: 0.05, seriesPenalty: 0 },
      },
      db
    );
    expect(ids(results)).toEqual(['t-a1', 'z-a2', 't-b1']);
  });

  it('seriesOrder clamps final score into [0,1] and ignores non-finite sequences', () => {
    const valid = seedCustomBook({ id: 'v1', title: 'V1', series: 'Saga', seriesSequence: 1 });
    const late = seedCustomBook({ id: 'v3', title: 'V3', series: 'Saga', seriesSequence: 3 });
    const nanSeq = seedCustomBook({ id: 'v2', title: 'V2', series: 'Saga', seriesSequence: Number.NaN });

    const high = rankBooks(
      {
        candidates: [valid, nanSeq],
        weights: { semantic: 0, tag: 0, reception: 1, taste: 0 },
        receptionPrior: () => 1,
        seriesOrder: { entryBonus: 0.5, lateEntryPenalty: 0.5 },
      },
      db
    );
    expect(high.find((r) => r.book.id === 'v1')!.score).toBe(1);
    expect(high.find((r) => r.book.id === 'v2')!.score).toBe(1);

    const low = rankBooks(
      {
        candidates: [late],
        weights: { semantic: 0, tag: 0, reception: 1, taste: 0 },
        receptionPrior: () => 0,
        seriesOrder: { entryBonus: 0.5, lateEntryPenalty: 0.5 },
      },
      db
    );
    expect(low[0]!.score).toBe(0);
  });
});
