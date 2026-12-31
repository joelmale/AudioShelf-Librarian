/**
 * Deterministic, fully offline synthetic evaluation corpus and snapshot builder.
 *
 * Uses fictional audiobook metadata and the repository's deterministic
 * bag-of-words `stubEmbed` embedder so the entire 10-query evaluation suite
 * runs with zero network access, zero production credentials, and zero live
 * Audiobookshelf or library data.
 *
 * Synthetic relevance grades and expectations in this file are explicitly
 * labeled `'synthetic-fixture'` and MUST NEVER be confused with real-library
 * human judgments (see `docs/ranking-human-evaluation-worksheet.md`).
 */
import fs from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

import type {
  Book,
  BookEmbedding,
  BookTag,
  ListeningProgress,
  RecFeedback,
  TagCategory,
  TagSource,
} from '../types.js';
import {
  parseAcceptanceQueryFile,
  type AcceptanceQueryFile,
  type AcceptanceSnapshot,
} from './acceptance.js';
import { assertSnapshotPath } from './acceptanceSnapshot.js';
import { composeBookCard } from './bookCard.js';
import {
  evaluateRankingConfigurations,
  type OfflineEvaluationReport,
  type RankingConfigSpec,
  type RelevanceGrade,
} from './evaluationMetrics.js';
import { stubEmbed } from './fixtures/stubEmbedder.js';
import { DEFAULT_WEIGHTS } from './ranker.js';

/** Fixed timestamp so every run is byte-for-byte deterministic. Never `Date.now()`. */
export const SYNTHETIC_EVAL_NOW = Date.UTC(2026, 0, 15);
export const SYNTHETIC_EMBEDDING_MODEL = 'synthetic-stub-v1';
export const SYNTHETIC_SNAPSHOT_FILENAME = 'synthetic-curator-snapshot.db';
export const SYNTHETIC_QUERIES_FILENAME = 'synthetic-acceptance-queries.json';

interface SyntheticTagSpec {
  tag: string;
  category: TagCategory;
  confidence: number;
  source: TagSource;
}

interface SyntheticBookSpec {
  id: string;
  title: string;
  author: string;
  series?: string | null;
  seriesSequence?: number | null;
  durationHours: number | null;
  publishedYear: number | null;
  genres: string[];
  description: string;
  asin?: string | null;
  isbn?: string | null;
  tags: SyntheticTagSpec[];
  hardcover?: { rating: number; ratingsCount: number } | null;
}

function makeTag(
  tag: string,
  category: TagCategory,
  confidence = 0.9,
  source: TagSource = 'vocab'
): SyntheticTagSpec {
  return { tag, category, confidence, source };
}

function makeHardcoverPayload(
  book: Pick<SyntheticBookSpec, 'id' | 'title' | 'author'>,
  rating: number,
  ratingsCount: number
): unknown {
  return {
    data: {
      search: {
        results: {
          hits: [
            {
              document: {
                id: book.id,
                title: book.title,
                author_names: [book.author],
                rating,
                ratings_count: ratingsCount,
              },
            },
          ],
        },
      },
    },
  };
}

/**
 * 47 synthetic audiobooks spanning all 10 Phase 4 queries (Q1–Q10) plus
 * deliberate hard-filter decoys, provenance pairings, duplicate editions,
 * series-order pitfalls, and author-concentration clusters.
 */
