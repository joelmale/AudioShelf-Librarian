import type { GenreAliasLookup } from '@audioshelf/shared';
import { z } from 'zod';
import { externalBookKey, normalizeForMatching } from '../externalKey.js';
import { languageFilter, matchesEdition, type Edition } from '../edition.js';
import type { ScoutBook } from '../externalAudiobookLookup.js';
import type { Book } from '../types.js';
import {
  compileGenrePreferences,
  extractBookGenreKeys,
  matchesAnyGenre,
} from './genreMatching.js';
import type { ListenerStore } from './listenerStore.js';
import { listenerSeries, normalizedCredit, seriesSuffix } from './listenerSeries.js';
import { deriveImplicitSignal } from './listeningSignals.js';
import { fitsScoutIntent, type ScoutIntent } from './scoutIntent.js';
import type { ScoutVote } from './scoutStore.js';

const turn = z.object({
  query: z.string().trim().min(1).max(160),
  language: languageFilter.optional(), abridged: z.boolean().optional(),
  maxHours: z.number().positive().max(100).optional(),
}).strict();

export const scoutSearch = z.union([
  turn,
  turn.extend({ mode: z.literal('describe'), previous: z.array(turn).max(3).optional() }).strict(),
]);

export const scoutVote = z.object({
  slateId: z.string().uuid(), providerId: z.number().int().positive().safe(),
  verdict: z.enum(['accepted', 'rejected']).nullable(),
}).strict();

export interface ScoutPick extends ScoutBook {
  work: string;
  score: number;
  reason: string;
  verdict: 'accepted' | null;
}

const term = (s: string) => s.trim().toLowerCase();

function workKey(title: string, author: string | null) {
  if (!author || !normalizeForMatching(title) || !normalizeForMatching(author)) return null;
  return externalBookKey(title, author);
}

// The catalog key folds Latin accents but drops other scripts. Don't transfer
// a vote if e.g. two unrelated titles would both reduce to just "volume 1".
function losesLetters(text: string) {
  return /[\p{L}\p{N}]/u.test(text.normalize('NFKD').replace(/[\p{Script=Latin}0-9]/gu, ''));
}

// A Scout vote stays on its original list. Resolve it against this listener's
// current visible snapshot so undo, metadata corrections and revocation take
// effect without copying rows or resetting the vote's age.
export function resolveScoutVotes(books: ReadonlyArray<Pick<Book, 'id' | 'title' | 'author'>>,
  state: ReturnType<ListenerStore['read']>, scout: ScoutVote[]) {
  const votes = [...state.votes];
  const fromScout = new Set<string>();
  const owned = new Map<string, string | null>();
  const overridden = new Set<string>();
  for (const book of books) {
    const key = workKey(book.title, book.author);
    if (!key) continue;
    const ambiguous = owned.has(key) || losesLetters(book.title) || losesLetters(book.author ?? '');
    owned.set(key, ambiguous ? null : book.id);
    if (state.decided.has(book.id)) overridden.add(key);
  }
  const active = scout.filter(vote => !overridden.has(vote.work));
  for (const vote of active) {
    const bookId = owned.get(vote.work);
    // Never guess between editions or override a local decision, even an undo.
    if (!bookId || losesLetters(vote.title) || losesLetters(vote.author)) continue;
    votes.push({ id: votes.length, bookId, verdict: vote.verdict, createdAt: vote.votedAt,
      source: 'explicit', externalKey: null, queryText: '', weight: 1 });
    fromScout.add(bookId);
  }
  return { ...state, votes, fromScout, owned, scout: active };
}

