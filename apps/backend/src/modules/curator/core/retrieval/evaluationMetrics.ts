/**
 * Offline recommendation ranking evaluation metrics and configuration comparison.
 *
 * Pure, deterministic helpers that evaluate ranked lists produced by the
 * existing retrieval layer without modifying production ranking code or weights.
 *
 * Automated metrics (hard-filter violations, duplicate editions, series-order
 * mistakes, author diversity, personalization rank shifts) are kept strictly
 * separate from judgment-based relevance metrics (Relevance@5, NDCG@5,
 * Precision@5, first appealing result, MRR). When no judgments are supplied,
 * judgment-based fields stay `null` with status `'pending-human-judgment'`.
 */
import type { CuratorDb } from '../db.js';
import { hardcoverReceptionPrior } from '../enrichment/providers/hardcover.js';
import { normalizeForMatching } from '../externalKey.js';
import { buildTasteProfile, tasteScoreFor } from '../feedback/tasteProfile.js';
import { buildMultiBookSeriesSet, isEffectivelyStandalone } from '../seriesUtils.js';
import type { Book, BookTag, ListeningProgress, RecFeedback } from '../types.js';
import {
  applyHardFilters,
  evaluateExpectations,
  matchesSqliteLike,
  type AcceptanceQueryFile,
  type AcceptanceSnapshot,
  type ExpectationResult,
} from './acceptance.js';
import { EmbeddingStore } from './embeddings.js';
import { rankBooks, type RankScoreComponents, type RankWeights } from './ranker.js';

export type RelevanceGrade = 0 | 0.5 | 1 | 1.5 | 2 | 2.5 | 3;

/** Minimum grade considered appealing/relevant for Precision@5 and first appealing rank. */
export const APPEALING_GRADE_THRESHOLD: RelevanceGrade = 2;

export type JudgmentSource = 'human-reviewed' | 'synthetic-fixture' | 'pending-human-judgment';

export type HardFilterSpec = NonNullable<AcceptanceQueryFile['queries'][number]['hardFilters']>;

export interface HardFilterViolation {
  bookId: string;
  title: string;
  rank: number;
  rule:
    | 'author'
    | 'allTags'
    | 'anyTags'
    | 'excludeTags'
    | 'minDurationHours'
    | 'maxDurationHours'
    | 'series'
    | 'publishedFrom'
    | 'publishedTo';
  detail: string;
}

export interface HardFilterViolationReport {
  violationCount: number;
  violations: HardFilterViolation[];
}

export type DuplicateSignal = 'normalized-title-author' | 'asin' | 'isbn';

export interface DuplicateEditionPair {
  firstBookId: string;
  firstRank: number;
  secondBookId: string;
  secondRank: number;
  confidence: 'confirmed' | 'maybe';
  matchedSignals: DuplicateSignal[];
  reason: DuplicateSignal;
  matchKey: string;
}

export interface DuplicateEditionReport {
  /** Count of confirmed duplicates (normalized title + author matches). */
  duplicateCount: number;
  confirmedCount: number;
  /** Count of possible duplicates matching only ISBN/ASIN across different titles. */
  maybeCount: number;
  pairs: DuplicateEditionPair[];
}

export interface SeriesOrderMistake {
  bookId: string;
  title: string;
  rank: number;
  series: string;
  seriesSequence: number;
  reason: 'non-entry-starting-point' | 'skipped-prior-volumes' | 'later-volume-outranks-earlier';
  expectedNextSequence?: number;
  outrankedBookId?: string;
  outrankedSequence?: number;
}

export interface SeriesOrderReport {
  mistakeCount: number;
  mistakes: SeriesOrderMistake[];
}

export interface AuthorDiversityMetrics {
  evaluatedCount: number;
  knownAuthorCount: number;
  uniqueAuthors: number;
  diversityRatio: number;
  maxBooksBySingleAuthor: number;
  repeatedAuthors: Array<{ author: string; count: number; bookIds: string[] }>;
}

export interface RelevanceMetrics {
  status: JudgmentSource;
  topN: number;
  relevanceAt5: number | null;
  ndcgAt5: number | null;
  precisionAt5: number | null;
  firstAppealingRank: number | null;
  mrr: number | null;
  unjudgedInTop5: number;
}

export interface AutomatedQualityMetrics {
  hardFilterViolations: HardFilterViolationReport;
  duplicateEditions: DuplicateEditionReport;
  seriesOrderMistakes: SeriesOrderReport;
  authorDiversity: AuthorDiversityMetrics;
}

export interface PersonalizationRankChange {
  bookId: string;
  baselineRank: number | null;
  personalizedRank: number | null;
  rankDelta: number | null;
}

export interface PersonalizationImpactReport {
  queryId: string;
  baselineConfigId: string;
  personalizedConfigId: string;
  topN: number;
  sameCandidatePool: boolean;
  topNOverlapCount: number;
  topNJaccard: number;
  top1Changed: boolean;
  changedPositionsCount: number;
  meanAbsRankShift: number;
  rankChanges: PersonalizationRankChange[];
  hardFilterViolationsBaseline: number;
  hardFilterViolationsPersonalized: number;
  relevanceAt5Delta: number | null;
  precisionAt5Delta: number | null;
  ndcgAt5Delta: number | null;
}

