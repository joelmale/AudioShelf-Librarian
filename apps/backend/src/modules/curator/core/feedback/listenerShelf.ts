import type { CuratorDb } from '../db.js';
import type { Book } from '../types.js';
import type { ListenerStore } from './listenerStore.js';
import { applyImplicitFeedback } from './listeningSignals.js';
import { buildTasteProfile, MIN_PROFILE_BOOKS, tasteScoreFor } from './tasteProfile.js';
import { EmbeddingStore } from '../retrieval/embeddings.js';
import { rankBooks } from '../retrieval/ranker.js';

const normalize = (term: string) => term.trim().toLowerCase();

// This path has no access to global listening history, chat or saved intents.
// Filter the catalog before clustering, ranking, counting or serializing.
export function listenerShelf(db: CuratorDb, state: ReturnType<ListenerStore['read']>,
  books: Book[], model: string, now: number) {
  const { votes, progress, saved, syncedAt, preferences } = state;
  const allowed = new Set(books.map(b => b.id));
  const store = new EmbeddingStore(db.getAllBookEmbeddings(model || undefined).filter(e => allowed.has(e.bookId)));
  const feedback = [...votes];
  // Explicit feedback wins over inferred signals, even on a finished book.
  // Rebuilding on read clears any stale abandonment after playback resumes.
  applyImplicitFeedback(progress, now, row => feedback.push({
    ...row, id: feedback.length, source: 'implicit', externalKey: null,
  }));
  const profile = buildTasteProfile({ feedback, progress, store, now });
  const verdicts = new Map(votes.map(v => [v.bookId, v.verdict]));
  const positive = new Set<string>();
  for (const f of feedback) {
    if (f.bookId && store.vectorFor(f.bookId) && verdicts.get(f.bookId) !== 'rejected'
      && (f.verdict === 'finished' || f.verdict === 'accepted')) positive.add(f.bookId);
  }
  const playback = new Map(progress.map(p => [p.bookId, p]));
  const genres = new Set(preferences.genres.map(normalize));
  const authors = new Set(preferences.authors.map(normalize));
  const avoid = new Set(preferences.avoid.map(normalize));
  const candidates = books.filter(b =>
    verdicts.get(b.id) !== 'rejected' && !(preferences.hideFinished && playback.get(b.id)?.isFinished)
    && !b.genres.some(g => avoid.has(normalize(g))));
  const ranked = rankBooks({
    candidates, weights: { semantic: 0, tag: 0, reception: 0, taste: profile ? 0.5 : 0 },
    tastePrior: book => profile ? tasteScoreFor(profile, store, book.id) : null,
  }, db).map(({ book, score, components }) => {
    const author = !!book.author && authors.has(normalize(book.author));
    const genre = book.genres.find(g => genres.has(normalize(g)));
    return {
      id: book.id, title: book.title, added: book.absAddedAt ?? 0,
      score: score + (author ? 0.25 : 0) + (genre ? 0.25 : 0),
      reason: author ? 'Favorite author' : genre ? 'Matches ' + genre
        : profile && store.vectorFor(book.id) && components.taste > 0.5 ? 'Similar to books you enjoyed' : 'From your library',
    };
  }).sort((a, b) => b.score - a.score || b.added - a.added || a.title.localeCompare(b.title));
  return {
    preferences, syncedAt,
    taste: { available: !!profile, positives: positive.size, minimum: MIN_PROFILE_BOOKS,
      modes: profile?.modes.length ?? 0, finished: progress.filter(p => p.isFinished).length },
    recommendations: ranked.slice(0, 12).map(({ id, reason }) => ({ id, reason })),
    books: books.map(b => ({
      id: b.id, title: b.title, author: b.author, genres: b.genres,
      verdict: verdicts.get(b.id) ?? null, saved: saved.has(b.id),
      finished: playback.get(b.id)?.isFinished ?? false, progress: playback.get(b.id)?.progress ?? 0,
    })),
  };
}