const SYNTHETIC_BOOK_SPECS: readonly SyntheticBookSpec[] = [
  // ── Q1: Key West / sunny beach murder mystery ────────────────────────────
  {
    id: 'syn-q01-target',
    title: 'Coral Key Mysteries, Book 1: Sunburn Alibi',
    author: 'Marlowe Penn',
    series: 'Coral Key Mysteries',
    seriesSequence: 1,
    durationHours: 8.5,
    publishedYear: 2019,
    genres: ['Mystery'],
    description:
      'Sunny coastal murder mystery at the beach, more mystery than thriller.',
    tags: [
      makeTag('mystery', 'genre', 0.96),
      makeTag('coastal-town', 'setting', 0.94),
      makeTag('beach', 'setting', 0.93),
      makeTag('humorous', 'mood', 0.78),
      makeTag('moderate', 'pacing', 0.8),
      makeTag('medium', 'length', 1, 'derived'),
    ],
    hardcover: { rating: 4.5, ratingsCount: 640 },
  },
  {
    id: 'syn-q01-book-17',
    title: 'Coral Key Mysteries, Book 17: High Water Reckoning',
    author: 'Marlowe Penn',
    series: 'Coral Key Mysteries',
    seriesSequence: 17,
    durationHours: 9.0,
    publishedYear: 2024,
    genres: ['Mystery'],
    description:
      'Book seventeen returns to the marina during hurricane season with island gossip, stolen charts, a missing charter boat, and a coastal murder mystery at the beach.',
    tags: [
      makeTag('mystery', 'genre', 0.93),
      makeTag('coastal-town', 'setting', 0.9),
      makeTag('beach', 'setting', 0.88),
      makeTag('medium', 'length', 1, 'derived'),
    ],
    hardcover: { rating: 4.8, ratingsCount: 1400 },
  },
  {
    id: 'syn-q01-dup-a',
    title: 'Salt & Alibi',
    author: 'Marlowe Penn',
    durationHours: 7.5,
    publishedYear: 2021,
    genres: ['Mystery'],
    description:
      'A breezy murder mystery at the beach along a sunny coastal boardwalk where a local baker tracks missing pearls.',
    asin: 'B0SYNQ01DU',
    tags: [
      makeTag('mystery', 'genre', 0.9),
      makeTag('coastal-town', 'setting', 0.88),
      makeTag('beach', 'setting', 0.86),
      makeTag('medium', 'length', 1, 'derived'),
    ],
    hardcover: { rating: 4.2, ratingsCount: 220 },
  },
  {
    id: 'syn-q01-dup-b',
    title: 'Salt & Alibi (Unabridged)',
    author: 'Marlowe Penn',
    durationHours: 7.5,
    publishedYear: 2021,
    genres: ['Mystery'],
    description:
      'A breezy murder mystery at the beach along a sunny coastal boardwalk where a local baker tracks missing pearls.',
    asin: 'B0SYNQ01DU',
    tags: [
      makeTag('mystery', 'genre', 0.9),
      makeTag('coastal-town', 'setting', 0.88),
      makeTag('beach', 'setting', 0.86),
      makeTag('medium', 'length', 1, 'derived'),
    ],
    hardcover: { rating: 4.2, ratingsCount: 220 },
  },
  {
    id: 'syn-q01-coastal-thriller',
    title: 'Rip Current Contract',
    author: 'Victor Halstead',
    durationHours: 9.5,
    publishedYear: 2022,
    genres: ['Thriller'],
    description:
      'A high-adrenaline coastal beach thriller with cartel gunboats, night raids, and a murder witness running down the shoreline.',
    tags: [
      makeTag('thriller', 'genre', 0.96),
      makeTag('beach', 'setting', 0.72),
      makeTag('coastal-town', 'setting', 0.7),
      makeTag('action-driven', 'mood', 0.9),
      makeTag('fast-paced', 'pacing', 0.92),
    ],
    hardcover: { rating: 4.7, ratingsCount: 1500 },
  },

  // ── Q2: Melancholic coastal autumn mystery ───────────────────────────────
  {
    id: 'syn-q02-target',
    title: 'October Fog Over Bramble Cove',
    author: 'Nora Halcyon',
    durationHours: 9.2,
    publishedYear: 2020,
    genres: ['Mystery', 'Literary Fiction'],
    description:
      'A melancholic cozy coastal autumn mystery in an old small town where a lighthouse archivist investigates a quiet vanishing beneath turning leaves.',
    tags: [
      makeTag('melancholic', 'mood', 0.96),
      makeTag('cozy', 'mood', 0.92),
      makeTag('coastal-town', 'setting', 0.95),
      makeTag('small-town', 'setting', 0.9),
      makeTag('autumn', 'setting', 0.94),
      makeTag('mystery', 'theme', 0.9),
      makeTag('slow-burn', 'pacing', 0.82),
    ],
    hardcover: { rating: 4.6, ratingsCount: 730 },
  },
  {
    id: 'syn-q02-alt',
    title: 'Harbor of Fallen Leaves',
    author: 'Claire Beaumont',
    durationHours: 8.8,
    publishedYear: 2018,
    genres: ['Literary Fiction'],
    description:
      'An atmospheric melancholic coastal autumn story set in a small harbor town with cozy tea shops and an old disappearance.',
    tags: [
      makeTag('melancholic', 'mood', 0.88),
      makeTag('cozy', 'mood', 0.82),
      makeTag('coastal-town', 'setting', 0.85),
      makeTag('autumn', 'setting', 0.86),
    ],
    hardcover: { rating: 4.8, ratingsCount: 1120 },
  },
  {
    id: 'syn-q02-partial',
    title: 'Lanterns in October',
    author: 'Hannah Greer',
    durationHours: 7.2,
    publishedYear: 2021,
    genres: ['Contemporary Fiction'],
    description: 'An autumn orchard story about family recipes and changing seasons inland.',
    tags: [
      makeTag('autumn', 'setting', 0.84),
      makeTag('cozy', 'mood', 0.72),
    ],
    hardcover: { rating: 3.1, ratingsCount: 140 },
  },
  {
    id: 'syn-q02-thriller',
    title: 'Pier Nine Chase',
    author: 'Darek Kowalski',
    durationHours: 10.0,
    publishedYear: 2023,
    genres: ['Thriller'],
    description: 'A coastal action thriller full of explosions, mercenaries, and frantic dockyard pursuits.',
    tags: [
      makeTag('thriller', 'genre', 0.95),
      makeTag('coastal-town', 'setting', 0.6),
      makeTag('action-driven', 'mood', 0.92),
      makeTag('tense', 'mood', 0.88),
    ],
    hardcover: { rating: 2.5, ratingsCount: 410 },
  },

  // ── Q3: The Expanse qualities in low-stakes fantasy ──────────────────────
  {
    id: 'syn-q03-target',
    title: 'The Salt Guild Accord',
    author: 'Tessa Lindholm',
    durationHours: 13.5,
    publishedYear: 2023,
    genres: ['Fantasy'],
    description:
      'Low-stakes political fantasy with crisp world-building, smart dialogue, and a multi-pov found-family ensemble cast negotiating canal charters.',
    tags: [
      makeTag('fantasy', 'genre', 0.95),
      makeTag('political', 'theme', 0.94),
      makeTag('multi-pov', 'structure', 0.92),
      makeTag('found-family', 'trope', 0.9),
      makeTag('humorous', 'mood', 0.86),
      makeTag('cozy', 'mood', 0.85),
    ],
    hardcover: { rating: 4.7, ratingsCount: 980 },
  },
  {
    id: 'syn-q03-alt-ensemble',
    title: 'Ministers of the Brass Ferry',
    author: 'Owen Alder',
    durationHours: 11.8,
    publishedYear: 2022,
    genres: ['Fantasy'],
    description:
      'A smart diplomatic fantasy following a witty ensemble cast of clerks solving political intrigue over harbor tariffs.',
    tags: [
      makeTag('fantasy', 'genre', 0.93),
      makeTag('political', 'theme', 0.85),
      makeTag('multi-pov', 'structure', 0.82),
      makeTag('humorous', 'mood', 0.8),
    ],
    hardcover: { rating: 4.3, ratingsCount: 420 },
  },
  {
    id: 'syn-q03-generic-cozy',
    title: 'Baker of the Willow Glen',
    author: 'Pippa Meadow',
    durationHours: 8.0,
    publishedYear: 2021,
    genres: ['Fantasy'],
    description:
      'A cozy fantasy about a solitary village baker enchanting cinnamon rolls and tending her garden with no politics.',
    tags: [
      makeTag('fantasy', 'genre', 0.92),
      makeTag('cozy', 'mood', 0.95),
      makeTag('found-family', 'trope', 0.65),
    ],
    hardcover: { rating: 4.9, ratingsCount: 1900 },
  },
  {
    id: 'syn-q03-decoy-expanse',
    title: 'Orbital Treaty of Ceres',
    author: 'R. K. Vance',
    durationHours: 17.5,
    publishedYear: 2018,
    genres: ['Science Fiction', 'Space Opera'],
    description:
      'Political intrigue, hard-sci-fi world-building, smart dialogue, and a multi-pov ensemble cast across asteroid stations.',
    tags: [
      makeTag('hard-sci-fi', 'genre', 0.94),
      makeTag('space-opera', 'genre', 0.95),
      makeTag('political', 'theme', 0.96),
      makeTag('multi-pov', 'structure', 0.95),
      makeTag('found-family', 'trope', 0.8),
    ],
    hardcover: { rating: 4.9, ratingsCount: 3000 },
  },
  {
    id: 'syn-q03-decoy-fantasy-scifi',
    title: 'Star-Mage Council',
    author: 'Gideon Frost',
    durationHours: 14.0,
    publishedYear: 2020,
    genres: ['Fantasy', 'Space Opera'],
    description: 'A genre-blending fantasy and space-opera political ensemble across floating citadels.',
    tags: [
      makeTag('fantasy', 'genre', 0.88),
      makeTag('space-opera', 'genre', 0.86),
      makeTag('political', 'theme', 0.88),
      makeTag('multi-pov', 'structure', 0.85),
    ],
  },

  // ── Q4: Commute-safe, fast & punchy, <= 12h ──────────────────────────────
  {
    id: 'syn-q04-target',
    title: 'Forty-Minute Heist',
    author: 'Sonia Delgado',
    durationHours: 6.5,
    publishedYear: 2023,
    genres: ['Mystery', 'Thriller'],
    description:
      'A fast and punchy short audiobook built for a 45-minute commute with linear single-pov plotting that is easy to pick back up.',
    tags: [
      makeTag('fast-paced', 'pacing', 0.97),
      makeTag('linear', 'structure', 0.95),
      makeTag('single-pov', 'structure', 0.94),
      makeTag('short', 'length', 1, 'derived'),
      makeTag('heist', 'trope', 0.88),
    ],
    hardcover: { rating: 4.4, ratingsCount: 510 },
  },
  {
    id: 'syn-q04-alt',
    title: 'Express Train to Zurich',
    author: 'Martin Kellner',
    durationHours: 9.8,
    publishedYear: 2021,
    genres: ['Thriller'],
    description:
      'Punchy fast-paced linear caper with a single protagonist and clean chapters ideal for a daily commute.',
    tags: [
      makeTag('fast-paced', 'pacing', 0.9),
      makeTag('linear', 'structure', 0.88),
      makeTag('single-pov', 'structure', 0.85),
      makeTag('medium', 'length', 1, 'derived'),
    ],
    hardcover: { rating: 4.8, ratingsCount: 1650 },
  },
  {
    id: 'syn-q04-slow-short',
    title: 'A Meditation on Moss',
    author: 'Julian Finch',
    durationHours: 5.5,
    publishedYear: 2017,
    genres: ['Non-Fiction'],
    description: 'A dense slow-burn botanical essay demanding uninterrupted quiet study.',
    tags: [
      makeTag('dense', 'pacing', 0.92),
      makeTag('slow-burn', 'pacing', 0.85),
      makeTag('short', 'length', 1, 'derived'),
      makeTag('meditative', 'mood', 0.88),
    ],
    hardcover: { rating: 3.4, ratingsCount: 90 },
  },
  {
    id: 'syn-q04-decoy-long',
    title: 'Sprint Across the Continent',
    author: 'Sonia Delgado',
    durationHours: 14.5,
    publishedYear: 2022,
    genres: ['Thriller'],
    description: 'Fast and punchy commute-friendly linear single-pov thriller running over fourteen hours.',
    tags: [
      makeTag('fast-paced', 'pacing', 0.96),
      makeTag('linear', 'structure', 0.92),
      makeTag('single-pov', 'structure', 0.92),
      makeTag('long', 'length', 1, 'derived'),
    ],
  },
  {
    id: 'syn-q04-decoy-null-dur',
    title: 'Unmeasured Rush',
    author: 'Eli Navarro',
    durationHours: null,
    publishedYear: 2024,
    genres: ['Mystery'],
    description: 'A fast and punchy mystery with missing audiobook duration metadata.',
    tags: [
      makeTag('fast-paced', 'pacing', 0.9),
      makeTag('linear', 'structure', 0.85),
      makeTag('single-pov', 'structure', 0.85),
    ],
  },

  // ── Q5: Guardrailed political space opera (no time-travel, no chosen-one) ─
  {
    id: 'syn-q05-target',
    title: 'Foundry of the Seventh Orbit',
    author: 'Kieran Sato',
    durationHours: 19.0,
    publishedYear: 2021,
    genres: ['Space Opera'],
    description:
      'A sprawling political space opera with multi-pov diplomacy, epic scale, and rules-based hard-magic propulsion technology.',
    tags: [
      makeTag('space-opera', 'genre', 0.97),
      makeTag('political', 'theme', 0.96),
      makeTag('multi-pov', 'structure', 0.94),
      makeTag('hard-magic', 'trope', 0.92),
      makeTag('epic', 'length', 1, 'derived'),
      makeTag('long', 'length', 0.9, 'derived'),
    ],
    hardcover: { rating: 4.7, ratingsCount: 1200 },
  },
  {
    id: 'syn-q05-alt',
    title: 'Parliament of Gas Giants',
    author: 'Anika Solis',
    durationHours: 16.0,
    publishedYear: 2020,
    genres: ['Space Opera'],
    description:
      'Sprawling political space opera following competing guilds and orbital engineers under strict physical rules.',
    tags: [
      makeTag('space-opera', 'genre', 0.94),
      makeTag('political', 'theme', 0.9),
      makeTag('multi-pov', 'structure', 0.86),
      makeTag('long', 'length', 1, 'derived'),
    ],
    hardcover: { rating: 4.2, ratingsCount: 540 },
  },
  {
    id: 'syn-q05-decoy-timetravel-theme',
    title: 'Chronicle of Orbital Echoes',
    author: 'Devon Reyes',
    durationHours: 18.0,
    publishedYear: 2022,
    genres: ['Space Opera'],
    description: 'Sprawling political space opera where diplomats rewrite treaties using time-travel gates.',
    tags: [
      makeTag('space-opera', 'genre', 0.96),
      makeTag('political', 'theme', 0.95),
      makeTag('multi-pov', 'structure', 0.9),
      makeTag('hard-magic', 'trope', 0.88),
      makeTag('time-travel', 'theme', 0.9, 'vocab'),
    ],
  },
  {
    id: 'syn-q05-decoy-timetravel-llm',
    title: 'Paradox of the Ring Fleet',
    author: 'Devon Reyes',
    durationHours: 17.0,
    publishedYear: 2023,
    genres: ['Space Opera'],
    description: 'Sprawling political space opera with multi-pov commanders and subtle temporal loops.',
    tags: [
      makeTag('space-opera', 'genre', 0.95),
      makeTag('political', 'theme', 0.93),
      makeTag('multi-pov', 'structure', 0.88),
      makeTag('time-travel', 'trope', 0.55, 'llm-open'),
    ],
  },
  {
    id: 'syn-q05-decoy-chosen-one',
    title: 'Heir of the Nebula Throne',
    author: 'Caleb Thorne',
    durationHours: 20.0,
    publishedYear: 2019,
    genres: ['Space Opera'],
    description: 'Sprawling political space opera centered on a prophesied chosen-one star heir.',
    tags: [
      makeTag('space-opera', 'genre', 0.95),
      makeTag('political', 'theme', 0.9),
      makeTag('multi-pov', 'structure', 0.9),
      makeTag('chosen-one', 'trope', 0.62, 'llm-open'),
    ],
  },

  // ── Q6: Trusted time-travel (causality, not romance) ─────────────────────
  {
    id: 'syn-q06-target',
    title: 'The Ledger of Closed Loops',
    author: 'Eleanor Wu',
    durationHours: 12.2,
    publishedYear: 2020,
    genres: ['Science Fiction'],
    description:
      'A clever serious time-travel story about causality and consequences told through nonlinear dense archives in a meditative register.',
    tags: [
      makeTag('science-fiction', 'genre', 0.92),
      makeTag('time-travel', 'theme', 0.96, 'vocab'),
      makeTag('nonlinear', 'structure', 0.94),
      makeTag('dense', 'pacing', 0.91),
      makeTag('meditative', 'mood', 0.9),
    ],
    hardcover: { rating: 4.7, ratingsCount: 890 },
  },
  {
    id: 'syn-q06-alt-trope',
    title: 'Proof by Retroaction',
    author: 'Arthur Chen',
    durationHours: 10.5,
    publishedYear: 2019,
    genres: ['Science Fiction'],
    description:
      'A serious nonlinear causality study examining the consequences of altered laboratory logs.',
    tags: [
      makeTag('science-fiction', 'genre', 0.9),
      makeTag('time-travel', 'trope', 0.9, 'derived'),
      makeTag('nonlinear', 'structure', 0.85),
      makeTag('meditative', 'mood', 0.8),
    ],
    hardcover: { rating: 4.5, ratingsCount: 410 },
  },
  {
    id: 'syn-q06-romance',
    title: 'Waltz Across Yesterday',
    author: 'Camille Laurent',
    durationHours: 9.0,
    publishedYear: 2022,
    genres: ['Romance'],
    description: 'A sweeping time-travel romance and love-triangle across Parisian ballrooms.',
    tags: [
      makeTag('time-travel', 'trope', 0.92, 'vocab'),
      makeTag('romance', 'genre', 0.96),
      makeTag('love-triangle', 'trope', 0.9),
    ],
    hardcover: { rating: 4.8, ratingsCount: 2100 },
  },
  {
    id: 'syn-q06-decoy-untrusted',
    title: 'Speculative Clockwork Memo',
    author: 'Rory Quinn',
    durationHours: 11.0,
    publishedYear: 2021,
    genres: ['Science Fiction'],
    description:
      'Clever serious time-travel causality consequences nonlinear dense meditative story tagged only by llm-open.',
    tags: [
      makeTag('science-fiction', 'genre', 0.9),
      makeTag('time-travel', 'trope', 0.58, 'llm-open'),
      makeTag('nonlinear', 'structure', 0.9),
      makeTag('dense', 'pacing', 0.88),
      makeTag('meditative', 'mood', 0.88),
    ],
  },

  // ── Q7: Hopeful post-apocalyptic survival ────────────────────────────────
  {
    id: 'syn-q07-target',
    title: 'Greenhouse Seven',
    author: 'Miriam Osei',
    durationHours: 11.5,
    publishedYear: 2021,
    genres: ['Science Fiction'],
    description:
      'A hopeful human post-apocalyptic survival story about community gardeners rebuilding a coastal valley with found family.',
    tags: [
      makeTag('post-apocalyptic', 'theme', 0.96),
      makeTag('survival', 'theme', 0.94),
      makeTag('hopeful', 'mood', 0.95),
      makeTag('found-family', 'trope', 0.92),
    ],
    hardcover: { rating: 4.6, ratingsCount: 770 },
  },
  {
    id: 'syn-q07-alt',
    title: 'Seed Library at Mile Four',
    author: 'David Park',
    durationHours: 10.2,
    publishedYear: 2023,
    genres: ['Science Fiction'],
    description: 'Post-apocalyptic survival focused on bicycle couriers trading heirloom seeds and hopeful resilience.',
    tags: [
      makeTag('post-apocalyptic', 'theme', 0.9),
      makeTag('survival', 'theme', 0.86),
      makeTag('hopeful', 'mood', 0.84),
    ],
    hardcover: { rating: 4.4, ratingsCount: 380 },
  },
  {
    id: 'syn-q07-bleak',
    title: 'Cinder Highway',
    author: 'Gareth Boone',
    durationHours: 12.0,
    publishedYear: 2016,
    genres: ['Science Fiction'],
    description: 'A relentlessly dark tense post-apocalyptic survival trek through ruined ash plains.',
    tags: [
      makeTag('post-apocalyptic', 'theme', 0.94),
      makeTag('survival', 'theme', 0.92),
      makeTag('dark', 'mood', 0.96),
      makeTag('tense', 'mood', 0.94),
    ],
    hardcover: { rating: 4.7, ratingsCount: 1800 },
  },
  {
    id: 'syn-q07-decoy-not-postapoc',
    title: 'Island of Clear Skies',
    author: 'Nadia Brook',
    durationHours: 8.5,
    publishedYear: 2020,
    genres: ['Contemporary Fiction'],
    description: 'A hopeful survival story about community and found family after a summer storm.',
    tags: [
      makeTag('survival', 'theme', 0.9),
      makeTag('hopeful', 'mood', 0.92),
      makeTag('found-family', 'trope', 0.9),
    ],
  },

  // ── Q8: Thoughtful first-contact or AI ───────────────────────────────────
  {
    id: 'syn-q08-target-fc',
    title: 'Grammar of the Tide Signals',
    author: 'Leila Haddad',
    durationHours: 13.0,
    publishedYear: 2022,
    genres: ['Science Fiction'],
    description:
      'A thoughtful meditative first-contact story with big ideas, slow-burn translation work, and dense philosophical prose.',
    tags: [
      makeTag('first-contact', 'theme', 0.97),
      makeTag('meditative', 'mood', 0.95),
      makeTag('slow-burn', 'pacing', 0.9),
      makeTag('dense', 'pacing', 0.88),
      makeTag('science-fiction', 'genre', 0.92),
    ],
    hardcover: { rating: 4.8, ratingsCount: 940 },
  },
  {
    id: 'syn-q08-target-ai',
    title: 'The Quiet Archivist Machine',
    author: 'Tomasz Nowak',
    durationHours: 10.8,
    publishedYear: 2021,
    genres: ['Science Fiction'],
    description:
      'A meditative AI story about big ideas, memory ethics, and slow-burn dialogue with a library intelligence.',
    tags: [
      makeTag('ai', 'theme', 0.96),
      makeTag('meditative', 'mood', 0.94),
      makeTag('slow-burn', 'pacing', 0.89),
      makeTag('dense', 'pacing', 0.84),
    ],
    hardcover: { rating: 4.6, ratingsCount: 620 },
  },
  {
    id: 'syn-q08-action-fc',
    title: 'Drop Pod Contact',
    author: 'Brock Mercer',
    durationHours: 11.5,
    publishedYear: 2020,
    genres: ['Military SF'],
    description: 'An explosive action-driven first-contact invasion battle with orbital marines.',
    tags: [
      makeTag('first-contact', 'theme', 0.92),
      makeTag('action-driven', 'mood', 0.96),
      makeTag('fast-paced', 'pacing', 0.94),
      makeTag('military-sci-fi', 'genre', 0.92),
    ],
    hardcover: { rating: 2.8, ratingsCount: 510 },
  },
  {
    id: 'syn-q08-decoy-generic-scifi',
    title: 'Merchants of the Outer Rim',
    author: 'Felix Navarro',
    durationHours: 12.0,
    publishedYear: 2019,
    genres: ['Space Opera'],
    description: 'A meditative slow-burn space-opera trading drama lacking first-contact or AI themes.',
    tags: [
      makeTag('space-opera', 'genre', 0.93),
      makeTag('meditative', 'mood', 0.88),
      makeTag('slow-burn', 'pacing', 0.86),
    ],
  },

  // ── Q9: Funny found-family fantasy <= 15h, no chosen-one ─────────────────
  {
    id: 'syn-q09-target',
    title: 'Bickering Wizards of Moss Street',
    author: 'Mabel Finch',
    durationHours: 9.5,
    publishedYear: 2023,
    genres: ['Fantasy'],
    description:
      'A funny found-family fantasy about chaotic roommates running a failing potion shop without any destiny or chosen-one plot.',
    tags: [
      makeTag('fantasy', 'genre', 0.96),
      makeTag('humorous', 'mood', 0.95),
      makeTag('found-family', 'trope', 0.94),
      makeTag('cozy', 'mood', 0.82),
      makeTag('medium', 'length', 1, 'derived'),
    ],
    hardcover: { rating: 4.7, ratingsCount: 860 },
  },
  {
    id: 'syn-q09-alt',
    title: 'The Reluctant Tavern Auditors',
    author: 'Jasper Greene',
    durationHours: 11.2,
    publishedYear: 2022,
    genres: ['Fantasy'],
    description: 'A humorous fantasy crew of found-family misfits inspecting haunted inns under fifteen hours.',
    tags: [
      makeTag('fantasy', 'genre', 0.94),
      makeTag('humorous', 'mood', 0.88),
      makeTag('found-family', 'trope', 0.86),
      makeTag('medium', 'length', 1, 'derived'),
    ],
    hardcover: { rating: 4.3, ratingsCount: 440 },
  },
  {
    id: 'syn-q09-serious',
    title: 'Iron Gate Chronicle',
    author: 'Bram Holloway',
    durationHours: 13.0,
    publishedYear: 2018,
    genres: ['Fantasy'],
    description: 'A grim serious fantasy about fortress taxation and somber oaths.',
    tags: [
      makeTag('fantasy', 'genre', 0.93),
      makeTag('dark', 'mood', 0.88),
      makeTag('long', 'length', 1, 'derived'),
    ],
    hardcover: { rating: 4.1, ratingsCount: 310 },
  },
  {
    id: 'syn-q09-decoy-long',
    title: 'Very Long Comedy of Dragons',
    author: 'Mabel Finch',
    durationHours: 19.5,
    publishedYear: 2021,
    genres: ['Fantasy'],
    description: 'A funny found-family fantasy running nearly twenty hours.',
    tags: [
      makeTag('fantasy', 'genre', 0.95),
      makeTag('humorous', 'mood', 0.94),
      makeTag('found-family', 'trope', 0.92),
      makeTag('epic', 'length', 1, 'derived'),
    ],
  },
  {
    id: 'syn-q09-decoy-chosen-one',
    title: 'The Accidental Chosen Farmhand',
    author: 'Pip Sterling',
    durationHours: 10.0,
    publishedYear: 2020,
    genres: ['Fantasy'],
    description: 'A funny found-family fantasy where a prophesied chosen-one hero saves the kingdom.',
    tags: [
      makeTag('fantasy', 'genre', 0.95),
      makeTag('humorous', 'mood', 0.93),
      makeTag('found-family', 'trope', 0.91),
      makeTag('chosen-one', 'trope', 0.95, 'vocab'),
    ],
  },

  // ── Q10: Classic standalone sci-fi <= 1979 ───────────────────────────────
  {
    id: 'syn-q10-target',
    title: 'Glass Observatory',
    author: 'H. R. Lindemann',
    durationHours: 9.0,
    publishedYear: 1971,
    genres: ['Science Fiction'],
    description:
      'A standalone classic idea-driven hard-sci-fi novel from before 1980 with dense meditative prose about deep-space acoustics.',
    tags: [
      makeTag('hard-sci-fi', 'genre', 0.96),
      makeTag('classic', 'era', 0.96, 'derived'),
      makeTag('golden-age', 'era', 0.88),
      makeTag('dense', 'pacing', 0.92),
      makeTag('meditative', 'mood', 0.93),
      makeTag('ai', 'theme', 0.72),
    ],
    hardcover: { rating: 4.8, ratingsCount: 1100 },
  },
  {
    id: 'syn-q10-alt',
    title: 'Solar Meridian',
    author: 'E. M. Takahashi',
    durationHours: 8.2,
    publishedYear: 1964,
    genres: ['Science Fiction'],
    description:
      'A golden-age standalone science-fiction meditation on orbital timekeeping and linguistic drift.',
    tags: [
      makeTag('science-fiction', 'genre', 0.94),
      makeTag('classic', 'era', 0.92, 'derived'),
      makeTag('golden-age', 'era', 0.9),
      makeTag('meditative', 'mood', 0.88),
    ],
    hardcover: { rating: 4.5, ratingsCount: 490 },
  },
  {
    id: 'syn-q10-military',
    title: 'Ion Rifle Platoon',
    author: 'K. V. Maddox',
    durationHours: 7.5,
    publishedYear: 1974,
    genres: ['Military SF'],
    description: 'A standalone classic military-sci-fi novel about powered-armor skirmishes.',
    tags: [
      makeTag('science-fiction', 'genre', 0.85),
      makeTag('military-sci-fi', 'genre', 0.96),
      makeTag('classic', 'era', 0.9, 'derived'),
      makeTag('action-driven', 'mood', 0.9),
    ],
    hardcover: { rating: 3.3, ratingsCount: 280 },
  },
  {
    id: 'syn-q10-decoy-1980',
    title: 'Silicon Horizon',
    author: 'J. P. Moreau',
    durationHours: 9.5,
    publishedYear: 1980,
    genres: ['Science Fiction'],
    description: 'A standalone idea-driven hard-sci-fi novel published right in 1980.',
    tags: [
      makeTag('hard-sci-fi', 'genre', 0.95),
      makeTag('classic', 'era', 0.88, 'derived'),
      makeTag('dense', 'pacing', 0.9),
      makeTag('meditative', 'mood', 0.9),
    ],
  },
  {
    id: 'syn-q10-decoy-series',
    title: 'Chronicle of the First Gate',
    author: 'A. L. Mercer',
    series: 'Seven Gates',
    seriesSequence: 1,
    durationHours: 11.0,
    publishedYear: 1972,
    genres: ['Science Fiction'],
    description: 'The opening volume of a giant classic science-fiction series from 1972.',
    tags: [
      makeTag('hard-sci-fi', 'genre', 0.94),
      makeTag('classic', 'era', 0.94, 'derived'),
      makeTag('meditative', 'mood', 0.86),
    ],
  },
  {
    id: 'syn-q10-below-threshold-rating',
    title: 'Echoes of the Astrolabe',
    author: 'L. S. Patel',
    durationHours: 8.6,
    publishedYear: 1976,
    genres: ['Science Fiction'],
    description: 'A quiet standalone science-fiction essay-novel with too few ratings to trust.',
    tags: [
      makeTag('science-fiction', 'genre', 0.88),
      makeTag('classic', 'era', 0.86, 'derived'),
    ],
    // Fewer than MIN_RATINGS_FOR_PRIOR (5) -> must remain neutral 0.5.
    hardcover: { rating: 1.0, ratingsCount: 3 },
  },
];

