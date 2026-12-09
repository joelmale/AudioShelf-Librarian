import { describe, expect, it } from 'vitest';

import { looksLikeSeriesLabel, parseTitle } from './titleParse.js';

/**
 * Every title in the first block is a REAL title from the user's 958-book
 * library that Open Library failed to resolve. A live probe confirmed six of
 * the seven resolve once cleaned, so these are the regression cases that
 * justify the module existing.
 */
describe('parseTitle — real library failures', () => {
  it('splits ordinal / title / author / year when the author is known', () => {
    const p = parseTitle('24 - Snow Crash - Neal Stephenson - 1992', 'Neal Stephenson');
    expect(p.normalizedTitle).toBe('Snow Crash');
    expect(p.author).toBe('Neal Stephenson');
    expect(p.year).toBe(1992);
    expect(p.ordinal).toBe(24);
    expect(p.confidence).toBe('high');
    expect(p.original).toBe('24 - Snow Crash - Neal Stephenson - 1992');
  });

  it('never returns the author as the title when the author is unknown', () => {
    // The regression guard. A "longest segment" heuristic picks
    // "Neal Stephenson" here, and a live probe then returned *Reamde* — a
    // real, wrong book. A false match is worse than no match.
    const p = parseTitle('24 - Snow Crash - Neal Stephenson - 1992', null);
    expect(p.normalizedTitle).not.toBe('Neal Stephenson');
    expect(p.normalizedTitle).toBe('Snow Crash');
    expect(p.confidence).toBe('low');
    // The author is now identified positionally, so it is no longer offered
    // as something to look the book up by — searching Open Library for
    // "Neal Stephenson" returned *Reamde*, a real but wrong book.
    expect(p.candidateTitles).not.toContain('Neal Stephenson');
    expect(p.author).toBe('Neal Stephenson');
  });

  it('accepts a pre-1900 year', () => {
    const p = parseTitle('52 - Frankenstein - Mary Shelley - 1818', 'Mary Shelley');
    expect(p.normalizedTitle).toBe('Frankenstein');
    expect(p.year).toBe(1818);
    expect(p.ordinal).toBe(52);
    expect(p.author).toBe('Mary Shelley');
  });

  it('handles a leading-article title', () => {
    const p = parseTitle('55 - The Diamond Age - Neal Stephenson - 1995', 'Neal Stephenson');
    expect(p.normalizedTitle).toBe('The Diamond Age');
    expect(p.year).toBe(1995);
  });

  it('strips an underscore ordinal prefix', () => {
    const p = parseTitle('2_ Apt Pupil', 'Stephen King');
    expect(p.normalizedTitle).toBe('Apt Pupil');
    expect(p.ordinal).toBe(2);
    expect(p.confidence).toBe('high');
  });

  it('strips an underscore ordinal prefix before an article', () => {
    const p = parseTitle('4_ The Breathing Method', 'Stephen King');
    expect(p.normalizedTitle).toBe('The Breathing Method');
    expect(p.ordinal).toBe(4);
  });

  it('ranks the work above the collection it came from', () => {
    // "3 Past Midnight" is the collection, "The Library Policeman" the story.
    // Ranking the collection first made a live lookup match *Four Past
    // Midnight* and its 357 indexed names — the cross-work contamination that
    // put Andy Dufresne under "Apt Pupil" in the user's real data.
    const p = parseTitle('3 Past Midnight - The Library Policeman', 'Stephen King');
    expect(p.candidateTitles[0]).toBe('The Library Policeman');
    expect(p.candidateTitles).toContain('Past Midnight');
    expect(p.normalizedTitle).toBe('The Library Policeman');
    expect(p.ordinal).toBe(3);
    expect(p.confidence).toBe('low');
  });

  it('ranks the work above the collection for the sibling novella too', () => {
    const p = parseTitle('4 Past Midnight - The Sun Dog', 'Stephen King');
    expect(p.candidateTitles[0]).toBe('The Sun Dog');
    expect(p.ordinal).toBe(4);
  });
});

