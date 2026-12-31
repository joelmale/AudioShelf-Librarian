import { describe, expect, it, vi } from 'vitest';

import type { Book } from '../../types.js';
import { createHardcoverProvider, hardcoverReceptionPrior } from './hardcover.js';

function book(overrides: Partial<Book> = {}): Book {
  return {
    id: 'b1',
    title: 'Leviathan Wakes',
    author: 'James S. A. Corey',
    series: null,
    seriesSequence: null,
    durationSeconds: null,
    publishedYear: null,
    genres: [],
    description: null,
    coverPath: null,
    absAddedAt: null,
    lastSyncedAt: 0,
    ...overrides,
  };
}

function hits(documents: unknown[]): unknown {
  return { data: { search: { results: { hits: documents.map((document) => ({ document })) } } } };
}

function respondWith(body: unknown, init: { ok?: boolean; status?: number } = {}): typeof fetch {
  return vi.fn(async () => ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: async () => body,
  })) as unknown as typeof fetch;
}

const MATCH = {
  title: 'Leviathan Wakes',
  author_names: ['James S. A. Corey'],
  rating: 4.2,
  ratings_count: 900,
  genres: ['Science Fiction'],
  moods: ['adventurous'],
};

describe('createHardcoverProvider', () => {
  it('returns null with no token so the caller omits the provider entirely', () => {
    // A provider that always returned null would cache a genuine 'not-found'
    // against every book and suppress re-lookup once a token is added.
    expect(createHardcoverProvider({ token: '   ' })).toBeNull();
  });

  it('maps a verified hit to subjects and caches the raw response', async () => {
    const raw = hits([MATCH]);
    const provider = createHardcoverProvider({ token: 't' })!;
    const payload = await provider.lookup(book(), respondWith(raw));

    expect(payload?.raw).toEqual(raw);
    expect(payload?.subjects).toEqual(['Science Fiction', 'adventurous']);
  });

  it('never emits entities — Hardcover must not feed the grounding allowlist', async () => {
    const provider = createHardcoverProvider({ token: 't' })!;
    const payload = await provider.lookup(book(), respondWith(hits([MATCH])));
    expect(payload?.entities).toEqual([]);
  });

  it('rejects a search hit for a different book rather than attaching its rating', async () => {
    const provider = createHardcoverProvider({ token: 't' })!;
    const payload = await provider.lookup(
      book(),
      respondWith(hits([{ ...MATCH, title: 'Some Entirely Other Book', author_names: ['Nobody'] }]))
    );
    expect(payload).toBeNull();
  });

  it('reports an empty hit list as not-found, but a non-2xx as an error', async () => {
    const provider = createHardcoverProvider({ token: 't' })!;
    await expect(provider.lookup(book(), respondWith(hits([])))).resolves.toBeNull();
    // Conflating these would cache a transport failure as a permanent answer.
    await expect(provider.lookup(book(), respondWith({}, { ok: false, status: 503 }))).rejects.toThrow(/503/);
  });

  it('exposes no rederive hook, so a re-derive cannot overwrite a verified row', () => {
    const provider = createHardcoverProvider({ token: 't' })!;
    // `raw` is a whole unverified search page, and which hit `matchesBook`
    // accepted is not recoverable from it. Re-deriving from `hits[0]` used to
    // replace a verified row's subjects with an unrelated book's, which then
    // read back as the uniquely-matching hit in `hardcoverFacets` — promoting
    // the wrong book's moods with full confidence. Without the hook,
    // `rederiveFromCache` skips these rows instead of corrupting them.
    expect(provider.rederive).toBeUndefined();
  });
});

