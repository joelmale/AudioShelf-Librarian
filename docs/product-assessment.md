# What AudioShelf should own

See the [implementation plan and phase acceptance checklists](product-implementation-plan.md).

**Recommendation for December 2026** — Make AudioShelf the place an operator goes to get the right edition onto the shelf, resolve exceptions and recover from mistakes. Let Audiobookshelf (ABS) take over once the book is available. Keep discovery as an entry point for people who want it. Spend the next release on the journey of one book that goes wrong.

This is a product recommendation based on the working tree at `fae272f`, including pending collection review work. It does not establish what is deployed or how often people use each feature. The highest-confidence changes below follow from observable contradictions in the code. The choice of home screen is a hypothesis to test.

## Where the product breaks its promise

Imagine requesting a book, watching it reach “Shelved” and finding nothing in ABS. Should you download it again?

The [ingest runner](../apps/backend/src/modules/librarian/services/ingestRunner.ts) correctly records a successful move as complete even when ABS lookup throws. Repeating the move would be unsafe. But [statusForIngestItem](../apps/backend/src/modules/librarian/services/acquisitionService.ts) translates completion alone into “Shelved successfully in library.” A person who cares about availability loses the distinction the import code already makes.

There is a second problem on failure. The [Activity aggregator](../apps/backend/src/modules/curator/core/activityAggregator.ts) gives a failed acquisition a Search destination and a “Retry Acquisition” label under the same action type as a held import. The [Activity card](../apps/frontend/src/features/activity/ActivityView.tsx) hardcodes “Review in Intake” for that type. Even honoring Search blindly would be wrong for a failure after download. The recovery depends on what actually succeeded.

**Fix these two cases before adding another source.** A second downloader would inherit both ambiguities.

## Workflows to redesign from first principles

### Start with the operator's decision

Use the existing Activity page as the default when unresolved work exists. Otherwise keep Bestseller spotlight as the fallback for now. Change only the bare root after checking the hypothesis. Keep explicit links stable and avoid redirecting a person mid-session when a job changes. The [router](../apps/frontend/src/preview/PreviewApp.tsx) currently sends everyone arriving at the root to Charts.

Show the reason and the next safe action first. A background transfer needs no decision. Collapse running and recently completed items below exceptions. Keep a direct route to Intake for manual inbox work. A person arriving from a held item should land on that exact item and return to the same Activity context after review.

### Follow one request through recovery

| What the operator knows | What to offer | What to avoid |
| --- | --- | --- |
| The download client may have accepted the request | Check the existing transfer and show the uncertainty | A second submission while confirmation is pending |
| The transfer failed and no usable copy exists | Search again with the original title and Saved association | Sending the operator to an empty inbox |
| Files are present and grouping or edition is uncertain | Review the specific files and compare with the existing edition | A blind override from the summary card |
| An import failed | Show the failed step and inspect source and destination before offering a safe retry | Starting acquisition again by default |
| Files moved and ABS listing is unconfirmed | Show “Imported · listing unconfirmed” and check the listing again if configured | Replaying the move or claiming availability |
| ABS has a verified match | Offer “Open in Audiobookshelf” for that item | Inferring a match from a similar title |

For a standalone library with ABS disabled, “Imported” is a successful endpoint. Keep file completion and ABS confirmation separate. An old unlinked record is unknown, and should never trigger a mass retry. Show eligible Undo actions through the existing history entry with the full affected batch visible before confirmation. Never imply that undoing a batch reverses a download or an ABS edit.

### Treat a pack as several decisions

Call the incoming folder a **multi-book import**. Reserve **Collection** for a curated list. Show one parent summary with counts and expand only unresolved books by default. For example, with eight imported, one duplicate and one ambiguous group, the next visit should present two decisions. Preserve access to completed results and separately account for unassigned files. Reuse the [pending review panel](../apps/frontend/src/preview/components/CollectionReviewPanel.tsx) and [per-book import design](collection-scanner-plan.md). Finish restart, changed-source and partial-retry checks before widening automatic recognition.

## Features to remove

- Retire the separate Book Pipeline tab once All Operations shows transfer speed, ETA and import stage on the relevant item. Book Pipeline counts active books while All Operations counts work across the system. Label those scopes explicitly wherever both totals remain. The pipeline also calls every completed ingest “Shelved successfully,” even without ABS confirmation.
- Remove “Import anyway” from summary cards. Retain an explicit override inside review after showing the likely match, distinguishing edition evidence and destination. This costs frequent operators one click and puts the decision beside its consequences.
- Remove separate rendering of equivalent legacy Scout and Curate pages. Preserve bookmarks with the existing redirect helper after verifying equivalent tabs, back links, encoded IDs, query, hash and route state. Keep `/scout/intake` working as the sole Intake page until it has a real replacement.

## Features to consolidate