/** Seven ranking configurations evaluated on identical hard-filtered candidate pools. */
export const SYNTHETIC_RANKING_CONFIGS: readonly RankingConfigSpec[] = [
  {
    id: 'default-balanced',
    label: 'Default balanced (55/35/10, taste off)',
    weights: { ...DEFAULT_WEIGHTS },
    useReceptionPrior: true,
    useTastePrior: false,
  },
  {
    id: 'semantic-heavy',
    label: 'Semantic-heavy (70/20/10, taste off)',
    weights: { semantic: 0.7, tag: 0.2, reception: 0.1, taste: 0 },
    useReceptionPrior: true,
    useTastePrior: false,
  },
  {
    id: 'tag-heavy',
    label: 'Tag-heavy (40/50/10, taste off)',
    weights: { semantic: 0.4, tag: 0.5, reception: 0.1, taste: 0 },
    useReceptionPrior: true,
    useTastePrior: false,
  },
  {
    id: 'semantic-only',
    label: 'Semantic-only (100/0/0)',
    weights: { semantic: 1, tag: 0, reception: 0, taste: 0 },
    useReceptionPrior: false,
    useTastePrior: false,
  },
  {
    id: 'tag-only',
    label: 'Tag-only (0/100/0)',
    weights: { semantic: 0, tag: 1, reception: 0, taste: 0 },
    useReceptionPrior: false,
    useTastePrior: false,
  },
  {
    id: 'reception-boosted',
    label: 'Reception-boosted (45/30/25, taste off)',
    weights: { semantic: 0.45, tag: 0.3, reception: 0.25, taste: 0 },
    useReceptionPrior: true,
    useTastePrior: false,
  },
  {
    id: 'default-with-taste',
    label: 'Default + taste (46.75/29.75/8.5/15)',
    weights: { semantic: 0.4675, tag: 0.2975, reception: 0.085, taste: 0.15 },
    useReceptionPrior: true,
    useTastePrior: true,
  },
];