describe('hardcoverReceptionPrior', () => {
  it('normalizes a well-rated book onto [0,1]', () => {
    expect(hardcoverReceptionPrior(hits([MATCH]))).toBeCloseTo(0.84);
  });

  it('returns null below the ratings floor rather than trusting a thin average', () => {
    // One enthusiastic friend of the author must not outrank a book with
    // two thousand ratings; null is scored at the ranker's neutral midpoint.
    expect(hardcoverReceptionPrior(hits([{ ...MATCH, rating: 5, ratings_count: 2 }]))).toBeNull();
  });

  it('returns null for a payload with no usable rating', () => {
    expect(hardcoverReceptionPrior(hits([{ ...MATCH, rating: null }]))).toBeNull();
    expect(hardcoverReceptionPrior({})).toBeNull();
  });

  it('unwraps an EnrichmentPayload returned by provider.lookup()', async () => {
    const provider = createHardcoverProvider({ token: 't' })!;
    const payload = await provider.lookup(book(), respondWith(hits([MATCH])));
    expect(payload).not.toBeNull();
    expect(hardcoverReceptionPrior(payload)).toBeCloseTo(0.84);
  });

  it('selects the verified non-first hit in a multi-hit EnrichmentPayload using subjects', async () => {
    const decoys = {
      title: 'Wrong Book',
      author_names: ['Someone Else'],
      rating: 1.5,
      ratings_count: 500,
      genres: ['Romance'],
      moods: ['sweet'],
    };
    const provider = createHardcoverProvider({ token: 't' })!;
    const payload = await provider.lookup(book(), respondWith(hits([decoys, MATCH])));
    expect(payload).not.toBeNull();
    expect(hardcoverReceptionPrior(payload)).toBeCloseTo(0.84);
  });

  it('returns null on an ambiguous multi-hit EnrichmentPayload with tied subjects', () => {
    const otherSameSubjects = {
      ...MATCH,
      rating: 2.0,
      ratings_count: 100,
    };
    const payload = {
      raw: hits([otherSameSubjects, MATCH]),
      entities: [],
      subjects: ['Science Fiction', 'adventurous'],
    };
    expect(hardcoverReceptionPrior(payload)).toBeNull();
  });

  it('handles wrapped { raw } without subjects for single-hit and rejects multi-hit ambiguity', () => {
    expect(hardcoverReceptionPrior({ raw: hits([MATCH]) })).toBeCloseTo(0.84);
    expect(hardcoverReceptionPrior({ raw: hits([MATCH, { ...MATCH, rating: 2.0 }]) })).toBeNull();
    expect(hardcoverReceptionPrior({ raw: hits([]) })).toBeNull();
    expect(hardcoverReceptionPrior({ raw: null })).toBeNull();
  });

  it('clamps out-of-range ratings into [0,1]', () => {
    expect(hardcoverReceptionPrior(hits([{ ...MATCH, rating: 6, ratings_count: 50 }]))).toBe(1);
    expect(hardcoverReceptionPrior(hits([{ ...MATCH, rating: -1, ratings_count: 50 }]))).toBe(0);
  });

  it('respects the exact ratings_count boundary (4 returns null, 5 returns prior)', () => {
    expect(hardcoverReceptionPrior(hits([{ ...MATCH, rating: 4.5, ratings_count: 4 }]))).toBeNull();
    expect(hardcoverReceptionPrior(hits([{ ...MATCH, rating: 4.5, ratings_count: 5 }]))).toBeCloseTo(0.9);
  });

  it('fails closed on non-string subjects, duplicate subjects, and zero-match multi-hit envelopes', () => {
    const decoy = { ...MATCH, rating: 1.0, genres: ['Fantasy'], moods: ['dark'] };
    const nonString = {
      raw: hits([{ ...MATCH, genres: ['Science Fiction'], moods: [] }, decoy]),
      entities: [],
      subjects: ['Science Fiction', 123],
    };
    const duplicate = {
      raw: hits([MATCH, decoy]),
      entities: [],
      subjects: ['Science Fiction', 'adventurous', 'Science Fiction'],
    };
    const zeroMatch = {
      raw: hits([MATCH, decoy]),
      entities: [],
      subjects: ['Nonexistent Subject'],
    };
    expect(hardcoverReceptionPrior(nonString)).toBeNull();
    expect(hardcoverReceptionPrior(duplicate)).toBeNull();
    expect(hardcoverReceptionPrior(zeroMatch)).toBeNull();
  });
});