export interface RankingConfigSpec {
  id: string;
  label: string;
  weights: RankWeights;
  useReceptionPrior: boolean;
  useTastePrior: boolean;
}

export interface RankedEvaluationItem {
  rank: number;
  bookId: string;
  title: string;
  author: string | null;
  series: string | null;
  seriesSequence: number | null;
  durationSeconds: number | null;
  publishedYear: number | null;
  score: number;
  components: RankScoreComponents;
  matchedTags: string[];
  grade: RelevanceGrade | null;
}

export interface QueryConfigEvaluation {
  queryId: string;
  query: string;
  candidateCount: number;
  embeddedCandidateCount: number;
  rankings: RankedEvaluationItem[];
  expectations: ExpectationResult;
  automated: AutomatedQualityMetrics;
  relevance: RelevanceMetrics;
}

export interface ConfigEvaluationSummary {
  config: RankingConfigSpec;
  totals: {
    queriesEvaluated: number;
    hardFilterViolations: number;
    duplicateEditions: number;
    maybeDuplicateEditions: number;
    seriesOrderMistakes: number;
    expectationsConfigured: number;
    expectationsPassed: number;
    expectationsFailed: number;
    unjudgedInTop5: number;
  };
  averages: {
    authorDiversityRatio: number;
    relevanceAt5: number | null;
    ndcgAt5: number | null;
    precisionAt5: number | null;
    mrr: number | null;
    firstAppealingRank: number | null;
  };
  queries: QueryConfigEvaluation[];
}

export interface OfflineEvaluationReport {
  version: 1;
  model: string;
  dimension: number;
  topN: number;
  topK: number;
  bookCount: number;
  embeddedCount: number;
  judgmentSource: JudgmentSource;
  tasteProfileSummary: {
    active: boolean;
    modeCount: number;
    positiveCount: number;
    negativeCount: number;
  };
  configs: ConfigEvaluationSummary[];
  personalizationImpact: {
    baselineConfigId: string;
    personalizedConfigId: string;
    queriesWithRankChanges: number;
    queriesWithTop1Change: number;
    meanTopNOverlap: number;
    meanTopNJaccard: number;
    meanAbsRankShift: number;
    allSameCandidatePool: boolean;
    totalHardFilterViolationsPersonalized: number;
    perQuery: PersonalizationImpactReport[];
  } | null;
}

export interface EvaluateRankingConfigurationsInput {
  snapshot: AcceptanceSnapshot;
  queryFile: AcceptanceQueryFile;
  configs: readonly RankingConfigSpec[];
  topN?: number;
  hardcoverPayloads?: ReadonlyMap<string, unknown>;
  feedback?: readonly RecFeedback[];
  progress?: readonly ListeningProgress[];
  completedBooks?: readonly Book[];
  episodicSeries?: readonly string[];
  now?: number;
  gradesByQuery?: Readonly<Record<string, Readonly<Record<string, RelevanceGrade>>>>;
  judgmentSource?: JudgmentSource;
  personalizationPair?: { baselineConfigId: string; personalizedConfigId: string };
}

