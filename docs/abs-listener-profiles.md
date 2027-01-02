# ABS listener profiles

[Recommendation roadmap](AudioShelf-recommendation-review.md) · [Deployment](deployment.md)

## Implementation handoff

This branch implements the first part of the listener milestone. The listener portal owns local ABS sign-in, the personal library, saved books, votes, editable preferences and a taste-ranked shortlist. A second agent can work independently on the ten-query offline evaluation fixtures and human judgment rubric in `scripts/fixtures/` and `docs/`. Keep real listening data and database snapshots out of Git. Coordinate before changing authentication, the database, listener screens or shared ranking code.

## Enable on a test instance

1. Back up the data directory and use a staging copy. Check that the shared catalog has already synced and that the configured embedding model matches existing book vectors. The existing ABS service credential remains responsible for catalog tasks.
2. Use an HTTPS AudioShelf origin and set `ABS_URL` to the HTTPS base URL of the matching ABS server, including any path prefix. The backend must trust its TLS certificate. Redirects are rejected. Use the same canonical URL across restarts. Changing it selects a new profile namespace.
3. Set `ABS_LISTENER_ENABLED=true` on the AudioShelf service and recreate it. The default is false. Use an ABS server with [local username/password sign-in and the access/refresh token flow](https://github.com/advplyr/audiobookshelf/blob/master/server/Auth.js). SSO-only listener accounts do not have a login flow in this release.
4. **Plan operator access before enabling.** With listener mode on, the original UI, global REST API, MCP and event socket require an OIDC administrator. With `AUTH_ENABLED=false` those management surfaces are unavailable. To retain them, configure `AUTH_ENABLED=true`, `OIDC_ISSUER`, `OIDC_AUDIENCE` and the administrator group. Forward the administrator's own bearer token through a trusted proxy for HTTP and socket upgrades. Never inject a shared operator token into listener traffic. A verified administrator sees the existing interface. Use a separate browser session without operator credentials for listener tests. The health check and separately authenticated ABS webhook retain their existing functions.
5. Open the app and sign in with a local ABS account. Choose **Review history** to preview the first import. Use **Sync** for later updates. Sign out before changing accounts on a shared device. To revert, first withdraw listener access at the proxy, restore the original access controls and disable the flag. Disabling the flag leaves profile data in place.

## What stays private

Listener endpoints live under `/api/listener`. The server sends credentials only to the configured upstream and stores no passwords. The browser receives an opaque Secure, HttpOnly, SameSite=Strict cookie. Browser-session ABS tokens live in server memory. [Scheduled sync](#scheduled-listening-history-sync) uses its own encrypted authorization. Sessions expire after 12 hours or a backend restart. Run one backend process. Sign-out revokes local access immediately and attempts ABS logout.

SQLite keeps separate profile, progress, session and choice records keyed by the verified ABS user ID and canonical server URL. A rename keeps the same identity. Legacy activity has no verifiable owner and remains outside these profiles. The listener portal never reads shared chat, acquisition, candidate intent or recommendation history. It intersects the active catalog with the current user's [ABS-visible items](https://audiobookshelf.org/docs/documentation/server-management/user-management/) before scoring. An empty result stays empty.

Favorite authors and genres boost exact case-insensitive matches. Avoided genres, rejected books and optionally completed books stay out of picks. Each listener can change or clear a vote in Library. Bookmarks are independent of votes. The existing multi-cluster taste engine uses explicit votes and progress-derived signals. Five distinct positive embedded titles are needed. Before a taste profile is available, declared preferences, series progress and recent additions can already influence the order.

## Listening history preview

Sign-in and reload verify access and open the last saved shelf. They do not import playback. You can use preferences, bookmarks, votes and Scout without importing. Select **Review history** or **Sync** to compare your own current ABS progress with the saved snapshot.

- Review matched books, finished books, new sessions, progress changes and removals. Examples show up to five changed titles and five removals. A missing catalog match contributes only to the missing count. Restricted titles stay hidden.
- **Cancel** returns to a freshly authorized shelf without changing history. **Import history** replaces the progress snapshot, including clearing records no longer accessible, and adds new sessions from the latest 500. **Clear saved progress** warns when all visible saved progress would be removed. **Confirm sync** refreshes coverage even when no matched progress changes. This never writes back to ABS or changes votes or bookmarks.
- A review belongs to one login and expires after five minutes. Confirming fetches the data again. Changed history, a changed accessible catalog or a replaced review requires another decision. If the request fails, reopen the shelf to check the last successful sync.

## Scheduled listening history sync

**Off by default.** After confirming a manual import, open **Scheduled sync** on your shelf. Select every six hours, daily or weekly, enter your ABS password and choose **Enable scheduled sync**. The first run is due one interval later. Closing the browser or signing out leaves this separate schedule active. To stop or change it, use **Turn off scheduled sync**. Turning it off keeps imported history. To change frequency, enable a new schedule.

The shelf shows the next run, last successful sync and any problem on the next shelf load. Expand the controls for the last scheduled attempt. A successful manual import resets the next run. The single backend checks for due work at startup and once a minute, processes listeners serially and runs at most one catch-up import per overdue listener.

- **Retry pending** means a temporary upstream failure. The saved snapshot stays in place. The next attempt is due in one hour.
- **Paused for review** means an import would clear saved progress, including a book no longer visible to the listener. Review the manual sync and confirm it to resume. Cancel leaves the schedule paused.
- **Disconnected** means background access ended. An invalid, revoked, disabled, locked or mismatched account cannot import. The server discards the stored credential. After restoring access, turn off the old schedule and enable it again.
- **Server key unavailable** pauses the worker. A signed-in listener can still turn off the schedule. If ABS is offline, revocation removes local access first and attempts upstream logout. The server keeps no credential for a later logout attempt.

### Operator setup and recovery

Use one backend process with listener mode enabled. Set `ABS_LISTENER_SYNC_KEY` to 32 random bytes encoded as standard base64, for example from `openssl rand -base64 32`. Store it in your deployment secret manager separately from the SQLite database and its backups. Keep it stable across normal restarts. An absent or malformed key leaves manual imports available. Supplying a key alone never enrolls a listener.

Each schedule uses a separate [ABS login and refresh session](https://github.com/advplyr/audiobookshelf/blob/v3.0.1/server/Auth.js). SQLite stores a rotating refresh token encrypted with AES-256-GCM and bound to the server URL, user ID and enrollment. Each run checks the account and current library visibility before importing. It uses the same progress mapping and recent-session deduplication as manual review. Background sync does not issue recommendation lists, write progress back to ABS, or use the operator token.

After restoring an older database, leave the key unset while reviewing recovery. A backup can contain an enrollment that has since been revoked. To require fresh consent for every restored schedule, supply a new random key. Old credentials will fail to decrypt and require reconnection. Revoke any leftover ABS sessions in ABS. Avoid running a staging copy with both production data and the production sync key.

## Narrators and series

In **Preferences**, select a visible narrator credit or type a name and press Enter. Use **Favorite narrators** to boost any matching performance once. **Narrators to leave out** excludes an edition if any credited narrator matches, even when another is a favorite. Unknown credits stay eligible. Names match in full, ignoring case and extra spaces. Library and Saved search include narrators and series.

The listener database stores both lists in `listener_narrator_preferences` so older releases can still read the original preferences document. Omitting a list preserves it. Sending an empty list clears it. A credit containing a comma can be saved as one name. ABS sync can already have split a comma-delimited source credit, so check the names on the card.

**Next in series** shows the next available whole-number volume immediately after the highest confirmed finish for each series. It uses the first recorded series and author credit on visible books. A nearly complete listen can affect taste, but only the ABS finished flag advances the series. Rejected finishes, conflicting titles at the same position and missing numbers cannot establish the next pick. If the next volume is unavailable or filtered out, the shelf waits for it. A missing or fractional position never advances the sequence.

**For you** also boosts those continuations. New series start at book one and later numbered volumes stay out of picks until the listener advances. Both views choose one eligible edition per matching title, author, series and position after applying exclusions. Rejecting one edition leaves other editions eligible. Library still shows all accessible editions. For external results, see [Scout narrator and series credits](#scout-narrator-and-series-credits).


## Language and abridgement

Use **Preferences** to choose a language and **Abridged** or **Unabridged** for For you and Next in series. Choose **Any language** or **Any edition** to clear a requirement. Library and Saved have independent, temporary filters that reset when switching tabs. The lists of library languages come from visible books and the current preference.

The next catalog sync populates [Audiobookshelf recording metadata](https://github.com/advplyr/audiobookshelf/blob/e37e387a6aba2bc96f48d9e4f3fe73e2ea45bdb4/server/models/Book.js#L358-L362). The mirror stores the reported language and abridgement flag, including an explicit false. A missing flag stays unknown. These labels describe the catalog record and can be wrong. Existing rows start with empty fields until sync. Explicit terminal title labels such as “(Spanish Edition) (Unabridged)” also supply evidence. Conflicting labels stay unknown.

Filters require known matches before ranking and choosing an edition. They never advance past a missing volume. Common names and language codes are grouped by language, so en-US and en-GB both match English. Unsupported languages stay unknown.

Scout has its own per-search controls. Try “An unabridged mystery in Spanish” in Describe. Refinements keep previous requirements. Start a new search to change them. Scout only checks explicit catalog title labels and never infers the recording language from a storefront, description or search words. Few results may qualify. Language edition labels remain part of Scout’s title identity for compatibility with earlier votes, so a labeled translation and an unlabeled copy can appear separately.

## How listener feedback affects picks

Open **How your picks are built** to see the number of eligible titles from explicit likes and from listening. The five-title minimum is shared across both sources. Each book counts once. A vote takes precedence over the progress snapshot, and clearing it lets progress count again. The sync counts refer to distinct currently visible ABS books in the last successful snapshot. For books that were missing from the catalog, the sidecar keeps only their IDs to filter those counts when permissions change.

The following are provisional limits for the listener shelf, measured from a neutral taste contribution of 0.25 on a one-point scale when the profile is active. They describe score contributions, not probabilities or guarantees of a particular rank.

| Evidence | Maximum score effect |
| --- | ---: |
| Favorite author | +0.25 |
| Favorite genre | +0.25 |
| Favorite narrator, once per book | +0.25 |
| Next in series | +0.20 |
| Similarity to explicit likes or dislikes | +0.20 or −0.20 |
| Similarity to finished or nearly finished books | +0.05 |
| Similarity to a book left idle for at least 60 days | −0.025 before decay |

The two sources are clustered separately. Recency has a 180-day half-life. Idle signals are weaker for later pauses and vanish on resumed playback after sync. A book at least 90% complete counts as a positive. Pausing alone never excludes a book. The Hide finished choice uses the ABS completion flag. A direct rejection excludes that title from picks independently of similarity scoring.

The listener service stores each issued list under a random ID with an ordered set of titles, zero-based ranks and scores. A visible For you tab acknowledges the list once. If that request fails, a vote confirms the comparison set in the same transaction as the vote. Unseen rows expire on the next list creation for that listener after a day. Displayed rows remain for evaluation. A list acknowledgment indicates a rendered list, not which individual cards the listener read. Library, Saved and Next in series votes affect taste without crediting the For you list. A bookmark alone never trains taste.

## Private Desk

Open **Desk** on your listener shelf. Try “What should I listen to next?”, “Mystery under ten hours” or “Next in the Harbor series”. Follow up with “by Jane Austen”, “in English” or “more”. A bookmark saves a pick to **Saved**. A suggestion by itself leaves your preferences, votes, impressions and listening history alone.

- Desk uses the local English request parser and your personal shelf ranking. It checks visible titles, authors, series, genres, tags and narrator credits. A “like” reference uses genres from a matching title or author on your shelf. Unknown runtimes or edition details cannot satisfy required filters. Results depend on catalog coverage and the wording of the request.
- A follow-up keeps earlier constraints in that conversation. A new topic replaces the previous topic. “More” skips previous picks, including recognized alternate editions. Choose **New conversation** to start without prior requests. A clarification leaves the draft editable and adds no turn.
- Open a saved conversation to continue after signing in again. The first request supplies its title. You can keep 30 conversations of 20 exchanges each, with up to 500 characters per request. The trash button asks for confirmation before deleting the whole conversation. Reload Desk if another tab changed it.
- Each action verifies the ABS account and visible library. Conversations containing a pick or reference that is no longer visible appear as **Library access changed**. You can delete them or reopen them if access returns. Only the server supplies prior turns. Listener Desk has no access to the operator’s Desk tools and sends no messages to external models or catalog providers.
- Private means separate listener accounts in AudioShelf. The server stores messages and book IDs in the SQLite database until deletion. Anyone with database or snapshot access can read them. Restrict operator access and protect backups, which can retain deleted messages.

## Listener Scout

Open **Scout** and choose **Keywords** for a title or author, or **Describe** for a short request in English. Use **Max hours** for a duration constraint. Many Apple audiobook records lack a runtime. A time limit excludes these along with longer books. Leave the field blank to include unknown runtimes.

**Describe** uses local rules. The search interpretation lists what Scout understood. Check it before relying on a result.

- Try “A beachy detective novel” for coastal and general mystery results. Mood and topic are preferences. Catalog keywords and title matches cannot establish how a story feels.
- “Like John Grisham” uses the listed genre of a matching author or unambiguous title as a hint. “By John Grisham” requires the catalog author to match.
- “Under ten hours” excludes exactly ten hours. “At most ten hours” includes it. The strictest limit across the description, Max hours and earlier turns applies.
- “No horror or romance” excludes those listed genres and records missing genre data. Scout cannot verify every theme. For a required narrator, try “Fantasy narrated by Robin Miles”. For a continuation, try “Next in the Harbor series”.
- Use **Refine results** or press Enter to add a follow-up such as “Make it lighter, still no horror”. You can refine three times. **Start new search** clears the earlier constraints. Switching modes, opening vote history or leaving Scout also clears the conversation. Refinements stay in the current browser view and do not edit saved preferences.

Only submitting a search contacts the US Apple audiobook catalog. The backend sends typed keywords or search terms derived from descriptions and fixed catalog options. Describe can make two searches to combine a broader and narrower search or look up a reference. Scout also checks up to 12 public Apple Books edition pages from the returned results before applying private preferences. It keeps the listener identity, preferences, votes, visible library and playback on the server. Following an Apple Books link opens the store directly in the browser. Nothing is purchased or added to ABS. This searches public metadata, so a catalog match does not imply any library owns it or that the listener has access to a copy.

Scout considers up to 40 records and returns up to 12 matches. It requires non-explicit audiobook metadata and a usable normalized title and author. The current external key can miss non-Latin names, series prefixes and subtitles. Known visible titles are excluded by title and author, or by title if the library lacks an author. Hidden works are matched by Apple ID or normalized work. Avoided genres use normalized genre aliases and parent genres from Apple's primary label. With an avoidance set, a missing label excludes the result. These filters cannot identify themes absent from catalog metadata.

The initial score starts at 1 and drops 0.025 per catalog position. A favorite author adds 0.25 and a favorite genre adds 0.20. A prior Scout like adds 0.20 for that work. The sign of the listener's net votes for an author or genre moves related results by up to 0.15 and 0.075 respectively. A finished or nearly finished book gives its author a single 0.04 boost only without author votes. A pause changes nothing here. Scout can therefore personalize a new account before the five-book shelf threshold. Describe adds 0.20 for a matching genre and 0.15 for a matching title term. These provisional weights need human evaluation.

Use the thumbs to influence the next search. **My Scout votes** lets you remove a like or restore a hidden title later. The sidecar stores each issued list's metadata, order and scores under the verified listener. Votes must reference that listener's issued list and provider ID. Unvoted lists expire on a later search after a day. Voted lists retain the alternatives for evaluation.

### Scout narrator and series credits

Scout checks the first 12 catalog results for US Apple Books edition pages. It matches the audiobook ID, original title and author in the page's embedded catalog record. It ignores reviews, related titles and print editions. The server caches public credits in memory for six hours. The extra lookups share a 4.5-second budget. Apple can change its page format, and some records lack usable credits. An unavailable page leaves ordinary search usable.

- **Narrators** appear on result cards. A favorite adds 0.25 once, and any excluded performer removes the recording. Unknown casts remain eligible unless you request a narrator in Describe. Add “narrated by” or “read by” and one full name after a topic, or use it as a refinement. Scout checks the name locally and keeps it for later refinements. A named narrator must match a listed credit.
- **Series** use a whole-number position from the edition's series relationship or an explicit title ending such as “Crossing: Harbor, Book 2”. Conflicting evidence and fractional positions cannot establish the next volume. A continuation requires a visible, unambiguous finished predecessor with the same author and series. A rejected finish cannot advance the series.
- **Keywords** allow direct lookups of later volumes. **Describe** withholds known jumps in sequence. “Next in the Harbor series” searches the supplied series name and requires a verified continuation. A missing, unavailable or excluded next volume never promotes a later one. A next volume adds 0.20 before Scout selects the best eligible recording for each work.

The comparison recognizes equivalent plain and series-suffixed titles for a known volume. Stored Scout votes retain their original work keys, so changing title formats can still prevent a match when a previously rated edition is absent.

### When a Scout title joins your library

On the next shelf refresh after the catalog import, Library shows **Liked in Scout** or **Hidden from picks in Scout** on a matching book. A like can count toward the five-book threshold once the library has an embedding. A hidden title stays available in Library and stays out of For you. The original vote date determines its age. Scout continues learning from the original author and genre even when ABS uses different labels.

- The server compares normalized title and author among books visible to the signed-in listener. It skips missing authors, ambiguous editions and names where the key would drop non-Latin letters. Subtitles and series prefixes can prevent a match.
- The vote remains in Scout. Removing it under **My Scout votes** also removes the inherited choice on the shelf. A vote or deliberate clear in Library takes priority over Scout. Saving a bookmark leaves the vote alone.
- The server checks matches on every shelf or Scout ranking request. Losing access, a metadata correction or a second matching edition can remove the inherited choice. The original Scout vote stays private and can apply again if the match becomes unique.
- The shelf uses the choice once, even for a completed book. The sidecar writes no rating to ABS and does not copy the vote into another account.

## Verification before rollout

- Use two test ABS accounts with different permissions. Finish a book in one, stop at 20% in the other and sync twice. Check independent progress and opposite votes. Confirm a bookmark and genre preference survive sign-out only for their owner.
- Verify a restricted title never appears in the other account's library or recommendations. Revoke access, retry a bookmark, disable the account and check sign-out and a second tab. Confirm operator routes, socket events and MCP remain inaccessible to listeners.
- Compare the same pool before and after the fifth positive embedded book. Confirm a favorite genre still wins over a listening-only match. Resume a paused title, sync and verify the inferred penalty disappears. Check that the profile and sync counts stay aligned when voting before another sync.
- Use separate accounts to test the same title at different list positions. Verify a missing display acknowledgment does not lose the alternatives to a vote, and cross-account IDs cannot attach a vote.
- Check that a missing upstream progress array preserves the previous snapshot. Confirm the operator can continue catalog sync.
- Run the same Scout search on two accounts. Hide a title on one, repeat the search on both, then restore it from My Scout votes. Check the account with a favorite author gets a matching reason when that author appears.
- Pending work includes live validation of scheduled imports and Desk isolation, plus long-term ranking evaluation. It reads the latest session page and uses the verified progress snapshot for taste. It requests visible library IDs on each shelf action. Measure latency on larger libraries before introducing any permission cache.