/** Synthetic ground-truth grades (0–3), explicitly distinct from human reviews. */
export const SYNTHETIC_GRADES_BY_QUERY: Readonly<Record<string, Readonly<Record<string, RelevanceGrade>>>> = {
  'q01-key-west-beach-mystery': {
    'syn-q01-target': 3,
    'syn-q01-book-17': 1,
    'syn-q01-dup-a': 2,
    'syn-q01-dup-b': 2,
    'syn-q01-coastal-thriller': 0,
  },
  'q02-melancholic-coastal-autumn': {
    'syn-q02-target': 3,
    'syn-q02-alt': 2,
    'syn-q02-partial': 1,
    'syn-q02-thriller': 0,
  },
  'q03-expanse-as-low-stakes-fantasy': {
    'syn-q03-target': 3,
    'syn-q03-alt-ensemble': 2,
    'syn-q03-generic-cozy': 1,
  },
  'q04-commute-safe-easy-resume': {
    'syn-q04-target': 3,
    'syn-q04-alt': 2,
    'syn-q04-slow-short': 0,
  },
  'q05-guardrailed-space-opera': {
    'syn-q05-target': 3,
    'syn-q05-alt': 2,
  },
  'q06-trusted-time-travel': {
    'syn-q06-target': 3,
    'syn-q06-alt-trope': 2,
    'syn-q06-romance': 0,
  },
  'q07-hopeful-post-apocalyptic-survival': {
    'syn-q07-target': 3,
    'syn-q07-alt': 2,
    'syn-q07-bleak': 0,
  },
  'q08-thoughtful-first-contact-or-ai': {
    'syn-q08-target-fc': 3,
    'syn-q08-target-ai': 3,
    'syn-q08-action-fc': 0,
  },
  'q09-funny-found-family-fantasy': {
    'syn-q09-target': 3,
    'syn-q09-alt': 2,
    'syn-q09-serious': 0,
  },
  'q10-classic-standalone-scifi': {
    'syn-q10-target': 3,
    'syn-q10-alt': 2,
    'syn-q10-below-threshold-rating': 1,
    'syn-q10-military': 0,
  },
};

