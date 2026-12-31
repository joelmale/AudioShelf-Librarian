# Offline Recommendation Ranking Evaluation

This document describes the reproducible, fully offline evaluation framework for
measuring AudioShelf Librarian recommendation ranking quality before making
further production ranking changes.

## Status

- **Offline framework & synthetic evaluation:** Complete and reproducible with
  zero network access, zero credentials, and zero live library data.
- **Real-library evaluation:** Pending user approval of the read-only snapshot
  procedure below and human review in
  [ranking-human-evaluation-worksheet.md](ranking-human-evaluation-worksheet.md).
- **Production ranking weights:** Unchanged (`55%` semantic, `35%` tag, `10%`
  reception, `0%` default taste; `15%` taste when personalization is enabled
  and a profile exists).

## Ten-Query Mapping (Phase 4 → Stable Case IDs)

All ten prompts from [phase-4-retrieval-query-proposal.md](phase-4-retrieval-query-proposal.md)
are mapped to stable case IDs in
[scripts/fixtures/retrieval-acceptance-queries.v1.json](../scripts/fixtures/retrieval-acceptance-queries.v1.json).
The shared template keeps `embeddingModel: ""`, empty `queryVector` arrays, and
omits `expectations` so real-library judgments are never fabricated.

| # | Case ID | User Intent | Hard Constraints | Soft Preferences / Demotions | Good Recommendation Characteristics |
| --- | --- | --- | --- | --- | --- |
| Q1 | `q01-key-west-beach-mystery` | Sunny coastal beach murder mystery, more mystery than thriller | None in template | Prefer `genre:mystery`, `setting:coastal-town`, `setting:beach`; soft-exclude `genre:thriller` | Owned beach-mystery series (ideally Book 1 unless prior volumes are finished); no hard-SF/space-opera above it |
| Q2 | `q02-melancholic-coastal-autumn` | Atmospheric autumn in an old coastal town: melancholic, cozy, light mystery | None in template | Prefer `mood:melancholic`, `mood:cozy`, `setting:coastal-town`, `setting:small-town`, `setting:autumn`, `theme:mystery`; soft-exclude `genre:thriller` | Full 3-facet match (coastal + autumn + melancholic/cozy) outranks 1-facet books; no action thriller in top 3 |
| Q3 | `q03-expanse-as-low-stakes-fantasy` | World-building & political intrigue like *The Expanse*, moved into low-stakes fantasy | `allTags: [genre:fantasy]`; `excludeTags: [genre:hard-sci-fi, genre:space-opera]` | Prefer `theme:political`, `structure:multi-pov`, `trope:found-family`, `mood:humorous`, `mood:cozy` | Fantasy with political/ensemble structure and lighter stakes; *The Expanse* and sci-fi decoys completely excluded |
| Q4 | `q04-commute-safe-easy-resume` | Fast, punchy commute listen under 12 hours, easy to resume | `maxDurationHours: 12` | Prefer `pacing:fast-paced` (weight 2), `structure:linear`, `structure:single-pov`, `length:short`, `length:medium` | Every top-10 result is ≤ 12h (unknown durations excluded); rank 1 is fast-paced and easy to follow |
| Q5 | `q05-guardrailed-space-opera` | Sprawling political space opera, no time travel, no chosen-one | `allTags: [genre:space-opera]`; `excludeTags: [time-travel (any category), trope:chosen-one]` (all provenances) | Prefer `theme:political`, `structure:multi-pov`, `trope:hard-magic`, `length:long`, `length:epic` | Long/epic political space opera; time-travel and chosen-one books excluded regardless of tag provenance |
| Q6 | `q06-trusted-time-travel` | Serious, clever time-travel story about causality, not romance | `allTags: [time-travel (any category)]`; `trustedOnly: true` | Prefer `structure:nonlinear`, `pacing:dense`, `mood:meditative`; soft-exclude `genre:romance`, `trope:love-triangle` | Trusted positive `time-travel` evidence only (`llm-open`-only excluded); causality-focused over incidental scenery |
| Q7 | `q07-hopeful-post-apocalyptic-survival` | Hopeful, human post-apocalyptic survival, not relentlessly bleak | `allTags: [theme:post-apocalyptic]` | Prefer `theme:survival`, `mood:hopeful`, `trope:found-family`; soft-exclude `mood:dark`, `mood:tense` | Hopeful/community survival ranks above relentlessly bleak survival; non-post-apocalyptic titles excluded |
| Q8 | `q08-thoughtful-first-contact-or-ai` | Thoughtful, meditative first-contact or AI story with big ideas | `anyTags: [theme:first-contact, theme:ai]` | Prefer `mood:meditative`, `pacing:slow-burn`, `pacing:dense`; soft-exclude `mood:action-driven` | Every result grounded in first-contact or AI; philosophical titles outrank military/action titles |
| Q9 | `q09-funny-found-family-fantasy` | Funny found-family fantasy under 15h, no chosen-one destiny | `allTags: [genre:fantasy]`; `maxDurationHours: 15`; `excludeTags: [trope:chosen-one]` | Prefer `mood:humorous`, `trope:found-family` | Humorous + found-family fantasy ≤ 15h; >15h and chosen-one books excluded |
| Q10 | `q10-classic-standalone-scifi` | Standalone classic idea-driven sci-fi novel published before 1980 | `anyTags: [genre:hard-sci-fi, genre:science-fiction]`; `series: "standalone"`; `publishedTo: 1979` | Prefer `era:classic`, `era:golden-age`, `pacing:dense`, `mood:meditative`; soft-exclude `genre:military-sci-fi` | Pre-1980 standalone idea-driven sci-fi; post-1979 and in-series titles excluded |

