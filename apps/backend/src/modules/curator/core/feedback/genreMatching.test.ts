import {
  CANONICAL_GENRE_LABELS,
  bookGenreKeys,
  canonicalGenreLabel,
  canonicalizeGenreTerm,
  normalizeGenreSurface,
  preferenceGenreKeys,
  splitCompoundGenres,
  suggestCanonicalGenre,
} from '@audioshelf/shared';
import { describe, expect, it } from 'vitest';
import { CuratorDb } from '../db.js';
import type { BookTag } from '../types.js';
import {
  buildGenreAliasLookup,
  compileGenrePreferences,
  extractBookGenreKeys,
  findMatchingGenreLabel,
  matchesAnyGenre,
} from './genreMatching.js';

function tag(
  overrides: Partial<BookTag> & Pick<BookTag, 'tag' | 'category'>,
): BookTag {
  return {
    id: 1,
    bookId: 'b1',
    confidence: 0.9,
    taggedAt: 1,
    source: 'vocab',
    ...overrides,
  };
}

describe('genreNormalization (shared)', () => {
  it('normalizes surface forms across diacritics, apostrophes, punctuation and whitespace', () => {
    expect(normalizeGenreSurface('  Sci-Fi  ')).toBe('sci-fi');
    expect(normalizeGenreSurface("Children's")).toBe('childrens');
    expect(normalizeGenreSurface('Children’s Books')).toBe('childrens-books');
    expect(normalizeGenreSurface('Café Noir!')).toBe('cafe-noir');
    expect(normalizeGenreSurface('---Mystery / Thriller---')).toBe('mystery-thriller');
    expect(normalizeGenreSurface('   ')).toBe('');
  });

  it('splits compound genres while preserving short abbreviations like R&B', () => {
    expect(splitCompoundGenres('Sci-Fi & Fantasy')).toEqual(['Sci-Fi', 'Fantasy']);
    expect(splitCompoundGenres('Mystery/Thriller')).toEqual(['Mystery', 'Thriller']);
    expect(splitCompoundGenres('Action and Adventure')).toEqual(['Action', 'Adventure']);
    expect(splitCompoundGenres('Sci-Fi&Fantasy')).toEqual(['Sci-Fi', 'Fantasy']);
    expect(splitCompoundGenres('History; Biography | Memoir')).toEqual(['History', 'Biography', 'Memoir']);
    expect(splitCompoundGenres('R&B')).toEqual(['R&B']);
    expect(splitCompoundGenres(' , ')).toEqual([]);
  });

  it('canonicalizes synonyms, colloquial terms, singular forms and custom aliases', () => {
    expect(canonicalizeGenreTerm('Sci-Fi')).toBe('science-fiction');
    expect(canonicalizeGenreTerm('scifi')).toBe('science-fiction');
    expect(canonicalizeGenreTerm('Sci Fi')).toBe('science-fiction');
    expect(canonicalizeGenreTerm('SF')).toBe('science-fiction');
    expect(canonicalizeGenreTerm('Science Fiction')).toBe('science-fiction');

    expect(canonicalizeGenreTerm('Scary')).toBe('horror');
    expect(canonicalizeGenreTerm('Spooky')).toBe('horror');
    expect(canonicalizeGenreTerm('Creepy')).toBe('horror');

    expect(canonicalizeGenreTerm('Funny')).toBe('humor');
    expect(canonicalizeGenreTerm('Comedy')).toBe('humor');
    expect(canonicalizeGenreTerm('YA')).toBe('young-adult');
    expect(canonicalizeGenreTerm('Non-Fiction')).toBe('nonfiction');
    expect(canonicalizeGenreTerm('Lit-RPG')).toBe('litrpg');
    expect(canonicalizeGenreTerm('RomCom')).toBe('rom-com');

    // Conservative singularization fallback for unknown terms
    expect(canonicalizeGenreTerm('Mysteries')).toBe('mystery');
    expect(canonicalizeGenreTerm('Cyberpunk Stories')).toBe('cyberpunk-story');
    expect(canonicalizeGenreTerm('Noir Thrillers')).toBe('noir-thriller');
    expect(canonicalizeGenreTerm('Witches')).toBe('witch');
    expect(canonicalizeGenreTerm('Business')).toBe('business');
    expect(canonicalizeGenreTerm('   ')).toBe('');

    // Custom alias lookup wins over built-in/fallback
    const custom = {
      resolveAlias: (norm: string) => (norm === 'chills' ? 'horror' : norm === 'novels' ? 'literary-fiction' : null),
    };
    expect(canonicalizeGenreTerm('Chills', custom)).toBe('horror');
    expect(canonicalizeGenreTerm('Novels', custom)).toBe('literary-fiction');

    expect(canonicalGenreLabel('science-fiction')).toBe('Science Fiction');
    expect(canonicalGenreLabel('non-existent-key')).toBeNull();
    expect(CANONICAL_GENRE_LABELS).toContain('Science Fiction');
    expect(CANONICAL_GENRE_LABELS).toContain('Horror');
  });

  it('expands subgenres one-way on books only, never on preferences', () => {
    // Preference stays specific
    expect(preferenceGenreKeys('Hard Sci-Fi')).toEqual(['hard-sci-fi']);
    expect(preferenceGenreKeys('Cosmic Horror')).toEqual(['cosmic-horror']);
    expect(preferenceGenreKeys('Sci-Fi & Fantasy')).toEqual(['science-fiction', 'fantasy']);

    // Books expand configured parents + auto-parent suffixes
    expect(bookGenreKeys('Hard Sci-Fi')).toEqual(expect.arrayContaining(['hard-sci-fi', 'science-fiction']));
    expect(bookGenreKeys('Cosmic Horror')).toEqual(expect.arrayContaining(['cosmic-horror', 'horror']));
    expect(bookGenreKeys('Dark Horror')).toEqual(expect.arrayContaining(['dark-horror', 'horror']));
    expect(bookGenreKeys('Cozy Sci-Fi')).toEqual(expect.arrayContaining(['cozy-sci-fi', 'science-fiction']));
    expect(bookGenreKeys('Legal Thriller')).toEqual(expect.arrayContaining(['legal-thriller', 'thriller']));
    expect(bookGenreKeys('Historical Fiction')).toEqual(['historical-fiction']);
    expect(bookGenreKeys('Historical Fiction')).not.toContain('fiction');
    expect(bookGenreKeys('  ')).toEqual([]);
  });

  it('suggests canonical genres preferring exact library names and skipping compounds/unknowns', () => {
    expect(suggestCanonicalGenre('Sci-Fi')).toEqual({
      canonical: 'science-fiction',
      label: 'Science Fiction',
      isAlias: true,
    });
    expect(suggestCanonicalGenre('Scary')).toEqual({
      canonical: 'horror',
      label: 'Horror',
      isAlias: true,
    });
    expect(suggestCanonicalGenre('Science Fiction')).toEqual({
      canonical: 'science-fiction',
      label: 'Science Fiction',
      isAlias: false,
    });
    // Exact match in listener's library is preserved as non-alias
    expect(suggestCanonicalGenre('Sci-Fi', ['Sci-Fi', 'Fantasy'])).toEqual({
      canonical: 'science-fiction',
      label: 'Sci-Fi',
      isAlias: false,
    });
    // Built-in canonical label stays canonical (isAlias: false) even when library uses an alias
    expect(suggestCanonicalGenre('Science Fiction', ['Sci-Fi', 'Fantasy'])).toEqual({
      canonical: 'science-fiction',
      label: 'Science Fiction',
      isAlias: false,
    });
    // Non-canonical alias maps to matching single library label when present
    expect(suggestCanonicalGenre('SF', ['Sci-Fi', 'Fantasy'])).toEqual({
      canonical: 'science-fiction',
      label: 'Sci-Fi',
      isAlias: true,
    });
    // Compound and empty values produce no suggestion
    expect(suggestCanonicalGenre('Sci-Fi & Fantasy')).toBeNull();
    expect(suggestCanonicalGenre('')).toBeNull();
    // Unknown terms have no built-in label
    expect(suggestCanonicalGenre('Solarpunk')).toBeNull();
  });
});

