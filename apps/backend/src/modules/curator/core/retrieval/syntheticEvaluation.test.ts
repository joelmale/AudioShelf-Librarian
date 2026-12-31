import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as acceptance from './acceptance.js';

import { parseAcceptanceQueryFile, runAcceptanceHarness } from './acceptance.js';
import { runAcceptanceCli } from './acceptanceCli.js';
import { loadReadonlyAcceptanceSnapshot } from './acceptanceSnapshot.js';
import { runOfflineEvalCli } from './offlineEvalCli.js';
import {
  buildSyntheticDataset,
  evaluateSyntheticRanking,
  formatEvaluationReportMarkdown,
  materializeSyntheticEvaluation,
  SYNTHETIC_EMBEDDING_MODEL,
} from './syntheticEvaluation.js';

const sandboxes: string[] = [];
const originalDataDir = process.env.DATA_DIR;

function repoTemplatePath(): string {
  // Fallback when Vitest runs with cwd set to apps/backend instead of repo root.
  return path.resolve(process.cwd(), '..', '..', 'scripts/fixtures/retrieval-acceptance-queries.v1.json');
}

function resolveTemplatePath(): string {
  const fromRoot = path.resolve(process.cwd(), 'scripts/fixtures/retrieval-acceptance-queries.v1.json');
  if (fs.existsSync(fromRoot)) return fromRoot;
  return repoTemplatePath();
}

function makeSandbox(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audioshelf-synth-eval-'));
  sandboxes.push(dir);
  return dir;
}

