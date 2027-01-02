import type { CuratorDb } from '../db.js';
import { editionEvidence, matchesEdition } from '../edition.js';
import type { Book } from '../types.js';
import { buildGenreAliasLookup, compileGenrePreferences, matchesAnyGenre } from './genreMatching.js';
import { MAX_THREADS, MAX_TURNS, type DeskRequest, type DeskTurn } from './listenerDeskStore.js';
import { resolveScoutVotes } from './listenerScout.js';
import { normalizedCredit } from './listenerSeries.js';
import { listenerShelf } from './listenerShelf.js';
import type { ListenerStore } from './listenerStore.js';
import { interpretScout } from './scoutIntent.js';

const more = /^(?:show me |give me )?(?:more|more like these|what else|another|other suggestions)[.!?]*$/i;
const general = /^(?:what should i (?:read|listen to)(?: next)?|surprise me|pick for me|recommend something)[.!?]*$/i;
const unavailable = { status: 404, body: { error: 'This conversation is unavailable. Reload Desk to see your conversations.' } };
const conflict = { status: 409, body: { error: 'This conversation changed. Reload Desk before trying again.' } };

// This entry point receives the intersected mirror, never operator threads,
// tools or a model client. Only server-owned previous turns can supply context.
export function listenerDesk(input: DeskRequest, db: CuratorDb, store: ListenerStore,
  books: Book[], visible: Set<string>, model: string) {
  const desk = store.desk;
  const byId = new Map(books.map(book => [book.id, book]));
  const allowed = new Set(byId.keys());
  function response(thread: { id: string; turns: DeskTurn[] } | null) {
    return { status: 200, body: {
      threads: desk.list(allowed),
      thread: thread && { id: thread.id, turns: thread.turns.map(({ question, answer, picks }) => ({
        question, answer, picks: picks.map(({ id, reason }) => {
          const { title, author, durationSeconds } = byId.get(id)!;
          return { id, reason, title, author, durationSeconds };
        }),
      })) },
    } };
  }

  if (input.action === 'list') return response(null);
  if (input.action === 'delete') return desk.delete(input.id, input.version) ? response(null) : unavailable;
  if (input.action === 'open') {
    const thread = desk.open(input.id, allowed);
    return thread ? response(thread) : unavailable;
  }
  const previous = input.thread ? desk.open(input.thread.id, allowed) : null;
  if (input.thread && !previous) return unavailable;
  if (previous && previous.turns.length !== input.thread?.version) return conflict;
  const clarify = (error: string) => ({ status: 422, body: { ...response(previous).body, error } });
  const history = previous?.turns ?? [];
  if (history.length >= MAX_TURNS) return clarify('This conversation is full. Start a new conversation.');
  const questions = [...history.map(turn => turn.question), input.message];
  const plan = interpretScout(questions.map(query => ({
    query: more.test(query) || general.test(query) ? '' : query,
  })), 'library');
  if ('clarification' in plan) return clarify(plan.clarification);

  const aliases = buildGenreAliasLookup(db);
  const genres = (labels: string[]) => compileGenrePreferences(labels, aliases);
  const topic = genres([plan.topic]);
  const words = normalizedCredit(plan.topic).split(' ');
  const mood = genres(plan.mood ? [plan.mood] : []);
  const excluded = genres(plan.excluded);
  const same = (value: string | null, term: string) => normalizedCredit(value ?? '') === normalizedCredit(term);
  const references = plan.reference
    ? books.filter(b => same(b.title, plan.reference!) || same(b.author, plan.reference!)) : [];
  const related = genres(references.flatMap(book => book.genres));
  if (plan.reference && !related.size) return clarify('Choose a title or author with a genre in your library.');
  const skip = new Set(more.test(input.message) ? history.flatMap(turn => turn.picks.map(p => p.id)) : []);
  const state = resolveScoutVotes(books, store.read(allowed, visible), store.scout.votes());
  const { recommendations } = listenerShelf(db, state, books, model, Date.now(), (book, tags, next) => {
    if (!matchesEdition(editionEvidence(book.title, book), plan)) return false;
    if (plan.maxHours !== undefined) {
      const seconds = plan.maxHours * 3600;
      if (!book.durationSeconds || (plan.strict ? book.durationSeconds >= seconds : book.durationSeconds > seconds)) return false;
    }
    if (plan.author && !same(book.author, plan.author)) return false;
    if (plan.narrator && !book.narrator?.some(name => same(name, plan.narrator!))) return false;
    if (plan.nextSeries && (!next || !same(book.series, plan.nextSeries))) return false;
    const matches = (keys: Set<string>) => matchesAnyGenre(book.genres, tags, keys, aliases);
    if (matches(excluded) || (plan.reference && (same(book.title, plan.reference) || !matches(related)))) return false;
    const text = normalizedCredit([book.title, book.author, book.series, ...book.genres,
      ...(book.narrator ?? []), ...(tags?.map(t => t.tag) ?? [])].join(' '));
    if (plan.topic && !matches(topic) && !text.includes(normalizedCredit(plan.topic))) {
      // Scout drops filler words, including articles inside book titles.
      const titleWords = new Set(normalizedCredit(book.title).split(/[^\p{L}\p{N}]+/u));
      if (!words.every(word => titleWords.has(word))) return false;
    }
    if (plan.mood && !matches(mood) && !text.includes(plan.mood)) return false;
    return !plan.coastal || /\b(coast|coastal|beach|seaside|oceanfront)\b/.test(text);
  }, skip);
  const picks = recommendations.slice(0, 3).map(({ id, reason }) => ({ id, reason }));
  const answer = picks.length
    ? 'I found ' + picks.length + (picks.length === 1 ? ' match' : ' matches') + ' on your shelf. You can narrow these down or ask for more.'
    : 'I couldn’t find a match with these filters. Try another topic or start a new conversation to clear the filters.';
  const saved = desk.append(previous, { question: input.message, answer, picks, references: references.map(b => b.id) });
  if (!saved) return previous ? conflict : clarify('Delete a conversation first. You can keep up to ' + MAX_THREADS + '.');
  return response(saved);
}
