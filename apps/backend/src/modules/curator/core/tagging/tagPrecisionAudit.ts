import Database from 'better-sqlite3';
import { resolveDescription } from '../enrichment/descriptionText.js';
import type { Book, BookTag, TagCategory, TagSource } from '../types.js';
import { filterContradictoryTags, moodSynonymsFor } from './precisionGuardrails.js';

export interface TagAuditBookEntry {
  id: string;
  title: string;
  author: string | null;
  genres: string[];
  tags: string[];
}

export interface TagPrecisionAuditReport {
  summary: {
    totalBooks: number;
    nonfictionSpeculativeConflicts: number;
    pureFantasyScifiConflicts: number;
    suspectTimeTravel: number;
    philosophicalWithoutMeditative: number;
  };
  nonfictionSpeculativeConflicts: TagAuditBookEntry[];
  pureFantasyScifiConflicts: TagAuditBookEntry[];
  suspectTimeTravel: TagAuditBookEntry[];
  philosophicalWithoutMeditative: TagAuditBookEntry[];
}

const TIME_TRAVEL_CUE_RE =
  /\b(?:time[\s-]travel(?:er|ers|ing|ling)?|time[\s-]loop(?:s)?|time[\s-]machine|temporal|back in time|through time|into the past|into the future|reliv(?:e|es|ing)\s+(?:his|her|their|the)\s+(?:life|day|week)|alternate\s+timeline|paradox|time[\s-]slip|time[\s-]warp|chrononaut)\b/i;

const PHILOSOPHICAL_MOODS = new Set(moodSynonymsFor('meditative'));

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareEntries(a: TagAuditBookEntry, b: TagAuditBookEntry): number {
  return compareStrings(a.title, b.title) || compareStrings(a.id, b.id);
}

/**
 * Pure, read-only precision audit over a library snapshot's books and tags.
 * Output is deterministic and codepoint-sorted.
 */
export function auditTagPrecision(
  books: readonly Book[],
  tagsByBook: ReadonlyMap<string, readonly BookTag[]>,
): TagPrecisionAuditReport {
  const nonfictionSpeculativeConflicts: TagAuditBookEntry[] = [];
  const pureFantasyScifiConflicts: TagAuditBookEntry[] = [];
  const suspectTimeTravel: TagAuditBookEntry[] = [];
  const philosophicalWithoutMeditative: TagAuditBookEntry[] = [];

  for (const book of books) {
    const tags = tagsByBook.get(book.id) ?? [];
    if (tags.length === 0) continue;

    const { dropped } = filterContradictoryTags(book, tags);
    const nfDropped = dropped
      .filter((d) => d.reason === 'nonfiction-speculative-conflict')
      .map((d) => `${d.tag.category}:${d.tag.tag}`)
      .sort(compareStrings);
    if (nfDropped.length > 0) {
      nonfictionSpeculativeConflicts.push({
        id: book.id,
        title: book.title,
        author: book.author,
        genres: [...book.genres],
        tags: nfDropped,
      });
    }

    const fantasyDropped = dropped
      .filter((d) => d.reason === 'pure-fantasy-scifi-conflict')
      .map((d) => `${d.tag.category}:${d.tag.tag}`)
      .sort(compareStrings);
    if (fantasyDropped.length > 0) {
      pureFantasyScifiConflicts.push({
        id: book.id,
        title: book.title,
        author: book.author,
        genres: [...book.genres],
        tags: fantasyDropped,
      });
    }

    const timeTravelTags = tags.filter((t) => t.category === 'theme' && t.tag === 'time-travel');
    if (timeTravelTags.length > 0) {
      const text = `${book.title} ${book.genres.join(' ')} ${resolveDescription(book).text ?? ''}`;
      if (!TIME_TRAVEL_CUE_RE.test(text)) {
        suspectTimeTravel.push({
          id: book.id,
          title: book.title,
          author: book.author,
          genres: [...book.genres],
          tags: timeTravelTags.map((t) => `${t.category}:${t.tag} (${t.source})`).sort(compareStrings),
        });
      }
    }

    const hasMeditative = tags.some((t) => t.category === 'mood' && t.tag === 'meditative');
    if (!hasMeditative) {
      const siblingMoods = tags
        .filter((t) => t.category === 'mood' && PHILOSOPHICAL_MOODS.has(t.tag))
        .map((t) => `${t.category}:${t.tag}`)
        .sort(compareStrings);
      if (siblingMoods.length > 0) {
        philosophicalWithoutMeditative.push({
          id: book.id,
          title: book.title,
          author: book.author,
          genres: [...book.genres],
          tags: siblingMoods,
        });
      }
    }
  }

  nonfictionSpeculativeConflicts.sort(compareEntries);
  pureFantasyScifiConflicts.sort(compareEntries);
  suspectTimeTravel.sort(compareEntries);
  philosophicalWithoutMeditative.sort(compareEntries);

  return {
    summary: {
      totalBooks: books.length,
      nonfictionSpeculativeConflicts: nonfictionSpeculativeConflicts.length,
      pureFantasyScifiConflicts: pureFantasyScifiConflicts.length,
      suspectTimeTravel: suspectTimeTravel.length,
      philosophicalWithoutMeditative: philosophicalWithoutMeditative.length,
    },
    nonfictionSpeculativeConflicts,
    pureFantasyScifiConflicts,
    suspectTimeTravel,
    philosophicalWithoutMeditative,
  };
}