describe('parseTitle — recovering an author the catalogue is missing', () => {
  // A full-library dry run over 958 books recovered ZERO authors, because the
  // author was only ever populated by matching an author the catalogue already
  // had. Books with no author — the ones this feature exists for — kept none.
  it('infers the author positionally when the catalogue has none', () => {
    const p = parseTitle('55 - The Diamond Age - Neal Stephenson - 1995', null);
    expect(p.normalizedTitle).toBe('The Diamond Age');
    expect(p.author).toBe('Neal Stephenson');
    expect(p.year).toBe(1995);
    // Inferred, not confirmed — the review table is the human gate.
    expect(p.confidence).toBe('low');
  });

  it('infers across the other real library titles of this shape', () => {
    expect(parseTitle('70 - Sphere - Michael Crichton - 1987', null).author).toBe('Michael Crichton');
    expect(parseTitle('93 - VALIS - Philip K Dick - 1981', null).author).toBe('Philip K Dick');
    expect(parseTitle('77 - The Invisible Man - H G Wells - 1897', null).author).toBe('H G Wells');
    expect(parseTitle('70 - Sphere - Michael Crichton - 1987', null).normalizedTitle).toBe('Sphere');
  });

  it('does not infer an author from a collection prefix', () => {
    // No year and an inline ordinal — "Past Midnight" is a collection, not a
    // person. Inferring here would write a garbage author.
    const p = parseTitle('3 Past Midnight - The Library Policeman', null);
    expect(p.author).toBeNull();
  });

  it('does not infer an author from a series suffix', () => {
    const p = parseTitle('Alvin Journeyman - Alvin Maker, Book 4', null);
    expect(p.author).toBeNull();
  });

  it('keeps confidence high only when the author was confirmed', () => {
    const confirmed = parseTitle('24 - Snow Crash - Neal Stephenson - 1992', 'Neal Stephenson');
    expect(confirmed.confidence).toBe('high');
    const inferred = parseTitle('24 - Snow Crash - Neal Stephenson - 1992', null);
    expect(inferred.confidence).toBe('low');
    expect(inferred.author).toBe('Neal Stephenson');
  });
});

describe('parseTitle — titles that must survive untouched', () => {
  it('treats a lone four-digit title as a title, not a year', () => {
    // The book "1984" was parsed as publishedYear 1984. It was published 1949.
    const p = parseTitle('1984', 'George Orwell');
    expect(p.normalizedTitle).toBe('1984');
    expect(p.year).toBeNull();
  });

  it('does not split inside brackets', () => {
    // Real title, previously cut to "A Dangerous Fortune (24 MP3s".
    const p = parseTitle('A Dangerous Fortune (24 MP3s - U)', 'Ken Follett');
    expect(p.normalizedTitle).toBe('A Dangerous Fortune (24 MP3s - U)');
  });

  it('leaves a number that is part of the sentence alone', () => {
    const raw = '#1 in Customer Service: The Complete Adventures of Tom Stranger';
    const p = parseTitle(raw, 'Robert Kroese');
    expect(p.normalizedTitle).toBe(raw);
    expect(p.ordinal).toBeNull();
  });

  it('does not mistake a leading year-like number for an ordinal', () => {
    const p = parseTitle('2001: A Space Odyssey', 'Arthur C. Clarke');
    expect(p.normalizedTitle).toBe('2001: A Space Odyssey');
    expect(p.ordinal).toBeNull();
    expect(p.year).toBeNull();
  });

  it('leaves a clean title alone and reports high confidence', () => {
    const p = parseTitle('Dune', 'Frank Herbert');
    expect(p.normalizedTitle).toBe('Dune');
    expect(p.confidence).toBe('high');
    expect(p.ordinal).toBeNull();
    expect(p.year).toBeNull();
  });

  it('strips edition markers', () => {
    expect(parseTitle('Leviathan Wakes (Unabridged)', 'James S. A. Corey').normalizedTitle).toBe(
      'Leviathan Wakes'
    );
    expect(parseTitle('Leviathan Wakes (Abridged)', null).normalizedTitle).toBe('Leviathan Wakes');
  });
});