function tagMatches(
  tag: BookTag,
  filter: { tag: string; category?: string },
  trustedOnly: boolean
): boolean {
  return (
    tag.tag === filter.tag &&
    (filter.category === undefined || tag.category === filter.category) &&
    (!trustedOnly || tag.source !== 'llm-open')
  );
}

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function average(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function normalizeIdentifier(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return cleaned.length > 0 ? cleaned : null;
}

function normalizedWorkKey(book: Book): string {
  const normalizedTitle = normalizeForMatching(book.title) || book.title.trim().toLowerCase();
  const normalizedAuthor = book.author
    ? normalizeForMatching(book.author) || book.author.trim().toLowerCase()
    : '';
  return `${normalizedTitle}|${normalizedAuthor}`;
}

function formatTagFilter(filter: { tag: string; category?: string }): string {
  return filter.category ? `${filter.category}:${filter.tag}` : filter.tag;
}

function checkBookHardFilters(
  book: Book,
  tags: readonly BookTag[],
  filters: HardFilterSpec,
  rank: number,
  multiBookSeries?: ReadonlySet<string>,
): HardFilterViolation[] {
  const violations: HardFilterViolation[] = [];
  const trustedOnly = filters.trustedOnly ?? false;
  const minSeconds = filters.minDurationHours === undefined ? undefined : filters.minDurationHours * 3600;
  const maxSeconds = filters.maxDurationHours === undefined ? undefined : filters.maxDurationHours * 3600;

  if (filters.author !== undefined) {
    if (book.author === null || !matchesSqliteLike(book.author, `%${filters.author}%`)) {
      violations.push({
        bookId: book.id,
        title: book.title,
        rank,
        rule: 'author',
        detail: `author ${book.author ?? '<null>'} does not match "${filters.author}"`,
      });
    }
  }

  for (const required of filters.allTags ?? []) {
    if (!tags.some((tag) => tagMatches(tag, required, trustedOnly))) {
      violations.push({
        bookId: book.id,
        title: book.title,
        rank,
        rule: 'allTags',
        detail: `missing required${trustedOnly ? ' trusted' : ''} tag ${formatTagFilter(required)}`,
      });
    }
  }

  if (filters.anyTags && filters.anyTags.length > 0) {
    if (!filters.anyTags.some((required) => tags.some((tag) => tagMatches(tag, required, trustedOnly)))) {
      violations.push({
        bookId: book.id,
        title: book.title,
        rank,
        rule: 'anyTags',
        detail: `missing any required${trustedOnly ? ' trusted' : ''} tag (${filters.anyTags.map(formatTagFilter).join(', ')})`,
      });
    }
  }

  // Exclusions intentionally inspect every provenance even when trustedOnly is true.
  for (const excluded of filters.excludeTags ?? []) {
    const matched = tags.find((tag) => tagMatches(tag, excluded, false));
    if (matched) {
      violations.push({
        bookId: book.id,
        title: book.title,
        rank,
        rule: 'excludeTags',
        detail: `contains excluded tag ${matched.category}:${matched.tag} (source: ${matched.source})`,
      });
    }
  }

  if (minSeconds !== undefined && (book.durationSeconds === null || book.durationSeconds < minSeconds)) {
    violations.push({
      bookId: book.id,
      title: book.title,
      rank,
      rule: 'minDurationHours',
      detail: `duration ${book.durationSeconds === null ? '<null>' : `${round(book.durationSeconds / 3600, 2)}h`} is below ${filters.minDurationHours}h`,
    });
  }

  if (maxSeconds !== undefined && (book.durationSeconds === null || book.durationSeconds > maxSeconds)) {
    violations.push({
      bookId: book.id,
      title: book.title,
      rank,
      rule: 'maxDurationHours',
      detail: `duration ${book.durationSeconds === null ? '<null>' : `${round(book.durationSeconds / 3600, 2)}h`} exceeds ${filters.maxDurationHours}h`,
    });
  }

  if (filters.series === 'standalone' && !isEffectivelyStandalone(book, multiBookSeries)) {
    violations.push({
      bookId: book.id,
      title: book.title,
      rank,
      rule: 'series',
      detail: `expected standalone book, got series "${book.series}"`,
    });
  } else if (filters.series === 'in-series' && isEffectivelyStandalone(book, multiBookSeries)) {
    violations.push({
      bookId: book.id,
      title: book.title,
      rank,
      rule: 'series',
      detail: 'expected in-series book, got standalone',
    });
  }

  if (filters.publishedFrom !== undefined && (book.publishedYear === null || book.publishedYear < filters.publishedFrom)) {
    violations.push({
      bookId: book.id,
      title: book.title,
      rank,
      rule: 'publishedFrom',
      detail: `publishedYear ${book.publishedYear ?? '<null>'} is before ${filters.publishedFrom}`,
    });
  }

  if (filters.publishedTo !== undefined && (book.publishedYear === null || book.publishedYear > filters.publishedTo)) {
    violations.push({
      bookId: book.id,
      title: book.title,
      rank,
      rule: 'publishedTo',
      detail: `publishedYear ${book.publishedYear ?? '<null>'} is after ${filters.publishedTo}`,
    });
  }

  return violations;
}

/**
 * Independently verify every ranked book against all declared hard constraints.
 * Callers evaluating a subset of a library should pass `multiBookSeries` built
 * from the full library via `buildMultiBookSeriesSet(allBooks)`.
 */
export function detectHardFilterViolations(
  rankedBooks: readonly Book[],
  tagsByBook: ReadonlyMap<string, readonly BookTag[]>,
  hardFilters: HardFilterSpec | undefined,
  multiBookSeries?: ReadonlySet<string>,
): HardFilterViolationReport {
  if (!hardFilters) return { violationCount: 0, violations: [] };
  const violations: HardFilterViolation[] = [];
  rankedBooks.forEach((book, index) => {
    violations.push(...checkBookHardFilters(book, tagsByBook.get(book.id) ?? [], hardFilters, index + 1, multiBookSeries));
  });
  return { violationCount: violations.length, violations };
}

/**
 * Detect duplicate editions in the top-N results via normalized work key, ASIN, or ISBN.
 *
 * A match on `normalized-title-author` is classified as `confirmed` (even when ISBN/ASIN
 * are missing or differ across editions). Matches strictly on `asin` and/or `isbn` across
 * different titles are classified as `maybe` so metadata collisions stand out for cleanup
 * without inflating confirmed duplicate-edition counts.
 */
export function detectDuplicateEditions(rankedBooks: readonly Book[], topN = 5): DuplicateEditionReport {
  const window = rankedBooks.slice(0, topN);
  const pairs: DuplicateEditionPair[] = [];
  const meta = window.map((book, index) => ({
    book,
    rank: index + 1,
    workKey: normalizedWorkKey(book),
    asin: normalizeIdentifier(book.asin),
    isbn: normalizeIdentifier(book.isbn),
  }));

  const seenPairs = new Set<string>();
  for (let currentIndex = 1; currentIndex < meta.length; currentIndex += 1) {
    const current = meta[currentIndex]!;
    let bestMatch: DuplicateEditionPair | null = null;
    for (let priorIndex = 0; priorIndex < currentIndex; priorIndex += 1) {
      const prior = meta[priorIndex]!;
      if (prior.book.id === current.book.id) continue;
      const pairKey = prior.book.id < current.book.id
        ? `${prior.book.id}\0${current.book.id}`
        : `${current.book.id}\0${prior.book.id}`;
      if (seenPairs.has(pairKey)) continue;
      const matchedSignals: DuplicateSignal[] = [];
      let matchKey = '';
      if (prior.workKey === current.workKey) {
        matchedSignals.push('normalized-title-author');
        matchKey = current.workKey;
      }
      if (current.asin && prior.asin === current.asin) {
        matchedSignals.push('asin');
        if (!matchKey) matchKey = current.asin;
      }
      if (current.isbn && prior.isbn === current.isbn) {
        matchedSignals.push('isbn');
        if (!matchKey) matchKey = current.isbn;
      }
      if (matchedSignals.length === 0) continue;
      const confidence = matchedSignals.includes('normalized-title-author') ? 'confirmed' : 'maybe';
      const candidate: DuplicateEditionPair = {
        firstBookId: prior.book.id,
        firstRank: prior.rank,
        secondBookId: current.book.id,
        secondRank: current.rank,
        confidence,
        matchedSignals,
        reason: matchedSignals[0]!,
        matchKey,
      };
      if (!bestMatch || (bestMatch.confidence === 'maybe' && candidate.confidence === 'confirmed')) {
        bestMatch = candidate;
        if (bestMatch.confidence === 'confirmed') break;
      }
    }
    if (bestMatch) {
      const bestKey = bestMatch.firstBookId < bestMatch.secondBookId
        ? `${bestMatch.firstBookId}\0${bestMatch.secondBookId}`
        : `${bestMatch.secondBookId}\0${bestMatch.firstBookId}`;
      seenPairs.add(bestKey);
      pairs.push(bestMatch);
    }
  }

  const confirmedCount = pairs.filter((pair) => pair.confidence === 'confirmed').length;
  const maybeCount = pairs.length - confirmedCount;
  return { duplicateCount: confirmedCount, confirmedCount, maybeCount, pairs };
}

/** Flag inappropriate series entry points and out-of-order series volumes in the top-N. */
export function detectSeriesOrderMistakes(
  rankedBooks: readonly Book[],
  options: { topN?: number; completedBooks?: readonly Book[]; episodicSeries?: readonly string[] } = {}
): SeriesOrderReport {
  const topN = options.topN ?? 5;
  const completedBooks = options.completedBooks ?? [];
  const episodicSet = new Set((options.episodicSeries ?? []).map((name) => name.trim().toLowerCase()));
  const completedMaxBySeries = new Map<string, number>();

  for (const book of completedBooks) {
    if (!book.series || book.seriesSequence === null) continue;
    const key = book.series.trim().toLowerCase();
    const current = completedMaxBySeries.get(key) ?? 0;
    if (book.seriesSequence > current) completedMaxBySeries.set(key, book.seriesSequence);
  }

  const window = rankedBooks.slice(0, topN);
  const mistakes: SeriesOrderMistake[] = [];
  const seenBySeries = new Map<string, Array<{ book: Book; rank: number; sequence: number }>>();

  window.forEach((book, index) => {
    if (!book.series || book.seriesSequence === null) return;
    const seriesKey = book.series.trim().toLowerCase();
    if (episodicSet.has(seriesKey)) return;
    const rank = index + 1;
    const completedMax = completedMaxBySeries.get(seriesKey) ?? 0;
    const expectedNext = Math.floor(completedMax) + 1;

    const priorEntries = seenBySeries.get(seriesKey) ?? [];
    let next = expectedNext;
    while (priorEntries.some((prior) => prior.sequence === next)) next++;
    if (book.seriesSequence > next) {
      mistakes.push({
        bookId: book.id,
        title: book.title,
        rank,
        series: book.series,
        seriesSequence: book.seriesSequence,
        reason: completedMax === 0 ? 'non-entry-starting-point' : 'skipped-prior-volumes',
        expectedNextSequence: next,
      });
    }

    for (const prior of priorEntries) {
      if (prior.sequence > book.seriesSequence) {
        mistakes.push({
          bookId: prior.book.id,
          title: prior.book.title,
          rank: prior.rank,
          series: prior.book.series ?? book.series,
          seriesSequence: prior.sequence,
          reason: 'later-volume-outranks-earlier',
          outrankedBookId: book.id,
          outrankedSequence: book.seriesSequence,
        });
      }
    }
    priorEntries.push({ book, rank, sequence: book.seriesSequence });
    seenBySeries.set(seriesKey, priorEntries);
  });

  return { mistakeCount: mistakes.length, mistakes };
}

/** Measure author repetition in the top-N recommendations. */
export function measureAuthorDiversity(rankedBooks: readonly Book[], topN = 5): AuthorDiversityMetrics {
  const window = rankedBooks.slice(0, topN);
  const byAuthor = new Map<string, { displayName: string; bookIds: string[] }>();
  let knownAuthorCount = 0;

  for (const book of window) {
    const trimmed = book.author?.trim();
    if (!trimmed) continue;
    knownAuthorCount += 1;
    const key = trimmed.toLowerCase();
    const existing = byAuthor.get(key);
    if (existing) existing.bookIds.push(book.id);
    else byAuthor.set(key, { displayName: trimmed, bookIds: [book.id] });
  }

  const uniqueAuthors = byAuthor.size;
  let maxBooksBySingleAuthor = 0;
  const repeatedAuthors: Array<{ author: string; count: number; bookIds: string[] }> = [];
  for (const entry of byAuthor.values()) {
    const count = entry.bookIds.length;
    if (count > maxBooksBySingleAuthor) maxBooksBySingleAuthor = count;
    if (count > 1) repeatedAuthors.push({ author: entry.displayName, count, bookIds: entry.bookIds });
  }
  repeatedAuthors.sort((a, b) => b.count - a.count || a.author.localeCompare(b.author));

  return {
    evaluatedCount: window.length,
    knownAuthorCount,
    uniqueAuthors,
    diversityRatio: knownAuthorCount > 0 ? round(uniqueAuthors / knownAuthorCount) : 1,
    maxBooksBySingleAuthor,
    repeatedAuthors,
  };
}

function dcg(grades: readonly number[]): number {
  return grades.reduce((sum, grade, index) => sum + ((2 ** grade - 1) / Math.log2(index + 2)), 0);
}

/**
 * Compute Relevance@N, NDCG@N, Precision@N, first appealing result rank, and MRR.
 * Returns pending null metrics when no judgments are supplied for a query.
 */
export function measureRelevanceMetrics(
  rankedBookIds: readonly string[],
  gradesByBookId: Readonly<Record<string, RelevanceGrade>> | undefined,
  options: { topN?: number; judgmentSource?: JudgmentSource } = {}
): RelevanceMetrics {
  const topN = options.topN ?? 5;
  const window = rankedBookIds.slice(0, topN);

  if (!gradesByBookId) {
    return {
      status: 'pending-human-judgment',
      topN,
      relevanceAt5: null,
      ndcgAt5: null,
      precisionAt5: null,
      firstAppealingRank: null,
      mrr: null,
      unjudgedInTop5: window.length,
    };
  }

  const status: JudgmentSource = options.judgmentSource ?? 'human-reviewed';
  let unjudgedInTop5 = 0;
  let gradeSum = 0;
  let appealingCount = 0;
  const topGrades: number[] = [];

  for (const bookId of window) {
    const grade = gradesByBookId[bookId];
    if (grade === undefined) {
      unjudgedInTop5 += 1;
      topGrades.push(0);
    } else {
      gradeSum += grade;
      if (grade >= APPEALING_GRADE_THRESHOLD) appealingCount += 1;
      topGrades.push(grade);
    }
  }

  const denom = window.length;
  const relevanceAt5 = denom > 0 ? round(gradeSum / denom) : 0;
  const precisionAt5 = denom > 0 ? round(appealingCount / denom) : 0;

  const idealPool = Object.values(gradesByBookId).sort((a, b) => b - a).slice(0, topN);
  const idealDcg = dcg(idealPool);
  const ndcgAt5 = idealDcg > 0 ? round(dcg(topGrades) / idealDcg) : null;

  let firstAppealingRank: number | null = null;
  for (let index = 0; index < rankedBookIds.length; index += 1) {
    const grade = gradesByBookId[rankedBookIds[index]!];
    if (grade !== undefined && grade >= APPEALING_GRADE_THRESHOLD) {
      firstAppealingRank = index + 1;
      break;
    }
  }
  const mrr = firstAppealingRank !== null ? round(1 / firstAppealingRank) : 0;

  return {
    status,
    topN,
    relevanceAt5,
    ndcgAt5,
    precisionAt5,
    firstAppealingRank,
    mrr,
    unjudgedInTop5,
  };
}

/** Compare baseline (taste off) and personalized (taste on) rankings over the same candidate pool. */
export function comparePersonalizationImpact(
  baselineIds: readonly string[],
  personalizedIds: readonly string[],
  options: {
    queryId: string;
    baselineConfigId: string;
    personalizedConfigId: string;
    topN?: number;
    baselineCandidateIds?: readonly string[];
    personalizedCandidateIds?: readonly string[];
    hardFilterViolationsBaseline?: number;
    hardFilterViolationsPersonalized?: number;
    baselineRelevance?: RelevanceMetrics;
    personalizedRelevance?: RelevanceMetrics;
  }
): PersonalizationImpactReport {
  const topN = options.topN ?? 5;
  const baselinePool = new Set(options.baselineCandidateIds ?? baselineIds);
  const personalizedPool = new Set(options.personalizedCandidateIds ?? personalizedIds);
  const sameCandidatePool =
    baselinePool.size === personalizedPool.size &&
    [...baselinePool].every((bookId) => personalizedPool.has(bookId));

  const baselineTop = new Set(baselineIds.slice(0, topN));
  const personalizedTop = new Set(personalizedIds.slice(0, topN));
  const overlap = [...baselineTop].filter((bookId) => personalizedTop.has(bookId)).length;
  const unionSize = new Set([...baselineTop, ...personalizedTop]).size;
  const topNJaccard = unionSize > 0 ? round(overlap / unionSize) : 1;

  const baselineRank = new Map<string, number>();
  baselineIds.forEach((bookId, index) => baselineRank.set(bookId, index + 1));
  const personalizedRank = new Map<string, number>();
  personalizedIds.forEach((bookId, index) => personalizedRank.set(bookId, index + 1));

  const unionTopIds = [...new Set([...baselineIds.slice(0, topN), ...personalizedIds.slice(0, topN)])];
  const rankChanges: PersonalizationRankChange[] = [];
  let absShiftSum = 0;
  let absShiftCount = 0;

  for (const bookId of unionTopIds) {
    const bRank = baselineRank.get(bookId) ?? null;
    const pRank = personalizedRank.get(bookId) ?? null;
    const delta = bRank !== null && pRank !== null ? bRank - pRank : null;
    if (bRank !== pRank) {
      rankChanges.push({ bookId, baselineRank: bRank, personalizedRank: pRank, rankDelta: delta });
      if (delta !== null) {
        absShiftSum += Math.abs(delta);
        absShiftCount += 1;
      }
    }
  }

  let changedPositionsCount = 0;
  const compareLength = Math.max(Math.min(topN, baselineIds.length), Math.min(topN, personalizedIds.length));
  for (let index = 0; index < compareLength; index += 1) {
    if (baselineIds[index] !== personalizedIds[index]) changedPositionsCount += 1;
  }

  const baseRel = options.baselineRelevance;
  const persRel = options.personalizedRelevance;
  const deltaOrNull = (a: number | null | undefined, b: number | null | undefined): number | null =>
    a !== null && a !== undefined && b !== null && b !== undefined ? round(b - a) : null;

  return {
    queryId: options.queryId,
    baselineConfigId: options.baselineConfigId,
    personalizedConfigId: options.personalizedConfigId,
    topN,
    sameCandidatePool,
    topNOverlapCount: overlap,
    topNJaccard,
    top1Changed: (baselineIds[0] ?? null) !== (personalizedIds[0] ?? null),
    changedPositionsCount,
    meanAbsRankShift: absShiftCount > 0 ? round(absShiftSum / absShiftCount) : 0,
    rankChanges,
    hardFilterViolationsBaseline: options.hardFilterViolationsBaseline ?? 0,
    hardFilterViolationsPersonalized: options.hardFilterViolationsPersonalized ?? 0,
    relevanceAt5Delta: deltaOrNull(baseRel?.relevanceAt5, persRel?.relevanceAt5),
    precisionAt5Delta: deltaOrNull(baseRel?.precisionAt5, persRel?.precisionAt5),
    ndcgAt5Delta: deltaOrNull(baseRel?.ndcgAt5, persRel?.ndcgAt5),
  };
}

/**
 * Evaluate one or more ranking configurations over the same hard-filtered
 * candidate pools without modifying production ranking weights.
 */
export function evaluateRankingConfigurations(
  input: EvaluateRankingConfigurationsInput
): OfflineEvaluationReport {
  const { snapshot, queryFile, configs } = input;
  const topN = input.topN ?? 5;
  const embeddings = snapshot.embeddings.filter((embedding) => embedding.model === queryFile.embeddingModel);
  if (embeddings.length === 0) {
    throw new Error(`snapshot has no embeddings for model ${queryFile.embeddingModel}`);
  }
  const dimension = embeddings[0]!.vector.length;
  const store = new EmbeddingStore(embeddings);
  const embeddedIds = new Set(embeddings.map((embedding) => embedding.bookId));

  const tagsByBook = new Map<string, BookTag[]>();
  for (const tag of snapshot.tags) {
    const existing = tagsByBook.get(tag.bookId) ?? [];
    existing.push(tag);
    tagsByBook.set(tag.bookId, existing);
  }
  const dbAdapter = { getTagsForBook: (bookId: string) => tagsByBook.get(bookId) ?? [] } as unknown as CuratorDb;

  const hardcoverPayloads = input.hardcoverPayloads ?? new Map<string, unknown>();
  const receptionPrior = (book: Book): number | null => {
    const payload = hardcoverPayloads.get(book.id);
    if (payload === undefined) return null;
    return hardcoverReceptionPrior(payload);
  };

  const feedback = input.feedback ?? [];
  const progress = input.progress ?? [];
  const now = input.now ?? 0;
  const tasteProfile =
    feedback.length > 0 || progress.length > 0
      ? buildTasteProfile({ feedback, progress, store, now })
      : null;
  const tastePrior = tasteProfile
    ? (book: Book): number | null => tasteScoreFor(tasteProfile, store, book.id)
    : undefined;

  const completedBooks =
    input.completedBooks ??
    snapshot.books.filter((book) => progress.some((row) => row.bookId === book.id && row.isFinished));

  const judgmentSource: JudgmentSource = input.gradesByQuery
    ? (input.judgmentSource ?? 'human-reviewed')
    : 'pending-human-judgment';

  const multiBookSeries = buildMultiBookSeriesSet(snapshot.books);
  const preparedQueries = queryFile.queries.map((query) => {
    if (query.queryVector.length !== dimension) {
      throw new Error(`wrong query vector dimension for ${query.id}: expected ${dimension}, got ${query.queryVector.length}`);
    }
    const candidates = applyHardFilters(snapshot.books, tagsByBook, query.hardFilters, multiBookSeries);
    return {
      query,
      queryVector: Float32Array.from(query.queryVector),
      candidates,
      candidateIds: candidates.map((book) => book.id),
      embeddedCandidateCount: candidates.filter((book) => embeddedIds.has(book.id)).length,
    };
  });

  if (judgmentSource === 'human-reviewed' && input.gradesByQuery) {
    const cases = Object.entries(input.gradesByQuery);
    if (!cases.length) throw new Error('Empty judgments file');
    for (const [id, grades] of cases) {
      const prepared = preparedQueries.find(({ query }) => query.id === id);
      if (!prepared) throw new Error('Unknown judgment query');
      if (!Object.keys(grades).length) throw new Error('Empty judgment case');
      const eligible = new Set(prepared.candidateIds);
      if (Object.keys(grades).some((key) => !eligible.has(key))) {
        throw new Error('Unknown or ineligible judgment book');
      }
    }
  }

  const configResults: ConfigEvaluationSummary[] = configs.map((config) => {
    let totalHardViolations = 0;
    let totalDuplicates = 0;
    let totalMaybeDuplicates = 0;
    let totalSeriesMistakes = 0;
    let expectationsConfigured = 0;
    let expectationsPassed = 0;
    let expectationsFailed = 0;
    let totalUnjudged = 0;

    const diversityRatios: number[] = [];
    const relAt5Values: number[] = [];
    const ndcgValues: number[] = [];
    const precisionValues: number[] = [];
    const mrrValues: number[] = [];
    const firstAppealingValues: number[] = [];

    const queryEvaluations: QueryConfigEvaluation[] = preparedQueries.map((prepared) => {
      const { query, queryVector, candidates, embeddedCandidateCount } = prepared;
      const ranked = rankBooks(
        {
          candidates,
          queryVector,
          store,
          preferredTags: query.softFilters?.preferredTags,
          softExcludeTags: query.softFilters?.softExcludeTags,
          weights: config.weights,
          ...(config.useReceptionPrior ? { receptionPrior } : {}),
          ...(config.useTastePrior && tastePrior ? { tastePrior } : {}),
        },
        dbAdapter
      ).slice(0, queryFile.topK);

      const rankedBooks = ranked.map((entry) => entry.book);
      const rankedIds = rankedBooks.map((book) => book.id);
      const grades = input.gradesByQuery?.[query.id];

      const expectations = evaluateExpectations(rankedIds, query.expectations);
      if (expectations.status !== 'not-configured') {
        expectationsConfigured += 1;
        if (expectations.status === 'passed') expectationsPassed += 1;
        else expectationsFailed += 1;
      }

      const hardFilterViolations = detectHardFilterViolations(rankedBooks, tagsByBook, query.hardFilters, multiBookSeries);
      const duplicateEditions = detectDuplicateEditions(rankedBooks, topN);
      const seriesOrderMistakes = detectSeriesOrderMistakes(rankedBooks, {
        topN,
        completedBooks,
        episodicSeries: input.episodicSeries,
      });
      const authorDiversity = measureAuthorDiversity(rankedBooks, topN);
      const relevance = measureRelevanceMetrics(rankedIds, grades, { topN, judgmentSource });

      totalHardViolations += hardFilterViolations.violationCount;
      totalDuplicates += duplicateEditions.duplicateCount;
      totalMaybeDuplicates += duplicateEditions.maybeCount;
      totalSeriesMistakes += seriesOrderMistakes.mistakeCount;
      totalUnjudged += relevance.unjudgedInTop5;

      diversityRatios.push(authorDiversity.diversityRatio);
      if (relevance.relevanceAt5 !== null) relAt5Values.push(relevance.relevanceAt5);
      if (relevance.ndcgAt5 !== null) ndcgValues.push(relevance.ndcgAt5);
      if (relevance.precisionAt5 !== null) precisionValues.push(relevance.precisionAt5);
      if (relevance.mrr !== null) mrrValues.push(relevance.mrr);
      if (relevance.firstAppealingRank !== null) firstAppealingValues.push(relevance.firstAppealingRank);

      return {
        queryId: query.id,
        query: query.query,
        candidateCount: candidates.length,
        embeddedCandidateCount,
        rankings: ranked.map((entry, index) => ({
          rank: index + 1,
          bookId: entry.book.id,
          title: entry.book.title,
          author: entry.book.author,
          series: entry.book.series,
          seriesSequence: entry.book.seriesSequence,
          durationSeconds: entry.book.durationSeconds,
          publishedYear: entry.book.publishedYear,
          score: round(entry.score, 6),
          components: {
            semantic: round(entry.components.semantic, 6),
            tag: round(entry.components.tag, 6),
            reception: round(entry.components.reception, 6),
            taste: round(entry.components.taste, 6),
          },
          matchedTags: entry.matchedTags,
          grade: grades?.[entry.book.id] ?? null,
        })),
        expectations,
        automated: {
          hardFilterViolations,
          duplicateEditions,
          seriesOrderMistakes,
          authorDiversity,
        },
        relevance,
      };
    });

    const roundOrNull = (value: number | null): number | null => (value === null ? null : round(value));

    return {
      config,
      totals: {
        queriesEvaluated: queryEvaluations.length,
        hardFilterViolations: totalHardViolations,
        duplicateEditions: totalDuplicates,
        maybeDuplicateEditions: totalMaybeDuplicates,
        seriesOrderMistakes: totalSeriesMistakes,
        expectationsConfigured,
        expectationsPassed,
        expectationsFailed,
        unjudgedInTop5: totalUnjudged,
      },
      averages: {
        authorDiversityRatio: round(average(diversityRatios) ?? 1),
        relevanceAt5: roundOrNull(average(relAt5Values)),
        ndcgAt5: roundOrNull(average(ndcgValues)),
        precisionAt5: roundOrNull(average(precisionValues)),
        mrr: roundOrNull(average(mrrValues)),
        firstAppealingRank: roundOrNull(average(firstAppealingValues)),
      },
      queries: queryEvaluations,
    };
  });

  let personalizationImpact: OfflineEvaluationReport['personalizationImpact'] = null;
  if (input.personalizationPair) {
    const baseSummary = configResults.find((entry) => entry.config.id === input.personalizationPair!.baselineConfigId);
    const persSummary = configResults.find((entry) => entry.config.id === input.personalizationPair!.personalizedConfigId);
    if (baseSummary && persSummary) {
      const perQuery = preparedQueries.map((prepared, index) => {
        const baseQuery = baseSummary.queries[index]!;
        const persQuery = persSummary.queries[index]!;
        return comparePersonalizationImpact(
          baseQuery.rankings.map((item) => item.bookId),
          persQuery.rankings.map((item) => item.bookId),
          {
            queryId: prepared.query.id,
            baselineConfigId: baseSummary.config.id,
            personalizedConfigId: persSummary.config.id,
            topN,
            baselineCandidateIds: prepared.candidateIds,
            personalizedCandidateIds: prepared.candidateIds,
            hardFilterViolationsBaseline: baseQuery.automated.hardFilterViolations.violationCount,
            hardFilterViolationsPersonalized: persQuery.automated.hardFilterViolations.violationCount,
            baselineRelevance: baseQuery.relevance,
            personalizedRelevance: persQuery.relevance,
          }
        );
      });
      personalizationImpact = {
        baselineConfigId: baseSummary.config.id,
        personalizedConfigId: persSummary.config.id,
        queriesWithRankChanges: perQuery.filter((row) => row.changedPositionsCount > 0 || row.rankChanges.length > 0).length,
        queriesWithTop1Change: perQuery.filter((row) => row.top1Changed).length,
        meanTopNOverlap: round(average(perQuery.map((row) => row.topNOverlapCount)) ?? 0),
        meanTopNJaccard: round(average(perQuery.map((row) => row.topNJaccard)) ?? 1),
        meanAbsRankShift: round(average(perQuery.map((row) => row.meanAbsRankShift)) ?? 0),
        allSameCandidatePool: perQuery.every((row) => row.sameCandidatePool),
        totalHardFilterViolationsPersonalized: perQuery.reduce(
          (sum, row) => sum + row.hardFilterViolationsPersonalized,
          0
        ),
        perQuery,
      };
    }
  }

  return {
    version: 1,
    model: queryFile.embeddingModel,
    dimension,
    topN,
    topK: queryFile.topK,
    bookCount: snapshot.books.length,
    embeddedCount: snapshot.books.filter((book) => embeddedIds.has(book.id)).length,
    judgmentSource,
    tasteProfileSummary: {
      active: tasteProfile !== null,
      modeCount: tasteProfile?.modes.length ?? 0,
      positiveCount: tasteProfile?.positiveIds.length ?? 0,
      negativeCount: tasteProfile?.negatives.length ?? 0,
    },
    configs: configResults,
    personalizationImpact,
  };
}