## Test-Layer Coverage Matrix

The retrieval acceptance harness tests **structured hard filters + vector/tag/reception/taste ranking**
over pre-parsed queries and precomputed embeddings. Requirements outside that boundary need separate tests:

| Requirement | Retrieval Harness | Separate NL Planner Tests | UI / Listener Workflow Tests |
| --- | :---: | :---: | :---: |
| Hard tag, provenance (`trustedOnly`), duration, series, year, and author filters | Yes | Yes (verifies NL parses into hard filters) | No (spot-check in UI) |
| All-provenance exclusions (incl. `llm-open`) | Yes | Yes (verifies "no X" maps to `excludeTags`) | No |
| Semantic similarity + tag overlap + soft demotion + reception prior | Yes | No | No |
| Multi-query natural-language phrasing & synonym canonicalization | Partial (fixed query strings) | **Required** | No |
| Reference-work transfer ("like *The Expanse*, not sci-fi") | Partial (encoded manually) | **Required** | No |
| Multi-turn follow-ups ("Make it lighter, still no horror") | No | **Required** | **Required** (Desk thread state) |
| "Easy to resume after a 30-second zone-out" (chapter/prose ease) | Proxy tags only | No | **Human judgment required** |
| "Smart dialogue" / "big ideas" / "not incidental scenery" | Proxy tags + embeddings | No | **Human judgment required** |
| "Not the start of a giant series" (vs ABS series metadata gaps) | Only if `series` populated | No | Spot-check metadata hygiene |
| Narrator, abridgement, language, and edition collapsing in display | Duplicate detector only | Partial | **Required** |
| Listener account isolation, permission filtering, Scout hide/restore | No | No | **Required** (see two-account checks) |
| Displayed "Why this?" reasons, rank-linked voting, bookmark independence | No | No | **Required** |

## Quality Metrics

Automated metrics are computed deterministically without human review.
Judgment-based metrics remain `null` (`pending-human-judgment`) until relevance
grades (`0`–`3`) are supplied.

| Metric | Type | Source | Purpose |
| --- | --- | --- | --- |
| **Hard-filter violations** | Automated | `detectHardFilterViolations` | Independently re-verifies every ranked item against all hard constraints; **must be 0** |
| **Duplicate editions** | Automated | `detectDuplicateEditions` | Distinguishes `confirmed` duplicates (normalized `(title, author)` match, even without IDs) from `maybe` matches (ISBN/ASIN-only collisions across distinct titles) in top 5 |
| **Series-order mistakes** | Automated | `detectSeriesOrderMistakes` | Flags non-entry starting points (e.g., Book 17 with no history), skipped volumes after completed books, and later volumes outranking earlier ones in top 5 (supports optional `episodicSeries` exemption) |
| **Author diversity** | Automated | `measureAuthorDiversity` | Computes `uniqueAuthors / knownAuthorCount`, max books by one author, and repeated-author lists in top 5 |
| **Personalization impact** | Automated (+ optional Δ) | `comparePersonalizationImpact` | Verifies identical candidate pools with taste off vs on; measures top-5 overlap, Jaccard, top-1 change, rank shifts, hard-filter preservation, and optional relevance deltas |
| **Relevance@5** | Judgment-based | `measureRelevanceMetrics` | Mean relevance grade (`0`–`3` in `0.5` steps) across the first five recommendations |
| **NDCG@5** | Judgment-based | `measureRelevanceMetrics` | Discounted cumulative gain at rank 5 normalized by the ideal graded ordering (`null` if ideal DCG is 0) |
| **Precision@5** | Judgment-based | `measureRelevanceMetrics` | Proportion of top-5 recommendations graded appealing (`≥ 2`) |
| **First appealing result** | Judgment-based | `measureRelevanceMetrics` | 1-based rank of the first result graded appealing (`≥ 2`), plus MRR (`1 / rank`) |

