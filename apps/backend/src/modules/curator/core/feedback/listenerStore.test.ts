import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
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
