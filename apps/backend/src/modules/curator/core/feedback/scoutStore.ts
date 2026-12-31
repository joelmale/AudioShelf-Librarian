import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { ScoutPick } from './listenerScout.js';

export const scoutSchema = `
CREATE TABLE IF NOT EXISTS listener_scout_picks (
  listener INTEGER NOT NULL REFERENCES listener_profiles(id) ON DELETE CASCADE,
  slate TEXT NOT NULL, provider INTEGER NOT NULL, work TEXT NOT NULL,
  title TEXT NOT NULL, author TEXT NOT NULL, genre TEXT,
  rank INTEGER NOT NULL, score REAL NOT NULL, created_at INTEGER NOT NULL,
  voted_at INTEGER, verdict TEXT CHECK(verdict IN ('accepted','rejected')),
  active INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(listener, slate, provider), UNIQUE(listener, slate, rank)
);
CREATE UNIQUE INDEX IF NOT EXISTS listener_scout_provider
  ON listener_scout_picks(listener, provider) WHERE active=1;
CREATE UNIQUE INDEX IF NOT EXISTS listener_scout_work
  ON listener_scout_picks(listener, work) WHERE active=1;
`;

export interface ScoutVote {
  votedAt: number;
  title: string;
  providerId: number;
  work: string;
  author: string;
  genre: string | null;
  verdict: 'accepted' | 'rejected';
}

export class ScoutStore {
  constructor(private readonly db: Database.Database, private readonly listener: number) {}

  votes() {
    return this.db.prepare(`SELECT provider AS providerId, work, title, author, genre, verdict, voted_at AS votedAt
      FROM listener_scout_picks WHERE listener=? AND active=1`).all(this.listener) as ScoutVote[];
  }

  history() {
    return this.db.prepare(`SELECT slate AS slateId, provider AS providerId, title, author, verdict
      FROM listener_scout_picks WHERE listener=? AND active=1 ORDER BY voted_at DESC`).all(this.listener);
  }

  forget(slate: string, provider: number) {
    // Forget only this exact vote. Never clear a newer action on a different list.
    // Preserve the action timestamp so older lists cannot reinstate it.
    this.db.prepare(`UPDATE listener_scout_picks SET active=0, verdict=NULL
      WHERE listener=? AND slate=? AND provider=? AND active=1`).run(this.listener, slate, provider);
  }

  issue(picks: ScoutPick[], now: number) {
    const slate = randomUUID();
    this.db.transaction(() => {
      // A returned search is not proof of a view. Retain the whole list
      // when an action confirms it. Expire other lists after one day.
      this.db.prepare(`DELETE FROM listener_scout_picks WHERE listener=? AND created_at<?
        AND slate NOT IN (SELECT slate FROM listener_scout_picks WHERE listener=? AND voted_at IS NOT NULL)`)
        .run(this.listener, now - 86_400_000, this.listener);
      const insert = this.db.prepare(`INSERT INTO listener_scout_picks
        (listener,slate,provider,work,title,author,genre,rank,score,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`);
      picks.forEach((p, rank) => insert.run(this.listener, slate, p.providerId, p.work,
        p.title, p.author, p.genre, rank, p.score, now));
    })();
    return {
      slateId: slate,
      results: picks.map(({ providerId, title, author, genre, durationSeconds, language, abridged,
        narrators, series, seriesSequence, reason, verdict }) =>
        ({ providerId, title, author, genre, durationSeconds, language, abridged,
          narrators, series, seriesSequence, reason, verdict })),
    };
  }

  vote(slate: string, provider: number, verdict: ScoutVote['verdict'] | null, now: number) {
    return this.db.transaction(() => {
      const row = this.db.prepare(`SELECT work, rowid AS issued FROM listener_scout_picks
        WHERE listener=? AND slate=? AND provider=? AND created_at>=?`)
        .get(this.listener, slate, provider, now - 86_400_000) as { work: string; issued: number } | undefined;
      if (!row) return false;
      // A delayed action on an earlier list must not erase a newer edition's vote.
      const newer = this.db.prepare(`SELECT 1 FROM listener_scout_picks
        WHERE listener=? AND voted_at IS NOT NULL AND (provider=? OR work=?) AND rowid>?`)
        .get(this.listener, provider, row.work, row.issued);
      if (newer) return false;
      this.db.prepare(`UPDATE listener_scout_picks SET active=0
        WHERE listener=? AND active=1 AND (provider=? OR work=?)`).run(this.listener, provider, row.work);
      this.db.prepare(`UPDATE listener_scout_picks SET verdict=?, voted_at=?, active=?
        WHERE listener=? AND slate=? AND provider=?`)
        .run(verdict, now, Number(verdict !== null), this.listener, slate, provider);
      return true;
    })();
  }
}
