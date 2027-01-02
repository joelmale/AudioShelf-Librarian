import { ListenerDeskStore, deskSchema } from './listenerDeskStore.js';
import { scheduleSchema } from './listenerScheduleStore.js';
import { ScoutStore, scoutSchema } from './scoutStore.js';
import { languageFilter } from '../edition.js';
import { randomUUID } from 'node:crypto';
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
-- Older releases parse listener_profiles.preferences strictly. Keep that
-- document readable even after a listener saves narrator preferences.
CREATE TABLE IF NOT EXISTS listener_narrator_preferences (
  listener INTEGER PRIMARY KEY REFERENCES listener_profiles(id) ON DELETE CASCADE,
  favorites TEXT NOT NULL DEFAULT '[]', exclusions TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS listener_edition_preferences (
  listener INTEGER PRIMARY KEY REFERENCES listener_profiles(id) ON DELETE CASCADE,
  language TEXT, abridged INTEGER CHECK(abridged IN (0,1))
);
CREATE TABLE IF NOT EXISTS listener_progress (
  listener INTEGER NOT NULL REFERENCES listener_profiles(id) ON DELETE CASCADE,
  book TEXT NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(listener, book)
);
-- Keep only ids of visible books missing at the last successful sync.
-- This lets us omit revoked titles from counts without retaining their playback.
CREATE TABLE IF NOT EXISTS listener_sync_gaps (
  listener INTEGER NOT NULL REFERENCES listener_profiles(id) ON DELETE CASCADE,
  book TEXT NOT NULL, PRIMARY KEY(listener, book)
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
-- A returned list becomes an impression only after the For you tab
-- acknowledges it, or when a listener votes on that particular pick.
CREATE TABLE IF NOT EXISTS listener_picks (
  listener INTEGER NOT NULL REFERENCES listener_profiles(id) ON DELETE CASCADE,
  slate TEXT NOT NULL, book TEXT NOT NULL, rank INTEGER NOT NULL, score REAL NOT NULL,
  created_at INTEGER NOT NULL, shown_at INTEGER, voted_at INTEGER,
  verdict TEXT CHECK(verdict IN ('accepted','rejected')),
  PRIMARY KEY(listener, slate, book), UNIQUE(listener, slate, rank)
);
CREATE INDEX IF NOT EXISTS listener_picks_pending
  ON listener_picks(listener, created_at) WHERE shown_at IS NULL;
${scheduleSchema}
${scoutSchema}
${deskSchema}
`;

const terms = z.array(z.string().trim().min(1).max(100)).max(30);
export const preferencesSchema = z.object({
  genres: terms, authors: terms, avoid: terms, hideFinished: z.boolean(),
  narrators: terms.optional(), avoidNarrators: terms.optional(),
  language: languageFilter.nullish(), abridged: z.boolean().nullish(),
}).strict();
export type Preferences = z.infer<typeof preferencesSchema>;
export const changeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('preferences'), preferences: preferencesSchema }).strict(),
  z.object({ type: z.literal('vote'), bookId: z.string().min(1).max(512),
    verdict: z.enum(['accepted', 'rejected']).nullable(), slateId: z.string().uuid().optional() }).strict(),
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

  get desk() { return new ListenerDeskStore(this.db, this.id); }
  get scout() { return new ScoutStore(this.db, this.id); }

  get syncedAt() {
    return (this.db.prepare('SELECT synced_at FROM listener_profiles WHERE id=?')
      .get(this.id) as { synced_at: number | null }).synced_at;
  }

  wouldClearProgress(progress: ListeningProgress[]) {
    const ids = new Set(progress.map(row => row.bookId));
    const stored = this.db.prepare('SELECT book FROM listener_progress WHERE listener=?')
      .all(this.id) as { book: string }[];
    return stored.some(row => !ids.has(row.book));
  }

  newSessions(sessions: ListeningSession[]) {
    const stored = this.db.prepare('SELECT 1 FROM listener_sessions WHERE listener=? AND session=?');
    const seen = new Set<string>();
    return sessions.filter(row => {
      if (seen.has(row.id)) return false;
      seen.add(row.id);
      return !stored.get(this.id, row.id);
    });
  }

  sync(progress: ListeningProgress[], sessions: ListeningSession[], now: number, gaps: Set<string> = new Set()) {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM listener_progress WHERE listener=?').run(this.id);
      this.db.prepare('DELETE FROM listener_sync_gaps WHERE listener=?').run(this.id);
      const gap = this.db.prepare('INSERT INTO listener_sync_gaps VALUES(?,?)');
      for (const id of gaps) gap.run(this.id, id);
      const put = this.db.prepare('INSERT OR REPLACE INTO listener_progress VALUES(?,?,?)');
      for (const row of progress) put.run(this.id, row.bookId, JSON.stringify(row));
      const insert = this.db.prepare('INSERT INTO listener_sessions VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING');
      for (const row of sessions) insert.run(this.id, row.id, row.bookId, row.startedAt, row.duration);
      this.db.prepare('UPDATE listener_profiles SET synced_at=? WHERE id=?').run(now, this.id);
      // Manual confirmation resumes review pauses and postpones the next run.
      this.db.prepare(`UPDATE listener_schedules SET state='enabled',next_run=?+hours*3600000
        WHERE listener=? AND credential IS NOT NULL`).run(now, this.id);
    })();
  }

  recordSlate(picks: readonly { id: string; score: number }[], now: number): string {
    const slate = randomUUID();
    this.db.transaction(() => {
      // Keep every shown list for evaluation. Discard unviewed background
      // results after a day, longer than the maximum session lifetime.
      this.db.prepare('DELETE FROM listener_picks WHERE listener=? AND shown_at IS NULL AND created_at<?')
        .run(this.id, now - 86_400_000);
      const put = this.db.prepare(`INSERT INTO listener_picks(listener,slate,book,rank,score,created_at)
        VALUES(?,?,?,?,?,?)`);
      picks.forEach((pick, rank) => put.run(this.id, slate, pick.id, rank, pick.score, now));
    })();
    return slate;
  }

  markShown(slate: string, allowed: Set<string>, now: number): boolean {
    const picks = this.db.prepare('SELECT book FROM listener_picks WHERE listener=? AND slate=?')
      .all(this.id, slate) as { book: string }[];
    if (!picks.length || picks.some(p => !allowed.has(p.book))) return false;
    this.db.prepare('UPDATE listener_picks SET shown_at=COALESCE(shown_at,?) WHERE listener=? AND slate=?')
      .run(now, this.id, slate);
    return true;
  }

  change(change: Change, now: number): boolean {
    if (change.type === 'preferences') {
      const { narrators, avoidNarrators, language, abridged, ...base } = change.preferences;
      this.db.transaction(() => {
        this.db.prepare('UPDATE listener_profiles SET preferences=? WHERE id=?')
          .run(JSON.stringify(base), this.id);
        if (language !== undefined || abridged !== undefined) {
          this.db.prepare(`INSERT INTO listener_edition_preferences(listener,language,abridged)
            VALUES(@listener,@language,@abridged)
            ON CONFLICT(listener) DO UPDATE SET
              language=CASE WHEN @setLanguage THEN excluded.language ELSE language END,
              abridged=CASE WHEN @setFormat THEN excluded.abridged ELSE abridged END`).run({
            listener: this.id, language: language ?? null, abridged: abridged == null ? null : Number(abridged),
            setLanguage: Number(language !== undefined), setFormat: Number(abridged !== undefined),
          });
        }
        // Old clients omit these fields. Only an explicit empty array clears a list.
        if (narrators !== undefined || avoidNarrators !== undefined) {
          this.db.prepare(`INSERT INTO listener_narrator_preferences(listener,favorites,exclusions)
            VALUES(@listener,COALESCE(@favorites,'[]'),COALESCE(@exclusions,'[]'))
            ON CONFLICT(listener) DO UPDATE SET favorites=COALESCE(@favorites,favorites),
              exclusions=COALESCE(@exclusions,exclusions)`).run({
            listener: this.id, favorites: JSON.stringify(narrators) ?? null,
            exclusions: JSON.stringify(avoidNarrators) ?? null,
          });
        }
      })();
    } else if (change.type === 'save') {
      this.db.prepare(`INSERT INTO listener_choices(listener,book,saved) VALUES(?,?,?)
        ON CONFLICT(listener,book) DO UPDATE SET saved=excluded.saved`)
        .run(this.id, change.bookId, Number(change.saved));
    } else {
      return this.db.transaction(() => {
        if (change.slateId) {
          const updated = this.db.prepare(`UPDATE listener_picks
            SET shown_at=COALESCE(shown_at,?), verdict=?, voted_at=?
            WHERE listener=? AND slate=? AND book=?`)
            .run(now, change.verdict, now, this.id, change.slateId, change.bookId);
          if (!updated.changes) return false;
          // A real pick confirms the displayed list even if its independent
          // acknowledgment failed. Keep the alternatives and original ranks.
          this.db.prepare('UPDATE listener_picks SET shown_at=? WHERE listener=? AND slate=? AND shown_at IS NULL')
            .run(now, this.id, change.slateId);
        }
        this.db.prepare(`INSERT INTO listener_choices(listener,book,verdict,voted_at) VALUES(?,?,?,?)
          ON CONFLICT(listener,book) DO UPDATE SET verdict=excluded.verdict,voted_at=excluded.voted_at`)
          .run(this.id, change.bookId, change.verdict, now);
        return true;
      })();
    }
    return true;
  }

  read(allowed: Set<string>, visible = allowed) {
    const row = this.db.prepare('SELECT preferences,synced_at FROM listener_profiles WHERE id=?')
      .get(this.id) as { preferences: string; synced_at: number | null };
    const names = this.db.prepare('SELECT favorites,exclusions FROM listener_narrator_preferences WHERE listener=?')
      .get(this.id) as { favorites: string; exclusions: string } | undefined;
    const edition = this.db.prepare('SELECT language,abridged FROM listener_edition_preferences WHERE listener=?')
      .get(this.id) as { language: string | null; abridged: number | null } | undefined;
    const preferences = preferencesSchema.parse({
      language: edition?.language ?? null, abridged: edition?.abridged == null ? null : edition.abridged === 1,
      genres: [], authors: [], avoid: [], hideFinished: true, ...JSON.parse(row.preferences),
      narrators: names ? JSON.parse(names.favorites) : [],
      avoidNarrators: names ? JSON.parse(names.exclusions) : [],
    });
    const snapshots = this.db.prepare('SELECT book,snapshot FROM listener_progress WHERE listener=?')
      .all(this.id) as { book: string; snapshot: string }[];
    const progress = snapshots.filter(p => allowed.has(p.book)).map(p => JSON.parse(p.snapshot) as ListeningProgress);
    const gaps = this.db.prepare('SELECT book FROM listener_sync_gaps WHERE listener=?')
      .all(this.id) as { book: string }[];
    const unmatched = gaps.filter(g => visible.has(g.book)).length
      + snapshots.filter(p => visible.has(p.book) && !allowed.has(p.book)).length;
    const sync = { matched: progress.length, unmatched };
    const choices = this.db.prepare('SELECT * FROM listener_choices WHERE listener=?')
      .all(this.id) as { book: string; verdict: 'accepted' | 'rejected' | null; voted_at: number | null; saved: number }[];
    const votes: RecFeedback[] = [];
    const saved = new Set<string>();
    const decided = new Set<string>();
    for (const c of choices) {
      if (!allowed.has(c.book)) continue;
      if (c.saved) saved.add(c.book);
      // Bookmark-only rows have no vote timestamp. Clearing a vote does.
      if (c.voted_at === null) continue;
      decided.add(c.book);
      if (c.verdict) votes.push({ id: votes.length, bookId: c.book, verdict: c.verdict, createdAt: c.voted_at,
        source: 'explicit', externalKey: null, queryText: '', weight: 1 });
    }
    return { preferences, progress, votes, saved, decided, sync, syncedAt: row.synced_at };
  }
}
