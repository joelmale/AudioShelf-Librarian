import { describe, expect, it } from 'vitest';
import {
  buildMultiBookSeriesSet,
  isEffectivelyStandalone,
  seriesIdentityKey,
} from './seriesUtils.js';

describe('seriesUtils', () => {
  it('normalizes Latin series/title keys and preserves non-Latin scripts', () => {
    expect(seriesIdentityKey('Childhood’s End (Unabridged)')).toBe(seriesIdentityKey("Childhood's End"));
    expect(seriesIdentityKey('   ')).toBe('');
    expect(seriesIdentityKey('東京 Vol 1')).not.toBe(seriesIdentityKey('大阪 Vol 1'));
  });

  it('classifies null, empty, and whitespace series as standalone', () => {
    expect(isEffectivelyStandalone({ title: 'Any', series: null, seriesSequence: null })).toBe(true);
    expect(isEffectivelyStandalone({ title: 'Any', series: '', seriesSequence: null })).toBe(true);
    expect(isEffectivelyStandalone({ title: 'Any', series: '   ', seriesSequence: null })).toBe(true);
  });

  it('treats self-titled books without sequence as standalone unless distinct siblings exist', () => {
    const library = [
      // Self-titled standalone with duplicate edition — must BOTH remain standalone!
      { title: "Childhood's End", series: "Childhood's End", seriesSequence: null },
      { title: "Childhood's End (Unabridged)", series: "Childhood's End", seriesSequence: null },
      // Genuine self-titled Book 1 with sibling volume in the same series.
      { title: 'Dune', series: 'Dune', seriesSequence: null },
      { title: 'Dune Messiah', series: 'Dune', seriesSequence: 2 },
      // Explicitly numbered book whose title happens to match series.
      { title: 'Hyperion', series: 'Hyperion', seriesSequence: 1 },
      // Distinct series name with no sequence.
      { title: 'Foundation', series: 'Galactic Empire', seriesSequence: null },
    ];
    const multiBook = buildMultiBookSeriesSet(library);

    expect(multiBook.has(seriesIdentityKey("Childhood's End"))).toBe(false);
    expect(multiBook.has(seriesIdentityKey('Dune'))).toBe(true);

    expect(isEffectivelyStandalone(library[0]!, multiBook)).toBe(true);
    expect(isEffectivelyStandalone(library[1]!, multiBook)).toBe(true);
    expect(isEffectivelyStandalone(library[2]!, multiBook)).toBe(false);
    expect(isEffectivelyStandalone(library[3]!, multiBook)).toBe(false);
    expect(isEffectivelyStandalone(library[4]!, multiBook)).toBe(false);
    expect(isEffectivelyStandalone(library[5]!, multiBook)).toBe(false);
  });

  it('keeps an unnumbered duplicate in-series when a numbered copy exists and strips non-Latin edition markers', () => {
    const library = [
      { title: 'Series One', series: 'Series One', seriesSequence: 1 },
      { title: 'Series One', series: 'Series One', seriesSequence: null },
    ];
    const multiBook = buildMultiBookSeriesSet(library);
    expect(isEffectivelyStandalone(library[1]!, multiBook)).toBe(false);
    expect(seriesIdentityKey('三体 (Unabridged)')).toBe(seriesIdentityKey('三体'));
  });
});