describe('genreMatching (backend)', () => {
  it('loads genre and mood tag aliases with genre precedence and cycle protection', () => {
    const db = new CuratorDb(':memory:');
    try {
      db.upsertTagAlias('eerie', 'horror', 'mood');
      db.upsertTagAlias('eerie', 'mystery', 'genre');
      db.upsertTagAlias('weird-space', 'space-opera', 'genre');
      db.upsertTagAlias('chain-a', 'chain-b', 'genre');
      db.upsertTagAlias('chain-b', 'chain-c', 'genre');
      db.upsertTagAlias('chain-c', 'horror', 'genre');
      db.upsertTagAlias('loop-a', 'loop-b', 'genre');
      db.upsertTagAlias('loop-b', 'loop-a', 'genre');

      const lookup = buildGenreAliasLookup(db);
      expect(lookup.resolveAlias?.('eerie')).toBe('mystery');
      expect(lookup.resolveAlias?.('weird-space')).toBe('space-opera');
      expect(lookup.resolveAlias?.('chain-a')).toBe('horror');
      expect(lookup.resolveAlias?.('loop-a')).toBe('loop-b');
      expect(lookup.resolveAlias?.('unknown')).toBeNull();
      expect(db.getTagAliases('genre').length).toBeGreaterThanOrEqual(6);
      expect(db.getTagAliases().length).toBeGreaterThanOrEqual(7);
      expect(buildGenreAliasLookup(undefined)).toEqual({});
    } finally {
      db.close();
    }
  });

  it('matches ABS genres and high-confidence curator genre/mood tags only', () => {
    const tags: BookTag[] = [
      tag({ tag: 'cosmic-horror', category: 'genre', confidence: 0.85 }),
      tag({ tag: 'scary', category: 'mood', confidence: 0.6 }),
      tag({ tag: 'romance', category: 'genre', confidence: 0.3 }), // below threshold
      tag({ tag: 'space', category: 'setting', confidence: 0.99 }), // ignored category
    ];

    const keys = extractBookGenreKeys(['Sci-Fi & Fantasy'], tags);
    expect(keys.has('science-fiction')).toBe(true);
    expect(keys.has('fantasy')).toBe(true);
    expect(keys.has('cosmic-horror')).toBe(true);
    expect(keys.has('horror')).toBe(true);
    expect(keys.has('romance')).toBe(false);
    expect(keys.has('space')).toBe(false);

    expect(matchesAnyGenre(['Sci-Fi & Fantasy'], tags, compileGenrePreferences(['Science Fiction']))).toBe(true);
    expect(matchesAnyGenre(['Sci-Fi & Fantasy'], tags, compileGenrePreferences(['Horror']))).toBe(true);
    expect(matchesAnyGenre(['Sci-Fi & Fantasy'], tags, compileGenrePreferences(['Romance']))).toBe(false);
    expect(matchesAnyGenre(['Sci-Fi & Fantasy'], tags, new Set())).toBe(false);
  });

  it('prefers raw ABS genre labels before falling back to formatted curator tags', () => {
    const tags: BookTag[] = [
      tag({ tag: 'hard-sci-fi', category: 'genre', confidence: 0.9 }),
      tag({ tag: 'scary', category: 'mood', confidence: 0.7 }),
      tag({ tag: 'nordic-noir-mystery', category: 'genre', confidence: 0.8 }),
      tag({ tag: 'romance', category: 'genre', confidence: 0.2 }),
    ];

    expect(findMatchingGenreLabel(['Sci-Fi'], tags, compileGenrePreferences(['Science Fiction']))).toBe('Sci-Fi');
    expect(findMatchingGenreLabel(['Fiction'], tags, compileGenrePreferences(['Scary']))).toBe('Horror');
    expect(findMatchingGenreLabel(['Fiction'], tags, compileGenrePreferences(['Nordic Noir Mystery']))).toBe('Nordic Noir Mystery');
    expect(findMatchingGenreLabel(['Fiction'], tags, compileGenrePreferences(['Romance']))).toBeNull();
    expect(findMatchingGenreLabel(['Sci-Fi'], tags, new Set())).toBeNull();
  });
});