describe('parseTitle — author matching', () => {
  it('matches an author despite case and punctuation differences', () => {
    const p = parseTitle('24 - Snow Crash - NEAL  STEPHENSON - 1992', 'Neal Stephenson');
    expect(p.normalizedTitle).toBe('Snow Crash');
    expect(p.author).toBe('NEAL STEPHENSON');
    expect(p.confidence).toBe('high');
  });

  it('matches an author written with different punctuation', () => {
    const p = parseTitle('A Title - Arthur C Clarke', 'Arthur C. Clarke');
    expect(p.normalizedTitle).toBe('A Title');
    expect(p.author).toBe('Arthur C Clarke');
  });

  it('matches a surname-first catalogue author against a title written forename-first', () => {
    // AudiobookShelf commonly stores "Stephenson, Neal". A sequence-based
    // comparison called this a mismatch, leaving 144 of 958 books flagged
    // low-confidence over a pure formatting difference.
    const p = parseTitle('55 - The Diamond Age - Neal Stephenson - 1995', 'Stephenson, Neal');
    expect(p.normalizedTitle).toBe('The Diamond Age');
    expect(p.author).toBe('Neal Stephenson');
    expect(p.confidence).toBe('high');
  });

  it('matches surname-first with initials', () => {
    const p = parseTitle('77 - The Invisible Man - H G Wells - 1897', 'Wells, H. G.');
    expect(p.normalizedTitle).toBe('The Invisible Man');
    expect(p.author).toBe('H G Wells');
    expect(p.confidence).toBe('high');
  });

  it('still refuses an author whose tokens do not match', () => {
    const p = parseTitle('70 - Sphere - Michael Crichton - 1987', 'Crichton, Robert');
    // Different person: shared surname is not enough.
    expect(p.author).toBe('Michael Crichton'); // inferred positionally
    expect(p.confidence).toBe('low'); // but never confirmed
  });

  it('keeps title candidate dedup order-sensitive', () => {
    // nameKey is order-insensitive for people; titles must not be, or
    // genuinely different candidates would collapse into one.
    const p = parseTitle('Crash Snow - Snow Crash', null);
    expect(p.candidateTitles).toHaveLength(2);
  });

  it('does not invent an author when none matches', () => {
    const p = parseTitle('Some Title - Some Subtitle', 'Frank Herbert');
    expect(p.author).toBeNull();
  });
});

