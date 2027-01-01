import type Database from 'better-sqlite3';

export const scheduleSchema = `
CREATE TABLE IF NOT EXISTS listener_schedules (
  listener INTEGER PRIMARY KEY REFERENCES listener_profiles(id) ON DELETE CASCADE,
  revision TEXT NOT NULL UNIQUE,
  credential BLOB,
  hours INTEGER NOT NULL CHECK(hours IN (6,24,168)),
  state TEXT NOT NULL CHECK(state IN ('enabled','retry','review','reconnect')),
  next_run INTEGER, last_attempt INTEGER
);
`;

type Schedule = {
  revision: string;
  credential: Buffer | null;
  hours: number;
  state: 'enabled' | 'retry' | 'review' | 'reconnect';
  next_run: number | null;
  last_attempt: number | null;
  synced_at: number | null;
};

// Bind every lookup to the canonical ABS server. Each enrollment gets a
// new revision so a late worker can never mutate a replacement schedule.
export class ListenerScheduleStore {
  constructor(private readonly db: Database.Database, private readonly server: string) {}

  get(user: string) {
    return this.db.prepare(`SELECT s.*, p.synced_at FROM listener_schedules s
      JOIN listener_profiles p ON p.id=s.listener WHERE p.server=? AND p.abs_user=?`)
      .get(this.server, user) as Schedule | undefined;
  }

  due(now: number) {
    return this.db.prepare(`SELECT p.abs_user AS user FROM listener_schedules s
      JOIN listener_profiles p ON s.listener=p.id WHERE p.server=? AND s.next_run<=?
      ORDER BY s.next_run LIMIT 50`).all(this.server, now) as { user: string }[];
  }

  enable(user: string, revision: string, credential: Buffer, hours: number, now: number) {
    return this.db.prepare(`INSERT INTO listener_schedules(listener,revision,credential,hours,state,next_run)
      SELECT id,?,?,?,'enabled',? FROM listener_profiles
      WHERE server=? AND abs_user=? AND synced_at IS NOT NULL
      ON CONFLICT(listener) DO NOTHING`).run(revision, credential, hours, now + hours * 3600000,
      this.server, user).changes === 1;
  }

  remove(user: string) {
    this.db.prepare(`DELETE FROM listener_schedules WHERE listener=(
      SELECT id FROM listener_profiles WHERE server=? AND abs_user=?)`).run(this.server, user);
  }

  rotate(revision: string, credential: Buffer) {
    return this.db.prepare('UPDATE listener_schedules SET credential=? WHERE revision=?')
      .run(credential, revision).changes === 1;
  }

  pause(revision: string, state: 'reconnect' | 'review' | 'retry', now: number) {
    this.db.prepare(`UPDATE listener_schedules SET state=?,last_attempt=?,next_run=?,
      credential=CASE WHEN ?='reconnect' THEN NULL ELSE credential END WHERE revision=?`)
      .run(state, now, state === 'retry' ? now + 3600000 : null, state, revision);
  }

  attempted(revision: string, now: number) {
    this.db.prepare('UPDATE listener_schedules SET last_attempt=? WHERE revision=?').run(now, revision);
  }
}
