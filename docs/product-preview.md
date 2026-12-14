# AudioShelf sample preview

Use the preview to run the browser checks in the product plan with a disposable sample library. All application requests are handled by the local fixture harness. The preview starts on an ephemeral loopback port and uses a temporary browser context with sample data.

## Start and reset

Build the frontend with `npm run build`. Set up the separate Playwright installation once. The following commands use PowerShell.

```powershell
$env:PLAYWRIGHT_PACKAGE_DIR = Join-Path $env:TEMP "audioshelf-preview-playwright"
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $env:PLAYWRIGHT_PACKAGE_DIR "browsers"
npm install --prefix $env:PLAYWRIGHT_PACKAGE_DIR --save-exact playwright@1.65.2
npx --prefix $env:PLAYWRIGHT_PACKAGE_DIR playwright install chromium
npm run ui:browser -- --phase p6 --preview
```

Open **Sample data · Preview controls** in the lower-right corner of the browser window. **Reset sample** clears the fixture's in-memory changes and browser storage, then returns to Charts. **Reload sample** simulates reopening the page and keeps fixture changes until reset. Close the preview tab to end the session. On Linux, include `--with-deps` when installing Chromium and use a desktop session for the preview window.

## Phases 0–3 sample walkthrough

1. On Charts, find **The Signal: A Novel (Unabridged)**. In Saved find **The Signal**, choose **Find**, and select **Download via qBittorrent**. Confirm the preview says **Download sent**.
2. In Activity, locate the failed **The Lantern Atlas** transfer and the **The River Observatory** and **The Quiet Meridian** holds. Open **The River Observatory**, inspect the destination, and cancel. Under **Diagnostics & History**, open the sample batch's Undo confirmation, check both titles, and cancel.
3. Choose **Partially imported pack**, open `/scout/intake` on the same local origin, then choose **Review Nursery Crime** in Inbox overview. Eight books are complete. Choose **Retry Volume 9**. Reload the sample and reopen the pack. Nine books should be imported and Volume 10 should still be held for changed audio.
4. In Activity, select **Audiobookshelf disabled**. The sample import should say **Imported** with no listing action.
5. Select **Audiobookshelf listing delayed**. The completed import for **The Signal** reports that the sample lookup is unavailable. Choose **Check again** twice. The sample lookup succeeds on the second attempt. Open the verified item through **Open in Audiobookshelf**, then check the result in Saved.
6. Reset the sample. Confirm the original examples return and Saved offers **Find** again.

The scenario controls supply UI examples. Use the isolated backend checks for file writes, restart, retry and real API behavior. Record the candidate revision, scenario, elapsed time to the first successful action and any wrong turns in the phase acceptance notes. See the [implementation plan](product-implementation-plan.md).