describe('parseTitle — degenerate input', () => {
  it('returns an empty-but-valid parse for empty input', () => {
    const p = parseTitle('', 'Someone');
    expect(p.normalizedTitle).toBe('');
    expect(p.candidateTitles).toEqual([]);
    expect(p.original).toBe('');
  });

  it('returns an empty-but-valid parse for whitespace', () => {
    expect(parseTitle('   ', null).normalizedTitle).toBe('');
  });

  it('never returns an empty title when the input is only an ordinal', () => {
    const p = parseTitle('24', null);
    expect(p.normalizedTitle).toBe('24');
    expect(p.candidateTitles).toEqual(['24']);
  });

  it('never returns an empty title when parsing would consume everything', () => {
    const p = parseTitle('12 - 1999', null);
    expect(p.normalizedTitle).not.toBe('');
  });

  it('dedupes repeated segments', () => {
    const p = parseTitle('Dune - Dune', null);
    expect(p.candidateTitles).toEqual(['Dune']);
    expect(p.confidence).toBe('high');
  });

  it('always echoes the original verbatim', () => {
    const raw = '  7_ Weird   Title (Unabridged)  ';
    expect(parseTitle(raw, null).original).toBe(raw);
  });

  /**
   * `<Series> <NN> - <Title>` covers 127 of the 954 books in the real library.
   * Before this was recognised the parser kept the WRONG half — `Pern 09 -
   * Nerilka's Story` normalised to "Pern 09", which is what enrichment then
   * looked up, and every one of them sat at low confidence.
   */
  describe('series prefix', () => {
    it.each([
      ["Pern 09 - Nerilka's Story", 'Pern', 9, "Nerilka's Story"],
      ["Outlanders 39  - Hydra's Ring", 'Outlanders', 39, "Hydra's Ring"],
      ['Survivalist 06 - Savage Horde', 'Survivalist', 6, 'Savage Horde'],
      ["Doomsday Warrior 09 - America's Zero Hour", 'Doomsday Warrior', 9, "America's Zero Hour"],
    ])('parses %s', (raw, series, sequence, title) => {
      const p = parseTitle(raw, null);
      expect(p.normalizedTitle).toBe(title);
      expect(p.series).toBe(series);
      expect(p.seriesSequence).toBe(sequence);
      expect(p.confidence).toBe('high');
    });

    it('drops a Volume/Book noise word from the series name', () => {
      const p = parseTitle('Dragonlance Legends Volume 2 - War of the Twins', null);
      expect(p.series).toBe('Dragonlance Legends');
      expect(p.seriesSequence).toBe(2);
      expect(p.normalizedTitle).toBe('War of the Twins');
    });

    it('leaves the ordinal null — series position is a different claim', () => {
      // `ordinal` stays reserved for numbers of unknown meaning, so a caller
      // that (correctly) refuses to write `ordinal` to series_sequence is not
      // accidentally handed one here.
      const p = parseTitle('Pern 15 - The Dolphins of Pern', null);
      expect(p.ordinal).toBeNull();
      expect(p.seriesSequence).toBe(15);
    });

    it('needs a following segment — a title that merely ends in a number is not a series', () => {
      const p = parseTitle('Wool 12', null);
      expect(p.series).toBeNull();
      expect(p.seriesSequence).toBeNull();
      expect(p.normalizedTitle).toBe('Wool 12');
    });

    it('never reads a year as a series position', () => {
      const p = parseTitle('Something 1984 - A Title', null);
      expect(p.seriesSequence).toBeNull();
    });

    it.each([
      ['24 - Snow Crash - Neal Stephenson - 1992', 'Snow Crash'],
      ['3 Past Midnight - The Library Policeman', 'The Library Policeman'],
      ['2001: A Space Odyssey', '2001: A Space Odyssey'],
      ['A Dangerous Fortune (24 MP3s - U)', 'A Dangerous Fortune (24 MP3s - U)'],
    ])('leaves the pre-existing shape %s alone', (raw, title) => {
      const p = parseTitle(raw, null);
      expect(p.normalizedTitle).toBe(title);
      expect(p.series).toBeNull();
    });
  });
});

describe('series labels never win over the work title', () => {
  /**
   * Every case here is a real book from a live library that this parser
   * renamed wrongly, at `high` confidence, in a push to Audiobookshelf. The
   * push was stopped by a dry-run review; these tests are what stops it next
   * time. `knownAuthor` matters: confirming the author is what removed a
   * segment and promoted a series label into first place.
   */
  it.each([
    [
      'Martha Wells - The Murderbot Diaries 07 - System Collapse',
      'Martha Wells',
      'System Collapse',
    ],
    [
      'R.A. Salvatore - Companions Codex II - Rise of the King  pt 1',
      'R.A. Salvatore',
      'Rise of the King pt 1',
    ],
    // The ABS author field for these genuinely reads "DragonLance", which is
    // what made the author "confirmable" and triggered the bug.
    ['DragonLance - Chronicles 01 - Dragons of Autumn Twilight', 'DragonLance', 'Dragons of Autumn Twilight'],
    ['DragonLance - Chronicles 04 - Dragons of Summer Flame', 'DragonLance', 'Dragons of Summer Flame'],
    ['DragonLance - Tales 2 - Vol 2 - The Cataclysm', 'DragonLance', 'The Cataclysm'],
  ])('parses %s as the work, not the series slot', (title, author, expected) => {
    expect(parseTitle(title, author).normalizedTitle).toBe(expected);
  });

  it('keeps the demoted label as a lookup candidate rather than discarding it', () => {
    // Demotion reorders; it must not throw away a string a verifying provider
    // could still match on.
    const parse = parseTitle('Martha Wells - The Murderbot Diaries 07 - System Collapse', 'Martha Wells');
    expect(parse.candidateTitles).toContain('The Murderbot Diaries 07');
    expect(parse.candidateTitles[0]).toBe('System Collapse');
  });

  it('does not demote a title that merely ends in a part number', () => {
    // "pt 1" marks a work split into parts. Treating it as a series slot would
    // reintroduce the bug in mirror image, promoting the series name instead.
    expect(looksLikeSeriesLabel('Rise of the King pt 1')).toBe(false);
    expect(looksLikeSeriesLabel('The Murderbot Diaries 07')).toBe(true);
    expect(looksLikeSeriesLabel('Vol 2')).toBe(true);
    expect(looksLikeSeriesLabel('Companions Codex II')).toBe(true);
  });

  it('does not mistake roman-numeral-shaped words for series positions', () => {
    // /[ivxlcdm]+/ matches both of these: "mix" is even a valid roman numeral
    // (1009). An explicit set is why they survive.
    expect(looksLikeSeriesLabel('The Perfect Mix')).toBe(false);
    expect(looksLikeSeriesLabel('Something Civil')).toBe(false);
    expect(looksLikeSeriesLabel('Book X')).toBe(false);
  });
});