## Synthetic Baseline Evaluation (Deterministic)

The offline synthetic suite ([syntheticEvaluation.ts](../apps/backend/src/modules/curator/core/retrieval/syntheticEvaluation.ts))
builds a 47-book fictional catalog with `composeBookCard` + `stubEmbed`
(`synthetic-stub-v1`, dim 1024), synthetic Hardcover GraphQL payloads (including
a below-threshold rating with 3 reviews), and a synthetic 2-mode taste profile
(8 positives, 3 negatives) relative to fixed timestamp `2026-01-15T00:00:00.000Z`.

Actual output from `npm run eval:ranking:synthetic -- --format markdown`
(synthetic fixture grades — **not** human real-library judgments):

| Config | Weights (sem/tag/rec/taste) | Hard Violations | Dup Editions | Series Mistakes | Author Div | Rel@5 | NDCG@5 | Prec@5 | First Appealing | MRR | Unjudged/Top-5 | Expectations |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `default-balanced` | 55 / 35 / 10 / 0 | 0 | 1 | 2 | 0.92 | 1.2917 | 0.9956 | 0.4767 | 1 | 1 | 15 | 10/10 |
| `semantic-heavy` | 70 / 20 / 10 / 0 | 0 | 1 | 2 | 0.92 | 1.2917 | 0.9956 | 0.4767 | 1 | 1 | 15 | 10/10 |
| `tag-heavy` | 40 / 50 / 10 / 0 | 0 | 1 | 3 | 0.92 | 1.2917 | 0.9956 | 0.4767 | 1 | 1 | 16 | 10/10 |
| `semantic-only` | 100 / 0 / 0 / 0 | 0 | 2 | 2 | 0.92 | 1.2917 | 0.9936 | 0.4767 | 1 | 1 | 15 | 10/10 |
| `tag-only` | 0 / 100 / 0 / 0 | 0 | 1 | 2 | 0.92 | 1.2717 | 0.9824 | 0.4767 | 1 | 1 | 17 | 10/10 |
| `reception-boosted` | 45 / 30 / 25 / 0 | 0 | 1 | 4 | 0.9 | 1.2717 | 0.9895 | 0.4767 | 1 | 1 | 16 | 10/10 |
| `default-with-taste` | 46.75 / 29.75 / 8.5 / 15 | 0 | 1 | 1 | 0.94 | 1.2917 | 0.9944 | 0.4767 | 1 | 1 | 16 | 10/10 |

### Personalization Impact (Taste Off vs Taste On)

- Baseline: `default-balanced` vs Personalized: `default-with-taste`
- All candidate pools identical: `true`
- Queries with rank changes: `3/10` (`q01`, `q02`, `q04`)
- Queries with top-1 change: `0/10`
- Mean top-5 overlap: `4.1` (Jaccard `0.8762`)
- Mean |rank shift|: `0.91`
- Hard-filter violations (personalized): `0`

### Notable Synthetic Observations

- Every configuration achieved **0 hard-filter violations** and **10/10**
  synthetic expectations.
- `reception-boosted` (25% reception) increased series-order mistakes from `2` to
  `4` because high-rated later-series book `syn-q01-book-17` (4.8★, 1,400
  ratings) climbed above earlier/standalone options — demonstrating why reception
  is kept small (10%) and why series-order awareness matters.
- `semantic-only` surfaced `2` duplicate editions in top 5 (both editions of
  *Salt & Alibi* had identical descriptions and near-identical embedded cards),
  showing that pure cosine similarity cannot collapse duplicate editions without
  deduplication.
- Enabling taste (`default-with-taste`) shifted rankings on 3 of 10 queries
  without violating any hard filter, and reduced synthetic series-order mistakes
  from `2` to `1` while raising author diversity from `0.92` to `0.94`.

## Limitations of the Current Evaluation Harness

1. **Stub embedder is lexical, not semantic:** Synthetic runs use `stubEmbed`
   (binary bag-of-words FNV-1a hashing at dim 1024). It tracks exact token
   overlap and cannot evaluate true semantic paraphrase transfer (e.g., *The
   Expanse* → political fantasy) the way `nomic-embed-text` does on a real
   library.
2. **Precomputed vectors bypass query planning:** `acceptance:retrieval` and
   `eval:ranking:synthetic` accept pre-parsed filters and vectors, so they do
   not measure LLM intent interpretation or follow-up rewriting.
3. **Reception prior is unverified against live Hardcover (and wrapper mismatch):**
   Synthetic payloads use the unwrapped `{ data: { search: ... } }` shape that
   `hardcoverReceptionPrior` (`hardcover.ts`) and production `tools.ts:533`
   currently expect. In production, `enricher.ts` persists the
   `EnrichmentPayload` wrapper `{ raw, entities: [], subjects }`, so real
   snapshots currently score `null` (neutral `0.5`) for reception until the
   recommendation-engine owner reconciles that unwrap. That mismatch was
   intentionally left untouched in this evaluation-only branch.
