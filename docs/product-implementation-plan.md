# AudioShelf implementation plan

December 2026 • [Product assessment](product-assessment.md) • [Sample preview and reset](product-preview.md) • Baseline `fae272f` plus pending collection work

**Release goal** — An operator can tell where a book is, resolve a problem once and verify the result without guessing whether to download or move it again. Deliver phases 0–3 in order. Stop for an evidence review after phase 3. Phases 4 and 5 are independent options, each requiring a demonstrated problem before implementation. These numbers are local to this plan. The existing browser suite retains its name `p6`.

| Phase | Deliverable | Depends on | Completion decision |
| --- | --- | --- | --- |
| 0 | Repeatable release checks and sample library | Current checkout reconciled | Can a regression actually block shipping? |
| 1 | Trustworthy import and ABS status | 0 | Can the user tell what succeeded? |
| 2 | Safe recovery for one book or part of a pack | 1 | Can the user recover without repeating successful work? |
| 3 | One Activity feed and stable bookmarks | 2 | Can the old views be retired without losing useful actions? |
| 4 | Optional edition comparison | 3 and observed ambiguity | Does comparison prevent wrong decisions? |
| 5 | Optional attention-first arrival | 3 and observed navigation friction | Does it improve recovery without slowing discovery? |

## Local validation record

December 13, 2026 • Working tree based on `fae272f` • No production rollout

| Phase | Evidence from the integrated checkout |
| --- | --- |
| 0 | Both deliberate browser regressions failed for the intended reason. The isolated candidate rejected an incorrect revision. All 19 read-only probes passed on the rebuilt Node 24 image, with matching seeded item IDs, states and listing evidence after restart. |
| 1 | Removing the exact destination check broke the same-title test. The restored implementation passed the lookup, outage, legacy data and configuration tests. Desktop and mobile scenarios showed the same verified link in Activity and Saved after two read-only listing checks. |
| 2 | A ten-book filesystem fixture preserved eight completed books, retried one and left changed audio for review. The interrupted pack Undo test reproduced a missed notification before the fix. It now reopens the exact parent once. The browser verified cancellation of review and Undo without mutation. |
| 3 | Five viewport sizes from 390×844 to 1440×1000 passed, including the pending request after reloading Search and revisiting through Charts. Recovery tests cover the encoded book bookmark, history and the absence of pipeline polling. |

The full local suite passed 1,840 backend and 267 frontend tests. One scanner case requires `O_NOFOLLOW`, unavailable on this Windows host. Two overlapping full-suite runs interfered with timing and temporary snapshot counts. A separate full run passed without changing either test. Typecheck, build, lint, bundle budget, release metadata and whitespace checks passed. Initial JavaScript was 257,612 bytes against a 300,000-byte budget.

The local image was `audioshelf-local:verified`, ID `sha256:6795f1beaf50cfa25b176dbb3ef9d64b0ad366064d73f506fc9e6f94017fa0e9`. The browser report is generated at `temp/ui-p6-browser/summary.md`. Independent review accepted the corrections. Hosted workflows, publication and operator sign-off remain unverified. The unchecked tasks below are for the operator. No real library, live integration or listening data was used to infer demand for phases 4 or 5.

## Common acceptance gate for every phase

Both workflows now call the offline browser checks. Docker publication also tests the loaded candidate before pushing it. Keep the checkboxes for operator sign-off. Automated fixture runs provide separate evidence.

1. **Before review**, reproduce the defect or capture the baseline task. Add focused, colocated Vitest tests. Demonstrate that reverting the relevant behavior breaks the new assertion. Save the failing and passing test names and results. For a removal, test the replacement task and assert the retired UI stays absent.
2. **On PRs and pushes**, retain Node 24, `npm ci`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `npm run verify:bundle` and `npm run release:check` with the existing release tag argument when applicable. Run the built frontend through `npm run ui:browser -- --phase p6` with the phase cases below accumulated across releases. Require desktop and narrow mobile coverage, no undeclared requests, no missing scenarios and no skipped required checks. Preserve existing security workflows.
3. **Before publishing**, require the same checks on the revision being published, including release tags. Start the candidate image with disposable data, no library mounts, no external services and loopback-only access. Verify revision, health, version, frontend assets and the phase-specific API checks below. Block pushing and signing on failure. Record the resulting digest on success. A green browser fixture does not prove backend integration.
4. **Before phase acceptance**, obtain independent read-only review of each implementation slice, resolve findings and re-review fixes. Run that phase's manual checklist on the candidate, plus one earlier successful import and one earlier recovery where applicable. Mark every box pass or fail and record what happened. Run the checklist before merge because main automatically publishes latest. A failed task keeps the phase open. A deliberately declined optional phase records the reason and leaves the shipped default intact.
5. **Evidence and recovery** — Attach the commit, CI run, browser report, sanitized screenshots, image ID or digest, manual results, review disposition and remaining risks to the PR. Use the [operating model](agent-operating-model.md) for handoff. On a failed gate, hold promotion and fix the smallest failing slice. If already deployed, pause affected automation, preserve journals and data, check schema compatibility before restoring a known-good image, then confirm health and reconcile outstanding items. Never replay completed work as rollback.

