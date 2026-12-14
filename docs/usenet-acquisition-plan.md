# Usenet audiobook acquisition

Add Usenet as a second acquisition source on Discover → Search. A user searches by title or author, compares AudiobookBay and Usenet releases, chooses a release, and follows it in Activity through download and shelving. Saved candidates continue to open the same search with the candidate linked. The first release supports audiobooks and explicit grabs. Written ebooks would need a separate import and destination plan.

The deployment uses the existing AudioShelf and SABnzbd containers. Build the Newznab client into the AudioShelf backend and connect directly to a hosted indexer. The stack needs zero additional containers.

## How the services fit together

| Role | AudiobookBay | Usenet |
| --- | --- | --- |
| Search and release metadata | AudiobookBay | One hosted Newznab endpoint with audiobook coverage |
| Download client | qBittorrent | Existing SABnzbd container |
| Download access | Torrent peers | Newshosting, configured inside SABnzbd |
| Import and review | AudioShelf inbox → ingest → audiobook library | AudioShelf inbox → ingest → audiobook library |

Use the hosted indexer's API URL and key for search. An already-running Prowlarr instance could also provide a compatible endpoint. The Newshosting login stays inside SABnzbd. AudioShelf needs the full SABnzbd API key to read queue and history, since the NZB key only allows submission.

## Existing integration points

- [Librarian router](../apps/backend/src/modules/librarian/index.ts) serves the AudiobookBay search and download routes and wires completed torrent imports to the inbox. [AudiobookSearch](../apps/frontend/src/features/librarian/components/AudiobookSearch.tsx) is the existing search UI on `/discover/search`.
- [AcquisitionService](../apps/backend/src/modules/librarian/services/acquisitionService.ts) and [CuratorDb](../apps/backend/src/modules/curator/core/db.ts) already track candidate, transfer, ingest, and Audiobookshelf linkage. The database requires `book_url`, and reconciliation and retry currently assume torrent identifiers and AudiobookBay URLs.
- [TorrentMonitor](../apps/backend/src/modules/librarian/services/torrentMonitor.ts) has path mapping and temporary inbox staging precedents. [IngestRunner](../apps/backend/src/modules/librarian/services/ingestRunner.ts) handles intake planning and library import. The current inbox poller and completion callback both touch the inbox, so the new handoff needs an explicit concurrency and recovery contract.
- [Activity aggregation](../apps/backend/src/modules/curator/core/activityAggregator.ts) and [acquisition pipeline](../apps/backend/src/modules/librarian/services/acquisitionPipeline.ts) both contain qBittorrent-specific download shaping. Saved candidate badges, Activity, pipeline counts, and intake links all need the same acquisition identity and status mapping.

## Implementation sequence

### 1. Settings and read-only search

- Add a Newznab client for one configured endpoint and a SABnzbd client for connection and category checks. Add settings for enablement, endpoint URLs, the SABnzbd category, completed-folder mapping, and separately stored write-only API keys. Follow the existing environment override and Compose pass-through pattern. Report connectivity, authentication, audiobook coverage, and mount readability separately.
- Probe Newznab with `t=caps`. Default to audiobook category `3030` with an explicit override for indexer-specific categories. Use `t=search` with a title and optional author. Use structured `t=book` only where advertised and verified to return audiobooks. Bound query length, pagination, request time, and response size. Handle XML errors in HTTP 200 responses, unsupported capabilities, and rate limits. Disable DTDs and external entity resolution in feed parsing.
- Add a release-search contract alongside the existing AudiobookBay routes. Use opaque release references with a bounded lifetime for the browse-to-grab transition. Return title, provider, protocol, and available size, age and torrent seeders. Preserve source-specific pagination and AudiobookBay challenge handling. Show each provider's failure or rate limit alongside any results returned by the other. Offer All, Usenet, and AudiobookBay filters. Keep separate release editions visible, including narrator and abridgment when the provider supplies them.
- **Acceptance:** Fixture tests cover both sources, source-specific paging, malformed feeds and provider outages. AudiobookBay search and its existing callers continue to operate with Usenet disabled. Browser responses and errors contain no credential-bearing URLs.

### 2. One-click grab and durable SABnzbd tracking