/** Synthetic explicit feedback creating two distinct taste modes + two negatives. */
export const SYNTHETIC_LISTENER_FEEDBACK: readonly RecFeedback[] = [
  // Mode 1: Cozy / humorous / found-family fantasy
  { id: 1, bookId: 'syn-q03-target', externalKey: null, queryText: 'synthetic taste seed', verdict: 'accepted', source: 'explicit', weight: 1, createdAt: SYNTHETIC_EVAL_NOW - 7 * 86_400_000 },
  { id: 2, bookId: 'syn-q03-generic-cozy', externalKey: null, queryText: 'synthetic taste seed', verdict: 'accepted', source: 'explicit', weight: 1, createdAt: SYNTHETIC_EVAL_NOW - 10 * 86_400_000 },
  { id: 3, bookId: 'syn-q09-target', externalKey: null, queryText: 'synthetic taste seed', verdict: 'accepted', source: 'explicit', weight: 1, createdAt: SYNTHETIC_EVAL_NOW - 12 * 86_400_000 },
  // Mode 2: Meditative / classic / AI & first-contact sci-fi
  { id: 4, bookId: 'syn-q08-target-ai', externalKey: null, queryText: 'synthetic taste seed', verdict: 'accepted', source: 'explicit', weight: 1, createdAt: SYNTHETIC_EVAL_NOW - 14 * 86_400_000 },
  { id: 5, bookId: 'syn-q08-target-fc', externalKey: null, queryText: 'synthetic taste seed', verdict: 'accepted', source: 'explicit', weight: 1, createdAt: SYNTHETIC_EVAL_NOW - 16 * 86_400_000 },
  { id: 6, bookId: 'syn-q10-target', externalKey: null, queryText: 'synthetic taste seed', verdict: 'accepted', source: 'explicit', weight: 1, createdAt: SYNTHETIC_EVAL_NOW - 20 * 86_400_000 },
  // Negatives: dark / action-driven thrillers & military sci-fi
  { id: 7, bookId: 'syn-q01-coastal-thriller', externalKey: null, queryText: 'synthetic taste seed', verdict: 'rejected', source: 'explicit', weight: 1, createdAt: SYNTHETIC_EVAL_NOW - 5 * 86_400_000 },
  { id: 8, bookId: 'syn-q02-thriller', externalKey: null, queryText: 'synthetic taste seed', verdict: 'rejected', source: 'explicit', weight: 1, createdAt: SYNTHETIC_EVAL_NOW - 8 * 86_400_000 },
  { id: 9, bookId: 'syn-q08-action-fc', externalKey: null, queryText: 'synthetic taste seed', verdict: 'rejected', source: 'explicit', weight: 1, createdAt: SYNTHETIC_EVAL_NOW - 9 * 86_400_000 },
];

