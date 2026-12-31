import { describe, expect, it, vi } from 'vitest';
import { discoverScout, interpretScout, type ScoutTurn } from './scoutIntent.js';
import type { ScoutBook } from '../externalAudiobookLookup.js';

function plan(query: string, previous: ScoutTurn[] = [], maxHours?: number) {
  const value = interpretScout([...previous, { query, maxHours }]);
  if ('clarification' in value) throw new Error(value.clarification);
  return value;
}

const book = (providerId: number, author: string, genre = 'Mystery'): ScoutBook => ({
  providerId, author, title: 'Book ' + providerId, genre, durationSeconds: null,
});

describe('listener Scout descriptions', () => {
  it('searches a coastal mystery broadly too and merges repeated provider IDs', async () => {
    const search = vi.fn().mockResolvedValueOnce([book(1, 'Wave')])
      .mockResolvedValueOnce([book(2, 'Lake'), book(1, 'Wave')]);
    const result = await discoverScout(plan('A beachy detective novel'), search);
    expect(search.mock.calls).toEqual([['coastal mystery'], ['mystery']]);
    expect(result.catalog?.map(b => b.providerId)).toEqual([1, 2]);
    expect(plan('I’d like a cozy mystery by the sea')).toMatchObject({
      coastal: true, topic: 'mystery', mood: 'cozy',
    });
  });

  it('uses a verified style reference as a genre hint and admits other authors', async () => {
    const search = vi.fn().mockResolvedValueOnce([book(1, 'Not Grisham', 'Horror'), book(2, 'John Grisham', 'Thriller')])
      .mockResolvedValueOnce([book(3, 'Another Author')]);
    const request = plan('A gritty detective novel like John Grisham');
    expect(request.author).toBeUndefined();
    expect(request.mood).toBe('gritty');
    const result = await discoverScout(request, search);
    expect(search.mock.calls).toEqual([['John Grisham'], ['mystery']]);
    expect(result.referenceGenre).toBe('Thriller');
    expect(result.catalog).toEqual([book(3, 'Another Author')]);
    expect(await discoverScout(plan('Like a missing reference'), async () => []))
      .toHaveProperty('clarification');
  });

  it('avoids inventing a genre for a title shared by unrelated authors', async () => {
    const ambiguous = [book(1, 'Wave'), book(2, 'Sky', 'Romance')].map(b => ({ ...b, title: 'Rain' }));
    expect(await discoverScout(plan('Like Rain'), async () => ambiguous)).toHaveProperty('clarification');
    const search = vi.fn().mockResolvedValueOnce([...ambiguous, book(3, 'Rain', 'Fantasy')])
      .mockResolvedValueOnce([]);
    expect((await discoverScout(plan('Like Rain'), search)).referenceGenre).toBe('Fantasy');
  });

  it.each(['anything but', 'other than', 'apart from', 'leave out', 'steer clear of'])(
    'keeps %s out of the positive topic', exclusion => {
      expect(plan('A mystery ' + exclusion + ' horror')).toMatchObject({ topic: 'mystery', excluded: ['Horror'] });
    });

  it.each(['no horror, romance, or thrillers', 'excluding horror and romance or thriller',
    "I don't want horror, romance, thriller"])('keeps comma-separated exclusions out of public terms in %s', phrase => {
    expect(plan('A detective story, ' + phrase)).toMatchObject({
      topic: 'mystery', excluded: ['Horror', 'Romance', 'Thriller'],
    });
  });

  it('keeps the tightest runtime and replaces mood without relaxing exclusions', () => {
    const prior = [{ query: 'A gritty mystery under ten hours, no horror or romance', maxHours: 11 }];
    expect(plan('Make it lighter, still no horror', prior, 10)).toMatchObject({
      topic: 'mystery', mood: 'lighthearted', excluded: ['Horror', 'Romance'], maxHours: 10, strict: true,
    });
    expect(plan('Up to 7.5 hours', prior)).toMatchObject({ maxHours: 7.5, strict: false });
    expect(plan('Mystery under ten hours', [], 8)).toMatchObject({ maxHours: 8, strict: false });
    expect(plan('By John Grisham, under ten hours.')).toMatchObject({
      author: 'John Grisham', strict: true, maxHours: 10,
    });
  });

  it.each(['under ten hours', 'a mystery over 12 hours', 'a mystery under zero hours',
    'a mystery under 10 hours and under 9 hours', 'a romance without violence',
    'a book narrated by Jane', 'something new in a series I like', 'no horror',
    'a novel by Alice or Bob', 'something unabridged', 'a book in Spanish',
    'mystery in English or German', 'mystery anything but abridged', 'a mystery not in Spanish',
    'mystery unabridged and abridged'])(
    'clarifies unsupported or incomplete requirements in %s', query => {
      expect(interpretScout([{ query }])).toHaveProperty('clarification');
    });
});

it('retains narrator and series requirements across refinements without adding a narrator to search terms', async () => {
  const request = plan('Read by Robin Miles', [{ query: 'Next in the Harbor series' }]);
  const search = vi.fn().mockResolvedValue([]);
  const result = await discoverScout(request, search);
  expect(search.mock.calls).toEqual([['Harbor']]);
  expect(result.interpretation).toEqual(['Narrated by Robin Miles', 'Next in Harbor']);
  expect(plan('A mystery narrated by Alex Reed, under 8 hours')).toMatchObject({
    topic: 'mystery', narrator: 'Alex Reed', maxHours: 8,
  });
  for (const query of ['fantasy not read by Robin Miles', 'fantasy narrated by Alice or Bob', 'fantasy narrated by']) {
    expect(interpretScout([{ query }])).toHaveProperty('clarification');
  }
  expect(interpretScout([{ query: 'Mystery narrated by Robin Miles' }, { query: 'read by Alice Smith' }]))
    .toHaveProperty('clarification');
});