// Use only visible library metadata and this listener's current choices.
// External titles have no library vectors. Match known attributes directly.
export function rankScout(catalog: ScoutBook[], books: Book[], state: ReturnType<typeof resolveScoutVotes>,
  filters: Edition & { maxHours?: number }, now: number, aliasLookup?: GenreAliasLookup,
  intent?: ScoutIntent & { referenceGenre?: string }): ScoutPick[] {
  const { maxHours } = filters;
  const { preferences, progress, owned, scout: votes } = state;
  const authors = new Set(preferences.authors.map(term));
  const genres = compileGenrePreferences(preferences.genres, aliasLookup);
  const avoid = compileGenrePreferences([...preferences.avoid, ...(intent?.excluded ?? [])], aliasLookup);
  const requested = compileGenrePreferences(
    [intent?.referenceGenre, intent?.topic, intent?.mood].filter((s): s is string => !!s), aliasLookup);
  const hints = [intent?.topic, intent?.mood, intent?.coastal && 'coastal']
    .filter(Boolean).join(' ').split(/\s+/).filter(word => word.length > 2);
  const unknownAuthors = new Set(books.filter(b => !b.author?.trim()).map(b => normalizeForMatching(b.title)));
  const explicit = new Map(state.votes.map(v => [v.bookId, v.verdict]));
  const playback = new Map(progress.map(p => [p.bookId, p]));
  const authorVotes = new Map<string, number>();
  const genreVotes = new Map<string, number>();
  const heard = new Set<string>();
  function learn(author: string | null, labels: string[], weight: number) {
    if (author) authorVotes.set(term(author), (authorVotes.get(term(author)) ?? 0) + weight);
    for (const key of extractBookGenreKeys(labels, undefined, aliasLookup)) {
      genreVotes.set(key, (genreVotes.get(key) ?? 0) + weight);
    }
  }
  for (const book of books) {
    // Scout retains the original author and genre, even if ABS uses different
    // labels. The library projection is for the shelf, never a second vote.
    if (state.fromScout.has(book.id)) continue;
    const vote = explicit.get(book.id);
    const row = playback.get(book.id);
    if (vote) learn(book.author, book.genres, vote === 'accepted' ? 1 : -1);
    else if (row && book.author && deriveImplicitSignal(row, now)?.verdict === 'finished') {
      heard.add(term(book.author));
    }
  }
  for (const vote of votes) {
    learn(vote.author, vote.genre ? [vote.genre] : [], vote.verdict === 'accepted' ? 1 : -1);
  }

  const narrators = new Set(preferences.narrators?.map(normalizedCredit));
  const avoidNarrators = new Set(preferences.avoidNarrators?.map(normalizedCredit));
  const seriesTitle = (book: Book | ScoutBook) => {
    const suffix = seriesSuffix(book.title);
    return suffix && book.series && normalizedCredit(suffix.series) === normalizedCredit(book.series)
      && suffix.seriesSequence === book.seriesSequence ? suffix.title : book.title;
  };
  // Keep IDs separate. A different title at the same position creates an
  // ambiguous slot, never proof that this listener owns the external title.
  const external = catalog.filter(book => book.series).map(book => ({
    id: 'apple:' + book.providerId, title: seriesTitle(book), author: book.author,
    series: book.series!, seriesSequence: book.seriesSequence ?? null,
  }));
  const library = external.length ? books.filter(b => b.series).map(b => ({
    id: 'library:' + b.id, title: seriesTitle(b), author: b.author,
    series: b.series, seriesSequence: b.seriesSequence,
  })) : [];
  const series = listenerSeries([...library, ...external],
    new Set(progress.filter(p => p.isFinished).map(p => 'library:' + p.bookId)),
    new Set(state.votes.filter(v => v.verdict === 'rejected').map(v => 'library:' + v.bookId)), true);
  const ownedEditions = new Set(library.map(b => series.editions.get(b.id)).filter(Boolean));

  // Preserve legacy vote keys. When both recordings are in the current
  // catalog we can also honor a hide across a verified series subtitle.
  const hiddenEditions = new Set<string>();
  for (const book of catalog) {
    const edition = series.editions.get('apple:' + book.providerId);
    if (!edition) continue;
    const work = workKey(book.title, book.author);
    if (votes.some(v => v.verdict === 'rejected' && (v.providerId === book.providerId || v.work === work))) {
      hiddenEditions.add(edition);
    }
  }

  const seen = new Set<number>();
  const picks: ScoutPick[] = [];
  for (const [index, book] of catalog.entries()) {
    const { providerId, title, author, genre, durationSeconds } = book;
    const work = workKey(title, author);
    if (!work || owned.has(work) || unknownAuthors.has(normalizeForMatching(title))) continue;
    const edition = series.editions.get('apple:' + providerId);
    if (seen.has(providerId) || (edition && (ownedEditions.has(edition) || hiddenEditions.has(edition)))) continue;
    if (book.narrators?.some(name => avoidNarrators.has(normalizedCredit(name)))) continue;
    const narrator = book.narrators?.find(name => narrators.has(normalizedCredit(name)));
    const next = series.next.has('apple:' + providerId);
    // Keyword lookups can intentionally target a later volume. Describe
    // recommendations honor the same series boundaries as For you.
    if (intent && series.withheld.has('apple:' + providerId)) continue;
    if (intent?.nextSeries && !next) continue;
    if (!matchesEdition(book, filters)) continue;
    if (intent && !fitsScoutIntent(book, intent)) continue;
    if (maxHours !== undefined && (durationSeconds === null || durationSeconds > maxHours * 3600)) continue;
    if (avoid.size && (!genre || matchesAnyGenre([genre], undefined, avoid, aliasLookup))) continue;
    const matches = votes.filter(v => v.providerId === providerId || v.work === work);
    if (matches.some(v => v.verdict === 'rejected')) continue;
    seen.add(providerId);

    const name = term(author);
    const favorite = authors.has(name);
    const preferred = !!genre && matchesAnyGenre([genre], undefined, genres, aliasLookup);
    const byAuthor = Math.sign(authorVotes.get(name) ?? 0);
    const byGenre = genre
      ? Math.sign([...extractBookGenreKeys([genre], undefined, aliasLookup)].reduce((sum, key) => sum + (genreVotes.get(key) ?? 0), 0))
      : 0;
    const familiar = !authorVotes.has(name) && heard.has(name);
    const liked = matches.length > 0;
    // Provider relevance remains the baseline. No number of completions
    // can outweigh a single explicit author vote.
    const genreMatch = !!genre && matchesAnyGenre([genre], undefined, requested, aliasLookup);
    const titleWords = new Set(title.toLowerCase().split(/[^\p{L}\p{N}]+/u));
    const titleMatch = hints.some(word => titleWords.has(word));
    const score = 1 - index / 40 + (genreMatch ? 0.2 : 0) + (titleMatch ? 0.15 : 0) + (favorite ? 0.25 : 0) + (preferred ? 0.2 : 0)
      + (liked ? 0.2 : 0) + byAuthor * 0.15 + byGenre * 0.075 + (familiar ? 0.04 : 0)
      + (narrator ? 0.25 : 0) + (next ? 0.2 : 0);
    const reason = genreMatch ? 'Genre match · ' + genre : titleMatch ? 'Title matches your request'
      : favorite ? 'Favorite author' : preferred ? 'Matches ' + genre
      : liked ? 'You liked this on Scout' : byAuthor > 0 ? 'You liked this author'
      : byGenre > 0 ? 'You liked books in ' + genre : familiar ? 'You listened to this author'
      : 'Catalog match';
    const credits = [next && 'Next in ' + book.series, narrator && 'Favorite narrator · ' + narrator].filter(Boolean);
    picks.push({ ...book, work, score, reason: credits.join(' · ') || reason, verdict: liked ? 'accepted' : null });
  }
  // Select the best eligible performance before collapsing editions.
  const works = new Set<string>();
  const editions = new Set<string>();
  return picks.sort((a, b) => b.score - a.score).filter(pick => {
    const edition = series.editions.get('apple:' + pick.providerId);
    if (works.has(pick.work) || (edition && editions.has(edition))) return false;
    if (edition) editions.add(edition);
    works.add(pick.work);
    return true;
  }).slice(0, 12);
}