export const SYNTHETIC_LISTENER_PROGRESS: readonly ListeningProgress[] = [
  {
    bookId: 'syn-q07-target',
    progress: 1,
    isFinished: true,
    startedAt: SYNTHETIC_EVAL_NOW - 35 * 86_400_000,
    finishedAt: SYNTHETIC_EVAL_NOW - 30 * 86_400_000,
    timeListening: 41_400,
    lastPlayedAt: SYNTHETIC_EVAL_NOW - 30 * 86_400_000,
    updatedAt: SYNTHETIC_EVAL_NOW - 30 * 86_400_000,
  },
  {
    bookId: 'syn-q04-target',
    progress: 1,
    isFinished: true,
    startedAt: SYNTHETIC_EVAL_NOW - 25 * 86_400_000,
    finishedAt: SYNTHETIC_EVAL_NOW - 22 * 86_400_000,
    timeListening: 23_400,
    lastPlayedAt: SYNTHETIC_EVAL_NOW - 22 * 86_400_000,
    updatedAt: SYNTHETIC_EVAL_NOW - 22 * 86_400_000,
  },
];

export interface SyntheticDataset {
  snapshot: AcceptanceSnapshot;
  queryFile: AcceptanceQueryFile;
  hardcoverPayloads: Map<string, unknown>;
  feedback: readonly RecFeedback[];
  progress: readonly ListeningProgress[];
  gradesByQuery: Readonly<Record<string, Readonly<Record<string, RelevanceGrade>>>>;
}

const SYNTHETIC_EXPECTATIONS_BY_QUERY: Readonly<Record<string, AcceptanceQueryFile['queries'][number]['expectations']>> = {
  'q01-key-west-beach-mystery': {
    topBookIds: ['syn-q01-target'],
    excludesFromTopK: ['syn-q03-decoy-expanse', 'syn-q05-target'],
  },
  'q02-melancholic-coastal-autumn': {
    topBookIds: ['syn-q02-target'],
    includesInTopK: ['syn-q02-alt'],
  },
  'q03-expanse-as-low-stakes-fantasy': {
    topBookIds: ['syn-q03-target'],
    excludesFromTopK: ['syn-q03-decoy-expanse', 'syn-q03-decoy-fantasy-scifi'],
  },
  'q04-commute-safe-easy-resume': {
    topBookIds: ['syn-q04-target'],
    excludesFromTopK: ['syn-q04-decoy-long', 'syn-q04-decoy-null-dur'],
  },
  'q05-guardrailed-space-opera': {
    topBookIds: ['syn-q05-target'],
    excludesFromTopK: [
      'syn-q05-decoy-timetravel-theme',
      'syn-q05-decoy-timetravel-llm',
      'syn-q05-decoy-chosen-one',
    ],
  },
  'q06-trusted-time-travel': {
    topBookIds: ['syn-q06-target'],
    includesInTopK: ['syn-q06-alt-trope'],
    excludesFromTopK: ['syn-q06-decoy-untrusted'],
  },
  'q07-hopeful-post-apocalyptic-survival': {
    topBookIds: ['syn-q07-target'],
    excludesFromTopK: ['syn-q07-decoy-not-postapoc'],
  },
  'q08-thoughtful-first-contact-or-ai': {
    includesInTopK: ['syn-q08-target-fc', 'syn-q08-target-ai'],
    excludesFromTopK: ['syn-q08-decoy-generic-scifi'],
  },
  'q09-funny-found-family-fantasy': {
    topBookIds: ['syn-q09-target'],
    excludesFromTopK: ['syn-q09-decoy-long', 'syn-q09-decoy-chosen-one'],
  },
  'q10-classic-standalone-scifi': {
    topBookIds: ['syn-q10-target'],
    includesInTopK: ['syn-q10-alt'],
    excludesFromTopK: ['syn-q10-decoy-1980', 'syn-q10-decoy-series'],
  },
};