Implementation should use one writer for shared contracts, routes and workflow files. Prefer derived fields and additive compatible changes. Require migration and upgrade fixtures before changing persisted state. Production deployments, live library changes, ABS writes and credential changes require separate authorization. After an authorized deployment, verify the running revision and perform the [read-only checks](controlled-live-validation.md) before declaring rollout successful.

## Phase 0 — Make regressions visible before publishing

**Work orders**

1. Reconcile [collection review](collection-scanner-plan.md) and the pending browser changes against the intended base. Record outstanding rollout checks. Capture current behavior for Charts, a request from Saved, two held items, a partial pack, a failed transfer and delayed ABS listing. Record known defects separately so tests never require a misleading success message.
2. Add one reusable verification step to [CI](../.github/workflows/ci.yml) and [Docker publishing](../.github/workflows/docker-publish.yml). The workflows run independently today. Pin Playwright outside the workspace using `PLAYWRIGHT_PACKAGE_DIR` and a matching `PLAYWRIGHT_BROWSERS_PATH`, install Chromium with its Linux dependencies, then run the [offline harness](../scripts/ui-browser.mjs) against the built dist. Upload reports even on failure. Make the check required for merge and enforce it within publishing before any push.
3. Split the combined Docker build/push so the image tested is the image promoted. Preserve current labels, branch/tag rules and signing. Run `npm run smoke:live:readonly -- --base-url http://127.0.0.1:3050` against this isolated container only, without provider probes. Add a local seeded API smoke test alongside it. Use temporary SQLite and inbox/library directories, injected provider doubles and cleanup even on failure.
4. Supply a resettable local preview and a one-page launch/reset guide. Reuse the browser scenarios for manual checks. Label sample data clearly, stub ABS links with a local book page, and offer scenario switches for outages and restart. Use the isolated backend for persistence exercises. Never point preview actions at real services. Save baseline task times and wrong turns for phases 4–5.

**Automated exit tests**

- CI must reject a deliberately mismatched visible label and an undeclared fixture request in a disposable negative run. Verify a clean run produces reports for both viewport sizes.
- In a no-push workflow rehearsal, an unhealthy image, wrong revision or failed browser check must prevent publication. A healthy candidate returns HTTP 200 from `/health`, passes read-only smoke and lists only the seeded sample records in the test API.

**User checklist — sample preview only**

- [ ] Open Charts, find the sample title and open it from Saved.
- [ ] Open Activity and locate the failed transfer and two held books.
- [ ] Reset the sample library. Confirm the same examples return and no personal titles appear.

**Done when** the negative runs fail for the intended reasons, the clean runs pass and the preview can be reset without editing files.

## Phase 1 — Separate file import from Audiobookshelf availability

**Work orders**

1. Trace [ABS finalization](../apps/backend/src/modules/librarian/index.ts), [ingest completion](../apps/backend/src/modules/librarian/services/ingestRunner.ts) and [acquisition status](../apps/backend/src/modules/librarian/services/acquisitionService.ts). Define one outcome projection per book. Preserve terminal move state and existing stored values. Require verified item identity for an ABS link. Keep unrelated warnings visible even with a match.
2. Apply that projection to Activity, [Book Pipeline](../apps/backend/src/modules/librarian/services/acquisitionPipeline.ts), Saved and pack summaries. Count imported books and verified listings separately, once per book. Add a lookup-only recheck using the existing resolver's read path. Rechecking must never resubmit, move, rescan the real library or write to ABS.

