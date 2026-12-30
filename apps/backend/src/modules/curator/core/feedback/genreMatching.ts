import {
  bookGenreKeys,
  canonicalGenreLabel,
  normalizeGenreSurface,
  preferenceGenreKeys,
  type GenreAliasLookup,
} from '@audioshelf/shared';
import type { CuratorDb } from '../db.js';
import type { BookTag } from '../types.js';

export const MIN_BOOK_TAG_CONFIDENCE = 0.5;
const MAX_ALIAS_HOPS = 3;

function titleCaseTag(tag: string): string {
  return tag
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function buildGenreAliasLookup(db?: Pick<CuratorDb, 'getTagAliases'>): GenreAliasLookup {
  if (!db) return {};
  const map = new Map<string, string>();
  // Load mood first so genre aliases win on collision.
  for (const category of ['mood', 'genre'] as const) {
    for (const row of db.getTagAliases(category)) {
      const alias = normalizeGenreSurface(row.alias);
      const canonical = normalizeGenreSurface(row.canonical);
      if (alias && canonical && alias !== canonical) {
        map.set(alias, canonical);
      }
    }
  }
  return {
    resolveAlias(normalizedForm: string): string | null {
      let current = normalizedForm;
      const seen = new Set<string>([current]);
      let resolved: string | null = null;
      for (let hop = 0; hop < MAX_ALIAS_HOPS; hop++) {
        const next = map.get(current);
        if (!next || seen.has(next)) break;
        seen.add(next);
        resolved = next;
        current = next;
      }
      return resolved;
    },
  };
}

export function compileGenrePreferences(
  terms: readonly string[],
  lookup?: GenreAliasLookup,
): Set<string> {
  const keys = new Set<string>();
  for (const term of terms) {
    for (const key of preferenceGenreKeys(term, lookup)) {
      keys.add(key);
    }
  }
  return keys;
}

export function extractBookGenreKeys(
  genres: readonly string[],
  bookTags?: readonly BookTag[],
  lookup?: GenreAliasLookup,
): Set<string> {
  const keys = new Set<string>();
  for (const genre of genres) {
    for (const key of bookGenreKeys(genre, lookup)) {
      keys.add(key);
    }
  }
  if (bookTags) {
    for (const tag of bookTags) {
      if ((tag.category !== 'genre' && tag.category !== 'mood') || tag.confidence < MIN_BOOK_TAG_CONFIDENCE) {
        continue;
      }
      for (const key of bookGenreKeys(tag.tag, lookup)) {
        keys.add(key);
      }
    }
  }
  return keys;
}

export function matchesAnyGenre(
  genres: readonly string[],
  bookTags: readonly BookTag[] | undefined,
  targetKeys: ReadonlySet<string>,
  lookup?: GenreAliasLookup,
): boolean {
  if (targetKeys.size === 0) return false;
  for (const key of extractBookGenreKeys(genres, bookTags, lookup)) {
    if (targetKeys.has(key)) return true;
  }
  return false;
}

export function findMatchingGenreLabel(
  genres: readonly string[],
  bookTags: readonly BookTag[] | undefined,
  preferredKeys: ReadonlySet<string>,
  lookup?: GenreAliasLookup,
): string | null {
  if (preferredKeys.size === 0) return null;

  for (const genre of genres) {
    if (bookGenreKeys(genre, lookup).some((key) => preferredKeys.has(key))) {
      return genre;
    }
  }

  if (bookTags) {
    for (const category of ['genre', 'mood'] as const) {
      for (const tag of bookTags) {
        if (tag.category !== category || tag.confidence < MIN_BOOK_TAG_CONFIDENCE) continue;
        const matched = bookGenreKeys(tag.tag, lookup).find((key) => preferredKeys.has(key));
        if (matched) {
          return canonicalGenreLabel(matched) ?? titleCaseTag(tag.tag);
        }
      }
    }
  }

  return null;
}
