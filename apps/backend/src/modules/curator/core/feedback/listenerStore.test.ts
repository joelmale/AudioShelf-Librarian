import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { resolveScoutVotes } from './listenerScout.js';
import { ListenerStore, listenerSchema } from './listenerStore.js';

let db: Database.Database;
let a: ListenerStore;
const all = new Set(['garden', 'moon']);
const picks = [{ id: 'garden', score: 0.62 }, { id: 'moon', score: 0.42 }];
const vote = { type: 'vote', bookId: 'moon', verdict: 'accepted' } as const;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(listenerSchema);
  a = new ListenerStore(db, 'server', 'a');
});
afterEach(() => db.close());

it('keeps the voted Scout list, its server rank and score, and only one active vote per work', () => {
  db.exec(listenerSchema);
  const book = { providerId: 44, work: 'ext:tide|bay', title: 'Tide', author: 'Bay', genre: 'Mystery',
    score: 0.96, durationSeconds: null, reason: 'Catalog match', verdict: null };
  const first = a.scout.issue([{ ...book, providerId: 22, work: 'ext:sea|bay', title: 'Sea' }, book], 1);
  const second = a.scout.issue([{ ...book, providerId: 55 }], 3);
  expect(a.scout.vote(first.slateId, 44, 'rejected', 4)).toBe(true);
  expect(a.scout.vote(second.slateId, 55, 'accepted', 5)).toBe(true);
  expect(a.scout.votes()).toEqual([expect.objectContaining({ providerId: 55, verdict: 'accepted' })]);
  expect(new ListenerStore(db, 'other', 'a').scout.votes()).toEqual([]);
  a.scout.issue([], 100_000_000);
  expect(db.prepare('SELECT rank, score, verdict FROM listener_scout_picks WHERE slate=? ORDER BY rank')
    .all(first.slateId)).toEqual([{ rank: 0, score: 0.96, verdict: null }, { rank: 1, score: 0.96, verdict: 'rejected' }]);
  expect(a.scout.vote(first.slateId, 44, null, 100_000_000)).toBe(false);
});

it('applies one active Scout choice with its original date only to a unique visible title and author', () => {
  const pick = { providerId: 87, work: 'ext:moon|rene', title: 'Moon', author: 'René', genre: 'Sci-Fi',
    score: 0.8, durationSeconds: null, reason: 'Catalog match', verdict: null };
  const first = a.scout.issue([pick], 10);
  const second = a.scout.issue([{ ...pick, providerId: 88 }], 11);
  expect(a.scout.vote(second.slateId, 88, 'accepted', 12)).toBe(true);
  expect(a.scout.vote(first.slateId, 87, null, 13)).toBe(false);
  const book = { id: 'moon', title: 'Moon (Unabridged)', author: 'Rene' };
  const match = (books: Array<{ id: string; title: string; author: string | null }>) =>
    resolveScoutVotes(books, a.read(all), a.scout.votes()).votes;
  expect(match([{ ...book, author: null }])).toEqual([]);
  expect(match([{ ...book, author: 'Other' }])).toEqual([]);
  expect(match([{ ...book, title: 'Moon II' }])).toEqual([]);
  expect(match([{ ...book, title: 'Moon 月' }])).toEqual([]);
  expect(match([{ ...book, author: 'Rene 李' }])).toEqual([]);
  expect(match([book, { ...book, id: 'garden' }])).toEqual([]);
  expect(match([book, { ...book, id: 'garden', author: 'Other' }])).toEqual([
    expect.objectContaining({ bookId: 'moon', createdAt: 12, source: 'explicit', verdict: 'accepted' }),
  ]);
  expect(a.read(all).votes).toEqual([]);
  a.change({ type: 'vote', bookId: 'moon', verdict: 'rejected' }, 14);
  a.scout.forget(second.slateId, 88);
  expect(match([book])).toEqual([expect.objectContaining({ bookId: 'moon', verdict: 'rejected', createdAt: 14 })]);
});