- Extend acquisitions additively with protocol, provider instance, durable release reference, and download-client job ID. Use an explicit migration path for the required legacy `book_url` field, preserving existing URL, hash, candidate, ingest, and library links. Store the Newznab GUID and provider identity server-side for a fresh permitted lookup on retry. Keep signed or credentialed links out of acquisition history and settings snapshots.
- Accept a server-issued release reference on the grab endpoint. Apply librarian permissions and keep settings administration behind the existing administrative boundary. Resolve the NZB server-side using the configured provider and narrowly scoped download/redirect destinations, with time and size limits and no credential forwarding to unapproved origins. Submit the bytes to SABnzbd via multipart `addfile` under a dedicated category such as `audioshelf-audiobooks`. Keep API keys out of responses, logs, WebSocket events, and surfaced upstream errors. The internal SABnzbd or Prowlarr address is an explicit configured service destination.
- Reserve the grab atomically before submitting, using provider plus release identity and an open candidate guard when a candidate exists. Store the returned `nzo_id`, scoped to the client instance, and reconcile against SABnzbd queue and history in a background loop. Use a deterministic submission correlation marker and verify that it survives in queue/history. If a submission times out or the app stops before recording the ID, reconcile first and send ambiguous outcomes to review. A missing or purged history record and an unavailable client have different meanings. Avoid repeat submission from polls or UI refreshes.
- Distinguish queued, downloading, paused, repairing/unpacking, completed, and failed. Apply torrent-specific states and stale-job rules only to torrents. Link retry to the failed step, so a path fix or paused import can resume without grabbing the release again. Show progress and one Activity row per acquisition across downloader and ingest states. Keep each client's snapshot and availability independent so an outage in one client leaves the other visible.
- **Acceptance:** Simulated double clicks and concurrent grabs submit once. Timeout-after-acceptance, restart, long pause, failed repair/unpack, missing history, and unavailable SABnzbd all produce the appropriate state. Existing torrent acquisitions and unlinked torrent rows retain their current Activity behavior.

### 3. Completed-download handoff

- Poll only acquisitions AudioShelf submitted and correlate by exact client job ID and category. Wait for successful SABnzbd post-processing. Resolve the history `storage` path using the configured SABnzbd-to-AudioShelf prefix mapping, then verify canonical containment under the dedicated completed root. Block missing mappings and unreadable paths with an actionable error. Reject symlinks and escapes, including entries inside the copied tree. Allow only supported audiobook files and recognized companion metadata/artwork. Hold mixed-book packs, conflicting editions, and uncertain metadata for existing intake review.
- Review the reusable portions of torrent staging. Use a copy-only SABnzbd handoff from the read-only mount, with a hidden inbox staging directory and atomic publish. Persist a stable, acquisition-specific inbox target before publication and have one ingestion path claim it. Let the inbox poller handle the published directory, or share an atomic claim if the importer also calls intake directly. Resume from a published directory or linked ingest record before attempting another copy. Use existing ingestion, organizer, and rollback contracts. Keep SABnzbd originals and history for recovery during the first release.
- **Acceptance:** Temporary-directory and mocked-client tests cover post-processing still in progress, failed/partial copy, traversal and symlinks, a wrong or missing mount, duplicate and mixed-book review, repeat polling, and restarts before and after inbox publication. A completed test download produces a single ingest item and reaches the library or review. Mark a title as in the library based on final library evidence. Recheck torrent intake and rollback regression cases.

### 4. Homelab validation and rollout

1. Point AudioShelf at the existing SABnzbd container over their shared Docker network. Use the container name and internal port, for example `http://sabnzbd:8080` on `homelab-net`. Check authentication and the Newshosting connection during setup. Keep credentials in the existing secret mechanism.
2. Create an SABnzbd category `audioshelf-audiobooks` with repair/unpack enabled. Put its completed folder under SABnzbd's existing downloads volume, outside AudioShelf's inbox and library. Mount only that completed subdirectory read-only in AudioShelf, alongside its existing qBittorrent mount. For example, map SABnzbd's `/downloads/complete/audioshelf-audiobooks` to AudioShelf's `/usenet-complete`. Check the AudioShelf UID/GID can read completed files. This mount is applied when updating the existing AudioShelf service.
3. Verify authenticated Newznab searches against a few expected titles and confirm that a failure from one source leaves the other usable. Back up AudioShelf data before rolling out a schema migration. With authorization and a disposable inbox and library, grab one public-domain or otherwise authorized audiobook. Restart mid-run, verify one SABnzbd job, one ingest item, and one shelved result, and exercise one deliberate mount or import failure.
4. Enable the integration for the normal library after the smoke test. Document how to disable new Usenet grabs and reconcile active ones. Run repository typecheck, lint, tests and synthetic browser checks before release. Independently review each implementation slice, with specific attention to secrets, idempotency, and filesystem handoff.

## Arr-style automation after the manual flow

Extend the existing Want list with an explicit per-title **Monitor** switch for missing audiobooks. Add an optional schedule and manual Search now. Roll out in preview mode first, reporting which release would be grabbed and what matched. Score title, author and edition confidence before protocol preference. Add profiles for language, abridgment, format, and preferred protocol. Make automatic selection opt-in and require a high-confidence single-book match, a library duplicate check, and a shared in-flight guard across both protocols. Record failed releases with a cooldown and cap attempts. Try an alternate release only after a confirmed failure, with an audit entry identifying why it was chosen. Defer RSS, multiple indexers, author monitoring, and automatic upgrades until the monitored-title flow proves itself.

## References

- [Newshosting NNTP settings](https://support.newshosting.com/kb/article/104-newshosting-nntp-server-information/)
- [Newznab capabilities, searches and categories](https://newznab.readthedocs.io/en/latest/misc/api.html)
- [Prowlarr Newznab-compatible search endpoints](https://wiki.servarr.com/en/prowlarr/search)
- [SABnzbd API](https://sabnzbd.org/wiki/configuration/5.1/api)
- [SABnzbd categories and completed folders](https://sabnzbd.org/wiki/configuration/5.1/categories)