describe('an ambiguous trailing year is not a confident parse', () => {
  it('declines to be confident when stripping a year from a lone segment', () => {
    // "Space 1969" was renamed to "Space" at high confidence. The parser cannot
    // distinguish that from "Snow Crash 1992", so it must not claim certainty.
    const parse = parseTitle('Space 1969', null);
    expect(parse.normalizedTitle).toBe('Space');
    expect(parse.year).toBe(1969);
    expect(parse.confidence).toBe('low');
  });

  it('stays confident when a sibling segment corroborates the year', () => {
    expect(parseTitle('24 - Snow Crash - Neal Stephenson - 1992', 'Neal Stephenson').confidence).toBe('high');
  });
});

describe('shapes that already parsed correctly still do', () => {
  it.each([
    ['Pern 09 - Nerilkas Story', null, 'Nerilkas Story'],
    ['24 - Snow Crash - Neal Stephenson - 1992', 'Neal Stephenson', 'Snow Crash'],
    ['3 Past Midnight - The Library Policeman', null, 'The Library Policeman'],
    // A lone `<name> <NN>` keeps its own name — there is no later segment to
    // carry the title, so the number is part of it.
    ['Wool 12', null, 'Wool 12'],
  ])('%s -> %s', (title, author, expected) => {
    expect(parseTitle(title, author).normalizedTitle).toBe(expected);
  });
});

/**
 * The `Author- Series- NN- Title` shelf. Before the splitter accepted a dash
 * with no space in front of it, these parsed to nothing at all — and, being a
 * single surviving candidate, were reported `high`, so the push gate never
 * showed them to a human.
 */
describe('parseTitle — dash without a leading space', () => {
  it('recovers author, series, sequence and title from the Xanth shape', () => {
    const p = parseTitle('Piers Anthony- Xanth- 29- Pet Peeve', 'Anthony, Piers');
    expect(p.normalizedTitle).toBe('Pet Peeve');
    expect(p.series).toBe('Xanth');
    expect(p.seriesSequence).toBe(29);
    expect(p.author).toBe('Piers Anthony');
    expect(p.confidence).toBe('high');
    expect(p.original).toBe('Piers Anthony- Xanth- 29- Pet Peeve');
  });

  it('keeps a leading zero sequence numeric', () => {
    const p = parseTitle('Piers Anthony- Xanth- 01- A Spell for Chameleon', 'Piers Anthony');
    expect(p.normalizedTitle).toBe('A Spell for Chameleon');
    expect(p.seriesSequence).toBe(1);
  });

  it('declines to be confident when no catalogued author disambiguates', () => {
    // Without a known author, "Piers Anthony" and "Pet Peeve" are both
    // plausible titles. The series is still recovered; the rename is not
    // claimed, so the high-confidence-only push leaves it for review.
    const p = parseTitle('Piers Anthony- Xanth- 29- Pet Peeve', null);
    expect(p.series).toBe('Xanth');
    expect(p.confidence).toBe('low');
  });

  it.each(['Spider-Man', 'Catch-22', 'Well-Known Title'])(
    'leaves the intra-word hyphen in %s alone',
    (title) => {
      expect(parseTitle(title, null).normalizedTitle).toBe(title);
    }
  );
});

