import { z } from 'zod';
import { externalBookKey, normalizeForMatching } from '../externalKey.js';
import type { ScoutBook } from '../externalAudiobookLookup.js';
import type { Book } from '../types.js';
import type { ListenerStore } from './listenerStore.js';
import { deriveImplicitSignal } from './listeningSignals.js';
import type { ScoutVote } from './scoutStore.js';

export const scoutSearch = z.object({
  query: z.string().trim().min(1).max(160),
  maxHours: z.number().positive().max(100).optional(),
}).strict();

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

// Use only visible library metadata and this listener's current choices.
// External titles have no library vectors. Match known attributes directly.
export function rankScout(catalog: ScoutBook[], books: Book[], state: ReturnType<ListenerStore['read']>,
  votes: ScoutVote[], maxHours: number | undefined, now: number): ScoutPick[] {
  const { preferences, progress } = state;
  const authors = new Set(preferences.authors.map(term));
  const genres = new Set(preferences.genres.map(term));
  const avoid = new Set(preferences.avoid.map(term));
  const owned = new Set(books.map(b => workKey(b.title, b.author)));
  const unknownAuthors = new Set(books.filter(b => !b.author?.trim()).map(b => normalizeForMatching(b.title)));
  const explicit = new Map(state.votes.map(v => [v.bookId, v.verdict]));
  const playback = new Map(progress.map(p => [p.bookId, p]));
  const authorVotes = new Map<string, number>();
  const genreVotes = new Map<string, number>();
  const heard = new Set<string>();
  function learn(author: string | null, labels: string[], weight: number) {
    if (author) authorVotes.set(term(author), (authorVotes.get(term(author)) ?? 0) + weight);
    for (const label of new Set(labels.map(term))) genreVotes.set(label, (genreVotes.get(label) ?? 0) + weight);
  }
  for (const book of books) {
    const vote = explicit.get(book.id);
    const row = playback.get(book.id);
    if (vote) learn(book.author, book.genres, vote === 'accepted' ? 1 : -1);
    else if (row && book.author && deriveImplicitSignal(row, now)?.verdict === 'finished') {
      heard.add(term(book.author));
    }
  }
  for (const vote of votes) {
    // Once imported, use the library's feedback for this work only.
    if (!owned.has(vote.work)) learn(vote.author, vote.genre ? [vote.genre] : [], vote.verdict === 'accepted' ? 1 : -1);
  }

  const seen = new Set<number>();
  const works = new Set<string>();
  const picks: ScoutPick[] = [];
  for (const [index, book] of catalog.entries()) {
    const { providerId, title, author, genre, durationSeconds } = book;
    const work = workKey(title, author);
    if (!work || owned.has(work) || unknownAuthors.has(normalizeForMatching(title))) continue;
    if (seen.has(providerId) || works.has(work)) continue;
    if (maxHours !== undefined && (durationSeconds === null || durationSeconds > maxHours * 3600)) continue;
    if (avoid.size && (!genre || avoid.has(term(genre)))) continue;
    const matches = votes.filter(v => v.providerId === providerId || v.work === work);
    if (matches.some(v => v.verdict === 'rejected')) continue;
    seen.add(providerId);
    works.add(work);

    const name = term(author);
    const favorite = authors.has(name);
    const preferred = !!genre && genres.has(term(genre));
    const byAuthor = Math.sign(authorVotes.get(name) ?? 0);
    const byGenre = Math.sign(genreVotes.get(term(genre ?? '')) ?? 0);
    const familiar = !authorVotes.has(name) && heard.has(name);
    const liked = matches.length > 0;
    // Provider relevance remains the baseline. No number of completions
    // can outweigh a single explicit author vote.
    const score = 1 - index / 40 + (favorite ? 0.25 : 0) + (preferred ? 0.2 : 0)
      + (liked ? 0.2 : 0) + byAuthor * 0.15 + byGenre * 0.075 + (familiar ? 0.04 : 0);
    const reason = favorite ? 'Favorite author' : preferred ? 'Matches ' + genre
      : liked ? 'You liked this on Scout' : byAuthor > 0 ? 'You liked this author'
      : byGenre > 0 ? 'You liked books in ' + genre : familiar ? 'You listened to this author'
      : 'Catalog match';
    picks.push({ ...book, work, score, reason, verdict: liked ? 'accepted' : null });
  }
  return picks.sort((a, b) => b.score - a.score).slice(0, 12);
}
