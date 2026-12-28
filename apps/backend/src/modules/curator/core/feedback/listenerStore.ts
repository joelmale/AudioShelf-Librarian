import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { ListeningProgress, ListeningSession, RecFeedback } from '../types.js';

// No upgrade can identify the owner of the old instance-wide tables. Leave
// them untouched and never use them as a default for a new listener.
export const listenerSchema = `
CREATE TABLE IF NOT EXISTS listener_profiles (
  id INTEGER PRIMARY KEY, server TEXT NOT NULL, abs_user TEXT NOT NULL,
  preferences TEXT NOT NULL DEFAULT '{}', synced_at INTEGER,
  UNIQUE(server, abs_user)
);
CREATE TABLE IF NOT EXISTS listener_progress (
  listener INTEGER NOT NULL REFERENCES listener_profiles(id) ON DELETE CASCADE,
  book TEXT NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(listener, book)
);
CREATE TABLE IF NOT EXISTS listener_sessions (
  listener INTEGER NOT NULL REFERENCES listener_profiles(id) ON DELETE CASCADE,
  session TEXT NOT NULL, book TEXT NOT NULL, started INTEGER NOT NULL, duration INTEGER NOT NULL,
  PRIMARY KEY(listener, session)
);
CREATE TABLE IF NOT EXISTS listener_choices (
  listener INTEGER NOT NULL REFERENCES listener_profiles(id) ON DELETE CASCADE,
  book TEXT NOT NULL, verdict TEXT CHECK(verdict IN ('accepted','rejected')),
  voted_at INTEGER, saved INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(listener, book)
);
`;

const terms = z.array(z.string().trim().min(1).max(100)).max(30);
export const preferencesSchema = z.object({
  genres: terms, authors: terms, avoid: terms, hideFinished: z.boolean(),
}).strict();
export type Preferences = z.infer<typeof preferencesSchema>;
export const changeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('preferences'), preferences: preferencesSchema }).strict(),
  z.object({ type: z.literal('vote'), bookId: z.string().min(1).max(512),
    verdict: z.enum(['accepted', 'rejected']).nullable() }).strict(),
  z.object({ type: z.literal('save'), bookId: z.string().min(1).max(512), saved: z.boolean() }).strict(),
]);
export type Change = z.infer<typeof changeSchema>;

// Bound once from the verified ABS identity. Public methods deliberately
// have no user parameter and cannot query another listener.
export class ListenerStore {
  private readonly id: number;

  constructor(private readonly db: Database.Database, server: string, user: string) {
    db.prepare('INSERT INTO listener_profiles(server,abs_user) VALUES(?,?) ON CONFLICT DO NOTHING').run(server, user);
    this.id = (db.prepare('SELECT id FROM listener_profiles WHERE server=? AND abs_user=?')
      .get(server, user) as { id: number }).id;
  }

  sync(progress: ListeningProgress[], sessions: ListeningSession[], now: number) {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM listener_progress WHERE listener=?').run(this.id);
      const put = this.db.prepare('INSERT OR REPLACE INTO listener_progress VALUES(?,?,?)');
      for (const row of progress) put.run(this.id, row.bookId, JSON.stringify(row));
      const insert = this.db.prepare('INSERT INTO listener_sessions VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING');
      for (const row of sessions) insert.run(this.id, row.id, row.bookId, row.startedAt, row.duration);
      this.db.prepare('UPDATE listener_profiles SET synced_at=? WHERE id=?').run(now, this.id);
    })();
  }

  change(change: Change, now: number) {
    if (change.type === 'preferences') {
      this.db.prepare('UPDATE listener_profiles SET preferences=? WHERE id=?')
        .run(JSON.stringify(change.preferences), this.id);
    } else if (change.type === 'save') {
      this.db.prepare(`INSERT INTO listener_choices(listener,book,saved) VALUES(?,?,?)
        ON CONFLICT(listener,book) DO UPDATE SET saved=excluded.saved`)
        .run(this.id, change.bookId, Number(change.saved));
    } else {
      this.db.prepare(`INSERT INTO listener_choices(listener,book,verdict,voted_at) VALUES(?,?,?,?)
        ON CONFLICT(listener,book) DO UPDATE SET verdict=excluded.verdict,voted_at=excluded.voted_at`)
        .run(this.id, change.bookId, change.verdict, now);
    }
  }

  read(allowed: Set<string>) {
    const row = this.db.prepare('SELECT preferences,synced_at FROM listener_profiles WHERE id=?')
      .get(this.id) as { preferences: string; synced_at: number | null };
    const preferences = preferencesSchema.parse({
      genres: [], authors: [], avoid: [], hideFinished: true, ...JSON.parse(row.preferences),
    });
    const progress = (this.db.prepare('SELECT book,snapshot FROM listener_progress WHERE listener=?')
      .all(this.id) as { book: string; snapshot: string }[])
      .filter(p => allowed.has(p.book)).map(p => JSON.parse(p.snapshot) as ListeningProgress);
    const choices = this.db.prepare('SELECT * FROM listener_choices WHERE listener=?')
      .all(this.id) as { book: string; verdict: 'accepted' | 'rejected' | null; voted_at: number; saved: number }[];
    const votes: RecFeedback[] = [];
    const saved = new Set<string>();
    for (const c of choices) {
      if (!allowed.has(c.book)) continue;
      if (c.saved) saved.add(c.book);
      if (c.verdict) votes.push({ id: votes.length, bookId: c.book, verdict: c.verdict, createdAt: c.voted_at,
        source: 'explicit', externalKey: null, queryText: '', weight: 1 });
    }
    return { preferences, progress, votes, saved, syncedAt: row.synced_at };
  }
}
