import Database from 'better-sqlite3';
import { buildMultiBookSeriesSet, isEffectivelyStandalone, seriesIdentityKey } from './seriesUtils.js';
import type { Book } from './types.js';

export interface HygieneBookSummary {
  id: string;
  title: string;
  author: string | null;
  series: string | null;
  seriesSequence: number | null;
  publishedYear: number | null;
}

export interface IdentifierCollision {
  identifier: string;
  books: HygieneBookSummary[];
}

export interface MetadataHygieneReport {
  summary: {
    totalBooks: number;
    selfTitledStandalones: number;
    ambiguousSelfTitledSeries: number;
    sharedIsbnCollisions: number;
    sharedAsinCollisions: number;
    suspiciousTitles: number;
    junkDescriptions: number;
    suspiciousAuthors: number;
    unparsedSeriesStrings: number;
    missingPublishedYear: number;
  };
  selfTitledStandalones: HygieneBookSummary[];
  ambiguousSelfTitledSeries: HygieneBookSummary[];
  sharedIsbnCollisions: IdentifierCollision[];
  sharedAsinCollisions: IdentifierCollision[];
  suspiciousTitles: HygieneBookSummary[];
  junkDescriptions: Array<HygieneBookSummary & { snippet: string }>;
  suspiciousAuthors: Array<HygieneBookSummary & { reason: 'missing' | 'leading-lowercase-prefix' }>;
  unparsedSeriesStrings: HygieneBookSummary[];
}

const SUSPICIOUS_TITLE_RE =
  /^(?:album(?:\s*\d+)?|track\s*\d+|disc\s*\d+|cd\s*\d+(?:\s+of\s+\d+)?|chapter\s*\d+|part\s*\d+|book\s*\d+|untitled|source_files|unknown(?:\s+title)?|audiobook)$/i;
const JUNK_DESCRIPTION_RE =
  /\b(?:fre:ac|free audio converter|libmp3lame|ffmpeg|lavf\d*|exact audio copy|dbpoweramp|m4b-tool|lame\s+\d)\b|(?:ripped|converted|extracted|encoded)\s+(?:by|with)\s+(?:libation|inaudible|fre:ac|ffmpeg|lame|dbpoweramp)\b/i;