describe('parseTitle — series and position split across segments', () => {
  it('does not invent a series from the author segment', () => {
    const p = parseTitle('Piers Anthony - 29 - Pet Peeve', 'Piers Anthony');
    expect(p.series).toBeNull();
    expect(p.normalizedTitle).toBe('Pet Peeve');
  });

  it('leaves a trailing year unmerged', () => {
    // "Neal Stephenson" + "1992" must not become series "Neal Stephenson 1992":
    // the year is excluded, and it is last so nothing would carry the title.
    const p = parseTitle('24 - Snow Crash - Neal Stephenson - 1992', 'Neal Stephenson');
    expect(p.series).toBeNull();
    expect(p.year).toBe(1992);
  });

  it('needs a later segment to carry the title', () => {
    // `Xanth - 29` alone: merging would leave the book nameless.
    expect(parseTitle('Xanth - 29', null).series).toBeNull();
  });
});

/**
 * The catalogued author is not just missing on this shelf, it is wrong: ABS
 * has "Xanth Series" as the author for 22 of the 23 books, which is precisely
 * why the real author could not be confirmed.
 */
describe('parseTitle — author inferred from the series anchor', () => {
  it('reads the author from the segment before the series', () => {
    const p = parseTitle('Piers Anthony- Xanth- 29- Pet Peeve', 'Xanth Series');
    expect(p.author).toBe('Piers Anthony');
    expect(p.normalizedTitle).toBe('Pet Peeve');
    expect(p.series).toBe('Xanth');
    expect(p.seriesSequence).toBe(29);
    // Inferred, never confirmed — the review table stays the gate.
    expect(p.confidence).toBe('low');
  });

  it('does not infer an author from a segment that is not name-shaped', () => {
    const p = parseTitle('Book- Xanth- 29- Pet Peeve', 'Xanth Series');
    expect(p.author).toBeNull();
  });

  it('needs the author segment to be the only thing before the series', () => {
    const p = parseTitle('24- Extra- Xanth- 29- Pet Peeve', 'Xanth Series');
    expect(p.author).toBeNull();
  });
});

describe('explicit audiobook narrator credits', () => {
  it.each([
    ['1980 City Primeval (Unabr) read by Frank Muller', 'City Primeval'],
    ['1980 Gold Coast (Unabr) read by Frank Muller', 'Gold Coast'],
    ['1982 Cat Chaser (Unabr) read by Frank Muller', 'Cat Chaser'],
    ['1987 Bandits (Unabr) read by Frank Muller', 'Bandits'],
    ['1988 Freaky Deaky (Unabr) read by Frank Muller', 'Freaky Deaky'],
    ['1984 (Unabridged) narrated by Simon Prebble', '1984'],
    ['2001: A Space Odyssey (narrated by Dick Hill)', '2001: A Space Odyssey'],
  ])('normalizes %s without promoting the credit to author or year', (original, normalizedTitle) => {
    expect(parseTitle(original, 'Elmore Leonard')).toMatchObject({
      original, normalizedTitle, author: null, year: null,
    });
  });
  it('keeps a year-leading lookup alternative and requires review before rewriting', () => {
    const parse = parseTitle('1917 The Russian Revolution (Unabr) read by Frank Muller');
    expect(parse.candidateTitles).toEqual(['The Russian Revolution', '1917 The Russian Revolution']);
    expect(parse.confidence).toBe('low');
    expect(parseTitle('1984 George Orwell (Unabr) read by Simon Prebble', 'George Orwell').normalizedTitle)
      .toBe('1984 George Orwell');
  });

  it('preserves Read By when it has no audiobook-credit context', () => {
    expect(parseTitle('Books Read By Famous People').normalizedTitle).toBe('Books Read By Famous People');
  });
});
