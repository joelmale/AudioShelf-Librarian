import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseBlob } from "music-metadata";
import type { Book, OrganizationAction } from "@audioshelf/shared";
import { IngestStore } from "../ingestStore.js";
import { IngestRunner, placeholderAction } from "./ingestRunner.js";
import { COLLECTION_REVIEW_REASON } from "./audioLayout.js";
import { COLLECTION_STAGING, CollectionConflict, CollectionReview } from "./collectionReview.js";
import { verifyConvertedCollectionAudio } from "./collectionConversion.js";

vi.mock("music-metadata", async importOriginal => {
  const actual = await importOriginal<typeof import("music-metadata")>();
  return { ...actual, parseBlob: vi.fn(actual.parseBlob) };
});

vi.mock("./collectionConversion.js", () => ({ verifyConvertedCollectionAudio: vi.fn() }));

let sandbox: string;
let inbox: string;
let library: string;
let source: string;
let store: IngestStore;
let database: string;
const first = { title: "First book", author: "Author", files: ["First/02.mp3", "First/01.mp3"] };
const second = { title: "Second book", author: "Author", files: ["Second/01.mp3"] };

async function fixture(relative: string, contents = "audio"): Promise<void> {
  const target = path.join(source, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, contents);
}

async function numberedTrackFixture() {
  const files = [];
  for (let i = 1; i <= 4; i += 1) {
    const filename = "Numbered/00" + i + " - Author - Numbered Book.mp3";
    files.push(filename);
    await fixture(filename, JSON.stringify({ album: "Numbered Book", artist: "Author",
      albumartist: "Author " + (i <= 2 ? 1 : 2), title: "Numbered Book " + i + "-4", track: { no: i } }));
  }
  let recognizeSections = false;
  vi.mocked(parseBlob).mockImplementation(async blob => {
    const common = JSON.parse(new TextDecoder().decode(await blob.slice().arrayBuffer()));
    if (!recognizeSections) delete common.artist;
    return { common, format: { duration: 300, tagTypes: [], trackInfo: [] }, native: {}, quality: { warnings: [] } };
  });
  return { files, useNumberedAlbums: () => { recognizeSections = true; } };
}

function harness(execute = async (action: OrganizationAction) => {
  await fs.rename(action.source_path, action.target_path);
  action.success = true;
}, duplicate?: { title: string; target: string }) {
  const executeAction = vi.fn(execute);
  const scan = vi.fn(async (stage: string): Promise<Book> => ({
    title: "Unknown Title",
    authors: [],
    source_path: stage,
    audio_files: (await fs.readdir(stage)).filter(name => name.endsWith(".mp3")).map(name => path.join(stage, name)),
    metadata_source: "filename",
    confidence_score: 0,
    needs_processing: true,
    is_series: false,
  }));
  const runner = new IngestRunner({
    ingestStore: store,
    executeAction,
    journal: {
      addBatch: () => "batch", getBatchActions: () => null,
      updateBatch: () => undefined, removeBatch: () => undefined,
    },
    resolveInAbs: async itemId => { store.transitionItem(itemId, "complete"); },
  });
  const review = new CollectionReview({
    store, runner, scan,
    organize: async (book) => ({
      book, source_path: book.source_path, target_path: path.join(library, book.title),
      action_type: book.title === duplicate?.title ? "duplicate" : "move",
      duplicatePath: book.title === duplicate?.title ? duplicate?.target : undefined,
      reason: "match check", executed: false, success: false,
    }),
    inbox: () => inbox, library: () => library,
  });
  return { review, executeAction, scan };
}

beforeEach(async () => {
  vi.mocked(parseBlob).mockReset();
  vi.mocked(verifyConvertedCollectionAudio).mockReset().mockResolvedValue(false);
  sandbox = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "collection-review-")));
  inbox = path.join(sandbox, "inbox");
  source = path.join(inbox, "Collection");
  library = path.join(sandbox, "library");
  await fs.mkdir(library);
  await fixture("First/01.mp3", "first track");
  await fixture("First/02.mp3", "second track");
  await fixture("Second/01.mp3");
  database = path.join(sandbox, "ingest.db");
  store = new IngestStore(database);
});

