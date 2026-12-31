import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { z } from 'zod';

import { applyImplicitFeedback } from '../feedback/listeningSignals.js';
import type { ListeningProgress, RecFeedback } from '../types.js';
import { parseAcceptanceQueryFile, runAcceptanceHarness } from './acceptance.js';
import {
  assertSnapshotPath,
  loadReadonlyAcceptanceSnapshot,
  openReadonlyAcceptanceDatabase,
} from './acceptanceSnapshot.js';
import {
  evaluateRankingConfigurations,
  type RelevanceGrade,
} from './evaluationMetrics.js';
import {
  formatEvaluationReportMarkdown,
  materializeSyntheticEvaluation,
  SYNTHETIC_EVAL_NOW,
  SYNTHETIC_GRADES_BY_QUERY,
  SYNTHETIC_RANKING_CONFIGS,
} from './syntheticEvaluation.js';

const relevanceGradeSchema = z.union([
  z.literal(0),
  z.literal(0.5),
  z.literal(1),
  z.literal(1.5),
  z.literal(2),
  z.literal(2.5),
  z.literal(3),
]);
const judgmentsFileSchema = z.record(z.string().min(1), z.record(z.string().min(1), relevanceGradeSchema));

const listenerVerdictSchema = z.enum(['accepted', 'rejected']);

const listenerProgressSnapshotSchema = z.object({
  bookId: z.string().min(1),
  progress: z.number().finite().min(0).max(1),
  isFinished: z.boolean(),
  startedAt: z.number().finite().nullable(),
  finishedAt: z.number().finite().nullable(),
  timeListening: z.number().finite().min(0),
  lastPlayedAt: z.number().finite().nullable(),
  updatedAt: z.number().finite(),
});

export interface OfflineEvalCliDeps {
  writeOut?: (text: string) => void;
  writeError?: (text: string) => void;
  templatePath?: string;
}

export function offlineEvalCliUsage(): string {
  return `Usage:
  npm run eval:ranking:synthetic -- [--format json|markdown]
  npm run eval:ranking:synthetic -- --emit-dir <output-dir> [--format json|markdown]
  npm run eval:ranking:synthetic -- --snapshot <snapshot.db> --queries <queries.json> [--judgments <judgments.json>] [--listener-id <id>] [--format json|markdown]

Runs the offline ranking evaluation across all 7 comparison configurations and
computes automated and (when supplied) judgment-based quality metrics without
modifying production ranking weights, touching the network, or mutating any DB.`;
}

interface ParsedArgs {
  mode: 'help' | 'synthetic' | 'snapshot';
  format: 'json' | 'markdown';
  emitDir?: string;
  snapshotPath?: string;
  queriesPath?: string;
  judgmentsPath?: string;
  listenerId?: number;
}

function parseArgs(args: readonly string[]): ParsedArgs {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    return { mode: 'help', format: 'json' };
  }
  let format: 'json' | 'markdown' = 'json';
  let emitDir: string | undefined;
  let snapshotPath: string | undefined;
  let queriesPath: string | undefined;
  let judgmentsPath: string | undefined;
  let listenerId: number | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    const value = args[index + 1];
    if (flag === '--format') {
      if (value !== 'json' && value !== 'markdown') throw new Error(offlineEvalCliUsage());
      format = value;
      index += 1;
    } else if (flag === '--emit-dir') {
      if (!value) throw new Error(offlineEvalCliUsage());
      emitDir = value;
      index += 1;
    } else if (flag === '--snapshot') {
      if (!value) throw new Error(offlineEvalCliUsage());
      snapshotPath = value;
      index += 1;
    } else if (flag === '--queries') {
      if (!value) throw new Error(offlineEvalCliUsage());
      queriesPath = value;
      index += 1;
    } else if (flag === '--judgments') {
      if (!value) throw new Error(offlineEvalCliUsage());
      judgmentsPath = value;
      index += 1;
    } else if (flag === '--listener-id') {
      if (!value || !/^[1-9]\d*$/.test(value)) throw new Error(offlineEvalCliUsage());
      const parsedId = Number(value);
      if (!Number.isSafeInteger(parsedId)) throw new Error(offlineEvalCliUsage());
      listenerId = parsedId;
      index += 1;
    } else {
      throw new Error(offlineEvalCliUsage());
    }
  }

  if (snapshotPath || queriesPath) {
    if (!snapshotPath || !queriesPath || emitDir) throw new Error(offlineEvalCliUsage());
    return { mode: 'snapshot', format, snapshotPath, queriesPath, judgmentsPath, listenerId };
  }
  if (judgmentsPath || listenerId !== undefined) throw new Error(offlineEvalCliUsage());
  return { mode: 'synthetic', format, emitDir };
}