| Sample state | Expected display and action |
| --- | --- |
| Successful move, ABS intentionally off | Imported, no warning or ABS action |
| Successful move, configured but unreachable or unmatched | Imported · listing unconfirmed, Check again |
| Partial configuration | Imported · setup incomplete, link to relevant settings |
| Historical completion with insufficient evidence | Imported · listing unknown, no automatic retry |
| Verified item | Listed in Audiobookshelf, open the exact item |
| Move failed | Import failed, no completion credit |

**Automated exit tests**

- Extend `ingestRunner.test.ts`, `acquisitionService.test.ts` and `acquisitionPipeline.test.ts` with every row above, exact destination-path matches, similar titles at other paths, mismatched IDs, delayed confirmation and mixed pack children. Assert one move and zero new submissions across repeated rechecks and restart. Prove the old completion-only mapping fails.
- Component and browser tests compare the same title across all surfaces, including the last-24-hour boundary. Container smoke reads seeded verified and unconfirmed records and checks the API returns distinct evidence and only the verified link.

**User checklist**

- [ ] With ABS off, import the sample book. Confirm it says Imported and asks for nothing else.
- [ ] Select the outage sample. Confirm the file was imported and the listing remains unconfirmed.
- [ ] Restore the sample ABS connection and select Check again twice. Open the correct book and confirm only one copy exists.
- [ ] Refresh Activity and Saved. Confirm they agree about the result.

**Done when** every sample has the expected status across views and no recheck repeats a file operation. If the projection is defective, suppress unverified links and preserve import history.

## Phase 2 — Recover at the failed step

**Work orders**

1. Give [Activity actions](../apps/backend/src/modules/curator/core/activityAggregator.ts) distinct meanings and validated internal targets. Uncertain submission checks the transfer first. Confirmed transfer failure with no usable files reopens Search with title and Saved association. A hold opens the precise Intake item. A failed move requires source and destination checks before retry. Missing or stale IDs must never select another book.
2. Update [Activity cards](../apps/frontend/src/features/activity/ActivityView.tsx) and [Intake](../apps/frontend/src/preview/components/IntakePanel.tsx) to honor that contract, preserve return context and move “Import anyway” into explicit review with existing match and destination evidence. Link eligible Undo to the existing history batch with affected titles visible before confirmation.
3. Finish the [multi-book review](../apps/frontend/src/preview/components/CollectionReviewPanel.tsx) restart and retry checks. Keep originals, approved membership and unassigned files intact. Show per-book results, expand unresolved groups and revalidate changed sources. Keep the term Collection for curated lists.

**Automated exit tests**

- Test action generation and `ActivityView.test.tsx` together using shared examples. Browser cases exercise two simultaneous holds, stale links, Back, failed download, uncertain submission, failed move, cancel and a double click. Assert the exact selected ID, query, return location and number of requests. Restore the former hardcoded Intake link to demonstrate failure.
- In temporary filesystem tests, race manual retry with the poller, interrupt a ten-book pack after eight successes, restart, change one source and retry only the eligible book. Assert eight prior outputs unchanged, one new import, one hold, untouched extras and no duplicate membership. Exercise destination conflict, containment rejection, failed rollback and batch cancellation using `rollbackRoute.test.ts` and `rollback.test.ts`.
- Container smoke restarts with the same disposable data and verifies pending IDs, successful results and batch membership survive. No duplicate moves or submissions are acceptable.

**User checklist**

- [ ] In Activity, select All Operations and open the second held book. Cancel review and return to the same list. Confirm both holds remain.
- [ ] Open a failed download. Confirm Search has the right title. Open the uncertain download and confirm it offers a status check.
- [ ] Review a possible duplicate. Inspect the match and destination, then cancel without importing.
- [ ] Restart the partial-pack sample. Confirm eight books are complete. Retry the eligible book and confirm nine complete and one held.
- [ ] Open Undo for the sample batch. Verify all affected titles, cancel and confirm nothing changed.

**Done when** every action reaches the intended record and retries leave completed work untouched. Disable unsafe retry actions if validation fails, while retaining review and history.

## Phase 3 — Consolidate Activity and navigation

**Work orders**

