# AudioShelf Librarian recommendation engine

## Branch status and handoff

The initial listener portal shipped on `main` at [5009dec](https://github.com/joelmale/AudioShelf-Librarian/commit/5009dec53b16c9d50d6a02235f1eff13ea0799e9). The follow-up branch `codex/listener-feedback` adds the listener feedback changes below. Start independent offline evaluation work from `origin/main` in a separate worktree. See [setup and rollout checks](abs-listener-profiles.md).

| Work | Status |
| --- | --- |
| ABS username and password sign-in, private profiles, bookmarks, preferences, progress, votes and personal library picks | Implemented behind `ABS_LISTENER_ENABLED`, off by default. Tested with simulated ABS accounts. |
| Live validation with two ABS accounts and operator access checks | Sign-in page and anonymous denials verified for the original portal. Two real accounts and authenticated operator access still need validation. |
| Listener feedback and readiness | Implemented on `codex/listener-feedback`. Progress counts, modest listening influence and attribution to the displayed list are covered by synthetic tests. No live rollout of these changes yet. |
| Offline recommendation evaluation | **Ready for a second agent now.** See the task below. |
| Personal external discovery | Local branch `codex/listener-scout` builds on `codex/listener-feedback`. [Listener Scout](abs-listener-profiles.md#listener-scout) searches Apple audiobook metadata and ranks matches privately. Live ABS evaluation is pending. |
| Per-listener Desk conversations and scheduled history sync | Planned. |

### Second agent task — offline ranking evaluation

1. Map [Q1 through Q10](phase-4-retrieval-query-proposal.md) to stable case IDs in [the query template](../scripts/fixtures/retrieval-acceptance-queries.v1.json). The template currently has six empty cases. Use the [acceptance parser](../apps/backend/src/modules/curator/core/retrieval/acceptance.ts) to check the format. Document which requirements need a separate planner or UI test.
2. Write a review sheet in `docs/` for the top five results per case. Record relevance, first appealing rank, duplicate editions, series-order mistakes and hard-filter violations. Require zero hard-filter violations.
3. Provide a reproducible offline example using synthetic data. Keep real snapshots, listener histories, private IDs and generated vectors from the private library out of Git. If no approved snapshot is available, mark real-library judgments pending. Never invent expected matches.
4. In a private working copy, supply matching query vectors and the snapshot's embedding model. Run the [read-only harness](../apps/backend/src/modules/curator/core/retrieval/acceptanceCli.ts) from the repository root.

```sh
npm run acceptance:retrieval -- --snapshot path/to/library-snapshot.db --queries path/to/queries.json
```

**Acceptance** — All ten prompts are accounted for, the synthetic example runs offline and the handoff records which judgments still need a human. Keep this contribution focused on fixtures, evaluation tests and documentation. Coordinate before editing shared ranking code, authentication, database schemas or listener screens.

## Decision

Keep the Curator module responsible for recommendation quality. Let the existing Librarian acquisition workflow handle what happens after a user selects a title.

**First milestone** — Link two real Audiobookshelf (ABS) accounts to separate listener profiles in one AudioShelf instance. Prove that both can use the same book with independent progress, votes, histories and recommendations. Complete this before activating scheduled history imports or tuning the ranker.

## Revised priority — ABS-linked listener profiles

Keep one server-wide catalog, tag set and embedding index. Each signed-in listener gets a private profile, a permission-filtered view of the catalog and personal recommendations. Create the profile on first verified sign-in. Avoid bulk importing every household member's listening activity. Two people sharing one ABS account will need separate ABS accounts for independent history.

### Identity and permissions

- For households using local ABS credentials, prefer the [ABS client authentication flow](https://audiobookshelf.org/docs/documentation/server-management/api-keys/) supported by the installed server. Verify the identity through the ABS API. Retain no passwords. Use a secure server-side session and keep any renewable ABS credentials encrypted on the server. Start with sync on sign-in. Make offline refresh opt-in and revocable.
- If both applications already use [a common OIDC provider](https://audiobookshelf.org/docs/documentation/server-management/oidc-authentication/), reuse the existing AudioShelf bearer-token verification. Bind the verified issuer and subject to an independently verified ABS account. A shared provider alone does not grant ABS API access. Never link by display name or guessed email.
- Keep the configured service credential for catalog administration. Resolve the active listener from the authenticated session on every request. Reject unlinked users on personal endpoints. A listener may ask, vote, save and sync their own history without gaining curation, download, settings or global sync privileges.
- Respect [ABS access restrictions](https://audiobookshelf.org/docs/documentation/server-management/user-management/) for libraries, tags and explicit content. Limit eligible books before retrieval, model context, recommendations, explanations and search suggestions. Recheck permissions on access changes. Deny private access when identity or permissions cannot be verified.

### Data model

| Scope | Design |
| --- | --- |
| Identity | Local listener ID with a unique pair of stable ABS server ID and ABS user ID. Preserve the profile through a username change. |
| Shared data | Books, editions, authors, narrators, tags, metadata, embeddings and candidate facts. Enforce access per listener. |
| Listening | Progress keyed by listener and book. Sessions deduplicated per listener and ABS session ID. Separate sync timestamps per listener. |
| Taste | Per-listener explicit preferences, onboarding, feedback, impressions and derived clusters. A request's temporary mood belongs to its conversation. |
| Personal activity | Separate saved interests, passes, conversations, history and recommendation caches. Keep acquisition execution and global configuration privileged. |

Use the listener's authenticated ABS client for [current-user progress and sessions](https://github.com/advplyr/audiobookshelf/blob/master/server/routers/ApiRouter.js). Never copy the service account's history into a newly linked profile. On the first migration, leave records without verified ownership inaccessible until the owner can be confirmed. Check cache keys, browser storage, WebSockets, event streams and any exposed tool interfaces as well as SQL queries.

### First release test

1. Two test accounts load the same book. One finishes it, the other pauses at 20%. Repeated syncs preserve both states.
2. Each votes differently on the same title. Rescoring a fixed pool changes only the relevant listener's results. Each account sees only its own saved choices and conversations.
3. A private library title never enters the other listener's results or model context. Direct requests for another listener's history, thread and saved IDs fail.
4. Switching accounts in the same browser clears the previous user's results. Disabling an ABS account blocks further access and scheduled sync. Neither listener can administer the server.

The design above includes future capabilities. The first implementation identifies a server by its canonical ABS URL and stores session credentials in memory. Confirm the deployed sign-in flow and account permissions during staging validation.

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

1. [Listening sync](https://github.com/joelmale/AudioShelf-Librarian/blob/6ffd4ec/apps/backend/src/modules/curator/api/routes/feedback.ts) has a backend endpoint. I found no active frontend or scheduled caller. The configured ABS account supplies the history. The listening and recommendation records currently lack listener-level separation.
2. [Profile construction](https://github.com/joelmale/AudioShelf-Librarian/blob/6ffd4ec/apps/backend/src/modules/curator/core/feedback/tasteProfile.ts#L204) needs at least five distinct eligible positive books with embeddings. It skips every external-only vote. It also computes weights for negative feedback and then keeps just the vectors, losing the distinction between weak, old signals and strong, recent ones.
3. [For You](https://github.com/joelmale/AudioShelf-Librarian/blob/6ffd4ec/apps/frontend/src/features/librarian/components/RecommendationFinder.tsx#L75) sends a raw title and author key. [Recommendation logging](https://github.com/joelmale/AudioShelf-Librarian/blob/6ffd4ec/apps/backend/src/modules/curator/core/recommendations.ts#L377) normalizes that key. The vote lacks the displayed list ID. A repeated suggestion can therefore be difficult to attribute to the correct list and rank.
4. [Discovery](https://github.com/joelmale/AudioShelf-Librarian/blob/6ffd4ec/apps/backend/src/modules/curator/core/recommendations.ts#L290) can personalize the owned books used as context. The model proposes external titles, which the server verifies and filters. The final external list has no direct taste reranking. The interface should specify when only the context was personalized.

## Suggested implementation sequence

### 1. Establish a baseline and expose listener readiness

**Listener progress** — The portal now shows liked books and listening-derived positives separately, plus counts of visible progress matched and missing at the last successful sync. Only one contribution per book counts toward the five-book threshold. Preview before import, opt-in scheduled refresh and real-library evaluation remain open.

- Use a consistent, private, read-only snapshot. Turn the [ten proposed queries](https://github.com/joelmale/AudioShelf-Librarian/blob/6ffd4ec/docs/phase-4-retrieval-query-proposal.md) into an executable local fixture with matching book IDs, embedding model and query vectors. The [checked-in fixture](https://github.com/joelmale/AudioShelf-Librarian/blob/6ffd4ec/scripts/fixtures/retrieval-acceptance-queries.v1.json) has six empty cases. The status notes record one historical live pass.
- Display the connected listener, last successful sync, matched and unmatched books, eligible positives and profile status. Preview counts before importing. Use the existing ABS API integration. Keep profile and preference data in the sidecar.
- Scope history, votes, impressions, saved choices and conversations by server and listener before supporting multiple accounts. Avoid assigning old records to a listener without verifying ownership.
- After opt-in, sync manually and repeat to prove idempotence. Add scheduled refresh with visible failures. Offer a few optional favorites and avoidances while history is sparse. Keep temporary moods scoped to the request.

**Done when** a test listener with five eligible positive books gets a profile, a listener with insufficient history gets a clear explanation, and repeating a sync cannot duplicate feedback or leak history across listeners.

### 2. Make feedback affect the next list

**Listener progress** — For owned titles on the listener shelf, the server stores the issued rank and score and validates the list and book when a vote arrives. [The scoring notes](abs-listener-profiles.md#how-listener-feedback-affects-picks) describe the provisional bounds. The listener Scout tab now records verified Apple IDs, normalized works, private votes and server-issued ranks. It reranks a fixed pool, suppresses rejected works and skips visible imports. Moving a vote to a later import, natural-language constraints and evaluation with human judgments remain open. The operator's shared Scout flow is unchanged.

- Return a server-issued candidate identity and list ID with each result. Use them on feedback and validate the association. Prefer stable provider IDs with edition mapping and use normalized title and author only as a fallback.
- Immediately suppress a rejected title on ordinary repeat searches. Use verified metadata for soft similarity adjustments when available. Reconcile a later import to the same preference without double-counting. Preserve negative weights and remove inferred abandonment when playback resumes.
- Rerank a fixed pool of verified candidates in code. Keep the model focused on interpretation and evidence-based explanations. Explain which evidence actually changed a result.

**Done when** a recorded vote joins to the correct displayed rank, the next list changes predictably on a fixed test pool, Later has no dislike effect, and a hard exclusion always wins over taste.

### 3. Improve intent and audiobook-specific ranking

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

**Verification at effc333** — 1,949 backend tests passed and one was skipped. All 286 frontend tests passed. Typecheck, lint, build and bundle verification passed on Node 26. CI targets Node 24. Live two-account testing and human ranking evaluation remain open.
