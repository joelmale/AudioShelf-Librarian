# ABS listener profiles

[Recommendation roadmap](AudioShelf-recommendation-review.md) · [Deployment](deployment.md)

## Implementation handoff

This branch implements the first part of the listener milestone. The listener portal owns local ABS sign-in, the personal library, saved books, votes, editable preferences and a taste-ranked shortlist. A second agent can work independently on the ten-query offline evaluation fixtures and human judgment rubric in `scripts/fixtures/` and `docs/`. Keep real listening data and database snapshots out of Git. Coordinate before changing authentication, the database, listener screens or shared ranking code.

## Enable on a test instance

1. Back up the data directory and use a staging copy. Check that the shared catalog has already synced and that the configured embedding model matches existing book vectors. The existing ABS service credential remains responsible for catalog tasks.
2. Use an HTTPS AudioShelf origin and set `ABS_URL` to the HTTPS base URL of the matching ABS server, including any path prefix. The backend must trust its TLS certificate. Redirects are rejected. Use the same canonical URL across restarts. Changing it selects a new profile namespace.
3. Set `ABS_LISTENER_ENABLED=true` on the AudioShelf service and recreate it. The default is false. Use an ABS server with [local username/password sign-in and the access/refresh token flow](https://github.com/advplyr/audiobookshelf/blob/master/server/Auth.js). SSO-only listener accounts do not have a login flow in this release.
4. **Plan operator access before enabling.** With listener mode on, the original UI, global REST API, MCP and event socket require an OIDC administrator. With `AUTH_ENABLED=false` those management surfaces are unavailable. To retain them, configure `AUTH_ENABLED=true`, `OIDC_ISSUER`, `OIDC_AUDIENCE` and the administrator group. Forward the administrator's own bearer token through a trusted proxy for HTTP and socket upgrades. Never inject a shared operator token into listener traffic. A verified administrator sees the existing interface. Use a separate browser session without operator credentials for listener tests. The health check and separately authenticated ABS webhook retain their existing functions.
5. Open the app and sign in with a local ABS account. The app syncs on sign-in, page load and manual Sync. Sign out before changing accounts on a shared device. To revert, first withdraw listener access at the proxy, restore the original access controls and disable the flag. Disabling the flag leaves profile data in place.

## What stays private

Listener endpoints live under `/api/listener`. The server sends credentials only to the configured upstream and stores no passwords. The browser receives an opaque Secure, HttpOnly, SameSite=Strict cookie. ABS tokens live in server memory for the session. Sessions expire after 12 hours or a backend restart. Run one backend process. Sign-out revokes local access immediately and attempts ABS logout.

SQLite keeps separate profile, progress, session and choice records keyed by the verified ABS user ID and canonical server URL. A rename keeps the same identity. Legacy activity has no verifiable owner and remains outside these profiles. The listener portal never reads shared chat, acquisition, candidate intent or recommendation history. It intersects the active catalog with the current user's [ABS-visible items](https://audiobookshelf.org/docs/documentation/server-management/user-management/) before scoring. An empty result stays empty.

Favorite authors and genres boost exact case-insensitive matches. Avoided genres, rejected books and optionally completed books stay out of picks. Each listener can change or clear a vote in Library. Bookmarks are independent of votes. The existing multi-cluster taste engine uses explicit votes and progress-derived signals. Five distinct positive embedded titles are needed. Without a profile the portal uses the declared preferences and recent additions.

## Verification before rollout

- Use two test ABS accounts with different permissions. Finish a book in one, stop at 20% in the other and sync twice. Check independent progress and opposite votes. Confirm a bookmark and genre preference survive sign-out only for their owner.
- Verify a restricted title never appears in the other account's library or recommendations. Revoke access, retry a bookmark, disable the account and check sign-out and a second tab. Confirm operator routes, socket events and MCP remain inaccessible to listeners.
- Compare picks before and after the fifth positive embedded book. Check that a missing upstream progress array preserves the previous snapshot. Confirm the operator can continue catalog sync.
- Pending work includes live validation, scheduled offline sync with separate consent, per-listener Desk conversations, Scout external suggestions, and long-term ranking evaluation. The portal currently works on mirrored library titles only. It reads the latest session page and uses the verified progress snapshot for taste. It requests visible library IDs on each shelf action. Measure latency on larger libraries before introducing any permission cache.
