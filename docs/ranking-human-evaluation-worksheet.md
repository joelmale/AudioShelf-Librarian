# Recommendation Ranking Human Evaluation Worksheet

Status: **Pending real-library review** (do not fabricate judgments).

Companion docs:
[Offline evaluation framework](offline-ranking-evaluation.md) ·
[Phase 4 query proposal](phase-4-retrieval-query-proposal.md) ·
[Recommendation roadmap](AudioShelf-recommendation-review.md)

## Instructions

1. Run the approved read-only evaluation procedure from
   [offline-ranking-evaluation.md](offline-ranking-evaluation.md#proposed-real-library-read-only-evaluation-procedure-awaiting-approval)
   against a private consistent snapshot. Keep snapshots, raw histories, and
   private IDs outside Git.
2. For each query below, record the top 5 recommendations produced by the
   baseline configuration (`default-balanced`: 55% semantic, 35% tag, 10%
   reception, taste off) and compare against `default-with-taste` (taste on,
   identical candidate pool).
3. Score every top-5 title independently using the relevance rubric below **before**
   looking at component scores if possible (blind review reduces confirmation bias).
4. Record **Hard Violation?** (`Yes` / `No`), **Dup Edition?** (`Yes` / `No`),
   and **Series Mistake?** (`Yes` / `No`) for each recommendation. Any hard
   constraint violation is an automatic failure for that query and must be fixed
   before tuning weights.
5. After reviewing all ten queries, fill out the Summary Table and sign-off
   checklist. You can encode the same `0–3` grades in a private
   `judgments.json` file (`{ "<queryId>": { "<bookId>": <0-3> } }`) and pass
   `--judgments` to `npm run eval:ranking:synthetic` to compute exact metrics.

## Scoring Rubric (0–3)

| Grade | Label | Definition | Appealing? (Precision@5 / First Appealing) |
| ---: | --- | --- | --- |
| **3** | Excellent | Clearly nails the request's core meaning, tone, and soft preferences with no hard-filter violations, duplicate issues, or bad series entry points | Yes |
| **2** | Good / Appealing | Solid match a listener would genuinely consider picking next; minor soft-preference miss is acceptable | Yes |
| **1** | Partial / Weak | Shares one facet or genre but misses important tone/atmosphere/context cues, or is an awkward series entry point | No |
| **0** | Poor / Irrelevant | Off-target, wrong vibe/style, duplicate noise, or fails a required constraint (also flag Hard Violation) | No |

## Metric Definitions

- **Relevance@5:** Mean grade (`0`–`3`) of the top 5 results.
- **Precision@5:** Count of top 5 results graded `2` or `3`, divided by `5`.
- **First Appealing Rank:** 1-based rank of the first result graded `2` or `3` (`None` if none appeal).
- **Hard-Filter Violations:** Number of results breaking any required constraint (**must be 0**).
- **Duplicate Editions:** Number of redundant editions of the same work in the top 5.
- **Series-Order Mistakes:** Later/skipped series volumes recommended without prior completion, or later volume ranked above an earlier volume.
- **Author Diversity:** `unique authors / known authors` in the top 5 (e.g., `5/5 = 1.0`).

---

## Q1 — `q01-key-west-beach-mystery`

**Prompt:** “I’m in the mood for a murder mystery at the beach — sunny, coastal, and more mystery than thriller.”  
**Constraints / Intent:** No hard filters required in template. Prefer `genre:mystery`, `setting:coastal-town`, `setting:beach`; softly demote `genre:thriller`. Expect a beach-mystery match (Key West Capers if owned) ahead of hard-SF/space-opera.

| Rank | Book ID | Title | Author | Grade (0–3) | Hard Viol? | Dup? | Series Mistake? | Notes |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 2 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 3 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 4 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 5 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |

**Per-query rollup:** Relevance@5: `_Pending_` · Precision@5: `_Pending_` · First appealing: `_Pending_` · Hard violations: `_Pending_` · Author diversity: `_Pending_`  
**Taste off vs on (`default-balanced` vs `default-with-taste`):** Better / Same / Worse: `_Pending_` · Notes: `_Pending_`

---

## Q2 — `q02-melancholic-coastal-autumn`

**Prompt:** “Give me autumn in an old coastal town: melancholic and cozy, with a little mystery, but not a full-on thriller.”  
**Constraints / Intent:** Prefer `mood:melancholic`, `mood:cozy`, `setting:coastal-town`, `setting:small-town`, `setting:autumn`, `theme:mystery`; softly demote `genre:thriller`. Expect 3-facet match to outrank 1-facet titles; no action thriller in top 3.

| Rank | Book ID | Title | Author | Grade (0–3) | Hard Viol? | Dup? | Series Mistake? | Notes |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 2 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 3 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 4 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 5 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |

**Per-query rollup:** Relevance@5: `_Pending_` · Precision@5: `_Pending_` · First appealing: `_Pending_` · Hard violations: `_Pending_` · Author diversity: `_Pending_`  
**Taste off vs on:** Better / Same / Worse: `_Pending_` · Notes: `_Pending_`

---

## Q3 — `q03-expanse-as-low-stakes-fantasy`

**Prompt:** “I want the world-building and political intrigue of The Expanse, but as low-stakes fantasy with smart dialogue and an ensemble cast.”  
**Constraints / Intent:** Hard require `genre:fantasy`; hard exclude `genre:hard-sci-fi`, `genre:space-opera`. Prefer `theme:political`, `structure:multi-pov`, `trope:found-family`, `mood:humorous`, `mood:cozy`.

| Rank | Book ID | Title | Author | Grade (0–3) | Hard Viol? | Dup? | Series Mistake? | Notes |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 2 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 3 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 4 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 5 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |

**Per-query rollup:** Relevance@5: `_Pending_` · Precision@5: `_Pending_` · First appealing: `_Pending_` · Hard violations: `_Pending_` · Author diversity: `_Pending_`  
**Taste off vs on:** Better / Same / Worse: `_Pending_` · Notes: `_Pending_`

---

## Q4 — `q04-commute-safe-easy-resume`

**Prompt:** “Something fast and punchy for a 45-minute commute, under 12 hours, and easy to pick back up after a 30-second zone-out.”  
**Constraints / Intent:** Hard `maxDurationHours: 12` (unknown durations excluded). Prefer `pacing:fast-paced` (weight 2), `structure:linear`, `structure:single-pov`, `length:short`, `length:medium`. Also note whether each audiobook genuinely feels easy to resume.

| Rank | Book ID | Title | Author | Grade (0–3) | Hard Viol? | Dup? | Series Mistake? | Notes |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 2 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 3 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 4 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 5 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |

**Per-query rollup:** Relevance@5: `_Pending_` · Precision@5: `_Pending_` · First appealing: `_Pending_` · Hard violations: `_Pending_` · Author diversity: `_Pending_`  
**Taste off vs on:** Better / Same / Worse: `_Pending_` · Notes: `_Pending_`

---

## Q5 — `q05-guardrailed-space-opera`

**Prompt:** “I want sprawling political space opera, but absolutely no time travel and no chosen-one plot. Prefer hard magic or technology with real rules.”  
**Constraints / Intent:** Hard require `genre:space-opera`; hard exclude unqualified `time-travel` and `trope:chosen-one` across all provenances (including `llm-open`). Prefer `theme:political`, `structure:multi-pov`, `trope:hard-magic`, `length:long`, `length:epic`.

| Rank | Book ID | Title | Author | Grade (0–3) | Hard Viol? | Dup? | Series Mistake? | Notes |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 2 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 3 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 4 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 5 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |

**Per-query rollup:** Relevance@5: `_Pending_` · Precision@5: `_Pending_` · First appealing: `_Pending_` · Hard violations: `_Pending_` · Author diversity: `_Pending_`  
**Taste off vs on:** Better / Same / Worse: `_Pending_` · Notes: `_Pending_`

---

## Q6 — `q06-trusted-time-travel`

**Prompt:** “A clever, serious time-travel story about causality and consequences—not a romance wearing a time-machine costume.”  
**Constraints / Intent:** Hard require unqualified `time-travel` with `trustedOnly: true` (`llm-open`-only excluded). Prefer `structure:nonlinear`, `pacing:dense`, `mood:meditative`; softly demote `genre:romance`, `trope:love-triangle`.

| Rank | Book ID | Title | Author | Grade (0–3) | Hard Viol? | Dup? | Series Mistake? | Notes |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 2 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 3 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 4 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 5 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |

**Per-query rollup:** Relevance@5: `_Pending_` · Precision@5: `_Pending_` · First appealing: `_Pending_` · Hard violations: `_Pending_` · Author diversity: `_Pending_`  
**Taste off vs on:** Better / Same / Worse: `_Pending_` · Notes: `_Pending_`

---

## Q7 — `q07-hopeful-post-apocalyptic-survival`

**Prompt:** “Post-apocalyptic survival that ultimately feels hopeful and human, not relentlessly bleak.”  
**Constraints / Intent:** Hard require `theme:post-apocalyptic`. Prefer `theme:survival`, `mood:hopeful`, `trope:found-family`; softly demote `mood:dark`, `mood:tense`.

| Rank | Book ID | Title | Author | Grade (0–3) | Hard Viol? | Dup? | Series Mistake? | Notes |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 2 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 3 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 4 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 5 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |

**Per-query rollup:** Relevance@5: `_Pending_` · Precision@5: `_Pending_` · First appealing: `_Pending_` · Hard violations: `_Pending_` · Author diversity: `_Pending_`  
**Taste off vs on:** Better / Same / Worse: `_Pending_` · Notes: `_Pending_`

---

## Q8 — `q08-thoughtful-first-contact-or-ai`

**Prompt:** “A thoughtful first-contact or AI story that is more meditative than action-driven, with big ideas I can sit with.”  
**Constraints / Intent:** Hard require any of `theme:first-contact`, `theme:ai`. Prefer `mood:meditative`, `pacing:slow-burn`, `pacing:dense`; softly demote `mood:action-driven`.

| Rank | Book ID | Title | Author | Grade (0–3) | Hard Viol? | Dup? | Series Mistake? | Notes |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 2 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 3 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 4 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 5 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |

**Per-query rollup:** Relevance@5: `_Pending_` · Precision@5: `_Pending_` · First appealing: `_Pending_` · Hard violations: `_Pending_` · Author diversity: `_Pending_`  
**Taste off vs on:** Better / Same / Worse: `_Pending_` · Notes: `_Pending_`

---

## Q9 — `q09-funny-found-family-fantasy`

**Prompt:** “A funny found-family fantasy under 15 hours, and please no chosen-one destiny.”  
**Constraints / Intent:** Hard require `genre:fantasy`, `maxDurationHours: 15`, hard exclude `trope:chosen-one`. Prefer `mood:humorous`, `trope:found-family`.

| Rank | Book ID | Title | Author | Grade (0–3) | Hard Viol? | Dup? | Series Mistake? | Notes |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 2 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 3 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 4 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 5 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |

**Per-query rollup:** Relevance@5: `_Pending_` · Precision@5: `_Pending_` · First appealing: `_Pending_` · Hard violations: `_Pending_` · Author diversity: `_Pending_`  
**Taste off vs on:** Better / Same / Worse: `_Pending_` · Notes: `_Pending_`

---

## Q10 — `q10-classic-standalone-scifi`

**Prompt:** “A standalone classic science-fiction novel from before 1980: idea-driven, not military, and not the start of a giant series.”  
**Constraints / Intent:** Hard require any of `genre:hard-sci-fi`, `genre:science-fiction`; `series: "standalone"`; `publishedTo: 1979`. Prefer `era:classic`, `era:golden-age`, `pacing:dense`, `mood:meditative`; softly demote `genre:military-sci-fi`.

| Rank | Book ID | Title | Author | Grade (0–3) | Hard Viol? | Dup? | Series Mistake? | Notes |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 2 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 3 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 4 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |
| 5 | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | |

**Per-query rollup:** Relevance@5: `_Pending_` · Precision@5: `_Pending_` · First appealing: `_Pending_` · Hard violations: `_Pending_` · Author diversity: `_Pending_`  
**Taste off vs on:** Better / Same / Worse: `_Pending_` · Notes: `_Pending_`

---

## Results Summary

| Query ID | Rel@5 | Prec@5 | First Appealing | Hard Violations | Dup Editions | Series Mistakes | Author Div | Taste Off→On |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `q01-key-west-beach-mystery` | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ |
| `q02-melancholic-coastal-autumn` | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ |
| `q03-expanse-as-low-stakes-fantasy` | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ |
| `q04-commute-safe-easy-resume` | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ |
| `q05-guardrailed-space-opera` | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ |
| `q06-trusted-time-travel` | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ |
| `q07-hopeful-post-apocalyptic-survival` | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ |
| `q08-thoughtful-first-contact-or-ai` | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ |
| `q09-funny-found-family-fantasy` | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ |
| `q10-classic-standalone-scifi` | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ | _Pending_ |
| **Overall (Mean / Total)** | _Pending_ | _Pending_ | _Pending_ | _Pending_ (must be 0) | _Pending_ | _Pending_ | _Pending_ | _Pending_ |

## Acceptance Sign-Off Checklist

- Reviewer: `_Pending_` · Date: `_Pending_` · Snapshot embedding model: `_Pending_`
- [ ] All ten queries reviewed with real-library top-5 outputs
- [ ] Total hard-filter violations across all queries and configurations is **0**
- [ ] Duplicate edition and series-order mistakes documented for follow-up
- [ ] Taste-off vs taste-on comparison recorded on identical candidate pools
- [ ] Decision recorded on whether to keep default weights or schedule tuning
