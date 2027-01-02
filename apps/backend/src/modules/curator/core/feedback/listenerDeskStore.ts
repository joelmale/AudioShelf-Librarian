import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';

export const deskSchema = `
CREATE TABLE IF NOT EXISTS listener_desk (
  listener INTEGER NOT NULL REFERENCES listener_profiles(id) ON DELETE CASCADE,
  id TEXT NOT NULL, updated_at INTEGER NOT NULL, turns TEXT NOT NULL,
  PRIMARY KEY(listener, id)
);
`;

const id = z.string().uuid();
const version = z.number().int().positive();
const message = z.string().trim().min(1).max(500);
export const deskRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }).strict(),
  z.object({ action: z.literal('open'), id }).strict(),
  z.object({ action: z.literal('delete'), id, version }).strict(),
  z.object({ action: z.literal('send'), message, thread: z.object({ id, version }).strict().optional() }).strict(),
]);

export type DeskRequest = z.infer<typeof deskRequest>;
export type DeskTurn = {
  question: string;
  answer: string;
  picks: { id: string; reason: string }[];
  references: string[];
};
type Thread = { id: string; turns: DeskTurn[] };
type Row = { id: string; turns: string };

export const MAX_THREADS = 30;
export const MAX_TURNS = 20;

// Never expose even the subject of a conversation that used a book the
// listener can no longer see. Leave an opaque entry so they can delete it.
function readable(thread: Thread, allowed: ReadonlySet<string>) {
  return thread.turns.every(turn => turn.picks.every(pick => allowed.has(pick.id))
    && turn.references.every(id => allowed.has(id)));
}

export class ListenerDeskStore {
  constructor(private readonly db: Database.Database, private readonly listener: number) {}

  list(allowed: ReadonlySet<string>) {
    const rows = this.db.prepare('SELECT id, turns FROM listener_desk WHERE listener=? ORDER BY updated_at DESC, id')
      .all(this.listener) as Row[];
    return rows.map(({ id, turns: json }) => {
      const turns: DeskTurn[] = JSON.parse(json);
      return { id, version: turns.length,
        title: readable({ id, turns }, allowed) ? turns[0]!.question.slice(0, 80) : null };
    });
  }

  open(id: string, allowed: ReadonlySet<string>) {
    const row = this.db.prepare('SELECT id, turns FROM listener_desk WHERE listener=? AND id=?')
      .get(this.listener, id) as Row | undefined;
    if (!row) return null;
    const thread: Thread = { id, turns: JSON.parse(row.turns) };
    return readable(thread, allowed) ? thread : null;
  }

  // Compare the turn count in SQL as well. A stale tab cannot replace a
  // newer exchange, delete it or resurrect a conversation after deletion.
  append(previous: Thread | null, turn: DeskTurn) {
    const id = previous?.id ?? randomUUID();
    const turns = [...(previous?.turns ?? []), turn];
    const json = JSON.stringify(turns);
    const result = previous
      ? this.db.prepare(`UPDATE listener_desk SET turns=?, updated_at=?
          WHERE listener=? AND id=? AND json_array_length(turns)=?`)
        .run(json, Date.now(), this.listener, id, previous.turns.length)
      : this.db.prepare(`INSERT INTO listener_desk(listener, id, updated_at, turns)
          SELECT ?,?,?,? WHERE (SELECT count(*) FROM listener_desk WHERE listener=?) < ?`)
        .run(this.listener, id, Date.now(), json, this.listener, MAX_THREADS);
    return result.changes ? { id, turns } : null;
  }

  delete(id: string, version: number) {
    return this.db.prepare('DELETE FROM listener_desk WHERE listener=? AND id=? AND json_array_length(turns)=?')
      .run(this.listener, id, version).changes === 1;
  }
}