function loadOptionalSnapshotExtras(snapshotPath: string, listenerId?: number): {
  hardcoverPayloads: Map<string, unknown>;
  feedback: RecFeedback[];
  progress: ListeningProgress[];
} {
  const checkedPath = assertSnapshotPath(snapshotPath);
  const realPath = fs.realpathSync(checkedPath);
  assertSnapshotPath(realPath);
  if (fs.statSync(realPath).nlink > 1) {
    throw new Error('refusing a hard-linked database; create a distinct snapshot copy');
  }
  const db: Database.Database = openReadonlyAcceptanceDatabase(realPath);
  const hardcoverPayloads = new Map<string, unknown>();
  const feedback: RecFeedback[] = [];
  const progress: ListeningProgress[] = [];
  try {
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
        (row) => row.name
      )
    );
    if (tables.has('external_metadata')) {
      const rows = db.prepare(
        "SELECT book_id, payload FROM external_metadata WHERE provider = 'hardcover' AND status = 'ok' AND payload IS NOT NULL"
      ).all() as Array<{ book_id: string; payload: string }>;
      for (const row of rows) {
        try {
          hardcoverPayloads.set(row.book_id, JSON.parse(row.payload) as unknown);
        } catch {
          // Ignore malformed optional metadata rows during read-only evaluation.
        }
      }
    }
    if (listenerId !== undefined) {
      if (!tables.has('listener_profiles')) {
        throw new Error('snapshot does not contain listener_profiles table');
      }
      const profile = db.prepare('SELECT id FROM listener_profiles WHERE id = ?').get(listenerId) as
        | { id: number }
        | undefined;
      if (!profile) {
        throw new Error(`listener profile ${listenerId} not found in snapshot`);
      }
      if (tables.has('listener_choices')) {
        const rows = db.prepare(
          'SELECT book, verdict, voted_at FROM listener_choices WHERE listener = ? AND verdict IS NOT NULL ORDER BY book'
        ).all(listenerId) as Array<{
          book: string;
          verdict: 'accepted' | 'rejected';
          voted_at: number | null;
        }>;
        rows.forEach((row, index) => {
          feedback.push({
            id: index + 1,
            bookId: row.book,
            externalKey: null,
            queryText: '(listener choice)',
            verdict: listenerVerdictSchema.parse(row.verdict),
            source: 'explicit',
            weight: 1,
            createdAt: row.voted_at ?? 0,
          });
        });
      }
      if (tables.has('listener_progress')) {
        const rows = db.prepare(
          'SELECT snapshot FROM listener_progress WHERE listener = ? ORDER BY book'
        ).all(listenerId) as Array<{ snapshot: string }>;
        for (const row of rows) {
          const parsed = listenerProgressSnapshotSchema.parse(JSON.parse(row.snapshot) as unknown);
          progress.push(parsed);
        }
      }
      // Compute deterministic `now` from the listener's own records before
      // deriving implicit abandonment/finish verdicts.
      let listenerNow = -Infinity;
      for (const row of feedback) {
        if (row.createdAt > listenerNow) listenerNow = row.createdAt;
      }
      for (const row of progress) {
        const stamp = row.finishedAt ?? row.lastPlayedAt ?? row.updatedAt;
        if (stamp > listenerNow) listenerNow = stamp;
      }
      const effectiveNow = Number.isFinite(listenerNow) ? listenerNow : SYNTHETIC_EVAL_NOW;
      let nextId = feedback.length + 1;
      applyImplicitFeedback(progress, effectiveNow, (row) => {
        feedback.push({
          ...row,
          id: nextId++,
          source: 'implicit',
          externalKey: null,
        });
      });
    } else {
      if (tables.has('rec_feedback')) {
        const rows = db.prepare(
          'SELECT id, book_id, external_key, query_text, verdict, source, weight, created_at FROM rec_feedback ORDER BY id'
        ).all() as Array<{
          id: number;
          book_id: string | null;
          external_key: string | null;
          query_text: string;
          verdict: RecFeedback['verdict'];
          source: RecFeedback['source'];
          weight: number;
          created_at: number;
        }>;
        for (const row of rows) {
          feedback.push({
            id: row.id,
            bookId: row.book_id,
            externalKey: row.external_key,
            queryText: row.query_text,
            verdict: row.verdict,
            source: row.source,
            weight: row.weight,
            createdAt: row.created_at,
          });
        }
      }
      if (tables.has('listening_progress')) {
        const rows = db.prepare(
          'SELECT book_id, progress, is_finished, started_at, finished_at, time_listening, last_played_at, updated_at FROM listening_progress ORDER BY book_id'
        ).all() as Array<{
          book_id: string;
          progress: number;
          is_finished: number;
          started_at: number | null;
          finished_at: number | null;
          time_listening: number;
          last_played_at: number | null;
          updated_at: number;
        }>;
        for (const row of rows) {
          progress.push({
            bookId: row.book_id,
            progress: row.progress,
            isFinished: row.is_finished === 1,
            startedAt: row.started_at,
            finishedAt: row.finished_at,
            timeListening: row.time_listening,
            lastPlayedAt: row.last_played_at,
            updatedAt: row.updated_at,
          });
        }
      }
    }
  } finally {
    db.close();
  }
  return { hardcoverPayloads, feedback, progress };
}