it.each(['forget', 'undo'])('blocks delayed votes from earlier lists after %s', method => {
  const pick = { providerId: 44, work: 'ext:tide|bay', title: 'Tide', author: 'Bay', genre: 'Mystery',
    score: 0.96, durationSeconds: null, reason: 'Catalog match', verdict: null };
  const stale = a.scout.issue([pick], 1);
  const current = a.scout.issue([{ ...pick, providerId: 55 }], 2);
  expect(a.scout.vote(current.slateId, 55, 'accepted', 3)).toBe(true);
  if (method === 'forget') a.scout.forget(current.slateId, 55);
  else expect(a.scout.vote(current.slateId, 55, null, 4)).toBe(true);
  expect(a.scout.vote(stale.slateId, 44, 'accepted', 5)).toBe(false);
  expect(a.scout.votes()).toEqual([]);
  const fresh = a.scout.issue([pick], 6);
  expect(a.scout.vote(fresh.slateId, 44, 'accepted', 7)).toBe(true);
});

function trace(slate: string) {
  return db.prepare('SELECT rank,score,shown_at,voted_at,verdict FROM listener_picks WHERE slate=? AND book=?')
    .get(slate, 'moon');
}

it('attributes a vote and undo to the right appearance of a repeated book', () => {
  const first = a.recordSlate(picks, 1);
  const second = a.recordSlate([{ id: 'moon', score: 0.82 }], 2);
  expect(trace(first)).toMatchObject({ rank: 1, score: 0.42, shown_at: null });
  expect(a.markShown(first, all, 3)).toBe(true);
  expect(a.markShown(first, all, 4)).toBe(true);
  expect(a.change({ ...vote, slateId: second }, 5)).toBe(true);
  expect(trace(second)).toEqual({ rank: 0, score: 0.82, shown_at: 5, voted_at: 5, verdict: 'accepted' });
  expect(a.change({ ...vote, slateId: second, verdict: null }, 6)).toBe(true);
  expect(a.read(all).votes).toEqual([]);
  expect(trace(second)).toMatchObject({ shown_at: 5, voted_at: 6, verdict: null });
  a.change(vote, 7);
  expect(trace(first)).toMatchObject({ shown_at: 3, voted_at: null, verdict: null });
  expect(trace(second)).toMatchObject({ voted_at: 6, verdict: null });
});

it('denies foreign or unlisted books without touching preferences', () => {
  const b = new ListenerStore(db, 'server', 'b');
  const slateId = a.recordSlate(picks, 1);
  expect(b.markShown(slateId, all, 2)).toBe(false);
  expect(a.markShown(slateId, new Set(['moon']), 2)).toBe(false);
  expect(b.change({ ...vote, slateId }, 3)).toBe(false);
  expect(a.change({ ...vote, slateId, bookId: 'other' }, 4)).toBe(false);
  expect(b.read(all).votes).toEqual([]);
  expect(a.read(new Set(['other'])).votes).toEqual([]);
  expect(trace(slateId)).toMatchObject({ shown_at: null, voted_at: null });
});

it('rolls back attribution if a vote cannot be stored', () => {
  const slateId = a.recordSlate(picks, 1);
  db.exec("CREATE TRIGGER fail_vote BEFORE INSERT ON listener_choices BEGIN SELECT RAISE(ABORT, 'failed'); END");
  expect(() => a.change({ ...vote, slateId }, 3)).toThrow('failed');
  expect(trace(slateId)).toMatchObject({ shown_at: null, voted_at: null });
});

it('keeps the entire comparison set if the shown acknowledgment was lost', () => {
  const slateId = a.recordSlate(picks, 1);
  expect(a.change({ ...vote, bookId: 'garden', slateId }, 2)).toBe(true);
  a.recordSlate(picks, 86_400_004);
  expect(trace(slateId)).toEqual({ rank: 1, score: 0.42, shown_at: 2, voted_at: null, verdict: null });
});

