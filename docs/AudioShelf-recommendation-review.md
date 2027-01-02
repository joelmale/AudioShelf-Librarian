# AudioShelf Librarian recommendation engine

## Progress and handoff — 2027-01-01

**The listener portal, personal library picks and Scout are live on Dockhand.** Two real Audiobookshelf (ABS) accounts passed the local import preview and progress checks. The [release checklist](#first-release-test) records what still needs verification on the deployed portal. We still need human judgments to decide whether personalization improves the results.

| Roadmap item | Status | Evidence or remaining work |
| --- | --- | --- |
| ABS sign-in and private profiles | Deployed | Listener mode is enabled. Local ABS sign-in, permission-filtered shelves, preferences, bookmarks and votes are available. The [import preview](abs-listener-profiles.md#listening-history-preview) on main requires confirmation before saving history. |
| 1. Listener readiness and baseline | Offline framework ready; real review pending | The shelf shows sync coverage and separates likes from listening signals. Five distinct positive books with embeddings activate the shelf profile. The [ten-query offline evaluation framework](offline-ranking-evaluation.md), synthetic runner (`npm run eval:ranking:synthetic`) and [human review worksheet](ranking-human-evaluation-worksheet.md) are ready. Real-library snapshot evaluation and human judgments remain open. The import preview is on main. |
| 2. Feedback on library picks | Deployed | [Listener feedback](https://github.com/joelmale/AudioShelf-Librarian/commit/cdf06d13efae4194feb8d56be6d532b69622c5cb) ties votes on For you picks to the displayed rank and score. Explicit votes outweigh playback. Bookmarks are independent. |
| 2. Personalized external discovery | Deployed for keyword search | [Listener Scout](abs-listener-profiles.md#listener-scout) reranks Apple Books matches locally. Listeners can hide and restore titles. Scout filters out titles once they appear in the listener’s library. See the vote handoff below. |
| 2. Scout votes on imported titles | Deployed | [Vote handoff](abs-listener-profiles.md#when-a-scout-title-joins-your-library) applies to unique visible matches. Two-account verification on a live server is pending. |
| 3. Natural-language requests and audiobook ranking | Describe, narrator preferences, series picks and edition filters on main | Local English interpretation supports mood and topic preferences, genre hints from references, required authors, runtime, listed-genre exclusions and three refinements. [Narrators and series](abs-listener-profiles.md#narrators-and-series) use the visible library. [Language and abridgement filters](abs-listener-profiles.md#language-and-abridgement) use ABS metadata and explicit edition labels. [Scout on main](abs-listener-profiles.md#scout-narrator-and-series-credits) checks Apple Books editions for narrator and series evidence. |
| Scheduled history sync | On main | [Opt-in sync](abs-listener-profiles.md#scheduled-listening-history-sync) needs a separate key and staging verification. |
| Private Desk conversations | Local feature branch | [Listener Desk](abs-listener-profiles.md#private-desk) supports saved conversations, local follow-ups and deletion. Two-account tests cover isolation and revoked titles. Verify on staging. |

**Next priority** — Complete the remaining [two-account checks](#first-release-test) after rollout. The offline evaluation framework is ready. [The query template](../scripts/fixtures/retrieval-acceptance-queries.v1.json) now maps all ten Phase 4 cases, `npm run eval:ranking:synthetic` reproduces a deterministic offline 7-config comparison, and [the human worksheet](ranking-human-evaluation-worksheet.md) awaits real-library judgments. Keep private data out of Git.

### Second agent task — offline ranking evaluation (offline deliverables complete)

1. **Done (offline):** All ten prompts from [Q1 through Q10](phase-4-retrieval-query-proposal.md) are mapped to stable case IDs in [the query template](../scripts/fixtures/retrieval-acceptance-queries.v1.json) with blank `embeddingModel`/`queryVector` values and no invented expectations. See [offline-ranking-evaluation.md](offline-ranking-evaluation.md) for the test-layer matrix covering requirements that need separate planner or UI tests.
2. **Done (offline):** [ranking-human-evaluation-worksheet.md](ranking-human-evaluation-worksheet.md) covers all ten queries with a 0–3 rubric, top-5 review tables, duplicate/series/hard-filter checks, and pending human judgments.
3. **Done (offline):** `apps/backend/src/modules/curator/core/retrieval/syntheticEvaluation.ts`, `evaluationMetrics.ts` and `offlineEvalCli.ts` provide a deterministic 47-book synthetic baseline (`npm run eval:ranking:synthetic`) plus read-only snapshot support that stays compatible with `npm run acceptance:retrieval`. No real snapshots, histories or private IDs are in Git.
4. **Pending approval (real library):** In a private working copy outside Git, supply a consistent snapshot, matching query vectors and the snapshot's embedding model, then run the [read-only harness](../apps/backend/src/modules/curator/core/retrieval/acceptanceCli.ts) and complete the human worksheet.

```sh
npm run acceptance:retrieval -- --snapshot path/to/library-snapshot.db --queries path/to/queries.json
```

**Acceptance** — All ten prompts are accounted for, the synthetic example runs offline and the handoff records which judgments still need a human. Keep this contribution focused on fixtures, evaluation tests and documentation. Coordinate before editing shared ranking code, authentication, database schemas or listener screens.

## Decision

Keep the Curator module responsible for recommendation quality. Let the existing Librarian acquisition workflow handle what happens after a user selects a title.

**First milestone** — Prove that two real ABS accounts can use the same book with independent progress, votes, histories and recommendations. AudioShelf identifies a server by its canonical ABS URL. Browser sessions stay in memory. Scheduled imports use a separate encrypted credential. See [setup and rollout checks](abs-listener-profiles.md).

## Revised priority — ABS-linked listener profiles

Keep one server-wide catalog, tag set and embedding index. Each signed-in listener gets a private profile, a permission-filtered view of the catalog and personal recommendations. Create the profile on first verified sign-in. Avoid bulk importing every household member's listening activity. Two people sharing one ABS account will need separate ABS accounts for independent history.

### Identity and permissions — design targets

- For households using local ABS credentials, prefer the [ABS client authentication flow](https://audiobookshelf.org/docs/documentation/server-management/api-keys/) supported by the installed server. Verify the identity through the ABS API. Retain no passwords. Use a secure server-side session and keep any renewable ABS credentials encrypted on the server. Offer a review before saving listening history. Make offline refresh opt-in and revocable.
- If both applications already use [a common OIDC provider](https://audiobookshelf.org/docs/documentation/server-management/oidc-authentication/), reuse the existing AudioShelf bearer-token verification. Bind the verified issuer and subject to an independently verified ABS account. A shared provider alone does not grant ABS API access. Never link by display name or guessed email.
- Keep the configured service credential for catalog administration. Resolve the active listener from the authenticated session on every request. Reject unlinked users on personal endpoints. Listeners can vote, bookmark and sync their own history without gaining curation, download, settings or global sync privileges. Apply the same boundary to Desk conversations.
- Respect [ABS access restrictions](https://audiobookshelf.org/docs/documentation/server-management/user-management/) for libraries, tags and explicit content. Limit eligible books before retrieval, model context, recommendations, explanations and search suggestions. Recheck permissions on access changes. Deny private access when identity or permissions cannot be verified.

### Data model — design targets

| Scope | Design |
| --- | --- |
| Identity | Local listener ID with a unique pair of stable ABS server ID and ABS user ID. Preserve the profile through a username change. |
| Shared data | Books, editions, authors, narrators, tags, metadata, embeddings and candidate facts. Enforce access per listener. |
| Listening | Progress keyed by listener and book. Sessions deduplicated per listener and ABS session ID. Separate sync timestamps per listener. |
| Taste | Per-listener explicit preferences, onboarding, feedback, impressions and derived clusters. A request's temporary mood belongs to its conversation. |
| Personal activity | Separate saved interests, passes, conversations, history and recommendation caches. Keep acquisition execution and global configuration privileged. |

Use the listener's authenticated ABS client for [current-user progress and sessions](https://github.com/advplyr/audiobookshelf/blob/master/server/routers/ApiRouter.js). Never copy the service account's history into a newly linked profile. On the first migration, leave records without verified ownership inaccessible until the owner can be confirmed. Check cache keys, browser storage, WebSockets, event streams and any exposed tool interfaces as well as SQL queries.

### First release test

The [listener API tests](../apps/backend/src/modules/curator/api/listener.test.ts) cover simulated accounts. On 2026-12-31 the local listener API at `233186d` was also checked against two real ABS test accounts with different library access. The test used an in-memory AudioShelf database with three representative book IDs and placeholder metadata. Temporary ABS playback records were removed and verified absent on both accounts. The production portal and its database were unchanged.

The local check also verified opposite votes and a one-account bookmark after re-login. The restricted book stayed out of the other listener's shelf and preview. A save on that book, a foreign list ID and a mismatched session binding were rejected. The remaining checks below include displayed explanations, permission changes and deployed behavior.

- [x] **Import review (local API)** — Open a new shelf and cancel the preview. Confirm no history is saved. Change playback during a new review and check that confirmation asks again. Confirm the revised import and check that the repeat preview adds no duplicate progress or sessions. The live check used progress updates. Automated tests cover nonempty session imports.
- [x] **Progress (local API)** — Finish one shared book on account A and pause at 20% on B. Sync twice on each. Confirm the two snapshots remain separate and the positive count stays stable.
- [ ] **Library feedback** — Vote in opposite directions on the same book and bookmark it on A only. Confirm each account retains its own choices after signing out and back in. Check the displayed reasons and profile counts.
- [ ] **Scout feedback** — Search the same keywords on both accounts. Hide a shared result on A and repeat the search. Check B can still see it. Restore it on A through My Scout votes. Use a fixed candidate pool for exact rank comparisons.
- [ ] **Imported votes** — Like a Scout result on A and hide it on B. Once it appears in both libraries, sync twice and check that A gets one like and B gets no pick. Clear A’s vote in Library, then remove B’s vote from Scout. Confirm each change affects only its owner.
- [ ] **Narrator and series picks** — Set different narrator preferences on the two accounts. Finish volume one only on A. Verify A sees the eligible next edition and B starts at volume one. Exclude A’s narrator and confirm the shelf uses another eligible edition or waits. Revoke access to the finished volume and check the continuation disappears.
- [ ] **Scout credits** — Compare the displayed credits with a single-narrator and a full-cast Apple edition. Check narrator exclusions on one listener only. Ask for the next volume with and without a visible finished predecessor.
- [ ] **Language and abridgement** — After a catalog sync, compare a known translation, an unabridged edition and a title with missing metadata against ABS. Save different filters on A and B. Verify only confirmed matches qualify for each selected field. Check that a temporary Scout search leaves both profiles unchanged.
- [ ] **Access changes** — Check a restricted library item stays out of the other account’s shelf and profile. Confirm the server rejects direct attempts to use another account’s history, saved choices or list IDs. Revoke access and try a stale action. Switch accounts in one browser and check the previous shelf clears. Confirm a disabled account loses access.
- [ ] **Scheduled history** — Enable one account only. Sign out, restart and check the next import. Confirm that outages preserve the last snapshot and disabling an ABS account ends its schedule. Then enroll the second account, turn off its schedule during a run and verify no late write.
- [ ] **Operator boundary** — Check that ordinary listeners cannot access management, event sockets or MCP. Verify authenticated operator access in a separately configured administrator session.

Start a Desk conversation with each listener. Switch accounts and confirm that titles, follow-ups and deletion stay private. Revoke access to a suggested book and verify that reopening the conversation fails and its title disappears. Verify that disabling an ABS account stops its scheduled sync.

## Original assessment at 6ffd4ec

The live readiness check reported 1,709 books, all tagged at the current schema, 1,657 with external metadata, 1,696 with current embeddings and 515 with grounded character or place entities. Refresh the 13 stale embeddings. Spot-check tags and settings before treating coverage as evidence of accuracy.

The live taste endpoint returned “Not enough listening or feedback signal yet” and the feedback endpoint returned zero records. This leaves open whether the Audiobookshelf account has history, whether it was synced, and how many entries match embedded books. The review did not trigger a production sync.

| Idea from the conversation | What exists | Recommended change |
| --- | --- | --- |
| Metadata graph and controlled tags | Book records, tags, external metadata, entities, relationships and provenance checks | Audit setting, narrator, edition and series evidence against failed searches. Extend those relationships selectively. |
| Personal listening model | Progress and session import, explicit votes, inferred feedback, multiple recency-weighted taste clusters | Verify the listener, expose sync health and separate listeners before enabling shared use. Keep onboarding choices editable and lower weight than explicit votes. |
| Natural-language discovery | Shared semantic retrieval, tag constraints, duration checks and richer Desk tools | Use a common request schema across both experiences. Distinguish required filters, preferences, exclusions and reference works. |
| Hybrid ranking | Default retrieval weights of 55% semantic similarity, 35% tags and 10% reception. Taste can take 15% when requested and available. | Keep hard constraints ahead of scoring. Add direct scoring of verified external candidates. Measure changes before tuning weights. |
| Feedback and curation | Displayed lists, votes, saved candidate intents and acquisition workflow | Connect each vote to the exact displayed result. Keep Want, Later and Pass distinct from taste. Keep automatic acquisition opt-in. |
| Collaborative filtering | No demonstrated population of overlapping listener histories | Defer user-to-user scoring. Consider curated list co-occurrence as a separate experiment once the baseline is measurable. |

## Feedback gaps in the original Desk and Scout flows

These observations describe the shared operator flows at `6ffd4ec`. The deployed listener portal has separate sync, scoring and vote records. The historical counts above describe the original snapshot only.

1. [Listening sync](https://github.com/joelmale/AudioShelf-Librarian/blob/6ffd4ec/apps/backend/src/modules/curator/api/routes/feedback.ts) has a backend endpoint. I found no active frontend or scheduled caller. The configured ABS account supplies the history. The listening and recommendation records currently lack listener-level separation.
2. [Profile construction](https://github.com/joelmale/AudioShelf-Librarian/blob/6ffd4ec/apps/backend/src/modules/curator/core/feedback/tasteProfile.ts#L204) needs at least five distinct eligible positive books with embeddings. It skips every external-only vote. It also computes weights for negative feedback and then keeps just the vectors, losing the distinction between weak, old signals and strong, recent ones.
3. [For You](https://github.com/joelmale/AudioShelf-Librarian/blob/6ffd4ec/apps/frontend/src/features/librarian/components/RecommendationFinder.tsx#L75) sends a raw title and author key. [Recommendation logging](https://github.com/joelmale/AudioShelf-Librarian/blob/6ffd4ec/apps/backend/src/modules/curator/core/recommendations.ts#L377) normalizes that key. The vote lacks the displayed list ID. A repeated suggestion can therefore be difficult to attribute to the correct list and rank.
4. [Discovery](https://github.com/joelmale/AudioShelf-Librarian/blob/6ffd4ec/apps/backend/src/modules/curator/core/recommendations.ts#L290) can personalize the owned books used as context. The model proposes external titles, which the server verifies and filters. The final external list has no direct taste reranking. The interface should specify when only the context was personalized.

## Suggested implementation sequence

### 1. Establish a baseline and expose listener readiness

**Deployed** — The portal shows the connected listener, last successful sync, visible progress matched and missing, and the sources of eligible positives. Each book counts once toward the five-book threshold. Listeners can set favorite authors, genres and exclusions while history is sparse.

**Remaining** — Complete the ten-query evaluation using a consistent private snapshot, matching book IDs, embedding model and query vectors. Verify the import preview on rollout. Check scheduled refresh, failures and revocation with two staging accounts.

**Done when** a test listener with five eligible positive books gets a profile, a listener with insufficient history gets a clear explanation, and repeating a sync cannot duplicate feedback or leak history across listeners.

### 2. Make feedback affect the next list

**Deployed** — The server validates the listener, list and candidate for votes on issued picks. The shelf gives [modest weight to listening](abs-listener-profiles.md#how-listener-feedback-affects-picks). Scout uses Apple IDs and normalized works, filters visible library matches and rejected titles, and reranks candidates using explicit choices. A finished or nearly finished book gives its author one small boost when there are no author votes. Pausing a book has no effect in Scout.

**Regression checks** — Verify rank attribution, duplicate suppression and per-listener vote changes with fixed candidates. Keep negative weights proportional and clear inferred abandonment when playback resumes. Explain which evidence changed the result.

**Deployed at `c62d599`** — The listener shelf resolves a Scout vote against one visible normalized title and author. It keeps the original vote date, ignores ambiguous matches and respects Library overrides. Automated tests cover repeated syncs, separate listeners, undo and independent bookmarks.

**Remaining** — Verify the handoff with two live accounts and measure whether the order improves on the same candidates. The shared operator Scout flow is unchanged.

**Done when** a recorded vote joins to the correct displayed rank, the next list changes predictably on a fixed test pool, Later has no dislike effect, and a hard exclusion always wins over taste.

### 3. Improve intent and audiobook-specific ranking

The [Describe mode](abs-listener-profiles.md#listener-scout) fixtures exercise the first four requests below. A style reference contributes only a verified catalog genre. Human judgments about style and mood remain open. The final request is available through the library’s **Next in series** tab. The local Scout branch also supports a named series request when catalog credits and visible progress establish its next volume.

| Request | Expected behavior |
| --- | --- |
| “A beachy detective novel” | Prefer detective fiction and coastal atmosphere. Keep a literal beach setting optional unless requested. |
| “A gritty detective novel like John Grisham” | Treat Grisham as a style reference. Do not require him as author or silently impose a legal setting. |
| “By John Grisham, under ten hours” | Verify both author and runtime. Exclude candidates lacking evidence for either requirement. |
| “Make it lighter, still no horror” | Change the mood, retain the exclusion and leave the long-term profile alone. |
| “Something new in a series I like” | Prefer the next eligible volume, avoid completed titles and collapse duplicate editions. |

Ask one or two focused questions only when the answer would materially change the shortlist. Evaluate narrator, language, abridgement, series order and author diversity alongside thematic relevance. A strong thematic match at book 17 may be a poor starting point.

## How to evaluate

Run `npm run acceptance:retrieval` on the snapshot for reproducible rank comparisons. Separately test natural-language interpretation and final displayed results because precomputed vectors bypass planning. Compare the same candidate pools with taste off and on. Record human-rated relevance in the top five, hard-filter violations, duplicates, series mistakes and the rank of the first appealing title. Require zero hard-filter violations. Defer a vector database, a new graph store and additional ranking tables until measured errors or latency justify them.

## Verification at [810fa11](https://github.com/joelmale/AudioShelf-Librarian/commit/810fa11a06f2f6e4f2a176e9f398094b8e653091)

- **Automated** — The local run passed 1,967 backend and 295 frontend tests, with one backend test skipped. GitHub [CI](https://github.com/joelmale/AudioShelf-Librarian/actions/runs/52514504043), [SAST](https://github.com/joelmale/AudioShelf-Librarian/actions/runs/52514504026), [DAST](https://github.com/joelmale/AudioShelf-Librarian/actions/runs/52514504079) and [image publication](https://github.com/joelmale/AudioShelf-Librarian/actions/runs/52514504017) passed.
- **Deployment** — Dockhand runs that revision with listener mode enabled. The corrected NAS mount points both apps at the same library. Database, library and inbox checks pass, ABS is reachable and the container is healthy. Anonymous requests to the shelf and Scout returned 401. Management returned 403.
- **Discovery** — A public catalog check ranked 12 of 40 records. A simulated rejection removed the first work on the next ranking. Real-account behavior and human-rated relevance remain unverified.
