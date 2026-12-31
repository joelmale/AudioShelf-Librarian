import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CuratorDb } from "../../curator/core/db.js";
import { AcquisitionService } from "./acquisitionService.js";
import { COLLECTION_REVIEW_REASON } from "./audioLayout.js";
import type { AudiobookBayService } from "./audiobookbay.js";
import type { QBittorrentService, QbitTorrent } from "./qbittorrent.js";
import type { IngestJobItem } from "../ingestStore.js";
import type { OrganizationAction } from "@audioshelf/shared";

describe("AcquisitionService", () => {
  let tmpDir: string;
  let db: CuratorDb;
  let mockAbb: Partial<AudiobookBayService>;
  let mockQbt: Partial<QBittorrentService>;
  let service: AcquisitionService;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "audioshelf-acq-test-"));
    const dbPath = path.join(tmpDir, "test-curator.db");
    db = new CuratorDb(dbPath);

    mockAbb = {
      getMagnetLink: vi.fn().mockResolvedValue(
        "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=The+Way+of+Kings&tr=http%3A%2F%2Ftracker.example.com"
      ),
    };

    mockQbt = {
      addMagnetLink: vi.fn().mockResolvedValue(undefined),
      getTorrents: vi.fn().mockResolvedValue([]),
    };

    service = new AcquisitionService(
      db,
      mockAbb as AudiobookBayService,
      mockQbt as QBittorrentService
    );
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("creates a new acquisition, extracts hash from magnet URL, and sends to qBittorrent", async () => {
    const result = await service.startAcquisition({
      bookUrl: "https://audiobookbay.is/audio-books/the-way-of-kings/",
      candidateId: "cand_123",
      editionTitle: "The Way of Kings (Unabridged)",
    });

    expect(result.duplicate).toBe(false);
    expect(result.acquisition.id).toMatch(/^acq_/);
    expect(result.acquisition.candidateId).toBe("cand_123");
    expect(result.acquisition.editionTitle).toBe("The Way of Kings (Unabridged)");
    expect(result.acquisition.torrentHash).toBe("0123456789abcdef0123456789abcdef01234567");
    expect(result.acquisition.status).toBe("downloading");

    expect(mockAbb.getMagnetLink).toHaveBeenCalledWith(
      "https://audiobookbay.is/audio-books/the-way-of-kings/"
    );
    expect(mockQbt.addMagnetLink).toHaveBeenCalled();

    // Verify stored in DB
    const fetched = db.getAcquisition(result.acquisition.id);
    expect(fetched).not.toBeNull();
    expect(fetched?.status).toBe("downloading");
    expect(fetched?.torrentHash).toBe("0123456789abcdef0123456789abcdef01234567");
  });

  it("deduplicates in-flight acquisition requests idempotently", async () => {
    const first = await service.startAcquisition({
      bookUrl: "https://audiobookbay.is/audio-books/the-way-of-kings/",
      candidateId: "cand_123",
      editionTitle: "The Way of Kings",
    });
    expect(first.duplicate).toBe(false);

    // Second request with same candidateId / bookUrl
    const second = await service.startAcquisition({
      bookUrl: "https://audiobookbay.is/audio-books/the-way-of-kings/",
      candidateId: "cand_123",
      editionTitle: "The Way of Kings",
    });

    expect(second.duplicate).toBe(true);
    expect(second.acquisition.id).toBe(first.acquisition.id);
    // Magnet link / qBt should not have been called a second time
    expect(mockAbb.getMagnetLink).toHaveBeenCalledTimes(1);
    expect(mockQbt.addMagnetLink).toHaveBeenCalledTimes(1);
  });

  it("handles qBittorrent timeout/error safely by transitioning to needs_confirmation", async () => {
    mockQbt.addMagnetLink = vi.fn().mockRejectedValue(new Error("qBittorrent connection timed out"));

    const result = await service.startAcquisition({
      bookUrl: "https://audiobookbay.is/audio-books/words-of-radiance/",
      candidateId: "cand_456",
      editionTitle: "Words of Radiance",
    });

    expect(result.duplicate).toBe(false);
    expect(result.error).toContain("qBittorrent connection timed out");
    expect(result.acquisition.status).toBe("needs_confirmation");
    expect(result.acquisition.detail).toContain("qBittorrent submission failed");

    const fetched = db.getAcquisition(result.acquisition.id);
    expect(fetched?.status).toBe("needs_confirmation");
    await service.retryAcquisition(result.acquisition.id);
    const second = await service.startAcquisition({
      bookUrl: result.acquisition.bookUrl, candidateId: "cand_456", editionTitle: "Words of Radiance",
    });
    expect(second.duplicate).toBe(true);
    expect(mockQbt.addMagnetLink).toHaveBeenCalledTimes(1);
  });

  it("handles AudiobookBay resolution failure safely by transitioning to failed", async () => {
    mockAbb.getMagnetLink = vi.fn().mockRejectedValue(new Error("Page not found"));

    const result = await service.startAcquisition({
      bookUrl: "https://audiobookbay.is/audio-books/missing-book/",
      candidateId: "cand_789",
      editionTitle: "Missing Book",
    });

    expect(result.duplicate).toBe(false);
    expect(result.error).toContain("Page not found");
    expect(result.acquisition.status).toBe("failed");
    expect(result.acquisition.detail).toContain("Source resolution failed");
  });

  it("reconciles live progress from qBittorrent torrents", async () => {
    const { acquisition } = await service.startAcquisition({
      bookUrl: "https://audiobookbay.is/audio-books/oathbringer/",
      candidateId: "cand_oath",
      editionTitle: "Oathbringer",
    });

    const torrents: QbitTorrent[] = [
      {
        hash: "0123456789abcdef0123456789abcdef01234567",
        name: "Oathbringer M4B",
        progress: 0.654,
        state: "downloading",
        save_path: "/downloads",
        eta: 120,
        dlspeed: 2.5 * 1024 * 1024,
        size: 1000000000,
      },
    ];

    service.reconcileTorrents(torrents);

    const updated = db.getAcquisition(acquisition.id);
    expect(updated?.progress).toBe(65);
    expect(updated?.detail).toBe("2.5 MB/s");
    expect(updated?.status).toBe("downloading");
  });

  it("transitions to importing when torrent is imported into inbox", async () => {
    const { acquisition } = await service.startAcquisition({
      bookUrl: "https://audiobookbay.is/audio-books/rhythm-of-war/",
      candidateId: "cand_row",
      editionTitle: "Rhythm of War",
    });

    const torrent: QbitTorrent = {
      hash: "0123456789abcdef0123456789abcdef01234567",
      name: "Rhythm of War",
      progress: 1.0,
      state: "uploading",
      save_path: "/downloads",
      eta: 0,
      dlspeed: 0,
      size: 1200000000,
    };

    service.onTorrentImported("/inbox/Rhythm of War", torrent);

    const updated = db.getAcquisition(acquisition.id);
    expect(updated?.status).toBe("importing");
    expect(updated?.inboxPath).toBe("/inbox/Rhythm of War");
    expect(updated?.progress).toBe(100);
  });

  it("transitions to shelved when ingest item completes with Audiobookshelf ID", async () => {
    const { acquisition } = await service.startAcquisition({
      bookUrl: "https://audiobookbay.is/audio-books/wind-and-truth/",
      candidateId: "cand_wat",
      editionTitle: "Wind and Truth",
    });

    const torrent: QbitTorrent = {
      hash: "0123456789abcdef0123456789abcdef01234567",
      name: "Wind and Truth",
      progress: 1.0,
      state: "uploading",
      save_path: "/downloads",
      eta: 0,
      dlspeed: 0,
      size: 1200000000,
    };

    service.onTorrentImported("/inbox/Wind and Truth", torrent);

    const ingestItem: IngestJobItem = {
      id: "item_ingest_123",
      jobId: "job_1",
      state: "complete",
      action: {
        action_type: "move",
        source_path: "/inbox/Wind and Truth",
        target_path: "/library/Brandon Sanderson/Wind and Truth",
        reason: "Imported from completed torrent",
        executed: true,
        success: true,
        book: { title: "Wind and Truth" },
      } as OrganizationAction,
      attempts: 1,
      error: null,
      absItemId: "abs_book_777",
      updatedAt: Date.now(),
    };

    service.onIngestItemUpdated(ingestItem);

    const updated = db.getAcquisition(acquisition.id);
    expect(updated?.status).toBe("shelved");
    expect(updated?.absItemId).toBe("abs_book_777");
    expect(updated?.ingestItemId).toBe("item_ingest_123");
    expect(updated?.detail).toBe("Imported · listing unknown");
  });

  it("retries a failed acquisition cleanly", async () => {
    mockAbb.getMagnetLink = vi.fn().mockRejectedValueOnce(new Error("Transient network drop"));

    const initial = await service.startAcquisition({
      bookUrl: "https://audiobookbay.is/audio-books/elantris/",
      candidateId: "cand_elantris",
      editionTitle: "Elantris",
    });
    expect(initial.acquisition.status).toBe("failed");

    // Fix ABB mock for retry
    mockAbb.getMagnetLink = vi.fn().mockResolvedValueOnce(
      "magnet:?xt=urn:btih:aabbccddeeff00112233445566778899aabbccdd&dn=Elantris"
    );

    const retried = await service.retryAcquisition(initial.acquisition.id);
    expect(retried).not.toBeNull();
    expect(retried?.status).toBe("downloading");
    expect(retried?.torrentHash).toBe("aabbccddeeff00112233445566778899aabbccdd");
  });

  describe("acquisitions that no event would advance", () => {
    const HASH = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
    const INBOX = "/inbox/Bobiverse";

    const seed = (status: "seeding" | "importing" | "downloading" | "requested", inboxPath: string | null = null) =>
      db.createAcquisition({
        id: "acq_stuck",
        candidateId: null,
        editionTitle: "Bobiverse",
        bookUrl: "https://abb.example/bobiverse",
        source: "audiobookbay",
        torrentHash: HASH,
        torrentName: "Bobiverse",
        inboxPath,
        status,
        progress: 100,
        detail: "stalledUP",
        ingestJobId: null,
        ingestItemId: null,
        absItemId: null,
      });

    const ingestItem = (state: IngestJobItem["state"], actionType: OrganizationAction["action_type"], extra: Partial<IngestJobItem> = {}): IngestJobItem => ({
      id: "item_1",
      jobId: "job_1",
      state,
      action: {
        action_type: actionType,
        source_path: INBOX,
        target_path: "/library/Bobiverse",
        reason: actionType === "duplicate" ? "Duplicate of 'Bobiverse' in the target directory" : "Clean move",
        executed: false,
        success: false,
        book: { title: "Bobiverse" },
      } as OrganizationAction,
      attempts: 0,
      error: null,
      absItemId: null,
      updatedAt: Date.now(),
      ...extra,
    });

    const importing = () => {
      seed("seeding");
      service.onTorrentImported(INBOX, { hash: HASH, name: "Bobiverse" } as QbitTorrent);
    };

    it("moves to needs_review with the reason when intake holds the book as a duplicate", () => {
      importing();
      service.onIngestItemUpdated(ingestItem("discovered", "duplicate"));

      const acq = db.getAcquisition("acq_stuck");
      expect(acq?.status).toBe("needs_review");
      expect(acq?.detail).toContain("Duplicate");
      expect(acq?.ingestItemId).toBe("item_1");
    });

    it("repairs a missed pack Undo notification after restart without reopening a different request", () => {
      importing();
      const parent = ingestItem("discovered", "error");
      parent.action.reason = COLLECTION_REVIEW_REASON;
      service.onCollectionProgress(parent, {
        imported: 2, held: 0, failed: 0, remaining: 0, unassigned: 0, incomplete: false,
      });
      expect(db.getAcquisition("acq_stuck")?.status).toBe("shelved");
      expect(service.sweepStuck([{ ...parent, id: "unrelated" }])).toBe(0);
      expect(service.sweepStuck([parent])).toBe(1);
      expect(db.getAcquisition("acq_stuck")).toMatchObject({ status: "needs_review", ingestItemId: parent.id });
      expect(service.sweepStuck([parent])).toBe(0);
    });

    it("links recovery and Undo by exact item, even when another book reuses the inbox path", () => {
      importing();
      service.onIngestItemUpdated(ingestItem("failed", "move"));
      service.onIngestItemUpdated(ingestItem("complete", "move", { id: "different" }));
      expect(db.getAcquisition("acq_stuck")?.status).toBe("failed");
      service.onIngestItemUpdated(ingestItem("staging", "move"));
      service.onIngestItemUpdated(ingestItem("complete", "move", { absItemId: "matched" }));
      service.onIngestItemUpdated(ingestItem("discarded", "move", { id: "different" }));
      expect(db.getAcquisition("acq_stuck")).toMatchObject({ status: "shelved", absItemId: "matched" });
      service.onIngestItemUpdated(ingestItem("discarded", "move"));
      expect(db.getAcquisition("acq_stuck")).toMatchObject({ status: "dismissed", absItemId: null });
    });

    it("blocks another submission from Search when an import failed after transfer", async () => {
      importing();
      service.onIngestItemUpdated(ingestItem("failed", "move"));
      const { bookUrl } = db.getAcquisition("acq_stuck")!;
      expect((await service.startAcquisition({ bookUrl })).duplicate).toBe(true);
      expect(mockQbt.addMagnetLink).not.toHaveBeenCalled();
    });

    it("keeps a clean move as processing instead of flagging it", () => {
      importing();
      service.onIngestItemUpdated(ingestItem("discovered", "move"));
      expect(db.getAcquisition("acq_stuck")?.status).toBe("processing");
    });

    it("resolves to dismissed when the held item is discarded, and a later event cannot reopen it", () => {
      importing();
      service.onIngestItemUpdated(ingestItem("discovered", "duplicate"));
      service.onIngestItemUpdated(ingestItem("discarded", "duplicate"));
      expect(db.getAcquisition("acq_stuck")?.status).toBe("dismissed");

      service.onIngestItemUpdated(ingestItem("staging", "move"));
      expect(db.getAcquisition("acq_stuck")?.status).toBe("dismissed");
    });

    it("records why a finished download cannot be imported, and clears nothing once imported", () => {
      seed("seeding");
      service.onImportBlocked(HASH, "Inbox destination already exists: /inbox/Bobiverse");
      const blocked = db.getAcquisition("acq_stuck");
      expect(blocked?.status).toBe("needs_review");
      expect(blocked?.detail).toContain("Inbox destination already exists");

      service.onTorrentImported(INBOX, { hash: HASH, name: "Bobiverse" } as QbitTorrent);
      expect(db.getAcquisition("acq_stuck")?.status).toBe("importing");
    });

    it("ignores a blocked report for an acquisition that already finished", () => {
      seed("seeding");
      db.updateAcquisition("acq_stuck", { status: "shelved" });
      service.onImportBlocked(HASH, "path not visible");
      expect(db.getAcquisition("acq_stuck")?.status).toBe("shelved");
    });

    it("flags an acquisition whose inbox processing crashed", () => {
      importing();
      service.onInboxProcessingFailed(INBOX, "ABS library fetch failed");
      const acq = db.getAcquisition("acq_stuck");
      expect(acq?.status).toBe("needs_review");
      expect(acq?.detail).toContain("ABS library fetch failed");
    });

    it("sweep repairs a row stranded before ingest events were wired, using the ingest item's real state", () => {
      importing();
      const changed = service.sweepStuck([ingestItem("discarded", "duplicate")]);
      expect(changed).toBe(1);
      expect(db.getAcquisition("acq_stuck")?.status).toBe("dismissed");
    });

    it("sweep flags a silent acquisition only after the stale threshold", () => {
      seed("seeding");
      const updatedAt = db.getAcquisition("acq_stuck")!.updatedAt;

      expect(service.sweepStuck([], updatedAt + 60_000, 15 * 60_000)).toBe(0);
      expect(db.getAcquisition("acq_stuck")?.status).toBe("seeding");

      expect(service.sweepStuck([], updatedAt + 16 * 60_000, 15 * 60_000)).toBe(1);
      const acq = db.getAcquisition("acq_stuck");
      expect(acq?.status).toBe("needs_review");
      expect(acq?.detail).toContain("not imported");
    });

    it("flags a download that vanished from qBittorrent, but not a fresh one", () => {
      seed("downloading");
      const updatedAt = db.getAcquisition("acq_stuck")!.updatedAt;

      service.reconcileTorrents([], updatedAt + 60_000);
      expect(db.getAcquisition("acq_stuck")?.status).toBe("downloading");

      service.reconcileTorrents([], updatedAt + 11 * 60_000);
      const acq = db.getAcquisition("acq_stuck");
      expect(acq?.status).toBe("needs_review");
      expect(acq?.detail).toContain("no longer in qBittorrent");
    });

    it("sweep flags a request that never reached qBittorrent", () => {
      seed("requested");
      const updatedAt = db.getAcquisition("acq_stuck")!.updatedAt;
      expect(service.sweepStuck([], updatedAt + 16 * 60_000, 15 * 60_000)).toBe(1);
      const acq = db.getAcquisition("acq_stuck");
      expect(acq?.status).toBe("needs_review");
      expect(acq?.detail).toContain("never reached qBittorrent");
    });

    it("sweep leaves an item that is genuinely mid-import alone", () => {
      importing();
      service.onIngestItemUpdated(ingestItem("staging", "move"));
      const updatedAt = db.getAcquisition("acq_stuck")!.updatedAt;
      expect(service.sweepStuck([ingestItem("staging", "move")], updatedAt + 60_000, 15 * 60_000)).toBe(0);
      expect(db.getAcquisition("acq_stuck")?.status).toBe("processing");
    });

    it("dismissing is terminal and allows the same book to be requested again", async () => {
      const first = await service.startAcquisition({ bookUrl: "https://abb.example/x", candidateId: "cand_x", editionTitle: "X" });
      expect(service.dismissAcquisition(first.acquisition.id)).toBe(true);
      expect(db.getAcquisition(first.acquisition.id)?.status).toBe("dismissed");

      const again = await service.startAcquisition({ bookUrl: "https://abb.example/x", candidateId: "cand_x", editionTitle: "X" });
      expect(again.duplicate).toBe(false);
      expect(again.acquisition.id).not.toBe(first.acquisition.id);
    });
  });

  describe("hybrid BitTorrent v1/v2 torrents", () => {
    const V1 = "ff40c8897beec31bfc9fefbc78d1049e05654783";
    const V2_FULL = "0acc127f08a08419951eb227bdf75d731a4d779d112233445566778899aabbcc";
    const V2_TRUNC = V2_FULL.slice(0, 40);

    const makeHybridTorrent = (overrides: Partial<QbitTorrent> = {}): QbitTorrent => ({
      hash: V2_TRUNC,
      infohash_v1: V1,
      infohash_v2: V2_FULL,
      name: "Bimbos of the Death Sun",
      progress: 0.42,
      state: "downloading",
      save_path: "/downloads",
      eta: 60,
      dlspeed: 1.5 * 1024 * 1024,
      size: 85_000_000,
      ...overrides,
    });

    it("matches downloading hybrid torrent via infohash_v1 and canonicalizes torrentHash", async () => {
      mockAbb.getMagnetLink = vi.fn().mockResolvedValue(
        `magnet:?xt=urn:btih:${V1}&dn=Bimbos`,
      );
      const { acquisition } = await service.startAcquisition({
        bookUrl: "https://audiobookbay.lu/abss/bimbos/",
        editionTitle: "Bimbos of the Death Sun",
      });

      service.reconcileTorrents([makeHybridTorrent()]);

      const updated = db.getAcquisition(acquisition.id);
      expect(updated?.status).toBe("downloading");
      expect(updated?.progress).toBe(42);
      expect(updated?.detail).toBe("1.5 MB/s");
      expect(updated?.torrentName).toBe("Bimbos of the Death Sun");
      expect(updated?.torrentHash).toBe(V2_TRUNC);
    });

    it("correlates fast-completing hybrid torrent import and shelving without false missing-torrent review", async () => {
      mockAbb.getMagnetLink = vi.fn().mockResolvedValue(
        `magnet:?xt=urn:btih:${V1}&dn=Bimbos`,
      );
      const { acquisition } = await service.startAcquisition({
        bookUrl: "https://audiobookbay.lu/abss/bimbos-fast/",
        editionTitle: "Bimbos of the Death Sun",
      });

      const inboxPath = "/inbox/Bimbos of the Death Sun.m4b";
      service.onTorrentImported(inboxPath, makeHybridTorrent({ progress: 1, state: "stalledUP", dlspeed: 0 }));

      const importing = db.getAcquisition(acquisition.id);
      expect(importing?.status).toBe("importing");
      expect(importing?.inboxPath).toBe(inboxPath);
      expect(importing?.torrentHash).toBe(V2_TRUNC);
      expect(importing?.torrentName).toBe("Bimbos of the Death Sun");

      service.onIngestItemUpdated({
        id: "ing_bimbos",
        jobId: "job_bimbos",
        state: "complete",
        action: {
          action_type: "move",
          source_path: inboxPath,
          target_path: "/audiobooks/libraries/Main/Sharyn McCrumb/Bimbos of the Death Sun.m4b",
          reason: "Organize into author structure",
          executed: true,
          success: true,
          book: { title: "Bimbos of the Death Sun" },
        } as OrganizationAction,
        attempts: 1,
        error: null,
        absItemId: "abs_bimbos",
        updatedAt: Date.now(),
      });

      const shelved = db.getAcquisition(acquisition.id);
      expect(shelved?.status).toBe("shelved");
      expect(shelved?.absItemId).toBe("abs_bimbos");

      // Subsequent empty reconcile past MISSING_TORRENT_MS must not regress it.
      service.reconcileTorrents([], Date.now() + 20 * 60 * 1000);
      expect(db.getAcquisition(acquisition.id)?.status).toBe("shelved");
    });

    it("records blocked hybrid torrent via infohash_v1 and syncs canonical hash", async () => {
      mockAbb.getMagnetLink = vi.fn().mockResolvedValue(
        `magnet:?xt=urn:btih:${V1}&dn=Bimbos`,
      );
      const { acquisition } = await service.startAcquisition({
        bookUrl: "https://audiobookbay.lu/abss/bimbos-blocked/",
        editionTitle: "Bimbos of the Death Sun",
      });

      const hybrid = makeHybridTorrent({ progress: 1, state: "stalledUP", dlspeed: 0 });
      service.onImportBlocked(hybrid, "Inbox destination already exists");

      const blocked = db.getAcquisition(acquisition.id);
      expect(blocked?.status).toBe("needs_review");
      expect(blocked?.detail).toContain("Inbox destination already exists");
      expect(blocked?.torrentHash).toBe(V2_TRUNC);
      expect(blocked?.torrentName).toBe("Bimbos of the Death Sun");

      // Repeat call with identical state should be a no-op.
      const prevUpdatedAt = blocked?.updatedAt;
      service.onImportBlocked(hybrid, "Inbox destination already exists");
      expect(db.getAcquisition(acquisition.id)?.updatedAt).toBe(prevUpdatedAt);
    });
  });
});