/** Returns 0 on success, 2 when configured ranking expectations fail. */
export function runOfflineEvalCli(args: readonly string[], deps: OfflineEvalCliDeps = {}): number {
  const writeOut = deps.writeOut ?? ((text: string) => process.stdout.write(text));
  const writeError = deps.writeError ?? ((text: string) => process.stderr.write(text));
  const parsed = parseArgs(args);

  if (parsed.mode === 'help') {
    writeOut(`${offlineEvalCliUsage()}\n`);
    return 0;
  }

  let tempDir: string | undefined;
  try {
    let snapshotPath: string;
    let queriesPath: string;
    let gradesByQuery: Readonly<Record<string, Readonly<Record<string, RelevanceGrade>>>> | undefined;
    let judgmentSource: 'synthetic-fixture' | 'human-reviewed' | 'pending-human-judgment' =
      'pending-human-judgment';
    let now = SYNTHETIC_EVAL_NOW;

    if (parsed.mode === 'synthetic') {
      const targetDir = parsed.emitDir ?? (tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'audioshelf-eval-')));
      const materialized = materializeSyntheticEvaluation(targetDir, deps.templatePath);
      snapshotPath = materialized.snapshotPath;
      queriesPath = materialized.queriesPath;
      gradesByQuery = SYNTHETIC_GRADES_BY_QUERY;
      judgmentSource = 'synthetic-fixture';
      now = SYNTHETIC_EVAL_NOW;
    } else {
      snapshotPath = parsed.snapshotPath!;
      queriesPath = parsed.queriesPath!;
      if (parsed.judgmentsPath) {
        const rawJudgments = JSON.parse(fs.readFileSync(parsed.judgmentsPath, 'utf8')) as unknown;
        const parsedJudgments = judgmentsFileSchema.parse(rawJudgments);
        gradesByQuery = parsedJudgments;
        judgmentSource = 'human-reviewed';
      }
    }

    const queryFile = parseAcceptanceQueryFile(JSON.parse(fs.readFileSync(queriesPath, 'utf8')) as unknown);
    const snapshot = loadReadonlyAcceptanceSnapshot(snapshotPath, queryFile.embeddingModel);
    const extras = loadOptionalSnapshotExtras(snapshotPath, parsed.listenerId);
    if (parsed.mode === 'snapshot') {
      let maxTimestamp = -Infinity;
      for (const row of extras.feedback) {
        if (row.createdAt > maxTimestamp) maxTimestamp = row.createdAt;
      }
      for (const row of extras.progress) {
        const stamp = row.finishedAt ?? row.lastPlayedAt ?? row.updatedAt;
        if (stamp > maxTimestamp) maxTimestamp = stamp;
      }
      if (Number.isFinite(maxTimestamp)) now = maxTimestamp;
    }

    // Confirm compatibility with the unmodified acceptance harness on every run.
    const harnessReport = runAcceptanceHarness(snapshot, queryFile);
    const report = evaluateRankingConfigurations({
      snapshot,
      queryFile,
      configs: SYNTHETIC_RANKING_CONFIGS,
      topN: 5,
      hardcoverPayloads: extras.hardcoverPayloads,
      feedback: extras.feedback,
      progress: extras.progress,
      now,
      gradesByQuery,
      judgmentSource,
      personalizationPair: {
        baselineConfigId: 'default-balanced',
        personalizedConfigId: 'default-with-taste',
      },
    });

    if (parsed.format === 'markdown') {
      writeOut(formatEvaluationReportMarkdown(report));
    } else {
      writeOut(`${JSON.stringify(report, null, 2)}\n`);
    }

    const violations = report.configs.reduce((sum, cfg) => sum + cfg.totals.hardFilterViolations, 0);
    if (violations > 0) {
      writeError(violations + ' hard-filter violation(s)\n');
      return 2;
    }
    const nonGridFailures = report.configs.reduce(
      (sum, cfg) => sum + cfg.totals.expectationsFailed,
      0
    );
    if (harnessReport.expectations.failedRuns > 0) {
      writeError(`${harnessReport.expectations.failedRuns} configured ranking expectation run(s) failed\n`);
      return 2;
    }
    if (nonGridFailures > 0) {
      writeError(`${nonGridFailures} expectation failure(s) occurred in comparison configs outside weightGrid\n`);
    }
    return 0;
  } finally {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