| Today | Keep one place responsible |
| --- | --- |
| Charts, For You, Saved and source search | Discovery can keep different ways to find titles. Use one edition comparison and request action, including ownership and pending requests. Saved remains the acquisition shortlist. |
| Pipeline, Activity, Intake and history | Activity explains progress and owns the next action. Intake edits the import plan. History supplies evidence and recovery. Keep diagnostics available on demand. |
| Ask, book browsing and generated collections | Reuse one owned-book result with evidence and a link to ABS. Keep generated collections as drafts for approval and publication. Drop plans for a separate conversational pile manager. |
| Health reports and metadata tools | Link a repairable finding directly to its filtered editor. Leave informational statistics in diagnostics. Avoid creating tasks for every missing optional tag. |

## Where to stop investing

- **Park [Usenet](usenet-acquisition-plan.md).** Review actual failed requests first. Reopen if desired editions repeatedly cannot be sourced and the second source demonstrably fills those gaps. Reuse Search, Saved, staging and Activity. Limit the first version to explicit audiobook requests with one client. Skip a parallel queue and automatic fallback.
- **Retire the [transcript pipeline](audio-transcript-pipeline-plan.md) from active consideration.** Entity coverage alone cannot justify processing an entire audio library. Reconsider only if specific failed questions improve in a small comparison against existing descriptions and tags.
- **Close the optional [P7 offline sync](ui-simplification-plan.md) experiment without scheduling it.** If mobile capture proves painful, try an online link into prefilled Search or Saved first. Skip offline writes, artwork caching and conflict resolution.
- **Freeze expansion of Ask, recommendation models and enrichment providers.** Maintain working queries and fix wrong answers. Require representative missed searches and better results on those same searches before funding more infrastructure. If Ask adds no useful finds over library search, demote it to an optional Library tool.

## Missing capabilities and what pays for them

These are gaps in the end-to-end experience. Some underlying pieces already exist.

| Priority | Addition | Reuse or cut to cover the cost |
| --- | --- | --- |
| First | One truthful result per book, including listing confidence and a link when verified | Derive it from ingest completion, warnings and ABS linkage. Replace duplicated success wording and counts. Keep existing job states. |
| First | Recovery that opens the affected item and offers the correct action | Reuse Activity IDs, Saved associations, Intake and history. Replace hardcoded card links. No new dashboard or job engine. |
| Next, if duplicate reviews remain difficult | Side-by-side evidence for edition decisions, including narrator, duration, format and path when known | Reuse the library mirror and scanner evidence. Replace generic confirmation. Leave missing evidence visible and skip automated replacement. |
| Experiment only | Attention-first arrival at the root | Reuse the existing attention count and Activity view. Skip a new home page, preferences system and polling loop. |

## Complexity with little user value

The expensive duplication is deciding what happened in several places. [Pipeline shaping](../apps/backend/src/modules/librarian/services/acquisitionPipeline.ts), Activity and Saved can each present a different slice of the same request. Define the user-visible outcome and allowed action once, then project it into those views. Keep separate transfer, ingest and rollback records because they answer different recovery questions. Avoid a database rewrite to make the UI look unified.

The same test applies to AI. A second ranking pass, extra provider or new index must change a decision a person can identify. A higher percentage of populated fields is a diagnostic. It does not demonstrate that someone found the right book.

## Capabilities better left to Audiobookshelf

[Audiobookshelf already offers](https://github.com/advplyr/audiobookshelf#features) streaming, synced progress, metadata and cover lookup, chapter editing and M4B merging. Use that boundary to make concrete cuts.

- Leave playback, listening history, device sync and everyday shelf browsing to ABS. Keep local book detail for provenance, duplicate comparison, repair and publication.
- Send routine single-book edits and conversions to ABS where it meets the need. Keep AudioShelf's batch queue for repeatable bulk work, failure handling and review. Avoid building another chapter editor or expanding one-off conversion controls.
- Let ABS own the published listening experience. Keep collection generation and approval here only where they save manual selection. Avoid maintaining two independently editable copies after publication.

## Already good enough

Keep the existing chart and Saved entry points, settings autosave and restore, deferred page loading, and the offline fixture harness. Preserve preview, containment, journaling and rollback even when simplifying the interface. These mechanisms protect real files. “Good enough” means maintain them and fix defects without scheduling another redesign. Pending collection work still needs its rollout checks.

## How to decide whether to keep the changes

Run the same synthetic tasks before and after the first two changes using the [browser harness](../scripts/ui-browser.mjs) and isolated backend fixtures. Include a failed transfer, a held duplicate, a mixed pack interrupted after partial success, an ABS outage after a move, and an installation without ABS. Check that each visible action reaches the right record, that repeat attempts cause zero duplicate submissions or moves, and that every confirmed listing has supporting evidence. Verify the tests fail when the old mapping or hardcoded link is restored.

Then watch an operator resolve a hold and find a new title from a clean start. Count wrong turns and time to the first useful action. Keep the root change only if it shortens recovery without making discovery harder to reach. If most visits start with finding books, leave Charts first and show the attention count beside Activity. No analytics service is needed for this decision.

**Stop after recovery and listing accuracy are demonstrated.** Use the next observed failure to choose between edition comparison, source coverage or no additional work.