const JUNK_DESCRIPTION_CASE_SENSITIVE_RE = /\binAudible\b/;
const LEADING_TYPO_AUTHOR_RE = /^[a-z]\p{Lu}/u;
const PLACEHOLDER_AUTHOR_RE = /^(?:unknown(?:\s+author)?|various(?:\s+authors)?|n\/?a|none|tbd)$/i;
const UNPARSED_SERIES_RE = /(?:\b(?:book|vol\.?|volume|part)\s*\d+|#\s*\d+)/i;
const PLACEHOLDER_IDENTIFIER_RE = /^(?:NA|NONE|UNKNOWN|NULL|TBD|0+)$/;

function summarize(book: Book): HygieneBookSummary {
  return {
    id: book.id,
    title: book.title,
    author: book.author,
    series: book.series,
    seriesSequence: book.seriesSequence,
    publishedYear: book.publishedYear,
  };
}

function normalizeIdentifier(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cleaned || PLACEHOLDER_IDENTIFIER_RE.test(cleaned)) return null;
  return cleaned;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareSummaries(a: HygieneBookSummary, b: HygieneBookSummary): number {
  const titleCmp = compareStrings(a.title, b.title);
  if (titleCmp !== 0) return titleCmp;
  return compareStrings(a.id, b.id);
}

function collectIdentifierCollisions(
  books: readonly Book[],
  picker: (book: Book) => string | null | undefined,
): IdentifierCollision[] {
  const byId = new Map<string, Book[]>();
  for (const book of books) {
    const id = normalizeIdentifier(picker(book));
    if (!id) continue;
    const list = byId.get(id) ?? [];
    list.push(book);
    byId.set(id, list);
  }
  const collisions: IdentifierCollision[] = [];
  for (const [identifier, group] of byId) {
    if (group.length < 2) continue;
    const distinctTitles = new Set(group.map((book) => seriesIdentityKey(book.title)));
    if (distinctTitles.size < 2) continue;
    collisions.push({
      identifier,
      books: group.map(summarize).sort(compareSummaries),
    });
  }
  return collisions.sort((a, b) => compareStrings(a.identifier, b.identifier));
}

function authorIssue(author: string | null): 'missing' | 'leading-lowercase-prefix' | null {
  if (!author) return 'missing';
  const trimmed = author.trim();
  if (!trimmed || PLACEHOLDER_AUTHOR_RE.test(trimmed)) return 'missing';
  if (LEADING_TYPO_AUTHOR_RE.test(trimmed)) return 'leading-lowercase-prefix';
  return null;
}

/**
 * Pure, read-only metadata hygiene analysis. Output is deterministic and sorted
 * so snapshots can be compared cleanly before and after library cleanup.
 */
export function auditMetadataHygiene(books: readonly Book[]): MetadataHygieneReport {
  const multiBookSeries = buildMultiBookSeriesSet(books);

  const selfTitledStandalones: HygieneBookSummary[] = [];
  const ambiguousSelfTitledSeries: HygieneBookSummary[] = [];
  const suspiciousTitles: HygieneBookSummary[] = [];
  const junkDescriptions: Array<HygieneBookSummary & { snippet: string }> = [];
  const suspiciousAuthors: Array<HygieneBookSummary & { reason: 'missing' | 'leading-lowercase-prefix' }> = [];
  const unparsedSeriesStrings: HygieneBookSummary[] = [];
  let missingPublishedYear = 0;

  for (const book of books) {
    const summary = summarize(book);

    if (book.publishedYear === null) {
      missingPublishedYear += 1;
    }

    if (book.series !== null && book.series.trim() !== '' && book.seriesSequence === null) {
      const seriesKey = seriesIdentityKey(book.series);
      const titleKey = seriesIdentityKey(book.title);
      if (seriesKey && titleKey && seriesKey === titleKey) {
        if (isEffectivelyStandalone(book, multiBookSeries)) {
          selfTitledStandalones.push(summary);
        } else {
          ambiguousSelfTitledSeries.push(summary);
        }
      }
      if (UNPARSED_SERIES_RE.test(book.series)) {
        unparsedSeriesStrings.push(summary);
      }
    }

    if (SUSPICIOUS_TITLE_RE.test(book.title.trim())) {
      suspiciousTitles.push(summary);
    }

    if (book.description && (JUNK_DESCRIPTION_RE.test(book.description) || JUNK_DESCRIPTION_CASE_SENSITIVE_RE.test(book.description))) {
      const snippet = book.description.replace(/\s+/g, ' ').trim().slice(0, 140);
      junkDescriptions.push({ ...summary, snippet });
    }

    const issue = authorIssue(book.author);
    if (issue) {
      suspiciousAuthors.push({ ...summary, reason: issue });
    }
  }

  selfTitledStandalones.sort(compareSummaries);
  ambiguousSelfTitledSeries.sort(compareSummaries);
  suspiciousTitles.sort(compareSummaries);
  junkDescriptions.sort(compareSummaries);
  suspiciousAuthors.sort(compareSummaries);
  unparsedSeriesStrings.sort(compareSummaries);

  const sharedIsbnCollisions = collectIdentifierCollisions(books, (book) => book.isbn);
  const sharedAsinCollisions = collectIdentifierCollisions(books, (book) => book.asin);

  return {
    summary: {
      totalBooks: books.length,
      selfTitledStandalones: selfTitledStandalones.length,
      ambiguousSelfTitledSeries: ambiguousSelfTitledSeries.length,
      sharedIsbnCollisions: sharedIsbnCollisions.length,
      sharedAsinCollisions: sharedAsinCollisions.length,
      suspiciousTitles: suspiciousTitles.length,
      junkDescriptions: junkDescriptions.length,
      suspiciousAuthors: suspiciousAuthors.length,
      unparsedSeriesStrings: unparsedSeriesStrings.length,
      missingPublishedYear,
    },
    selfTitledStandalones,
    ambiguousSelfTitledSeries,
    sharedIsbnCollisions,
    sharedAsinCollisions,
    suspiciousTitles,
    junkDescriptions,
    suspiciousAuthors,
    unparsedSeriesStrings,
  };
}

function escapeCell(value: string | number | null): string {
  if (value === null || value === undefined || value === '') return '—';
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\r\n]+/g, ' ');
}

function escapeCodeSpan(value: string | number | null): string {
  if (value === null || value === undefined || value === '') return '—';
  const cleaned = String(value).replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|');
  return cleaned.includes('`') ? `\`\` ${cleaned} \`\`` : `\`${cleaned}\``;
}

function formatBookTable(rows: readonly HygieneBookSummary[], limit = 50): string {
  if (rows.length === 0) return '_None found._\n';
  const shown = rows.slice(0, limit);
  const lines = [
    '| Title | Author | Series | Seq | Year | ID |',
    '| --- | --- | --- | --- | --- | --- |',
    ...shown.map(
      (b) =>
        `| ${escapeCell(b.title)} | ${escapeCell(b.author)} | ${escapeCell(b.series)} | ${escapeCell(b.seriesSequence)} | ${escapeCell(b.publishedYear)} | ${escapeCodeSpan(b.id)} |`,
    ),
  ];
  if (rows.length > limit) {
    lines.push(`\n_Showing ${limit} of ${rows.length} rows._`);
  }
  return lines.join('\n') + '\n';
}

function formatCollisionTable(rows: readonly IdentifierCollision[], label: string, limit = 50): string {
  if (rows.length === 0) return '_None found._\n';
  const shown = rows.slice(0, limit);
  const lines = [
    `| ${label} | Distinct Titles |`,
    '| --- | --- |',
    ...shown.map((c) => `| ${escapeCodeSpan(c.identifier)} | ${c.books.map((b) => escapeCell(b.title)).join('; ')} |`),
  ];
  if (rows.length > limit) {
    lines.push(`\n_Showing ${limit} of ${rows.length} collisions._`);
  }
  return lines.join('\n') + '\n';
}

