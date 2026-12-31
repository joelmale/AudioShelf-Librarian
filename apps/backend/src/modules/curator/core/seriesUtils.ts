import { normalizeForMatching } from './externalKey.js';

export interface StandaloneBookLike {
  title: string;
  series: string | null;
  seriesSequence: number | null;
}

const EDITION_SUFFIX_RE = /\s*[([](?:un)?abridged(?:\s+edition)?[)\]]\s*$/i;

function losesNonLatinLetters(text: string): boolean {
  return /[\p{L}]/u.test(text.normalize('NFKD').replace(/[\p{Script=Latin}]/gu, ''));
}

/**
 * Normalize a series or book title for sibling/self-title comparisons.
 * Non-Latin scripts keep their lowercased trimmed text (with trailing edition
 * markers stripped) so unrelated works never collapse to the same Latin-folded key.
 */
export function seriesIdentityKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (losesNonLatinLetters(trimmed)) {
    return trimmed.replace(EDITION_SUFFIX_RE, '').trim().toLowerCase();
  }
  const folded = normalizeForMatching(trimmed);
  return folded || trimmed.toLowerCase();
}

/**
 * Identify series keys that represent genuine multi-book or numbered series:
 * either more than one distinct book title shares the series key, or at least
 * one entry carries a numeric `seriesSequence`. Duplicate unnumbered editions
 * of a self-titled standalone do not create a fake series.
 */
export function buildMultiBookSeriesSet(
  books: ReadonlyArray<Pick<StandaloneBookLike, 'title' | 'series'> & { seriesSequence?: number | null }>,
): ReadonlySet<string> {
  const titlesBySeries = new Map<string, Set<string>>();
  const numberedSeries = new Set<string>();
  for (const book of books) {
    if (!book.series) continue;
    const seriesKey = seriesIdentityKey(book.series);
    if (!seriesKey) continue;
    if (book.seriesSequence !== undefined && book.seriesSequence !== null) {
      numberedSeries.add(seriesKey);
    }
    const titleKey = seriesIdentityKey(book.title);
    if (!titleKey) continue;
    let titles = titlesBySeries.get(seriesKey);
    if (!titles) {
      titles = new Set<string>();
      titlesBySeries.set(seriesKey, titles);
    }
    titles.add(titleKey);
  }
  const multiBook = new Set<string>(numberedSeries);
  for (const [seriesKey, titles] of titlesBySeries) {
    if (titles.size > 1) multiBook.add(seriesKey);
  }
  return multiBook;
}

/**
 * Classify whether a book is effectively standalone.
 *
 * Audiobookshelf folder imports frequently stamp standalone books with
 * `series = <Book Title>` and `seriesSequence = null`. Treat those as
 * standalone unless another distinct title (or a numbered volume) shares the
 * same series key. Note: a solitary unnumbered Book 1 whose title equals its
 * series name with no siblings in the library cannot be distinguished from a
 * standalone artifact from metadata alone.
 */
export function isEffectivelyStandalone(
  book: StandaloneBookLike,
  multiBookSeries?: ReadonlySet<string>,
): boolean {
  if (book.series === null || book.series.trim() === '') return true;
  if (book.seriesSequence !== null) return false;
  if (book.title.trim() === '') return false;
  const seriesKey = seriesIdentityKey(book.series);
  const titleKey = seriesIdentityKey(book.title);
  if (!seriesKey || !titleKey || seriesKey !== titleKey) return false;
  if (multiBookSeries?.has(seriesKey)) return false;
  return true;
}