it('prunes only old unseen picks for this listener', () => {
  const b = new ListenerStore(db, 'server', 'b');
  const foreign = b.recordSlate(picks, 1);
  const displayed = a.recordSlate(picks, 1);
  a.markShown(displayed, all, 2);
  const background = a.recordSlate(picks, 3);
  a.recordSlate(picks, 86_400_004);
  expect(trace(background)).toBeUndefined();
  expect(trace(displayed)).toMatchObject({ shown_at: 2 });
  expect(trace(foreign)).toBeDefined();
});

it('keeps narrator choices across legacy updates without changing the old preferences document', () => {
  const base = { genres: [], authors: [], hideFinished: true, avoid: [] };
  a.change({ type: 'preferences', preferences: {
    ...base, narrators: ['Lake'], avoidNarrators: ['Ocean'],
  } }, 1);
  const stored = db.prepare('SELECT preferences FROM listener_profiles').get() as { preferences: string };
  expect(JSON.parse(stored.preferences)).toEqual(base);
  db.exec(listenerSchema);
  const reopened = new ListenerStore(db, 'server', 'a');
  reopened.change({ type: 'preferences', preferences: { ...base, genres: ['Mystery'] } }, 2);
  expect(reopened.read(all).preferences).toMatchObject({
    genres: ['Mystery'], narrators: ['Lake'], avoidNarrators: ['Ocean'],
  });
  expect(new ListenerStore(db, 'another', 'a').read(all).preferences).toMatchObject({
    narrators: [], avoidNarrators: [],
  });
  reopened.change({ type: 'preferences', preferences: { ...base, narrators: [] } }, 3);
  expect(a.read(all).preferences).toMatchObject({ narrators: [], avoidNarrators: ['Ocean'] });
  reopened.change({ type: 'preferences', preferences: { ...base, avoidNarrators: [] } }, 4);
  expect(a.read(all).preferences).toMatchObject({ narrators: [], avoidNarrators: [] });
});

it('rolls back base preference changes if writing narrator choices fails', () => {
  db.exec("CREATE TRIGGER fail_names BEFORE INSERT ON listener_narrator_preferences BEGIN SELECT RAISE(ABORT,'failure'); END");
  expect(() => a.change({ type: 'preferences', preferences: {
    authors: ['Author'], genres: [], avoid: [], hideFinished: false, narrators: ['Reader'],
  } }, 1)).toThrow('failure');
  expect(a.read(all).preferences).toMatchObject({ authors: [], narrators: [], hideFinished: true });
});

it('saves nullable edition filters independently and leaves the old preferences document readable', () => {
  const base = { genres: [], authors: [], hideFinished: true, avoid: [] };
  a.change({ type: 'preferences', preferences: { ...base, language: 'French', abridged: false } }, 1);
  const stored = db.prepare('SELECT preferences FROM listener_profiles').get() as { preferences: string };
  expect(JSON.parse(stored.preferences)).toEqual(base);
  db.exec(listenerSchema);
  const reopened = new ListenerStore(db, 'server', 'a');
  reopened.change({ type: 'preferences', preferences: { ...base, narrators: ['Reef'] } }, 2);
  expect(reopened.read(all).preferences).toMatchObject({ language: 'French', abridged: false });
  reopened.change({ type: 'preferences', preferences: { ...base, language: null } }, 3);
  expect(a.read(all).preferences).toMatchObject({ language: null, abridged: false, narrators: ['Reef'] });
  db.exec("CREATE TRIGGER fail_editions BEFORE INSERT ON listener_edition_preferences BEGIN SELECT RAISE(ABORT,'failure'); END");
  expect(() => a.change({ type: 'preferences', preferences: { ...base, abridged: true, genres: ['New'] } }, 4))
    .toThrow('failure');
  expect(a.read(all).preferences).toMatchObject({ genres: [], abridged: false });
});