function escapeCell(value: string | null): string {
  if (!value) return '—';
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\r\n]+/g, ' ');
}

function escapeCodeSpan(value: string): string {
  const cleaned = value.replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|');
  return cleaned.includes('`') ? `\`\` ${cleaned} \`\`` : `\`${cleaned}\``;
}

function formatTable(rows: readonly TagAuditBookEntry[], limit = 50): string {
  if (rows.length === 0) return '_None found._\n';
  const shown = rows.slice(0, limit);
  const lines = [
    '| Title | Author | Genres | Tags | ID |',
    '| --- | --- | --- | --- | --- |',
    ...shown.map(
      (r) =>
        `| ${escapeCell(r.title)} | ${escapeCell(r.author)} | ${escapeCell(r.genres.join(', '))} | ${escapeCell(r.tags.join(', '))} | ${escapeCodeSpan(r.id)} |`,
    ),
  ];
  if (rows.length > limit) {
    lines.push(`\n_Showing ${limit} of ${rows.length} rows._`);
  }
  return lines.join('\n') + '\n';
}

export function formatTagPrecisionMarkdown(report: TagPrecisionAuditReport): string {
  const s = report.summary;
  return [
    '# Tag Precision Audit (Read-Only)',
    '',
    '## Summary',
    '',
    '| Metric | Count |',
    '| --- | ---: |',
    `| Active books scanned | ${s.totalBooks} |`,
    `| Non-fiction speculative conflicts | ${s.nonfictionSpeculativeConflicts} |`,
    `| Pure fantasy sci-fi conflicts | ${s.pureFantasyScifiConflicts} |`,
    `| Suspect \`theme:time-travel\` tags (no description/title cue) | ${s.suspectTimeTravel} |`,
    `| Philosophical/reflective/contemplative without \`mood:meditative\` | ${s.philosophicalWithoutMeditative} |`,
    '',
    '## Non-Fiction Speculative Conflicts',
    '',
    formatTable(report.nonfictionSpeculativeConflicts),
    '',
    '## Pure Fantasy Sci-Fi Conflicts',
    '',
    formatTable(report.pureFantasyScifiConflicts),
    '',
    '## Suspect `theme:time-travel` Tags',
    '',
    formatTable(report.suspectTimeTravel),
    '',
    '## Philosophical Moods Without `mood:meditative`',
    '',
    formatTable(report.philosophicalWithoutMeditative),
  ].join('\n').trimEnd() + '\n';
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
  description_enriched?: string | null;
  cover_path: string | null;
  abs_added_at: number | null;
  last_synced_at: number;
  sync_status?: string | null;
}

interface SqliteTagRow {
  id: number;
  book_id: string;
  tag: string;
  category: TagCategory;
  confidence: number;
  source: TagSource;
  tagged_at: number;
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

/** Open a SQLite snapshot strictly read-only and audit its active books' tags. */
export function runTagPrecisionAuditFromSqlite(snapshotPath: string): TagPrecisionAuditReport {
  const db = new Database(snapshotPath, { readonly: true, fileMustExist: true });
  try {
    const columns = new Set(
      (db.prepare('PRAGMA table_info(books)').all() as Array<{ name: string }>).map((col) => col.name),
    );
    const whereClause = columns.has('sync_status') ? `WHERE sync_status = 'active'` : '';
    const bookRows = db.prepare(`SELECT * FROM books ${whereClause}`).all() as SqliteBookRow[];
    const books: Book[] = bookRows.map((row) => ({
      id: row.id,
      title: row.title,
      author: row.author ?? null,
      series: row.series ?? null,
      seriesSequence: row.series_sequence ?? null,
      durationSeconds: row.duration_seconds ?? null,
      publishedYear: row.published_year ?? null,
      genres: parseGenres(row.genres),
      description: row.description ?? null,
      descriptionEnriched: row.description_enriched ?? null,
      coverPath: row.cover_path ?? null,
      absAddedAt: row.abs_added_at ?? null,
      lastSyncedAt: row.last_synced_at ?? 0,
    }));

    const activeIds = new Set(books.map((b) => b.id));
    const tagRows = db.prepare('SELECT id, book_id, tag, category, confidence, source, tagged_at FROM book_tags').all() as SqliteTagRow[];
    const tagsByBook = new Map<string, BookTag[]>();
    for (const row of tagRows) {
      if (!activeIds.has(row.book_id)) continue;
      const list = tagsByBook.get(row.book_id) ?? [];
      list.push({
        id: row.id,
        bookId: row.book_id,
        tag: row.tag,
        category: row.category,
        confidence: row.confidence,
        source: row.source,
        taggedAt: row.tagged_at,
      });
      tagsByBook.set(row.book_id, list);
    }

    return auditTagPrecision(books, tagsByBook);
  } finally {
    db.close();
  }
}