afterEach(() => {
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  for (const dir of sandboxes.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const EXPECTED_QUERY_IDS = [
  'q01-key-west-beach-mystery',
  'q02-melancholic-coastal-autumn',
  'q03-expanse-as-low-stakes-fantasy',
  'q04-commute-safe-easy-resume',
  'q05-guardrailed-space-opera',
  'q06-trusted-time-travel',
  'q07-hopeful-post-apocalyptic-survival',
  'q08-thoughtful-first-contact-or-ai',
  'q09-funny-found-family-fantasy',
  'q10-classic-standalone-scifi',
];

describe('retrieval-acceptance-queries.v1.json template', () => {
  it('maps all ten Phase 4 queries to stable IDs with blank vectors and no invented expectations', () => {
    const template = JSON.parse(fs.readFileSync(resolveTemplatePath(), 'utf8')) as {
      version: number;
      embeddingModel: string;
      topK: number;
      weightGrid: unknown[];
      queries: Array<{ id: string; query: string; queryVector: number[]; expectations?: unknown }>;
    };

    expect(template.version).toBe(1);
    expect(template.embeddingModel).toBe('');
    expect(template.topK).toBe(10);
    expect(template.weightGrid).toHaveLength(3);
    expect(template.queries.map((query) => query.id)).toEqual(EXPECTED_QUERY_IDS);
    for (const query of template.queries) {
      expect(query.query.length).toBeGreaterThan(0);
      expect(query.queryVector).toEqual([]);
      expect(query.expectations).toBeUndefined();
    }

    // Parses strictly once a model and non-empty vector are supplied.
    const parsed = parseAcceptanceQueryFile({
      ...template,
      embeddingModel: 'placeholder-model',
      queries: template.queries.map((query) => ({ ...query, queryVector: [1, 0] })),
    });
    expect(parsed.queries).toHaveLength(10);
  });
});

describe('synthetic offline evaluation', () => {
  it('checks the canonical parent before creating directories through an alias', () => {
    const data = makeSandbox();
    process.env.DATA_DIR = data;
    const alias = path.join(makeSandbox(), 'alias');
    fs.symlinkSync(data, alias, 'junction');
    expect(() => materializeSyntheticEvaluation(path.join(alias, 'new', 'nested'), resolveTemplatePath()))
      .toThrow('live/default DATA_DIR');
    expect(fs.readdirSync(data)).toEqual([]);
  });

  it('refuses existing files and linked outputs without modifying their contents', () => {
    const dir = makeSandbox();
    const target = path.join(makeSandbox(), 'private.json');
    fs.writeFileSync(target, 'private');
    fs.linkSync(target, path.join(dir, 'synthetic-acceptance-queries.json'));
    const snapshot = path.join(dir, 'synthetic-curator-snapshot.db');
    fs.writeFileSync(snapshot, 'existing');
    expect(() => materializeSyntheticEvaluation(dir, resolveTemplatePath())).toThrow('empty output');
    expect(fs.readFileSync(target, 'utf8')).toBe('private');
    expect(fs.readFileSync(snapshot, 'utf8')).toBe('existing');
  });

  it('fails the CLI if candidate selection leaks books past hard constraints', () => {
    const selection = vi.spyOn(acceptance, 'applyHardFilters').mockImplementation((books) => [...books]);
    let error = '';
    try {
      expect(runOfflineEvalCli([], {
        writeOut: () => {}, writeError: (message) => { error += message; }, templatePath: resolveTemplatePath(),
      })).toBe(2);
      expect(error).toContain('hard-filter violation');
    } finally {
      selection.mockRestore();
    }
  });

  it('materializes a readonly-safe SQLite snapshot that passes the existing acceptance harness and CLI', () => {
    const dir = makeSandbox();
    const { snapshotPath, queriesPath } = materializeSyntheticEvaluation(dir, resolveTemplatePath());
    const beforeMtime = fs.statSync(snapshotPath).mtimeMs;

    const queryFile = parseAcceptanceQueryFile(JSON.parse(fs.readFileSync(queriesPath, 'utf8')) as unknown);
    const snapshot = loadReadonlyAcceptanceSnapshot(snapshotPath, SYNTHETIC_EMBEDDING_MODEL);
    const report = runAcceptanceHarness(snapshot, queryFile);

    expect(fs.statSync(snapshotPath).mtimeMs).toBe(beforeMtime);
    expect(report.queries).toHaveLength(10);
    const comparison = evaluateSyntheticRanking(buildSyntheticDataset(resolveTemplatePath()));
    expect(comparison.configs[0]!.queries.map(q => q.candidateCount))
      .toEqual(report.queries.map(q => q.candidateCount));
    expect(report.expectations.failedRuns).toBe(0);

    let stdout = '';
    let stderr = '';
    const exitCode = runAcceptanceCli(['--snapshot', snapshotPath, '--queries', queriesPath], {
      writeOut: (text) => { stdout += text; },
      writeError: (text) => { stderr += text; },
    });
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    expect(JSON.parse(stdout).expectations.failedRuns).toBe(0);
  });

  it('produces identical deterministic results across repeated evaluations', () => {
    const templatePath = resolveTemplatePath();
    const first = evaluateSyntheticRanking(buildSyntheticDataset(templatePath));
    const second = evaluateSyntheticRanking(buildSyntheticDataset(templatePath));
    expect(second).toEqual(first);
  });

  it('achieves zero hard-filter violations across all 10 queries and all 7 configs', () => {
    const report = evaluateSyntheticRanking(buildSyntheticDataset(resolveTemplatePath()));
    expect(report.configs).toHaveLength(7);
    expect(report.judgmentSource).toBe('synthetic-fixture');
    expect(report.tasteProfileSummary.active).toBe(true);
    expect(report.tasteProfileSummary.modeCount).toBeGreaterThanOrEqual(2);

    for (const summary of report.configs) {
      expect(summary.totals.queriesEvaluated).toBe(10);
      expect(summary.totals.hardFilterViolations).toBe(0);
    }

    // Confirm duplicate-edition, series-order, and author-diversity detectors genuinely fire.
    const defaultCfg = report.configs.find((cfg) => cfg.config.id === 'default-balanced')!;
    const q01 = defaultCfg.queries.find((query) => query.queryId === 'q01-key-west-beach-mystery')!;
    expect(q01.automated.duplicateEditions.duplicateCount).toBeGreaterThanOrEqual(1);
    expect(q01.automated.seriesOrderMistakes.mistakeCount).toBeGreaterThanOrEqual(1);
    expect(q01.automated.authorDiversity.maxBooksBySingleAuthor).toBeGreaterThanOrEqual(2);
  });

  it('produces distinct score/rank signals across semantic, tag, reception, and taste configs', () => {
    const report = evaluateSyntheticRanking(buildSyntheticDataset(resolveTemplatePath()));
    const byId = new Map(report.configs.map((entry) => [entry.config.id, entry]));

    const semanticOnly = byId.get('semantic-only')!;
    const tagOnly = byId.get('tag-only')!;
    const defaultBalanced = byId.get('default-balanced')!;
    const receptionBoosted = byId.get('reception-boosted')!;

    // Score vector differs between semantic-only and tag-only.
    expect(semanticOnly.queries[0]!.rankings[0]!.score).not.toBe(tagOnly.queries[0]!.rankings[0]!.score);
    // Reception-boosted produces different scores than default-balanced on rated books.
    expect(receptionBoosted.queries[0]!.rankings[0]!.score).not.toBe(defaultBalanced.queries[0]!.rankings[0]!.score);
    // Taste-enabled comparison keeps identical candidate pools and zero hard-filter violations.
    expect(report.personalizationImpact).not.toBeNull();
    expect(report.personalizationImpact!.allSameCandidatePool).toBe(true);
    expect(report.personalizationImpact!.totalHardFilterViolationsPersonalized).toBe(0);

    // At least one book's score changes when taste prior is enabled.
    const withTaste = byId.get('default-with-taste')!;
    const anyScoreDiff = defaultBalanced.queries.some((query, qIdx) =>
      query.rankings.some((item, rIdx) => item.score !== withTaste.queries[qIdx]!.rankings[rIdx]?.score)
    );
    expect(anyScoreDiff).toBe(true);

    const markdown = formatEvaluationReportMarkdown(report);
    expect(markdown).toContain('# Offline Ranking Evaluation Report');
    expect(markdown).toContain('Dup (Maybe)');
    expect(markdown).toContain('`default-balanced`');
    expect(markdown).toContain('`default-with-taste`');
  });

  it('refuses to materialize synthetic snapshot inside configured DATA_DIR', () => {
    const dataDir = makeSandbox();
    process.env.DATA_DIR = dataDir;
    expect(() => materializeSyntheticEvaluation(dataDir, resolveTemplatePath())).toThrow('live/default DATA_DIR');
  });
});

describe('offlineEvalCli', () => {
  it('supports --help, synthetic json/markdown output, and --emit-dir', () => {
    const templatePath = resolveTemplatePath();
    let out = '';
    expect(runOfflineEvalCli(['--help'], { writeOut: (t) => { out += t; }, templatePath })).toBe(0);
    expect(out).toContain('Usage:');

    out = '';
    expect(runOfflineEvalCli(['--format', 'markdown'], { writeOut: (t) => { out += t; }, templatePath })).toBe(0);
    expect(out).toContain('## Ranking Configuration Comparison');

    const emitDir = makeSandbox();
    out = '';
    expect(runOfflineEvalCli(['--emit-dir', emitDir], { writeOut: (t) => { out += t; }, templatePath })).toBe(0);
    expect(fs.existsSync(path.join(emitDir, 'synthetic-curator-snapshot.db'))).toBe(true);
    expect(fs.existsSync(path.join(emitDir, 'synthetic-acceptance-queries.json'))).toBe(true);
    expect(JSON.parse(out).configs).toHaveLength(7);
  });

  it('supports --snapshot/--queries with pending judgments and validated --judgments', () => {
    const templatePath = resolveTemplatePath();
    const dir = makeSandbox();
    const { snapshotPath, queriesPath } = materializeSyntheticEvaluation(dir, templatePath);

    let out = '';
    expect(
      runOfflineEvalCli(['--snapshot', snapshotPath, '--queries', queriesPath], {
        writeOut: (t) => { out += t; },
      })
    ).toBe(0);
    const pendingReport = JSON.parse(out);
    expect(pendingReport.judgmentSource).toBe('pending-human-judgment');
    expect(pendingReport.configs[0].averages.relevanceAt5).toBeNull();

    const judgmentsPath = path.join(dir, 'judgments.json');
    fs.writeFileSync(
      judgmentsPath,
      JSON.stringify({ 'q01-key-west-beach-mystery': { 'syn-q01-target': 3, 'syn-q01-book-17': 1.5 } }),
      'utf8'
    );
    out = '';
    expect(
      runOfflineEvalCli(['--snapshot', snapshotPath, '--queries', queriesPath, '--judgments', judgmentsPath], {
        writeOut: (t) => { out += t; },
      })
    ).toBe(0);
    const judgedReport = JSON.parse(out);
    expect(judgedReport.judgmentSource).toBe('human-reviewed');
    expect(judgedReport.configs[0].averages.relevanceAt5).not.toBeNull();
  });

  it('loads isolated per-listener signals with --listener-id, ignores legacy tables, and enforces precedence/validation', () => {
    const templatePath = resolveTemplatePath();
    const dir = makeSandbox();
    const { snapshotPath, queriesPath, dataset } = materializeSyntheticEvaluation(dir, templatePath);

    // Deliberately keep legacy rec_feedback and listening_progress populated so
    // the test proves --listener-id skips them completely.
    const db = new Database(snapshotPath);
    try {
      db.exec(`
        CREATE TABLE listener_profiles (id INTEGER PRIMARY KEY, server TEXT NOT NULL, abs_user TEXT NOT NULL, preferences TEXT NOT NULL DEFAULT '{}', synced_at INTEGER);
        CREATE TABLE listener_choices (listener INTEGER NOT NULL, book TEXT NOT NULL, verdict TEXT, voted_at INTEGER, saved INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(listener, book));
        CREATE TABLE listener_progress (listener INTEGER NOT NULL, book TEXT NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(listener, book));
        INSERT INTO listener_profiles VALUES (1, 'https://abs.test', 'u1', '{}', 1000);
        INSERT INTO listener_profiles VALUES (2, 'https://abs.test', 'u2', '{}', 1000);
      `);
      const insertChoice = db.prepare('INSERT INTO listener_choices VALUES (?, ?, ?, ?, 0)');
      const positiveIds = dataset.snapshot.books.slice(0, 6).map((b) => b.id);
      for (const bookId of positiveIds) insertChoice.run(1, bookId, 'accepted', 1000);
      // Saved-only row (verdict IS NULL) must be ignored.
      insertChoice.run(1, dataset.snapshot.books[7]!.id, null, null);
      // Explicit rejection on a finished book must override implicit finished progress.
      const overriddenBookId = dataset.snapshot.books[6]!.id;
      insertChoice.run(1, overriddenBookId, 'rejected', 1000);
      db.prepare('INSERT INTO listener_progress VALUES (?, ?, ?)').run(
        1,
        overriddenBookId,
        JSON.stringify({
          bookId: overriddenBookId,
          progress: 1,
          isFinished: true,
          startedAt: 900,
          finishedAt: 1000,
          timeListening: 3600,
          lastPlayedAt: 1000,
          updatedAt: 1000,
        })
      );
      // Listener 2 has only 1 newer progress row (must stay inactive AND must not leak into listener 1).
      db.prepare('INSERT INTO listener_progress VALUES (?, ?, ?)').run(
        2,
        dataset.snapshot.books[8]!.id,
        JSON.stringify({
          bookId: dataset.snapshot.books[8]!.id,
          progress: 1,
          isFinished: true,
          startedAt: 9000,
          finishedAt: 9999,
          timeListening: 3600,
          lastPlayedAt: 9999,
          updatedAt: 9999,
        })
      );
    } finally {
      db.close();
    }

    let out = '';
    expect(
      runOfflineEvalCli(['--snapshot', snapshotPath, '--queries', queriesPath, '--listener-id', '1'], {
        writeOut: (t) => { out += t; },
      })
    ).toBe(0);
    const activeReport = JSON.parse(out);
    expect(activeReport.tasteProfileSummary).toMatchObject({
      active: true,
      positiveCount: 6,
      negativeCount: 1,
    });
    expect(activeReport.personalizationImpact.totalHardFilterViolationsPersonalized).toBe(0);

    out = '';
    expect(
      runOfflineEvalCli(['--snapshot', snapshotPath, '--queries', queriesPath, '--listener-id', '2'], {
        writeOut: (t) => { out += t; },
      })
    ).toBe(0);
    const emptyReport = JSON.parse(out);
    expect(emptyReport.tasteProfileSummary.active).toBe(false);

    expect(() =>
      runOfflineEvalCli(['--snapshot', snapshotPath, '--queries', queriesPath, '--listener-id', '999'])
    ).toThrow('listener profile 999 not found');
    expect(() =>
      runOfflineEvalCli(['--snapshot', snapshotPath, '--queries', queriesPath, '--listener-id', 'abc'])
    ).toThrow('Usage:');
    expect(() =>
      runOfflineEvalCli(['--snapshot', snapshotPath, '--queries', queriesPath, '--listener-id', '9007199254740993'])
    ).toThrow('Usage:');
    expect(() => runOfflineEvalCli(['--listener-id', '1'])).toThrow('Usage:');

    // Missing listener_profiles table fails closed.
    const noListenerDir = makeSandbox();
    const noListener = materializeSyntheticEvaluation(noListenerDir, templatePath);
    expect(() =>
      runOfflineEvalCli(['--snapshot', noListener.snapshotPath, '--queries', noListener.queriesPath, '--listener-id', '1'])
    ).toThrow('listener_profiles table');

    // Invalid fractional judgment grade fails Zod validation.
    const badFractionPath = path.join(dir, 'bad-fraction.json');
    fs.writeFileSync(badFractionPath, JSON.stringify({ q1: { b1: 1.25 } }), 'utf8');
    expect(() =>
      runOfflineEvalCli(['--snapshot', snapshotPath, '--queries', queriesPath, '--judgments', badFractionPath])
    ).toThrow();
  });

  it('rejects unknown flags, invalid format, incomplete snapshot args, and bad judgments', () => {
    expect(() => runOfflineEvalCli(['--unknown'])).toThrow('Usage:');
    expect(() => runOfflineEvalCli(['--format', 'yaml'])).toThrow('Usage:');
    expect(() => runOfflineEvalCli(['--snapshot', 'x-snapshot.db'])).toThrow('Usage:');
    expect(() => runOfflineEvalCli(['--judgments', 'j.json'])).toThrow('Usage:');

    const dir = makeSandbox();
    const { snapshotPath, queriesPath } = materializeSyntheticEvaluation(dir, resolveTemplatePath());
    const badJudgmentsPath = path.join(dir, 'bad-judgments.json');
    for (const invalid of [{}, { typo: { book: 3 } }, { [EXPECTED_QUERY_IDS[0]!]: {} },
      { [EXPECTED_QUERY_IDS[0]!]: { nonexistent: 2 } }]) {
      fs.writeFileSync(badJudgmentsPath, JSON.stringify(invalid));
      expect(() => runOfflineEvalCli(['--snapshot', snapshotPath, '--queries', queriesPath,
        '--judgments', badJudgmentsPath])).toThrow(/judgment/);
    }
    fs.writeFileSync(badJudgmentsPath, JSON.stringify({ q1: { b1: 99 } }), 'utf8');
    expect(() =>
      runOfflineEvalCli(['--snapshot', snapshotPath, '--queries', queriesPath, '--judgments', badJudgmentsPath])
    ).toThrow();
  });
});
