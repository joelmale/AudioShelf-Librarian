import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { CuratorDb } from './db.js';
import {
  auditMetadataHygiene,
  formatMetadataHygieneMarkdown,
  runMetadataHygieneAuditFromSqlite,
} from './metadataHygieneAudit.js';
import type { Book } from './types.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeBook(overrides: Partial<Book> & { id: string; title: string }): Book {
  return {
    author: 'Normal Author',
    series: null,
    seriesSequence: null,
    durationSeconds: 3600,
    publishedYear: 1995,
    genres: ['Sci-Fi'],
    description: 'A clean audiobook description.',
    coverPath: null,
    absAddedAt: 1,
    lastSyncedAt: 1,
    asin: null,
    isbn: null,
    ...overrides,
  };
}

describe('metadataHygieneAudit', () => {
  it('detects every hygiene issue while avoiding false positives on legitimate duplicates, blurbs, and names', () => {
    const books: Book[] = [
      makeBook({ id: '1', title: 'Solaris', series: 'Solaris', seriesSequence: null }),
      makeBook({ id: '2', title: 'Dune', series: 'Dune', seriesSequence: null }),
      makeBook({ id: '3', title: 'Dune Messiah', series: 'Dune', seriesSequence: 2 }),
      makeBook({ id: '4', title: 'First Distinct', isbn: '978-0-380-75749-7' }),
      makeBook({ id: '5', title: 'Second Distinct', isbn: '9780380757497' }),
      makeBook({ id: '6', title: 'Same Work', asin: 'B000000001' }),
      makeBook({ id: '7', title: 'Same Work (Unabridged)', asin: 'B000000001' }),
      makeBook({ id: '8', title: 'Other A', asin: 'B000000002' }),
      makeBook({ id: '9', title: 'Other B', asin: 'B000000002' }),
      // Mixed-script titles sharing one ISBN must still be flagged.
      makeBook({ id: '9b', title: '東京 Vol 1', isbn: '9781111111111' }),
      makeBook({ id: '9c', title: '大阪 Vol 1', isbn: '9781111111111' }),
      // Placeholder identifiers must be ignored.
      makeBook({ id: '9d', title: 'Placeholder A', isbn: '0000000000' }),
      makeBook({ id: '9e', title: 'Placeholder B', isbn: '0000000000' }),
      makeBook({ id: '10', title: 'Album', description: 'fre:ac - free audio converter', publishedYear: null }),
      // Legitimate prose with "encoded by" / "ripped by" / "inaudible" / "libation" must NOT trigger junk description.
      makeBook({ id: '10b', title: 'History', description: 'A nation ripped by civil war, messages encoded by spies, an inaudible whisper, and a ceremonial libation.' }),
      makeBook({ id: '10c', title: 'Rip Tool', description: 'Converted with Libation 10.2' }),
      makeBook({ id: '11', title: 'Quirky', author: 'zJasper Fforde' }),
      makeBook({ id: '11b', title: 'Initials', author: 'zJ. R. R. Tolkien' }),
      makeBook({ id: '11c', title: 'Accented', author: 'zÉmile Zola' }),
      makeBook({ id: '11d', title: 'Placeholder Author', author: 'Various Authors' }),
      makeBook({ id: '12', title: 'Dragons', author: 'Anne McCaffrey' }),
      makeBook({ id: '13', title: 'Memoirs', author: 'Walter de la Mare' }),
      makeBook({ id: '14', title: 'No Author', author: null }),
      makeBook({ id: '15', title: 'Player of Games', series: 'Culture - Book 02 - Player of Games', seriesSequence: null }),
      makeBook({ id: '16', title: 'Bare Hash', series: 'Dune #2', seriesSequence: null }),
    ];

    const report = auditMetadataHygiene(books);
    expect(report.summary).toEqual({
      totalBooks: books.length,
      selfTitledStandalones: 1,
      ambiguousSelfTitledSeries: 1,
      sharedIsbnCollisions: 2,
      sharedAsinCollisions: 1,
      suspiciousTitles: 1,
      junkDescriptions: 2,
      suspiciousAuthors: 5,
      unparsedSeriesStrings: 2,
      missingPublishedYear: 1,
    });

    expect(report.selfTitledStandalones.map((b) => b.id)).toEqual(['1']);
    expect(report.ambiguousSelfTitledSeries.map((b) => b.id)).toEqual(['2']);
    expect(report.sharedIsbnCollisions.map((c) => c.identifier)).toEqual(['9780380757497', '9781111111111']);
    expect(report.sharedAsinCollisions[0]?.identifier).toBe('B000000002');
    expect(report.suspiciousTitles.map((b) => b.id)).toEqual(['10']);
    expect(report.junkDescriptions.map((b) => b.id)).toEqual(['10', '10c']);
    expect(report.suspiciousAuthors.map((b) => [b.id, b.reason])).toEqual([
      ['11c', 'leading-lowercase-prefix'],
      ['11b', 'leading-lowercase-prefix'],
      ['14', 'missing'],
      ['11d', 'missing'],
      ['11', 'leading-lowercase-prefix'],
    ]);
    expect(report.unparsedSeriesStrings.map((b) => b.id)).toEqual(['16', '15']);

    const markdown = formatMetadataHygieneMarkdown(report);
    expect(markdown).toContain('# Metadata Hygiene Audit (Read-Only)');
    expect(markdown).toContain('9780380757497');
    expect(markdown).toContain('zJasper Fforde');
    expect(markdown).toContain('Culture - Book 02 - Player of Games');
  });

  it('escapes pipes, backslashes, HTML brackets, and backticks and truncates tables past 50 rows', () => {
    const books: Book[] = Array.from({ length: 55 }, (_, i) =>
      makeBook({
        id: i === 0 ? 'bad`id|1' : `id-${i}`,
        title: i === 0 ? 'Album' : 'Untitled',
        description: i === 0 ? 'fre:ac <b>a\\|b</b>\nline2' : 'clean',
      }),
    );
    const md = formatMetadataHygieneMarkdown(auditMetadataHygiene(books));
    expect(md).toContain('`` bad`id\\|1 ``');
    expect(md).toContain('&lt;b&gt;a\\\\\\|b&lt;/b&gt;');
    expect(md).toContain('_Showing 50 of 55 rows._');
  });

  it('opens SQLite snapshots strictly read-only, skips deleted rows, and handles CuratorDb.getStandalones()', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'audioshelf-hygiene-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'snapshot.db');
    const db = new CuratorDb(dbPath);
    db.upsertBook(makeBook({ id: 'active-solo', title: 'Solaris', series: 'Solaris', seriesSequence: null, publishedYear: null }));
    db.upsertBook(makeBook({ id: 'dune-1', title: 'Dune', series: 'Dune', seriesSequence: null }));
    db.upsertBook(makeBook({ id: 'dune-2', title: 'Dune Messiah', series: 'Dune', seriesSequence: 2 }));
    db.upsertBook(makeBook({ id: 'deleted-book', title: 'Untitled', series: null, seriesSequence: null }));
    db.tombstoneBook('deleted-book', 999);

    // CuratorDb.getStandalones() excludes deleted rows AND keeps Dune 1 in-series.
    expect(db.getStandalones().map((b) => b.id)).toEqual(['active-solo']);
    db.close();

    // Corrupt genres JSON is tolerated cleanly.
    const raw = new Database(dbPath);
    raw.prepare(`UPDATE books SET genres = '{broken' WHERE id = 'active-solo'`).run();
    raw.close();

    const report = runMetadataHygieneAuditFromSqlite(dbPath);
    expect(report.summary.totalBooks).toBe(3);
    expect(report.selfTitledStandalones.map((b) => b.id)).toEqual(['active-solo']);
    expect(report.ambiguousSelfTitledSeries.map((b) => b.id)).toEqual(['dune-1']);
  });
});