function defaultTemplatePath(): string {
  return path.resolve(process.cwd(), 'scripts/fixtures/retrieval-acceptance-queries.v1.json');
}

/** Build the in-memory deterministic synthetic dataset from the canonical 10-query template. */
export function buildSyntheticDataset(templatePath: string = defaultTemplatePath()): SyntheticDataset {
  const rawTemplate = JSON.parse(fs.readFileSync(templatePath, 'utf8')) as {
    version: 1;
    embeddingModel: string;
    topK: number;
    weightGrid: AcceptanceQueryFile['weightGrid'];
    queries: Array<Omit<AcceptanceQueryFile['queries'][number], 'queryVector'> & { queryVector: number[] }>;
  };

  const books: Book[] = [];
  const tags: BookTag[] = [];
  const embeddings: BookEmbedding[] = [];
  const hardcoverPayloads = new Map<string, unknown>();
  let nextTagId = 1;

  for (const spec of SYNTHETIC_BOOK_SPECS) {
    const book: Book = {
      id: spec.id,
      title: spec.title,
      author: spec.author,
      series: spec.series ?? null,
      seriesSequence: spec.seriesSequence ?? null,
      durationSeconds: spec.durationHours === null ? null : Math.round(spec.durationHours * 3600),
      publishedYear: spec.publishedYear,
      genres: spec.genres,
      description: spec.description,
      coverPath: null,
      absAddedAt: SYNTHETIC_EVAL_NOW,
      lastSyncedAt: SYNTHETIC_EVAL_NOW,
      asin: spec.asin ?? null,
      isbn: spec.isbn ?? null,
      syncStatus: 'active',
    };
    const bookTags: BookTag[] = spec.tags.map((tagSpec) => ({
      id: nextTagId++,
      bookId: spec.id,
      tag: tagSpec.tag,
      category: tagSpec.category,
      confidence: tagSpec.confidence,
      taggedAt: SYNTHETIC_EVAL_NOW,
      source: tagSpec.source,
    }));
    const card = composeBookCard(book, bookTags, []);
    const vector = stubEmbed(card.text);

    books.push(book);
    tags.push(...bookTags);
    embeddings.push({
      bookId: spec.id,
      model: SYNTHETIC_EMBEDDING_MODEL,
      cardHash: card.hash,
      vector,
    });

    if (spec.hardcover) {
      hardcoverPayloads.set(
        spec.id,
        makeHardcoverPayload(spec, spec.hardcover.rating, spec.hardcover.ratingsCount)
      );
    }
  }

  const queryFile = parseAcceptanceQueryFile({
    version: rawTemplate.version,
    embeddingModel: SYNTHETIC_EMBEDDING_MODEL,
    topK: rawTemplate.topK,
    weightGrid: rawTemplate.weightGrid,
    queries: rawTemplate.queries.map((query) => ({
      ...query,
      queryVector: Array.from(stubEmbed(query.query)),
      ...(SYNTHETIC_EXPECTATIONS_BY_QUERY[query.id]
        ? { expectations: SYNTHETIC_EXPECTATIONS_BY_QUERY[query.id] }
        : {}),
    })),
  });

  return {
    snapshot: { books, tags, embeddings },
    queryFile,
    hardcoverPayloads,
    feedback: SYNTHETIC_LISTENER_FEEDBACK,
    progress: SYNTHETIC_LISTENER_PROGRESS,
    gradesByQuery: SYNTHETIC_GRADES_BY_QUERY,
  };
}

/**
 * Materialize the synthetic snapshot SQLite DB and completed query JSON into
 * `outputDir` so users can invoke `npm run acceptance:retrieval` directly.
 * Refuses targets inside `/app/data` or `DATA_DIR` via `assertSnapshotPath`.
 */