afterEach(async () => {
  store.close();
  await fs.rm(sandbox, { recursive: true, force: true });
});

describe("collection import review", () => {
  it("offers corroborated narrated groups for selection only after duplicate checks and never unattended", async () => {
    vi.mocked(parseBlob).mockImplementation(async blob => ({
      common: JSON.parse(new TextDecoder().decode(await blob.slice().arrayBuffer())),
      format: { duration: 2000, tagTypes: [], trackInfo: [] }, native: {}, quality: { warnings: [] },
    }));
    const folder = "A Walk by Writer (1999) Read by Reader";
    const files = [1, 2].map(n => folder + "/A Walk " + n + ".mp3");
    for (const file of files) await fixture(file, JSON.stringify({ album: "A Walk", artist: "Writer" }));
    const { review, executeAction } = harness();
    const unavailable = await review.preview(source, undefined, false);
    expect(unavailable.candidates.find(c => c.title === "A Walk")?.batchReady).toBe(false);
    const duplicate = harness(undefined, { title: "A Walk", target: path.join(library, "A Walk") });
    expect((await duplicate.review.preview(source)).candidates.find(c => c.title === "A Walk"))
      .toMatchObject({ batchReady: false, duplicate: "match check" });
    const preview = await review.approve(source, null, null);
    expect(executeAction).not.toHaveBeenCalled();
    expect(preview.candidates.find(c => c.title === "A Walk")).toMatchObject({ batchReady: true, ready: false, files });
    await expect(review.approve(source, preview.fingerprint, [{ title: "A Walk", author: "Writer", files: files.slice(1) }]))
      .rejects.toThrow("Keep all tracks");
    expect(executeAction).not.toHaveBeenCalled();
    const result = await review.approve(source, preview.fingerprint, [{ title: "A Walk", author: "Writer", files }]);
    expect(result.counts.imported).toBe(1);
    expect(result.candidates.find(c => c.title === "A Walk")?.batchReady).toBe(false);
    expect(executeAction.mock.calls[0][0].book).toMatchObject({ authors: ["Writer"], narrator: "Reader" });
  });

  it("allows a verified conversion only with the current source fingerprint and import receipt", async () => {
    const { review } = harness();
    const preview = await review.preview(source);
    await review.approve(source, preview.fingerprint, [first, second]);
    const expected = await review.cleanupCoverage(source);
    expect(expected.blockers).toEqual([]);
    expect(verifyConvertedCollectionAudio).not.toHaveBeenCalled();

    const directory = path.join(library, first.title);
    await fs.unlink(path.join(directory, "00001 - 02.mp3"));
    await fs.unlink(path.join(directory, "00002 - 01.mp3"));
    await fs.writeFile(path.join(directory, "Converted.m4b"), "converted audio");
    expect((await review.cleanupCoverage(source)).blockers).toEqual([
      expect.stringMatching(/imported library copy/),
    ]);
    vi.mocked(verifyConvertedCollectionAudio).mockResolvedValue(true);
    expect((await review.cleanupCoverage(source)).blockers).toEqual([]);
    expect(verifyConvertedCollectionAudio).toHaveBeenLastCalledWith(expect.objectContaining({
      source, target: directory, library, tracks: first.files.map(file => expect.objectContaining({ path: file })),
    }));

    vi.mocked(verifyConvertedCollectionAudio).mockClear();
    const receipt = path.join(directory, ".audioshelf-collection-receipt");
    const receiptContents = await fs.readFile(receipt);
    await fs.unlink(receipt);
    expect((await review.cleanupCoverage(source)).blockers).toEqual([
      expect.stringMatching(/imported library copy/),
    ]);
    expect(verifyConvertedCollectionAudio).not.toHaveBeenCalled();

    await fs.writeFile(receipt, receiptContents);
    await fixture(first.files[0], "changed original");
    expect((await review.cleanupCoverage(source)).blockers).toEqual([
      expect.stringMatching(/imported library copy/),
    ]);
    expect(verifyConvertedCollectionAudio).not.toHaveBeenCalled();
  });

  it("keeps a restored collection ledger separate from later folders and superseded hold records", async () => {
    const reason = "collection review";
    const original = store.addItem(store.create(source), placeholderAction(source, reason));
    const alternate = store.addItem(store.create(source), placeholderAction(source, reason));
    store.transitionItem(original, "complete");
    store.writeCollection(source, '{"groups":[]}');
    store.bindArchiveToSource(source, original, reason);
    const moved = path.join(sandbox, "archived");
    await fs.rename(source, moved);
    await fs.mkdir(source);
    expect(store.readCollection(source)).toBeUndefined();
    expect(store.hasActiveJobForTarget(source)).toBe(false);
    expect(store.pendingReviewItems()).toEqual([]);
    expect(store.isCurrentCollectionParent(store.getItem(alternate)!)).toBe(false);
    await fs.rmdir(source);
    await fs.rename(moved, source);
    expect(store.readCollection(source)).toBe('{"groups":[]}');
    expect(store.isCurrentCollectionParent(store.getItem(original)!)).toBe(true);
    expect(store.isCurrentCollectionParent(store.getItem(alternate)!)).toBe(false);
  });

  it("verifies a confirmed retained library edition backed by a single audio file", async () => {
    const initial = await harness().review.preview(source);
    const candidate = initial.candidates.find(book => book.files.includes(second.files[0]))!;
    const target = path.join(library, "Retained edition.m4b");
    await fs.writeFile(target, "retained single-file audio");
    const { review } = harness(undefined, { title: candidate.title, target });
    const preview = await review.preview(source);
    await review.decide(source, preview.fingerprint, [{
      id: candidate.id, outcome: "keep", token: preview.candidates.find(book => book.id === candidate.id)?.decisionToken,
    }]);
    await review.approve(source, preview.fingerprint, [first]);
    expect(await review.cleanupCoverage(source)).toMatchObject({ blockers: [], duplicateBooks: 1 });
  });

  it("records confirmed duplicates without importing and verifies the actual imported and retained folders", async () => {
    const initial = await harness().review.preview(source);
    const candidate = initial.candidates.find(book => book.files.includes(second.files[0]))!;
    const target = path.join(library, "Retained edition");
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, "existing.mp3"), "retained audio");
    const { review, executeAction } = harness(undefined, { title: candidate.title, target });
    const prior = await review.preview(source);
    await expect(review.decide(source, "stale", [{ id: candidate.id, outcome: "keep" }])).rejects.toThrow("Refresh");
    const decisionToken = prior.candidates.find(item => item.id === candidate.id)?.decisionToken;
    await expect(review.decide(source, prior.fingerprint, [{ id: candidate.id, outcome: "keep", token: "another match" }])).rejects.toThrow("match changed");
    const saved = await review.decide(source, prior.fingerprint, [{ id: candidate.id, outcome: "keep", token: decisionToken }]);
    expect(saved.resolvedDuplicates).toEqual([expect.objectContaining({ files: candidate.files })]);
    expect(executeAction).not.toHaveBeenCalled();
    await expect(review.approve(source, saved.fingerprint, [second])).rejects.toThrow("unresolved book");
    await review.approve(source, saved.fingerprint, [first]);
    expect(await review.cleanupCoverage(source)).toMatchObject({ importedBooks: 1, duplicateBooks: 1, blockers: [] });
    await fs.writeFile(path.join(target, "existing.mp3"), "replacement audio");
    expect((await review.cleanupCoverage(source)).blockers).toEqual([expect.stringMatching(/retained library copy/)]);
    await fs.unlink(path.join(library, first.title, "00001 - 02.mp3"));
    expect((await review.cleanupCoverage(source)).blockers).toEqual([
      expect.stringMatching(/imported library copy/), expect.stringMatching(/retained library copy/),
    ]);
    await fixture(second.files[0], "different source");
    expect((await review.preview(source)).resolvedDuplicates).toEqual([]);
  });

  it("imports an explicitly selected duplicate into a separate folder", async () => {
    const { review, executeAction } = harness(undefined, { title: first.title, target: path.join(library, first.title) });
    const target = path.join(library, first.title);
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, "existing.mp3"), "keep me");
    const preview = await review.preview(source);
    const completed = await review.approve(source, preview.fingerprint, [{ ...first, importEdition: true }]);
    expect(completed.counts.imported).toBe(1);
    expect(executeAction).toHaveBeenCalledWith(expect.objectContaining({
      target_path: expect.stringMatching(/First book \(Inbox edition [a-f0-9]+\)$/), action_type: "move",
    }));
    expect(await fs.readFile(path.join(target, "existing.mp3"), "utf8")).toBe("keep me");
  });

  it("holds a full recording while a legacy fragment is imported and releases the tracks after undo", async () => {
    const { files, useNumberedAlbums } = await numberedTrackFixture();
    const { review, executeAction } = harness();
    const previous = await review.preview(source);
    const fragment = { title: "Numbered Book", author: "Author 1", files: files.slice(0, 2) };
    await review.approve(source, previous.fingerprint, [fragment]);
    const oldItem = store.list().flatMap(job => job.items).find(item => item.action.book.title === fragment.title)!;
    expect(oldItem.state).toBe("complete");

    useNumberedAlbums();
    const current = await review.preview(source);
    const full = { title: fragment.title, author: "Author", files };
    const tail = { ...full, files: files.slice(2) };
    expect(current.candidates).toEqual(expect.arrayContaining([expect.objectContaining({ ...full, requiresAllTracks: true })]));
    expect(current.fingerprint).not.toBe(previous.fingerprint);
    await expect(review.approve(source, previous.fingerprint, [tail])).rejects.toThrow("Refresh");
    await expect(review.approve(source, current.fingerprint, [tail])).rejects.toThrow("Keep all tracks");
    await expect(review.approve(source, current.fingerprint, [{ ...full, files: [...files].reverse() }]))
      .rejects.toThrow("detected order");
    await expect(review.approve(source, current.fingerprint, [full])).rejects.toThrow("already belong to a saved book");
    expect(executeAction).toHaveBeenCalledTimes(1);

    await fs.rename(oldItem.action.target_path, path.join(sandbox, "undone copy"));
    store.discardItemsBySourcePath(oldItem.action.source_path);
    const restored = await review.preview(source);
    expect(restored.progress).toEqual([]);
    const imported = await review.approve(source, restored.fingerprint, [full]);
    expect(imported.progress).toEqual([expect.objectContaining({ ...full, state: "imported" })]);
    expect(executeAction).toHaveBeenCalledTimes(2);
    expect((await fs.readdir(path.join(library, full.title))).filter(name => name.endsWith(".mp3")))
      .toEqual(files.map((file, index) => "0000" + (index + 1) + " - " + path.basename(file)));
  });

  it("keeps legacy duplicate fragments in review and permits reopening them after regrouping", async () => {
    const { files, useNumberedAlbums } = await numberedTrackFixture();
    const target = path.join(library, "Retained fragment");
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, "sample.mp3"), "retained audiobook audio");
    const { review } = harness(undefined, { title: "Numbered Book", target });
    await fs.rm(path.join(source, "First"), { recursive: true });
    await fs.rm(path.join(source, "Second"), { recursive: true });
    const previous = await review.preview(source);
    const decisions = previous.candidates.map(candidate => ({
      id: candidate.id, outcome: "keep" as const, token: candidate.decisionToken,
    }));
    expect((await review.decide(source, previous.fingerprint, decisions)).resolvedDuplicates).toHaveLength(2);
    useNumberedAlbums();
    const merged = await review.preview(source);
    expect(merged.counts.remaining).toBe(1);
    expect((await review.cleanupCoverage(source)).blockers).toEqual([
      "Resolve the full recording of “Numbered Book” before archiving this folder.",
    ]);
    const reopened = await review.decide(source, merged.fingerprint, decisions.map(({ id }) => ({ id, outcome: "later" })));
    expect(reopened.resolvedDuplicates).toEqual([]);
    expect(reopened.candidates).toEqual([expect.objectContaining({ files, requiresAllTracks: true })]);
  });

  it("writes the approved title, author and credited reader into the library copy", async () => {
    const folder = "Example Book by Example Author (1994) Read by Example Narrator";
    await fixture(folder + "/Chapter 01.mp3");
    const sourceMetadata = { title: folder, narrator: "Old Credit", publisher: "Example Publisher" };
    await fixture(folder + "/metadata.json", JSON.stringify(sourceMetadata));
    const { review, executeAction } = harness();
    const preview = await review.preview(source);
    const candidate = preview.candidates.find(book => book.files.includes(folder + "/Chapter 01.mp3"))!;
    const { title, author, files } = candidate;
    expect(candidate).toMatchObject({ title: "Example Book", author: "Example Author", narrator: "Example Narrator" });
    const imported = await review.approve(source, preview.fingerprint, [{ title, author, files }]);
    expect(imported.counts.imported).toBe(1);
    expect(executeAction).toHaveBeenCalledWith(expect.objectContaining({
      book: expect.objectContaining({ title, authors: [author], narrator: "Example Narrator" }),
    }));
    const copied = JSON.parse(await fs.readFile(path.join(library, title, "metadata.json"), "utf8"));
    expect(copied).toMatchObject({ title, authors: [author], narrators: ["Example Narrator"], publisher: sourceMetadata.publisher });
    expect(copied).not.toHaveProperty("narrator");
    expect(JSON.parse(await fs.readFile(path.join(source, folder, "metadata.json"), "utf8"))).toEqual(sourceMetadata);
  });

  it("reopens the exact completed parent when a child is restored", async () => {
    const { review } = harness();
    const parent = store.addItem(store.create(source), {
      action_type: "error", reason: COLLECTION_REVIEW_REASON, source_path: source, book: { title: "Pack" },
    } as OrganizationAction);
    const { fingerprint } = await review.preview(source);
    await review.approve(source, fingerprint, [first, second]);
    store.transitionItem(parent, "complete");
    const superseded = store.addItem(store.create(source), store.getItem(parent)!.action);
    store.transitionItem(superseded, "complete");
    store.bindArchiveToSource(source, parent, COLLECTION_REVIEW_REASON);
    expect(store.readParentCollection(store.getItem(superseded)!)).toBeUndefined();
    expect(store.readParentCollection(store.getItem(parent)!)).toBeTruthy();
    const child = store.list().flatMap(job => job.items).find(item => item.action.book.title === first.title)!;
    expect(store.discardItemsBySourcePath(child.action.source_path)).toBe(1);
    expect(store.getItem(parent)?.state).toBe("discovered");
    expect(store.getItem(superseded)?.state).toBe("complete");
    expect((await review.preview(source)).counts.imported).toBe(1);
  });

  it("restarts a ten-book pack, leaves changed audio for review and retries only the unchanged failure", async () => {
    const books = [first, second];
    for (let i = 3; i <= 10; i++) {
      const name = "Volume " + i;
      await fixture(name + "/01.mp3", name);
      books.push({ title: name, author: "Author", files: [name + "/01.mp3"] });
    }
    await fixture("notes.txt", "leave me");
    const initial = harness(async action => {
      if (["Volume 9", "Volume 10"].includes(action.book.title)) throw new Error("Unavailable");
      await fs.rename(action.source_path, action.target_path);
      action.success = true;
    });
    const preview = await initial.review.preview(source);
    expect((await initial.review.approve(source, preview.fingerprint, books)).counts).toMatchObject({ imported: 8, failed: 2 });
    store.close();
    store = new IngestStore(database);
    await fixture("Volume 10/01.mp3", "changed source");
    const retry = harness();
    const current = await retry.review.preview(source);
    expect(current.warnings.join(" ")).toContain("Volume 10");
    const result = await retry.review.approve(source, current.fingerprint, [books[8]]);
    expect(result.counts).toMatchObject({ imported: 9, remaining: 1 });
    expect(retry.executeAction).toHaveBeenCalledTimes(1);
    expect(retry.executeAction.mock.calls[0][0].book.title).toBe("Volume 9");
    expect(await fs.readFile(path.join(source, "notes.txt"), "utf8")).toBe("leave me");
    expect(await fs.readFile(path.join(source, "Volume 10/01.mp3"), "utf8")).toBe("changed source");
    expect(await fs.readdir(library)).toHaveLength(9);
  });

  it("builds a read-only preview and imports only approved files in their chosen order", async () => {
    const { review, executeAction } = harness();
    const preview = await review.preview(source);
    expect(await fs.readdir(inbox)).toEqual(["Collection"]);
    expect(store.collectionSources()).toEqual([]);
    const result = await review.approve(source, preview.fingerprint, [first]);
    expect(result.counts).toMatchObject({ imported: 1, held: 0, failed: 0 });
    expect(await fs.readdir(library)).toEqual(["First book"]);
    expect(await fs.readFile(path.join(library, "First book", "00001 - 02.mp3"), "utf8")).toBe("second track");
    expect(await fs.readFile(path.join(source, "First", "02.mp3"), "utf8")).toBe("second track");
    expect(JSON.parse(await fs.readFile(path.join(library, "First book", "metadata.json"), "utf8"))).toMatchObject({
      title: first.title, authors: [first.author],
    });
    expect(store.hasActiveJobForTarget(source)).toBe(true);
    await review.approve(source, preview.fingerprint, [first]);
    expect(executeAction).toHaveBeenCalledTimes(1);
    expect(await fs.readdir(path.join(source, "Second"))).toEqual(["01.mp3"]);
  });

  it("rechecks an unpublished automatic approval after a competing edition appears", async () => {
    vi.mocked(parseBlob).mockImplementation(async blob => ({
      common: JSON.parse(new TextDecoder().decode(await blob.slice().arrayBuffer())),
      format: { duration: 14_400, tagTypes: [], trackInfo: [] }, native: {}, quality: { warnings: [] },
    }));
    const first = JSON.stringify({ title: "First Automatic", album: "First Automatic", artist: "Author" });
    const second = JSON.stringify({ title: "Second Automatic", album: "Second Automatic", artist: "Author" });
    await fixture("Author - First Automatic.mp3", first);
    await fixture("Author - Second Automatic.mp3", second);
    const initial = harness(async action => {
      await fs.rename(action.source_path, action.target_path);
      action.success = true;
      initial.review.stop();
    });
    await initial.review.approve(source, null, null);
    expect(await fs.readdir(library)).toEqual(["First Automatic"]);

    await fixture("Second Automatic/Second Automatic.mp3", second);
    const resumed = harness();
    const result = await resumed.review.approve(source, null, null);
    expect(resumed.executeAction).not.toHaveBeenCalled();
    expect(await fs.readdir(library)).toEqual(["First Automatic"]);
    expect(result.progress.find(group => group.title === "Second Automatic")).toMatchObject({
      state: "held", message: expect.stringContaining("evidence changed"),
    });
  });

  it("rejects a stale preview and overlapping membership before staging writes", async () => {
    const { review } = harness();
    const old = await review.preview(source);
    await fixture("First/02.mp3", "replaced");
    await expect(review.approve(source, old.fingerprint, [first])).rejects.toThrow(CollectionConflict);
    const preview = await review.preview(source);
    await expect(review.approve(source, preview.fingerprint, [first, { ...second, files: [first.files[0]] }]))
      .rejects.toThrow(/exactly one/);
    expect(await fs.readdir(inbox)).toEqual(["Collection"]);
  });

  it("recovers a move interrupted before completion and independently retries the remaining book", async () => {
    const initial = harness(async action => {
      if (action.book.title === first.title) await fs.rename(action.source_path, action.target_path);
      throw new Error("Interrupted");
    });
    const preview = await initial.review.preview(source);
    const partial = await initial.review.approve(source, preview.fingerprint, [first, second]);
    expect(partial.counts.failed).toBe(2);
    expect(await fs.readdir(library)).toEqual(["First book"]);
    store.close();
    store = new IngestStore(database);
    const { review, executeAction } = harness();
    const complete = await review.approve(source, preview.fingerprint, [first, second]);
    expect(complete.counts).toMatchObject({ imported: 2, failed: 0, remaining: 0 });
    expect(executeAction).toHaveBeenCalledTimes(1);
    expect(executeAction.mock.calls[0][0].book.title).toBe(second.title);
  });

  it("reconciles a published cross-device copy without leaving a rollback collision", async () => {
    const initial = harness(async action => {
      await fs.cp(action.source_path, action.target_path, { recursive: true });
      throw new Error("Interrupted after publication");
    });
    const { fingerprint } = await initial.review.preview(source);
    const attempt = await initial.review.approve(source, fingerprint, [first]);
    expect(attempt.counts.failed).toBe(1);
    const [staged] = await fs.readdir(path.join(inbox, COLLECTION_STAGING));
    const retry = harness();
    const recovered = await retry.review.approve(source, fingerprint, [first]);
    expect(recovered.counts.imported).toBe(1);
    expect(retry.executeAction).not.toHaveBeenCalled();
    await expect(fs.stat(path.join(inbox, COLLECTION_STAGING, staged))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("returns an unfinished book with changed source files to review", async () => {
    const failing = harness(async () => { throw new Error("Temporary move error"); });
    const original = await failing.review.preview(source);
    expect((await failing.review.approve(source, original.fingerprint, [first])).counts.failed).toBe(1);
    await fixture("First/02.mp3", "corrected recording");
    const retry = harness();
    const current = await retry.review.preview(source);
    expect(current.progress).toHaveLength(0);
    expect(current.warnings).toEqual(expect.arrayContaining([expect.stringContaining("Files changed")]));
    const corrected = { ...first, title: "Corrected title" };
    expect((await retry.review.approve(source, current.fingerprint, [corrected])).counts.imported).toBe(1);
    expect(await fs.readFile(path.join(library, corrected.title, "00001 - 02.mp3"), "utf8")).toBe("corrected recording");
  });

  it("removes a temporary book after a copy fails after its first track", async () => {
    const { review, executeAction } = harness();
    const { fingerprint } = await review.preview(source);
    const open = fs.open.bind(fs);
    const failure = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      if (String(args[0]).endsWith("00002 - 01.mp3")) throw new Error("No space left");
      return open(...args);
    });
    try {
      const result = await review.approve(source, fingerprint, [first]);
      expect(result.counts.failed).toBe(1);
      expect(executeAction).not.toHaveBeenCalled();
      expect(await fs.readdir(path.join(inbox, COLLECTION_STAGING))).toEqual([]);
      expect(await fs.readdir(library)).toEqual([]);
    } finally {
      failure.mockRestore();
    }
  });

  it("writes approved metadata when an owned sidecar is malformed", async () => {
    await fixture("First/metadata.json", "{ broken content");
    const { review } = harness();
    const preview = await review.preview(source);
    const candidate = preview.candidates.find(entry => entry.files.includes("First/01.mp3"))!;
    expect(candidate.extras).toContain("First/metadata.json");
    const result = await review.approve(source, preview.fingerprint, [{ ...first, files: candidate.files }]);
    expect(result.counts.imported).toBe(1);
    expect(await fs.readFile(path.join(source, "First", "metadata.json"), "utf8")).toBe("{ broken content");
    expect(JSON.parse(await fs.readFile(path.join(library, first.title, "metadata.json"), "utf8"))).toMatchObject({
      title: first.title, authors: [first.author],
    });
  });

  it("holds a colliding destination and refuses a simultaneous approval", async () => {
    const { review, scan, executeAction } = harness();
    await fs.mkdir(path.join(library, "First book"));
    const { fingerprint } = await review.preview(source);
    const active = review.approve(source, fingerprint, [first]);
    await expect(review.approve(source, fingerprint, [second])).rejects.toThrow(/already importing/);
    const result = await active;
    expect(result.counts).toMatchObject({ imported: 0, held: 1 });
    expect(executeAction).not.toHaveBeenCalled();
    expect(scan).toHaveBeenCalledTimes(1);
    expect(await fs.readdir(path.join(library, "First book"))).toEqual([]);
  });

  it("writes ABS-compatible narrators array and clears narrator-only description when staging sidecars", async () => {
    await fixture(
      "First/metadata.json",
      JSON.stringify({ narrator: "Frank Muller", description: "Read by Frank Muller" }),
    );
    const { review } = harness();
    const preview = await review.preview(source);
    const candidate = preview.candidates.find(entry => entry.files.includes("First/01.mp3"))!;
    const result = await review.approve(source, preview.fingerprint, [{ ...first, files: candidate.files }]);
    expect(result.counts.imported).toBe(1);
    const staged = JSON.parse(await fs.readFile(path.join(library, first.title, "metadata.json"), "utf8"));
    expect(staged).toMatchObject({
      title: first.title,
      authors: [first.author],
      narrators: ["Frank Muller"],
      description: null,
    });
    expect(staged).not.toHaveProperty("narrator");
  });

  it("preserves real descriptions in existing sidecars when staging", async () => {
    const realDescription = "An unforgettable epic of war and friendship.";
    await fixture(
      "First/metadata.json",
      JSON.stringify({ narrators: ["George Guidall", "Davina Porter"], description: realDescription }),
    );
    const { review } = harness();
    const preview = await review.preview(source);
    const candidate = preview.candidates.find(entry => entry.files.includes("First/01.mp3"))!;
    const result = await review.approve(source, preview.fingerprint, [{ ...first, files: candidate.files }]);
    expect(result.counts.imported).toBe(1);
    const staged = JSON.parse(await fs.readFile(path.join(library, first.title, "metadata.json"), "utf8"));
    expect(staged).toMatchObject({
      narrators: ["George Guidall", "Davina Porter"],
      description: realDescription,
    });
  });

  it("reports inaccessible staging without touching the source or library", async () => {
    const { review, executeAction } = harness();
    const { fingerprint } = await review.preview(source);
    // Occupying the staging root makes it impossible to publish staging.
    // This failure must never fall through to the organizer.
    await fs.writeFile(path.join(inbox, COLLECTION_STAGING), "blocked");
    const result = await review.approve(source, fingerprint, [first]);
    expect(result.counts.failed).toBe(1);
    expect(executeAction).not.toHaveBeenCalled();
    expect(await fs.readdir(library)).toEqual([]);
    expect(await fs.readFile(path.join(source, "First", "01.mp3"), "utf8")).toBe("first track");
  });
});