export function formatMetadataHygieneMarkdown(report: MetadataHygieneReport): string {
  const s = report.summary;
  const sections = [
    '# Metadata Hygiene Audit (Read-Only)',
    '',
    '## Summary',
    '',
    '| Metric | Count |',
    '| --- | ---: |',
    `| Active books scanned | ${s.totalBooks} |`,
    `| Self-titled standalones (\`series ≈ title\`, no sequence, no siblings) | ${s.selfTitledStandalones} |`,
    `| Ambiguous self-titled series (has distinct sibling titles) | ${s.ambiguousSelfTitledSeries} |`,
    `| Shared ISBN collisions (distinct titles) | ${s.sharedIsbnCollisions} |`,
    `| Shared ASIN collisions (distinct titles) | ${s.sharedAsinCollisions} |`,
    `| Suspicious generic titles | ${s.suspiciousTitles} |`,
    `| Junk encoder descriptions | ${s.junkDescriptions} |`,
    `| Suspicious authors (missing or leading typo prefix) | ${s.suspiciousAuthors} |`,
    `| Unparsed series strings (embedded Book/Vol/#) | ${s.unparsedSeriesStrings} |`,
    `| Missing published year | ${s.missingPublishedYear} |`,
    '',
    '## Self-Titled Standalones',
    '',
    formatBookTable(report.selfTitledStandalones),
    '',
    '## Ambiguous Self-Titled Series (Likely Book 1 Missing Sequence)',
    '',
    formatBookTable(report.ambiguousSelfTitledSeries),
    '',
    '## Shared ISBN Collisions',
    '',
    formatCollisionTable(report.sharedIsbnCollisions, 'ISBN'),
    '',
    '## Shared ASIN Collisions',
    '',
    formatCollisionTable(report.sharedAsinCollisions, 'ASIN'),
    '',
    '## Suspicious Generic Titles',
    '',
    formatBookTable(report.suspiciousTitles),
    '',
    '## Junk Encoder Descriptions',
    '',
    report.junkDescriptions.length === 0
      ? '_None found._\n'
      : [
          '| Title | Author | Snippet | ID |',
          '| --- | --- | --- | --- |',
          ...report.junkDescriptions
            .slice(0, 50)
            .map((b) => `| ${escapeCell(b.title)} | ${escapeCell(b.author)} | ${escapeCell(b.snippet)} | ${escapeCodeSpan(b.id)} |`),
        ].join('\n') + (report.junkDescriptions.length > 50 ? `\n\n_Showing 50 of ${report.junkDescriptions.length} rows._\n` : '\n'),
    '',
    '## Suspicious Authors',
    '',
    report.suspiciousAuthors.length === 0
      ? '_None found._\n'
      : [
          '| Title | Author | Issue | ID |',
          '| --- | --- | --- | --- |',
          ...report.suspiciousAuthors
            .slice(0, 50)
            .map((b) => `| ${escapeCell(b.title)} | ${escapeCell(b.author)} | ${escapeCell(b.reason)} | ${escapeCodeSpan(b.id)} |`),
        ].join('\n') + (report.suspiciousAuthors.length > 50 ? `\n\n_Showing 50 of ${report.suspiciousAuthors.length} rows._\n` : '\n'),
    '',
    '## Unparsed Series Strings',
    '',
    formatBookTable(report.unparsedSeriesStrings),
  ];
  return sections.join('\n').trimEnd() + '\n';
}

interface SqliteBookRow {
  id: string;
  title: string;
  author: string | null;
  series: string | null;
  series_sequence: number | null;
  duration_seconds: number | null;
  published_year: number | null;
  genres: string | null;
  description: string | null;
  cover_path: string | null;
  abs_added_at: number | null;
  last_synced_at: number;
  asin?: string | null;
  isbn?: string | null;
  sync_status?: string | null;
}

function parseGenres(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Open a SQLite curator snapshot strictly read-only and return its metadata
 * hygiene report. Never modifies the database file.
 */
export function runMetadataHygieneAuditFromSqlite(snapshotPath: string): MetadataHygieneReport {
  const db = new Database(snapshotPath, { readonly: true, fileMustExist: true });
  try {
    const columns = new Set(
      (db.prepare('PRAGMA table_info(books)').all() as Array<{ name: string }>).map((col) => col.name),
    );
    const whereClause = columns.has('sync_status') ? `WHERE sync_status = 'active'` : '';
    const rows = db.prepare(`SELECT * FROM books ${whereClause}`).all() as SqliteBookRow[];
    const books: Book[] = rows.map((row) => ({
      id: row.id,
      title: row.title,
      author: row.author ?? null,
      series: row.series ?? null,
      seriesSequence: row.series_sequence ?? null,
      durationSeconds: row.duration_seconds ?? null,
      publishedYear: row.published_year ?? null,
      genres: parseGenres(row.genres),
      description: row.description ?? null,
      coverPath: row.cover_path ?? null,
      absAddedAt: row.abs_added_at ?? null,
      lastSyncedAt: row.last_synced_at ?? 0,
      asin: row.asin ?? null,
      isbn: row.isbn ?? null,
    }));
    return auditMetadataHygiene(books);
  } finally {
    db.close();
  }
}