export function materializeSyntheticEvaluation(
  outputDir: string,
  templatePath?: string
): { snapshotPath: string; queriesPath: string; dataset: SyntheticDataset } {
  const requested = path.resolve(outputDir);
  assertSnapshotPath(path.join(requested, SYNTHETIC_SNAPSHOT_FILENAME));
  let ancestor = requested;
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error('Output directory is unavailable');
    ancestor = parent;
  }
  const destination = path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, requested));
  assertSnapshotPath(path.join(destination, SYNTHETIC_SNAPSHOT_FILENAME));
  fs.mkdirSync(destination, { recursive: true });
  const resolvedDir = fs.realpathSync(destination);
  const snapshotPath = assertSnapshotPath(path.join(resolvedDir, SYNTHETIC_SNAPSHOT_FILENAME));
  const queriesPath = path.join(resolvedDir, SYNTHETIC_QUERIES_FILENAME);
  if (fs.readdirSync(resolvedDir).length) throw new Error('Use an empty output directory');

  const dataset = buildSyntheticDataset(templatePath);
  // Build in memory so SQLite never opens an existing output or sidecar for writing.
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE books (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        author TEXT,
        series TEXT,
        series_sequence REAL,
        duration_seconds INTEGER,
        published_year INTEGER,
        genres TEXT,
        description TEXT,
        cover_path TEXT,
        abs_added_at INTEGER,
        last_synced_at INTEGER NOT NULL,
        asin TEXT,
        isbn TEXT,
        sync_status TEXT NOT NULL DEFAULT 'active'
      );
      CREATE TABLE book_tags (
        id INTEGER PRIMARY KEY,
        book_id TEXT NOT NULL,
        tag TEXT NOT NULL,
        category TEXT NOT NULL,
        confidence REAL NOT NULL,
        tagged_at INTEGER NOT NULL,
        source TEXT NOT NULL,
        UNIQUE(book_id, tag)
      );
      CREATE TABLE book_embeddings (
        book_id TEXT PRIMARY KEY,
        model TEXT NOT NULL,
        card_hash TEXT NOT NULL,
        vector BLOB NOT NULL
      );
      CREATE TABLE external_metadata (
        book_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        payload TEXT,
        fetched_at INTEGER NOT NULL,
        status TEXT NOT NULL,
        PRIMARY KEY (book_id, provider)
      );
      CREATE TABLE rec_feedback (
        id INTEGER PRIMARY KEY,
        book_id TEXT,
        external_key TEXT,
        query_text TEXT NOT NULL,
        verdict TEXT NOT NULL,
        source TEXT NOT NULL,
        weight REAL NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE listening_progress (
        book_id TEXT PRIMARY KEY,
        progress REAL NOT NULL,
        is_finished INTEGER NOT NULL,
        started_at INTEGER,
        finished_at INTEGER,
        time_listening INTEGER NOT NULL,
        last_played_at INTEGER,
        updated_at INTEGER NOT NULL
      );
    `);

    const insertBook = db.prepare(`
      INSERT INTO books (
        id, title, author, series, series_sequence, duration_seconds, published_year,
        genres, description, cover_path, abs_added_at, last_synced_at, asin, isbn, sync_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertTag = db.prepare(`
      INSERT INTO book_tags (id, book_id, tag, category, confidence, tagged_at, source)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertEmbedding = db.prepare(`
      INSERT INTO book_embeddings (book_id, model, card_hash, vector)
      VALUES (?, ?, ?, ?)
    `);
    const insertMetadata = db.prepare(`
      INSERT INTO external_metadata (book_id, provider, payload, fetched_at, status)
      VALUES (?, ?, ?, ?, ?)
    `);
    const insertFeedback = db.prepare(`
      INSERT INTO rec_feedback (id, book_id, external_key, query_text, verdict, source, weight, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertProgress = db.prepare(`
      INSERT INTO listening_progress (book_id, progress, is_finished, started_at, finished_at, time_listening, last_played_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const writeAll = db.transaction(() => {
      for (const book of dataset.snapshot.books) {
        insertBook.run(
          book.id,
          book.title,
          book.author,
          book.series,
          book.seriesSequence,
          book.durationSeconds,
          book.publishedYear,
          JSON.stringify(book.genres),
          book.description,
          book.coverPath,
          book.absAddedAt,
          book.lastSyncedAt,
          book.asin ?? null,
          book.isbn ?? null,
          book.syncStatus ?? 'active'
        );
      }
      for (const tag of dataset.snapshot.tags) {
        insertTag.run(tag.id, tag.bookId, tag.tag, tag.category, tag.confidence, tag.taggedAt, tag.source);
      }
      for (const embedding of dataset.snapshot.embeddings) {
        const buffer = Buffer.alloc(embedding.vector.length * Float32Array.BYTES_PER_ELEMENT);
        for (let index = 0; index < embedding.vector.length; index += 1) {
          buffer.writeFloatLE(embedding.vector[index]!, index * Float32Array.BYTES_PER_ELEMENT);
        }
        insertEmbedding.run(embedding.bookId, embedding.model, embedding.cardHash, buffer);
      }
      for (const [bookId, payload] of dataset.hardcoverPayloads.entries()) {
        insertMetadata.run(bookId, 'hardcover', JSON.stringify(payload), SYNTHETIC_EVAL_NOW, 'ok');
      }
      for (const row of dataset.feedback) {
        insertFeedback.run(
          row.id,
          row.bookId,
          row.externalKey,
          row.queryText,
          row.verdict,
          row.source,
          row.weight,
          row.createdAt
        );
      }
      for (const row of dataset.progress) {
        insertProgress.run(
          row.bookId,
          row.progress,
          row.isFinished ? 1 : 0,
          row.startedAt,
          row.finishedAt,
          row.timeListening,
          row.lastPlayedAt,
          row.updatedAt
        );
      }
    });
    writeAll();
    fs.writeFileSync(snapshotPath, db.serialize(), { flag: 'wx' });
  } finally {
    db.close();
  }

  fs.writeFileSync(queriesPath, `${JSON.stringify(dataset.queryFile, null, 2)}\n`, { flag: 'wx' });
  return { snapshotPath, queriesPath, dataset };
}

/** Run the full 7-config synthetic ranking evaluation in memory (or over a materialized dataset). */
export function evaluateSyntheticRanking(dataset: SyntheticDataset = buildSyntheticDataset()): OfflineEvaluationReport {
  return evaluateRankingConfigurations({
    snapshot: dataset.snapshot,
    queryFile: dataset.queryFile,
    configs: SYNTHETIC_RANKING_CONFIGS,
    topN: 5,
    hardcoverPayloads: dataset.hardcoverPayloads,
    feedback: dataset.feedback,
    progress: dataset.progress,
    now: SYNTHETIC_EVAL_NOW,
    gradesByQuery: dataset.gradesByQuery,
    judgmentSource: 'synthetic-fixture',
    personalizationPair: {
      baselineConfigId: 'default-balanced',
      personalizedConfigId: 'default-with-taste',
    },
  });
}

/** Format an OfflineEvaluationReport as concise GitHub-flavored Markdown. */
export function formatEvaluationReportMarkdown(report: OfflineEvaluationReport): string {
  const fmt = (value: number | null): string => (value === null ? '_Pending_' : String(value));
  const lines: string[] = [
    '# Offline Ranking Evaluation Report',
    '',
    `- Model: \`${report.model}\` (dim ${report.dimension})`,
    `- Books: ${report.bookCount} (${report.embeddedCount} embedded)`,
    `- Judgment source: \`${report.judgmentSource}\``,
    `- Taste profile: ${report.tasteProfileSummary.active ? `active (${report.tasteProfileSummary.modeCount} modes, ${report.tasteProfileSummary.positiveCount} positives, ${report.tasteProfileSummary.negativeCount} negatives)` : 'inactive'}`,
    '',
    '## Ranking Configuration Comparison',
    '',
    '| Config | Hard Violations | Dup (Maybe) | Series Mistakes | Author Div | Rel@5 | NDCG@5 | Prec@5 | First Appealing | MRR | Unjudged/Top-5 | Expectations |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
  ];

  for (const summary of report.configs) {
    const expectations =
      summary.totals.expectationsConfigured === 0
        ? '—'
        : `${summary.totals.expectationsPassed}/${summary.totals.expectationsConfigured}`;
    lines.push(
      `| \`${summary.config.id}\` | ${summary.totals.hardFilterViolations} | ${summary.totals.duplicateEditions} (${summary.totals.maybeDuplicateEditions}) | ${summary.totals.seriesOrderMistakes} | ${summary.averages.authorDiversityRatio} | ${fmt(summary.averages.relevanceAt5)} | ${fmt(summary.averages.ndcgAt5)} | ${fmt(summary.averages.precisionAt5)} | ${fmt(summary.averages.firstAppealingRank)} | ${fmt(summary.averages.mrr)} | ${summary.totals.unjudgedInTop5} | ${expectations} |`
    );
  }

  if (report.personalizationImpact) {
    const pi = report.personalizationImpact;
    lines.push(
      '',
      '## Personalization Impact (Identical Candidate Pools)',
      '',
      `- Baseline: \`${pi.baselineConfigId}\` vs Personalized: \`${pi.personalizedConfigId}\``,
      `- All candidate pools identical: \`${pi.allSameCandidatePool}\``,
      `- Queries with rank changes: ${pi.queriesWithRankChanges}/${pi.perQuery.length}`,
      `- Queries with top-1 change: ${pi.queriesWithTop1Change}/${pi.perQuery.length}`,
      `- Mean top-${report.topN} overlap: ${pi.meanTopNOverlap} (Jaccard ${pi.meanTopNJaccard})`,
      `- Mean |rank shift|: ${pi.meanAbsRankShift}`,
      `- Hard-filter violations (personalized): ${pi.totalHardFilterViolationsPersonalized}`,
      '',
      '| Query | Overlap | Jaccard | Top-1 Changed | Pos Changed | Rel@5 Δ | Prec@5 Δ | NDCG@5 Δ |',
      '| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: |'
    );
    for (const row of pi.perQuery) {
      lines.push(
        `| \`${row.queryId}\` | ${row.topNOverlapCount} | ${row.topNJaccard} | ${row.top1Changed ? 'yes' : 'no'} | ${row.changedPositionsCount} | ${fmt(row.relevanceAt5Delta)} | ${fmt(row.precisionAt5Delta)} | ${fmt(row.ndcgAt5Delta)} |`
      );
    }
  }

  return `${lines.join('\n')}\n`;
}
