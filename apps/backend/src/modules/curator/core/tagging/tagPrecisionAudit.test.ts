import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CuratorDb } from '../db.js';
import type { Book, BookTag } from '../types.js';
import {
  auditTagPrecision,
  formatTagPrecisionMarkdown,
  runTagPrecisionAuditFromSqlite,
} from './tagPrecisionAudit.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeBook(overrides: Partial<Book> & { id: string; title: string }): Book {
  return {
    author: 'Author Name',
    series: null,
    seriesSequence: null,
    durationSeconds: 3600,
    publishedYear: 2010,
    genres: ['Sci-Fi'],
    description: 'A clean story description.',
    descriptionEnriched: null,
    coverPath: null,
    absAddedAt: 1,
    lastSyncedAt: 1,
    ...overrides,
  };
}

function makeTag(id: number, bookId: string, category: BookTag['category'], tag: string, source: BookTag['source'] = 'vocab'): BookTag {
  return { id, bookId, category, tag, confidence: 0.9, source, taggedAt: 1 };
}

describe('tagPrecisionAudit', () => {
  it('flags all four precision buckets and escapes/truncates Markdown safely', () => {
    const books: Book[] = [
      makeBook({ id: 'nf-1', title: 'In Trees', genres: ['Nature'], description: 'Forest essay.' }),
      makeBook({ id: 'fan-1', title: 'Kings & Swords', genres: ['Fantasy'], description: 'Medieval court intrigue.' }),
      makeBook({ id: 'tt-bad', title: 'No Cue', genres: ['Fiction'], description: 'A quiet town drama.' }),
      makeBook({ id: 'tt-ok', title: 'Loopers', genres: ['Sci-Fi'], description: 'A scientist trapped in a time loop.' }),
      makeBook({ id: 'phil-only', title: 'Solaris', genres: ['Sci-Fi'], description: 'Ocean intelligence.' }),
      makeBook({ id: 'phil-both', title: 'Complete', genres: ['Sci-Fi'], description: 'Ocean intelligence.' }),
    ];

    const tags = new Map<string, BookTag[]>([
      ['nf-1', [makeTag(1, 'nf-1', 'theme', 'first-contact')]],
      ['fan-1', [makeTag(2, 'fan-1', 'genre', 'space-opera')]],
      ['tt-bad', [makeTag(3, 'tt-bad', 'theme', 'time-travel', 'llm-open')]],
      ['tt-ok', [makeTag(4, 'tt-ok', 'theme', 'time-travel', 'vocab')]],
      ['phil-only', [makeTag(5, 'phil-only', 'mood', 'philosophical')]],
      ['phil-both', [makeTag(6, 'phil-both', 'mood', 'philosophical'), makeTag(7, 'phil-both', 'mood', 'meditative')]],
    ]);

    const report = auditTagPrecision(books, tags);
    expect(report.summary).toEqual({
      totalBooks: 6,
      nonfictionSpeculativeConflicts: 1,
      pureFantasyScifiConflicts: 1,
      suspectTimeTravel: 1,
      philosophicalWithoutMeditative: 1,
    });
    expect(report.nonfictionSpeculativeConflicts.map((b) => b.id)).toEqual(['nf-1']);
    expect(report.pureFantasyScifiConflicts.map((b) => b.id)).toEqual(['fan-1']);
    expect(report.suspectTimeTravel.map((b) => b.id)).toEqual(['tt-bad']);
    expect(report.philosophicalWithoutMeditative.map((b) => b.id)).toEqual(['phil-only']);

    const md = formatTagPrecisionMarkdown(report);
    expect(md).toContain('# Tag Precision Audit (Read-Only)');
    expect(md).toContain('theme:first-contact');
    expect(md).toContain('genre:space-opera');
    expect(md).toContain('theme:time-travel (llm-open)');

    // Verify escaping & >50-row truncation.
    const manyBooks = Array.from({ length: 55 }, (_, i) =>
      makeBook({ id: i === 0 ? 'bad`id|1' : `b-${i}`, title: i === 0 ? '<b>a\\|b</b>' : `Book ${i}`, genres: ['Nature'] }),
    );
    const manyTags = new Map(manyBooks.map((b, i) => [b.id, [makeTag(i + 1, b.id, 'theme', 'first-contact')]]));
    const bigMd = formatTagPrecisionMarkdown(auditTagPrecision(manyBooks, manyTags));
    expect(bigMd).toContain('&lt;b&gt;a\\\\\\|b&lt;/b&gt;');
    expect(bigMd).toContain('`` bad`id\\|1 ``');
    expect(bigMd).toContain('_Showing 50 of 55 rows._');
  });

  it('opens SQLite snapshots strictly read-only and skips deleted books', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'audioshelf-tag-audit-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'snapshot.db');
    const db = new CuratorDb(dbPath);
    db.upsertBook(makeBook({ id: 'live-1', title: 'Live Nature', genres: ['Nature'] }));
    db.replaceBookTags('live-1', [{ tag: 'first-contact', category: 'theme', confidence: 0.9, source: 'vocab' }], 1);
    db.upsertBook(makeBook({ id: 'gone-1', title: 'Deleted Nature', genres: ['Nature'] }));
    db.replaceBookTags('gone-1', [{ tag: 'first-contact', category: 'theme', confidence: 0.9, source: 'vocab' }], 1);
    db.tombstoneBook('gone-1', 999);
    db.close();

    const report = runTagPrecisionAuditFromSqlite(dbPath);
    expect(report.summary.totalBooks).toBe(1);
    expect(report.nonfictionSpeculativeConflicts.map((b) => b.id)).toEqual(['live-1']);
  });
});