1. Bring transfer speed, ETA, progress, stage and source into All Operations before retiring the default Book Pipeline tab. Keep one row per linked request, expandable pack outcomes, visible attention items and accessible Diagnostics & History. Distinguish book totals from operation totals. Preserve the old API until consumers are inventoried.
2. In [PreviewApp](../apps/frontend/src/preview/PreviewApp.tsx), redirect only equivalent Scout and Curate pages using the preservation helper. Check encoder tabs and detail back links first. Retain `/scout/intake` and every unique workflow. Keep the existing Bestseller spotlight at the root and Charts at /discover/charts. Update [UI documentation](primary-ui.md) and affected browser fixtures with the change.
3. Reuse the same request and ownership checks for Charts, For You and Saved entering Search. Link actionable health findings to existing filtered repair views where supported. Keep diagnostics informational where there is no repair.

**Automated exit tests**

- Browser-test linked and unlinked transfers, active encoding, a pack and an empty feed. Assert correct counts, speed and ETA, one row per request, visible diagnostics, keyboard access, mobile layout and absence of the retired tab. Verify an API failure cannot render as “all caught up.”
- Parameterize route tests over every migrated bookmark, encoded IDs, search, hash, router state, refresh and Back. Verify Intake remains reachable. Exercise all three discovery entry points, pending and owned titles, and filtered repair links. Container smoke requests canonical and legacy deep links and verifies seeded Activity counts.

**User checklist**

- [ ] Find the running download and its ETA. Confirm it appears once and the held book is easy to find.
- [ ] Open a saved legacy book link, go Back and open Intake. Confirm the right pages appear.
- [ ] On a phone-sized screen, find an encoder job and the Undo history.
- [ ] Find the same pending book through Saved and Charts. Confirm neither invites a second request.

**Done when** all replaced tasks remain possible, every migrated bookmark passes and no duplicate request is created. Retain any route that lacks parity. Review actual remaining friction before scheduling further work.

## Phase 4 — Optional edition comparison

**Entry decision** — Proceed only if operators still cannot distinguish editions in phase 2 review. Otherwise record the result and stop this phase.

**Work order** — In Intake, put existing library and incoming narrator, duration, format and destination evidence together. Use the mirror and scanner. Show unknown values explicitly. Replace the generic confirmation and keep explicit approval. Exclude automatic replacement and new metadata providers.

**Automated exit tests** — Unit-test missing fields, same title with different narrators, similar durations and conflicting identifiers. Browser-test selection, cancellation, keyboard navigation and mobile readability. Container smoke checks the seeded comparisons and unchanged file inventory after cancellation. Re-run phase 2 override and retry tests.

**User checklist**

- [ ] Compare two editions and identify the requested narrator.
- [ ] Open a sample with missing metadata. Confirm you can leave it for review without guessing.
- [ ] Cancel, then reopen the sample. Confirm neither copy changed.

**Done when** the operator correctly handles an identical copy, a distinct edition and an uncertain match, with fewer errors or fewer navigation steps than the baseline and zero accidental replacements. Otherwise retain phase 2 review.

## Phase 5 — Optional attention-first arrival

**Entry decision** — Proceed only if operators frequently open the app to resolve holds and the existing entry point slows that task. Phase 4 is unnecessary for this experiment.

**Work order** — Trial a change only to the bare root using the existing attention count. Open Activity for actionable items and Bestseller spotlight for empty, unavailable or timed-out status. Keep explicit links, query strings, fragments and active sessions stable. Avoid new polling, settings or a dashboard.

**Automated exit tests** — Route and browser cases cover zero, pending-only, actionable, stale, error and delayed responses. Verify a late response cannot steal focus or redirect a user who navigated away. Check direct links, reload, Back and no extra polling. Container smoke verifies empty and actionable sample responses and SPA entry.

**User checklist**

- [ ] Start with a held book. Open the app and reach the correct review.
- [ ] Start with an empty queue. Find a new book from Charts.
- [ ] Open a direct Saved link while a hold exists. Confirm it stays on Saved when status updates.

**Done when** the same operator completes three alternating trials per version for each of recovery and discovery using equivalent samples. Record median time to first useful action and wrong turns. Adopt only if recovery gets faster, discovery gets no slower and neither task gains wrong turns. If inconclusive, retain Bestseller spotlight and surface the existing attention count in navigation.

## Scope boundary

Keep Usenet, transcript extraction, offline sync, expanded recommendation infrastructure and a separate conversational collection manager parked. Maintain settings, safety checks, bulk encoding and existing Ask behavior. Leave playback, listening progress and routine consumer library management to ABS. Reopen expansion only with examples of unresolved user needs and a specific feature or maintenance cost it replaces.