4. **Unjudged top-5 items count as `0` in `Rel@5` and `Prec@5`:** When a query
   has partial judgments (or a sparse synthetic fixture pool), unjudged books
   in the top 5 increment `unjudgedInTop5` and contribute `0` to `Rel@5` and
   `Prec@5`, while `NDCG@5`'s ideal DCG is computed over graded items only.
   Always inspect the `Unjudged/Top-5` column alongside relevance averages.
5. **No taste fallback in `default-with-taste` when profile is inactive:** If a
   real snapshot has fewer than 5 positive embedded items, `default-with-taste`
   still allocates 15% weight to the neutral `0.5` taste score (preserving
   relative order while shifting absolute scores), unlike production `tools.ts`,
   which reverts to `DEFAULT_WEIGHTS` when no profile exists.
6. **No chapter-length or narration-quality metadata:** Neither the catalog nor
   the harness tracks chapter durations or narrator performance ratings.
7. **No edition collapsing in production `rankBooks`:** The evaluator *detects*
   duplicate editions and series-order mistakes; production `rankBooks` still
   returns every surviving candidate without deduplication or series-entry
   adjustment.
8. **Listener shelf vs operator retrieval differ slightly:** The deployed
   listener shelf scores taste-only + preference boosts (`+0.25` favorite author,
   `+0.25` favorite genre), whereas this harness evaluates the shared hybrid
   ranker (`semantic + tag + reception + taste`). Listener Scout reranks Apple
   Books keyword results and requires separate live/fixture testing.

## Exact Reproduction Commands

```powershell
# Run full 7-config synthetic evaluation as Markdown
npm run eval:ranking:synthetic -- --format markdown

# Run full 7-config synthetic evaluation as JSON
npm run eval:ranking:synthetic

# Use a fresh, empty directory. Existing files are refused.
npm run eval:ranking:synthetic -- --emit-dir temp/synthetic-eval
npm run acceptance:retrieval -- --snapshot temp/synthetic-eval/synthetic-curator-snapshot.db --queries temp/synthetic-eval/synthetic-acceptance-queries.json
```

## Proposed Real-Library Read-Only Evaluation Procedure (Awaiting Approval)

No real-library snapshot was accessed or committed during this assignment. When
approved, run the following strictly read-only workflow in a private local
directory outside Git:

1. **Export a consistent snapshot** using an authenticated administrator call to
   `GET /api/database/snapshot` (produced via `VACUUM INTO`).
   The database contains private listener records. Keep all snapshots, reports,
   filled worksheets and judgments outside Git.
   Save it outside the repository (e.g., `$HOME/private-eval/curator-snapshot-YYYY-MM-DD.db`).
   Never place it inside `/app/data`, `DATA_DIR`, or Git.
2. **Copy the template** `scripts/fixtures/retrieval-acceptance-queries.v1.json`
   to `$HOME/private-eval/queries.json`.
3. **Set `embeddingModel`** to match the snapshot's `book_embeddings.model` and
   generate `queryVector` values locally using that exact model. Do not modify
   the snapshot database.
4. **Run the existing read-only harness:**
   ```sh
   npm run acceptance:retrieval -- --snapshot /path/to/private-eval/curator-snapshot-YYYY-MM-DD.db --queries /path/to/private-eval/queries.json
   ```
5. **Run the multi-config evaluation (judgments pending):**
   ```sh
   npm run eval:ranking:synthetic -- --snapshot /path/to/private-eval/curator-snapshot-YYYY-MM-DD.db --queries /path/to/private-eval/queries.json --format json
   ```
6. **Review the first five entries** of each JSON `configs[].queries[].rankings` list in
   [ranking-human-evaluation-worksheet.md](ranking-human-evaluation-worksheet.md)
   using a private copy. Markdown output provides summary metrics only.
   A hard-filter violation exits with code 2. Empty judgment maps, unknown query IDs
   and book IDs outside the eligible pool are invalid.
7. **Re-run with approved judgments JSON** (`--judgments /path/to/private-eval/judgments.json`, supporting `0.5` steps)
   and optionally `--listener-id <id>` (to evaluate taste off vs. on against a
   private `listener_profiles` row rather than legacy `rec_feedback`) to compute
   human-reviewed Relevance@5, NDCG@5, Precision@5, first appealing rank, MRR,
   and personalization impact before deciding whether to adjust ranking weights.
   Note: `--listener-id` currently feeds the listener's explicit/implicit signals
   into the shared retrieval ranker's `buildTasteProfile` (not `listenerShelf.ts`'s
   `listenerTaste`, which clusters explicit and implicit sources separately and
   retains singleton modes).
