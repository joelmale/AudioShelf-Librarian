import { editionEvidence, matchesEdition, scoutLanguages } from '../edition.js';
import type { CuratorDb } from '../db.js';
import type { Book, BookTag } from '../types.js';
import type { resolveScoutVotes } from './listenerScout.js';
import {
  MIN_BOOK_TAG_CONFIDENCE,
  buildGenreAliasLookup,
  compileGenrePreferences,
  findMatchingGenreLabel,
  matchesAnyGenre,
} from './genreMatching.js';
import { applyImplicitFeedback } from './listeningSignals.js';
import { listenerSeries, normalizedCredit } from './listenerSeries.js';
import { listenerTaste } from './tasteProfile.js';
import { EmbeddingStore } from '../retrieval/embeddings.js';
import { rankBooks } from '../retrieval/ranker.js';

const normalize = (term: string) => term.trim().toLowerCase();

// This path has no access to global listening history, chat or saved intents.
// Filter the catalog before clustering, ranking, counting or serializing.
export function listenerShelf(db: CuratorDb, state: ReturnType<typeof resolveScoutVotes>,
  books: Book[], model: string, now: number,
  include?: (book: Book, tags: readonly BookTag[] | undefined, next: boolean) => boolean,
  omit?: ReadonlySet<string>) {
  const { votes, progress, saved, syncedAt, preferences } = state;
  const allowed = new Set(books.map(b => b.id));
  const store = new EmbeddingStore(db.getAllBookEmbeddings(model || undefined).filter(e => allowed.has(e.bookId)));
  const aliasLookup = buildGenreAliasLookup(db);
  const bookTagsByBookId = new Map<string, BookTag[]>();
  for (const tag of db.getAllBookTags()) {
    if (!allowed.has(tag.bookId)) continue;
    if ((tag.category !== 'genre' && tag.category !== 'mood') || tag.confidence < MIN_BOOK_TAG_CONFIDENCE) continue;
    let list = bookTagsByBookId.get(tag.bookId);
    if (!list) {
      list = [];
      bookTagsByBookId.set(tag.bookId, list);
    }
    list.push(tag);
  }
  const feedback = [...votes];
  // Explicit feedback wins over inferred signals, even on a finished book.
  // Rebuilding on read clears any stale abandonment after playback resumes.
  applyImplicitFeedback(progress, now, row => feedback.push({
    ...row, id: feedback.length, source: 'implicit', externalKey: null,
  }));
  const profile = listenerTaste({ feedback, progress, store, now });
  const verdicts = new Map(votes.map(v => [v.bookId, v.verdict]));
  const playback = new Map(progress.map(p => [p.bookId, p]));
  const genres = compileGenrePreferences(preferences.genres, aliasLookup);
  const authors = new Set(preferences.authors.map(normalize));
  const avoid = compileGenrePreferences(preferences.avoid, aliasLookup);
  const favorites = new Set(preferences.narrators?.map(normalizedCredit));
  const excluded = new Set(preferences.avoidNarrators?.map(normalizedCredit));
  const credits = new Map(books.map(b => [b.id, (b.narrator ?? []).map(name => name.trim()).filter(Boolean)]));
  const editions = new Map(books.map(book => [book.id, editionEvidence(book.title, book)]));
  const series = listenerSeries(books,
    new Set(progress.filter(p => p.isFinished).map(p => p.bookId)),
    new Set(books.filter(b => verdicts.get(b.id) === 'rejected').map(b => b.id)), preferences.hideFinished);
  const candidates = books.filter(b =>
    verdicts.get(b.id) !== 'rejected' && !(preferences.hideFinished && playback.get(b.id)?.isFinished)
    && matchesEdition(editions.get(b.id)!, preferences)
    && !series.withheld.has(b.id)
    && !credits.get(b.id)?.some(name => excluded.has(normalizedCredit(name)))
    && !matchesAnyGenre(b.genres, bookTagsByBookId.get(b.id), avoid, aliasLookup)
    && (!include || include(b, bookTagsByBookId.get(b.id), series.next.has(b.id))));
  const ranked = rankBooks({
    candidates, weights: { semantic: 0, tag: 0, reception: 0, taste: profile.summary.available ? 0.5 : 0 },
    tastePrior: book => profile.scoreFor(book.id),
  }, db).map(({ book, score, components }) => {
    const author = !!book.author && authors.has(normalize(book.author));
    const genre = findMatchingGenreLabel(book.genres, bookTagsByBookId.get(book.id), genres, aliasLookup);
    const narrator = credits.get(book.id)?.find(name => favorites.has(normalizedCredit(name)));
    const next = series.next.has(book.id);
    const reasons = [];
    if (next) reasons.push('Next in ' + book.series);
    if (narrator) reasons.push('Favorite narrator · ' + narrator);
    return {
      id: book.id, title: book.title, added: book.absAddedAt ?? 0,
      score: score + (author ? 0.25 : 0) + (genre ? 0.25 : 0)
        + (narrator ? 0.25 : 0) + (next ? 0.20 : 0),
      reason: reasons.length ? reasons.join(' · ') : author ? 'Favorite author' : genre ? 'Matches ' + genre
        : components.taste > 0.5 ? 'Matches your taste profile' : 'From your library',
    };
  }).sort((a, b) => b.score - a.score || b.added - a.added || a.title.localeCompare(b.title));
  // Choose an edition after all exclusions and scoring, before the top-12 cutoff.
  const seen = new Set<string>();
  for (const id of omit ?? []) {
    const work = series.editions.get(id);
    if (work) seen.add(work);
  }
  const unique = ranked.filter(({ id }) => {
    if (omit?.has(id)) return false;
    const work = series.editions.get(id);
    if (!work) return true;
    if (seen.has(work)) return false;
    seen.add(work);
    return true;
  });
  return {
    preferences, syncedAt, scoutLanguages,
    nextInSeries: unique.filter(pick => series.next.has(pick.id)).map(pick => pick.id),
    taste: { ...profile.summary, finished: progress.filter(p => p.isFinished).length },
    recommendations: unique.slice(0, 12).map(({ id, reason, score }) => ({ id, reason, score })),
    books: books.map(b => ({
      id: b.id, title: b.title, author: b.author, genres: b.genres,
      ...editions.get(b.id),
      narrators: credits.get(b.id) ?? [], series: b.series, seriesSequence: b.seriesSequence,
      verdict: verdicts.get(b.id) ?? null, fromScout: state.fromScout.has(b.id), saved: saved.has(b.id),
      finished: playback.get(b.id)?.isFinished ?? false, progress: playback.get(b.id)?.progress ?? 0,
    })),
  };
}
