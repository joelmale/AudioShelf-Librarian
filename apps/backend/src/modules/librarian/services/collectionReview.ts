import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { Book, ImportOutcome, OrganizationAction } from "@audioshelf/shared";
import { errorCode, errorMessage } from "@audioshelf/shared";
import { assertContained, PathSecurityError } from "../../../security/paths.js";
import type { IngestJobItem, IngestStore } from "../ingestStore.js";
import type { IngestRunner } from "./ingestRunner.js";
import { analyzeCollection, type CollectionCandidate, type CollectionPreview } from "./collectionAnalyzer.js";
import { AUDIO_EXTENSIONS } from "./audioLayout.js";
import { verifyConvertedCollectionAudio } from "./collectionConversion.js";
import { normalizeNarratorList, parseNarratorCredit } from "./narratorMetadata.js";

export const COLLECTION_STAGING = ".collection-staging";
const RECEIPT = ".audioshelf-collection-receipt";

export interface CollectionGroup {
  title: string;
  author: string;
  files: string[];
  importEdition?: true;
}

interface ApprovedGroup extends CollectionGroup {
  id: string;
  fingerprint: string;
  state: "pending" | "imported" | "held" | "failed";
  message?: string;
  itemId?: string;
  automatic?: boolean;
}

interface ReviewRecord {
  groups: ApprovedGroup[];
  duplicates?: ConfirmedDuplicate[];
}

interface ConfirmedDuplicate extends CollectionGroup {
  id: string;
  fingerprint: string;
  target?: string;
  targetIdentity?: string;
}

export class CollectionConflict extends Error {}

interface CollectionReviewDeps {
  store: IngestStore;
  projectListing?: (item: IngestJobItem) => ImportOutcome | undefined;
  runner: Pick<IngestRunner, "importActions">;
  scan: (stage: string) => Promise<Book>;
  organize: (book: Book) => Promise<OrganizationAction & { duplicatePath?: string }>;
  refreshLibrary?: () => Promise<boolean>;
  inbox: () => string;
  library: () => string;
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const tokenFor = (source: string, group: ApprovedGroup) => hash(JSON.stringify([source, group.fingerprint, group.id]));

function proposedCandidate<T extends CollectionCandidate>(preview: { candidates: T[] }, group: CollectionGroup) {
  return preview.candidates.find(entry => JSON.stringify(entry.files) === JSON.stringify(group.files));
}

function requiredTrackSets(preview: CollectionPreview) {
  const byFile = new Map<string, { title: string; files: string[]; order: string }>();
  for (const candidate of preview.candidates) {
    if (!candidate.requiresAllTracks) continue;
    const set = { title: candidate.title, files: candidate.files, order: JSON.stringify(candidate.files) };
    for (const file of set.files) byFile.set(file, set);
  }
  return byFile;
}

function groupFingerprint(preview: CollectionPreview, group: CollectionGroup): string | undefined {
  const listed = new Map(preview.files.map(file => [file.path, file]));
  const files = [...group.files, ...(proposedCandidate(preview, group)?.extras ?? [])].map(file => listed.get(file));
  return files.every(file => file !== undefined) ? hash(JSON.stringify(files)) : undefined;
}

function audioName(filename: string, index: number): string {
  const basename = path.basename(filename);
  const order = String(index + 1).padStart(5, "0");
  return Buffer.byteLength(basename) <= 245 ? order + " - " + basename : order + path.extname(basename);
}

export function within(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

async function present(candidate: string): Promise<boolean> {
  try { await fs.lstat(candidate); return true; }
  catch (err) {
    if (errorCode(err) !== "ENOENT") throw err;
    return false;
  }
}

async function exactPath(candidate: string, root: string, mustExist = true): Promise<string> {
  const result = await assertContained(candidate, root, { mustExist });
  if (path.relative(candidate, result)) throw new PathSecurityError("Collection path changed");
  return result;
}

type AudioFile = CollectionPreview["files"][number];

function unchanged(stat: Awaited<ReturnType<typeof fs.lstat>>, file: AudioFile): boolean {
  return stat.isFile() && stat.size === file.size && stat.mtimeMs === file.mtimeMs
    && stat.ctimeMs === file.ctimeMs && stat.dev === file.dev && stat.ino === file.ino;
}

async function copySnapshot(file: AudioFile, source: string, target: string): Promise<void> {
  const src = await exactPath(path.resolve(source, file.path), source);
  if (!unchanged(await fs.lstat(src), file)) throw new CollectionConflict("A collection file changed. Build a fresh preview.");
  const input = await fs.open(src, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!unchanged(await input.stat(), file) || !unchanged(await fs.lstat(src), file)) {
      throw new CollectionConflict("A collection file changed. Build a fresh preview.");
    }
    const output = await fs.open(target, "wx");
    try {
      const buffer = Buffer.allocUnsafe(1024 * 1024);
      let remaining = file.size;
      while (remaining > 0) {
        const { bytesRead } = await input.read(buffer, 0, Math.min(remaining, buffer.length), null);
        if (!bytesRead) break;
        await output.writeFile(buffer.subarray(0, bytesRead));
        remaining -= bytesRead;
      }
      if (!unchanged(await input.stat(), file) || (await output.stat()).size !== file.size) {
        throw new CollectionConflict("A collection file changed while staging");
      }
    } finally {
      await output.close();
    }
  } finally {
    await input.close();
  }
}

export class CollectionReview {
  private importing = false;
  private stopping = false;

  constructor(private readonly deps: CollectionReviewDeps) {}

  get busy(): boolean { return this.importing; }
  stop(): void { this.stopping = true; }

  async source(input: string): Promise<string> {
    const source = await assertContained(input, this.deps.inbox(), { mustExist: true });
    const inbox = await fs.realpath(this.deps.inbox());
    if (!(await fs.lstat(source)).isDirectory() || within(source, path.join(inbox, COLLECTION_STAGING))
      || path.relative(inbox, source).split(path.sep).some(part => part.startsWith(".") || part.startsWith("@"))) {
      throw new PathSecurityError("Choose an inbox collection directory");
    }
    return source;
  }

  private record(source: string): ReviewRecord {
    const json = this.deps.store.readCollection(source);
    const record: ReviewRecord = json ? JSON.parse(json) as ReviewRecord : { groups: [] };
    for (const group of record.groups) {
      const item = group.itemId ? this.deps.store.getItem(group.itemId) : undefined;
      if (item?.state === "complete") {
        group.state = "imported";
        group.message = item.error ?? undefined;
      } else if (item?.state === "discarded") {
        group.state = "pending";
        group.automatic = false;
        group.message = "Restored from the library. Ready to retry.";
      }
    }
    return record;
  }

  savedProgress(source: string) {
    const { groups, duplicates = [] } = this.record(source);
    const imported = groups.filter(group => group.state === "imported");
    return { books: imported.length, resolved: duplicates.length, files: new Set([...imported, ...duplicates].flatMap(group => group.files)),
      attention: groups.some(group => group.state !== "imported") };
  }

  private write(source: string, record: ReviewRecord): void {
    this.deps.store.writeCollection(source, JSON.stringify(record));
  }

  private async wasPublished(source: string, group: ApprovedGroup): Promise<boolean> {
    const item = group.itemId ? this.deps.store.getItem(group.itemId) : undefined;
    if (!item) return false;
    const library = await fs.realpath(this.deps.library());
    const target = await assertContained(item.action.target_path, library).catch(() => null);
    return Boolean(target && await this.hasReceipt(target, tokenFor(source, group), library));
  }

  private async reconcile(source: string, preview: CollectionPreview) {
    const record = this.record(source);
    const expired: ApprovedGroup[] = [];
    const current: ApprovedGroup[] = [];
    const trackSets = requiredTrackSets(preview);
    for (const group of record.groups) {
      const recording = trackSets.get(group.files[0]);
      // An undone fragment should release its tracks so the full recording can be approved.
      if (recording && group.files.length < recording.files.length
        && group.files.every(file => trackSets.get(file) === recording)
        && group.itemId && this.deps.store.getItem(group.itemId)?.state === "discarded"
        && !await this.wasPublished(source, group)) continue;
      if (group.state === "imported" || groupFingerprint(preview, group) === group.fingerprint) {
        current.push(group);
        continue;
      }
      if (await this.wasPublished(source, group)) {
        // The source changed after publication and before ingest finalized.
        // Keep ownership of these files so a stale source cannot be shelved again.
        group.state = "held";
        group.message = "A copy reached the library before the source changed. Check the library copy before retrying.";
        current.push(group);
      } else {
        expired.push(group);
      }
    }
    return { record: { groups: current, duplicates: (record.duplicates ?? []).filter(duplicate =>
      groupFingerprint(preview, duplicate) === duplicate.fingerprint) }, expired };
  }

  private candidateAction(source: string, candidate: CollectionCandidate) {
    return this.deps.organize({
      title: candidate.title, authors: [candidate.author], source_path: source,
      audio_files: candidate.files.map(file => path.join(source, file)), metadata_source: "filename",
      confidence_score: 0, is_series: Boolean(candidate.series), series: candidate.series,
      series_number: candidate.seriesNumber, narrator: candidate.narrator, needs_processing: true,
    });
  }

  private async duplicateTargetIdentity(source: string, files: readonly string[], duplicatePath?: string) {
    if (!duplicatePath) return;
    try {
      const library = await fs.realpath(this.deps.library());
      const target = await exactPath(path.resolve(duplicatePath), library);
      if (within(source, target) || within(target, source)) return;
      const identities: string[] = [];
      const rootStat = await fs.lstat(target, { bigint: true });
      const sourceDirectory = await fs.lstat(source, { bigint: true });
      if (sourceDirectory.dev === rootStat.dev && sourceDirectory.ino === rootStat.ino) return;
      const sourceInodes = new Set<string>();
      for (const file of files) {
        const stat = await fs.lstat(await exactPath(path.join(source, file), source), { bigint: true });
        if (stat.ino) sourceInodes.add(`${stat.dev}:${stat.ino}`);
      }
      async function recordAudio(audio: string) {
        if (!AUDIO_EXTENSIONS.has(path.extname(audio).toLowerCase())) return;
        const stat = await fs.lstat(await exactPath(audio, library), { bigint: true });
        if (!stat.isFile() || stat.size <= 0 || sourceInodes.has(`${stat.dev}:${stat.ino}`)) {
          throw new Error("Library audio is missing or shares the inbox source");
        }
        identities.push(JSON.stringify([path.relative(target, audio), ...[stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String)]));
      }
      let inspected = 0;
      async function readAudio(folder: string, depth: number): Promise<void> {
        if (depth > 10) throw new Error("Library copy is nested too deeply");
        for await (const entry of await fs.opendir(folder)) {
          if (++inspected > 5000) throw new Error("Library copy has too many entries");
          const audio = path.join(folder, entry.name);
          if (entry.isDirectory()) await readAudio(await exactPath(audio, library), depth + 1);
          else await recordAudio(audio);
        }
      }
      if (rootStat.isDirectory()) await readAudio(target, 0);
      else if (rootStat.isFile()) await recordAudio(target);
      if (identities.length) return hash(JSON.stringify([target, String(rootStat.dev), String(rootStat.ino), identities.sort()]));
    } catch { /* A library copy that cannot be inspected is unverified. */ }
  }

  private async duplicateEvidence(source: string, candidate: CollectionCandidate, action: Awaited<ReturnType<CollectionReview["candidateAction"]>>) {
    const target = action.duplicatePath;
    const targetIdentity = await this.duplicateTargetIdentity(source, candidate.files, target);
    return { target, targetIdentity, token: hash(JSON.stringify([candidate.id, action.reason, action.duplicate_abs_item_id, target, targetIdentity])) };
  }

  async decide(input: string, snapshot: string, decisions: { id: string; outcome: "keep" | "later"; token?: string }[]) {
    if (this.importing || this.stopping) throw new CollectionConflict("Wait for the current collection operation to finish");
    this.importing = true;
    try {
      const libraryAvailable = await this.deps.refreshLibrary?.() ?? true;
      const source = await this.source(input);
      const preview = await analyzeCollection(source);
      if (preview.fingerprint !== snapshot || preview.incompleteInventory) {
        throw new CollectionConflict("Refresh the collection preview before saving decisions.");
      }
      const { record } = await this.reconcile(source, preview);
      const decisionsById = new Map((record.duplicates ?? []).map(item => [item.id, item]));
      for (const { id, outcome, token } of decisions) {
        if (outcome === "later" && decisionsById.delete(id)) continue;
        const candidate = preview.candidates.find(group => group.id === id);
        if (!candidate || record.groups.some(group => group.files.some(file => candidate.files.includes(file)))) {
          throw new CollectionConflict("A book is no longer available for a duplicate decision.");
        }
        if (outcome === "later") { decisionsById.delete(id); continue; }
        const action = await this.candidateAction(source, candidate);
        if (action.action_type !== "duplicate") throw new CollectionConflict("Refresh the preview. The book no longer has a duplicate match.");
        const evidence = await this.duplicateEvidence(source, candidate, action);
        if (token !== evidence.token) throw new CollectionConflict("The library match changed. Refresh the preview before confirming.");
        const fingerprint = groupFingerprint(preview, candidate);
        if (!fingerprint) throw new CollectionConflict("The source changed. Refresh the collection preview.");
        const { title, author, files } = candidate;
        decisionsById.set(id, { id, title, author, files, fingerprint, target: evidence.target, targetIdentity: evidence.targetIdentity });
      }
      // Preserve unpublished approvals so their existing recovery bookkeeping remains intact.
      this.write(source, { ...this.record(source), duplicates: [...decisionsById.values()] });
      return this.view(source, preview, libraryAvailable);
    } finally {
      this.importing = false;
    }
  }

  async cleanupCoverage(source: string, signal?: AbortSignal, onAudioProgress?: (processed: number, total: number) => void) {
    const preview = await analyzeCollection(source, { signal, onAudioProgress });
    signal?.throwIfAborted();
    const { record } = await this.reconcile(source, preview);
    const imported = record.groups.filter(group => group.state === "imported");
    const duplicates = record.duplicates ?? [];
    const resolved = [...imported, ...duplicates];
    const covered = new Set(resolved.flatMap(group => group.files));
    const resolvedOrders = new Set(resolved.map(group => JSON.stringify(group.files)));
    const blockers: string[] = [];
    for (const candidate of preview.candidates) {
      if (candidate.requiresAllTracks && candidate.files.some(file => covered.has(file))
        && !resolvedOrders.has(JSON.stringify(candidate.files))) {
        blockers.push("Resolve the full recording of “" + candidate.title + "” before archiving this folder.");
      }
    }
    if (preview.incompleteInventory || record.groups.some(group => group.state !== "imported")
      || !covered.size || preview.files.some(file => AUDIO_EXTENSIONS.has(path.extname(file.path).toLowerCase()) && !covered.has(file.path))) {
      blockers.push("Resolve all remaining audio and finish pending imports before archiving this folder.");
    }
    const library = await fs.realpath(this.deps.library()).catch(() => undefined);
    const sourceInventory = new Map(preview.files.map(file => [file.path, file]));
    for (const group of imported) {
      signal?.throwIfAborted();
      const item = group.itemId ? this.deps.store.getItem(group.itemId) : undefined;
      const configuredTarget = item?.state === "complete" ? item.action.target_path : undefined;
      const target = library && configuredTarget
        ? await assertContained(configuredTarget, library, { mustExist: true }).catch(() => undefined) : undefined;
      const receipt = tokenFor(source, group);
      if (!library || !target || !configuredTarget || within(target, source) || groupFingerprint(preview, group) !== group.fingerprint
        || !await this.hasReceipt(target, receipt, library)) {
        blockers.push(`Could not verify the imported library copy of “${group.title}”.`);
        continue;
      }
      if (await this.hasAudio(target, group, preview.files, library).catch(() => false)) continue;
      const tracks = group.files.map(file => sourceInventory.get(file)).filter(file => file !== undefined);
      if (tracks.length !== group.files.length || path.relative(configuredTarget, target)
        || !await verifyConvertedCollectionAudio({ source, tracks, target, library, signal })
        || !await this.hasReceipt(target, receipt, library)) {
        blockers.push(`Could not verify the imported library copy of “${group.title}”.`);
      }
    }
    for (const duplicate of duplicates) {
      signal?.throwIfAborted();
      const identity = await this.duplicateTargetIdentity(source, duplicate.files, duplicate.target);
      if (!identity || identity !== duplicate.targetIdentity) {
        blockers.push(`Could not verify the retained library copy of “${duplicate.title}”. Reopen its decision and check the match.`);
      }
    }
    return { importedBooks: imported.length, duplicateBooks: duplicates.length, covered, blockers };
  }

  async preview(input: string, signal?: AbortSignal, libraryAvailable = true,
    onProgress?: (phase: "audio" | "books", processed: number, total: number) => void) {
    signal?.throwIfAborted();
    const source = await this.source(input);
    const preview = await analyzeCollection(source, {
      signal,
      onAudioProgress: (processed, total) => onProgress?.("audio", processed, total),
    });
    return this.view(source, preview, libraryAvailable, signal, onProgress);
  }

  private async view(source: string, preview: CollectionPreview, libraryAvailable: boolean, signal?: AbortSignal,
    onProgress?: (phase: "books", processed: number, total: number) => void) {
    signal?.throwIfAborted();
    const { record, expired } = await this.reconcile(source, preview);
    const duplicates = record.duplicates ?? [];
    const resolved = [...record.groups.filter(group => group.state === "imported"), ...duplicates];
    const done = new Set(resolved.flatMap(group => group.files));
    const resolvedOrders = new Set(resolved.map(group => JSON.stringify(group.files)));
    const isResolved = (candidate: CollectionCandidate) => candidate.files.every(file => done.has(file))
      && (!candidate.requiresAllTracks || resolvedOrders.has(JSON.stringify(candidate.files)));
    const reserved = new Set([...record.groups, ...duplicates].flatMap(group => group.files));
    const candidates = [];
    for (const candidate of preview.candidates) {
      signal?.throwIfAborted();
      onProgress?.("books", candidates.length, preview.candidates.length);
      if (isResolved(candidate) || (candidate.requiresAllTracks && candidate.files.some(file => reserved.has(file)))) {
        candidates.push({ ...candidate, ready: false, batchReady: false, duplicate: undefined, decisionToken: undefined });
        continue;
      }
      const action = await this.candidateAction(source, candidate);
      const duplicate = action.action_type === "duplicate" ? action.reason : undefined;
      const available = libraryAvailable && !preview.incompleteInventory
        && !candidate.files.some(file => reserved.has(file))
        && (action.action_type === "move" || action.action_type === "rename");
      const ready = available && candidate.autoImportEligible;
      const batchReady = available && Boolean(candidate.selectionEligible);
      const decisionToken = duplicate ? (await this.duplicateEvidence(source, candidate, action)).token : undefined;
      candidates.push({ ...candidate, duplicate, ready, batchReady, decisionToken,
        duplicateSource: duplicate ? action.duplicate_abs_item_id ? "Audiobookshelf" : "Library folder" : undefined });
    }
    const progress = record.groups.map(({ id, title, author, files, state, message, itemId }) => {
      const item = itemId && state === "imported" ? this.deps.store.getItem(itemId) : undefined;
      const importOutcome = item && this.deps.projectListing?.(item);
      return { id, title, author, files, state, message: importOutcome ? importOutcome.warning : message, importOutcome };
    });
    const counts = {
      imported: record.groups.filter(group => group.state === "imported").length,
      resolved: duplicates.length,
      verified: progress.filter(group => group.importOutcome?.listing === "verified").length,
      held: record.groups.filter(group => group.state === "held").length,
      failed: record.groups.filter(group => group.state === "failed").length,
      remaining: preview.candidates.filter(candidate => !isResolved(candidate)).length,
      unassigned: preview.unassigned.filter(file => !done.has(file)).length,
      incomplete: preview.incompleteInventory,
    };

    const warnings = [...preview.warnings, ...expired.map(group => `Files changed for "${group.title}". Review the new grouping before importing.`)];
    const resolvedDuplicates = duplicates.map(({ id, title, author, files }) => ({ id, title, author, files }));
    return { libraryAvailable, fingerprint: preview.fingerprint, unassigned: preview.unassigned, extras: preview.extras, warnings, candidates, progress, counts, resolvedDuplicates };
  }

  async approve(
    input: string,
    fingerprint: string | null,
    groups: CollectionGroup[] | null,
    libraryId?: string,
    onProgress?: (processed: number, total: number) => void,
    candidateIds?: ReadonlySet<string>,
  ) {
    if (this.importing || this.stopping) throw new CollectionConflict("A collection is already importing or AudioShelf is shutting down");
    this.importing = true;
    try {
      const libraryAvailable = await this.deps.refreshLibrary?.() ?? true;
      const source = await this.source(path.resolve(input));
      const preview = await analyzeCollection(source);
      if (fingerprint !== null && preview.fingerprint !== fingerprint) {
        throw new CollectionConflict("The collection changed. Refresh its preview.");
      }
      const automatic = groups === null;
      if (groups === null) {
        const current = await this.view(source, preview, libraryAvailable);
        if (!libraryAvailable || preview.incompleteInventory) return current;
        const { record } = await this.reconcile(source, preview);
        const pending: ApprovedGroup[] = [];
        let changed = false;
        for (const group of record.groups) {
          if (candidateIds || !group.automatic || group.state !== "pending" || groupFingerprint(preview, group) !== group.fingerprint) continue;
          const candidate = proposedCandidate(current, group);
          if ((candidate?.autoImportEligible && !candidate.duplicate) || await this.wasPublished(source, group)) {
            pending.push(group);
          } else {
            group.state = "held";
            group.message = candidate?.duplicate ?? "The book's evidence changed. Review this import.";
            changed = true;
          }
        }
        if (changed) this.write(source, record);
        groups = [...pending, ...current.candidates.filter(candidate => candidate.ready && (!candidateIds || candidateIds.has(candidate.id)))].slice(0, 100)
          .map(({ title, author, files }) => ({ title, author, files }));
        if (!groups.length) return changed ? this.view(source, preview, libraryAvailable) : current;
      }
      const { record, expired } = await this.reconcile(source, preview);
      const audio = new Set(preview.files.filter(file => AUDIO_EXTENSIONS.has(path.extname(file.path).toLowerCase())).map(file => file.path));
      const resolved = new Set((record.duplicates ?? []).flatMap(group => group.files));
      const selected = new Set<string>();
      const trackSets = requiredTrackSets(preview);
      const approved = groups.map(group => {
        const orderedFiles = JSON.stringify(group.files);
        for (const file of group.files) {
          const recording = trackSets.get(file);
          if (recording && recording.order !== orderedFiles) {
            throw new CollectionConflict(`Keep all tracks for “${recording.title}” together in the detected order. Refresh the preview if needed.`);
          }
        }
        for (const file of group.files) {
          if (!audio.has(file) || selected.has(file) || resolved.has(file)) throw new CollectionConflict("Each selected audio file must belong to exactly one unresolved book");
          selected.add(file);
        }
        const id = hash(JSON.stringify([...group.files].sort()));
        const matching = record.groups.find(existing => existing.id === id);
        if (record.groups.some(existing => existing.id !== id && existing.files.some(file => group.files.includes(file)))) {
          throw new CollectionConflict("Some selected files already belong to a saved book");
        }
        const snapshot = groupFingerprint(preview, group);
        if (!snapshot) throw new CollectionConflict("A selected file is no longer available");
        if (matching) {
          if (matching.state !== "imported" && (matching.fingerprint !== snapshot
            || JSON.stringify(group.files) !== JSON.stringify(matching.files)
            || group.title !== matching.title || group.author !== matching.author)) {
            throw new CollectionConflict("Use the saved book details to retry this import");
          }
          return matching;
        }
        return { ...group, id, fingerprint: snapshot, state: "pending", automatic } satisfies ApprovedGroup;
      });
      for (const group of approved) {
        if (!record.groups.includes(group)) record.groups.push(group);
      }
      this.write(source, record);
      for (const group of expired) {
        if (group.itemId) this.deps.store.transitionItem(group.itemId, "cancelled", "The collection files changed");
      }
      onProgress?.(0, approved.length);
      for (const [index, group] of approved.entries()) {
        if (this.stopping) break;
        if (group.state !== "imported") {
          try {
            await this.importBook(source, record, group, preview, libraryId);
          } catch (err) {
            group.state = err instanceof CollectionConflict ? "held" : "failed";
            group.message = errorMessage(err);
          }
          this.write(source, record);
        }
        onProgress?.(index + 1, approved.length);
      }
      return this.view(source, preview, libraryAvailable);
    } finally {
      this.importing = false;
    }
  }

  private async importBook(source: string, record: ReviewRecord, group: ApprovedGroup, preview: CollectionPreview, libraryId?: string) {
    const { store, runner } = this.deps;
    const token = tokenFor(source, group);
    const inbox = await fs.realpath(this.deps.inbox());
    const staging = path.join(inbox, COLLECTION_STAGING, token);
    const candidate = proposedCandidate(preview, group);
    let item = group.itemId ? store.getItem(group.itemId) : undefined;
    if (group.itemId && !item) throw new CollectionConflict("The saved ingest item is missing");
    if (item?.state === "complete") {
      group.state = "imported";
      group.message = item.error ?? undefined;
      return;
    }
    if (!item) {
      await this.stage(source, staging, token, group, preview.files, candidate);
      const book = await this.deps.scan(staging);
      book.title = group.title;
      book.authors = [group.author];
      if (candidate?.narrator) book.narrator = candidate.narrator;
      if (candidate?.series && candidate.seriesNumber !== undefined) {
        book.series = candidate.series;
        book.series_number = candidate.seriesNumber;
        book.is_series = true;
      }
      const action = await this.deps.organize(book);
      if (group.importEdition && !group.automatic && action.action_type === "duplicate") {
        action.action_type = "move";
        action.target_path += " (Inbox edition " + group.id.slice(0, 10) + ")";
        action.reason = "Import the explicitly selected edition into a separate library folder";
        delete action.duplicate_abs_item_id;
      }
      if (action.action_type !== "move" && action.action_type !== "rename") {
        throw new CollectionConflict(action.reason);
      }
      const jobId = store.create(staging, libraryId);
      store.registerCollectionAction(jobId, action, source, itemId => {
        group.itemId = itemId;
        return JSON.stringify(record);
      });
      item = store.getItem(group.itemId!);
      if (!item) throw new Error("Failed to load saved ingest item");
    }
    const action = { ...item.action, executed: false, success: false };
    if (path.relative(staging, action.source_path)) throw new CollectionConflict("The saved staging location changed");
    const library = await fs.realpath(this.deps.library());
    const target = await assertContained(action.target_path, library);
    const existingTarget = await present(target);
    const recover = existingTarget && await this.hasReceipt(target, token, library);
    if (group.automatic && !recover && !existingTarget) {
      const fresh = await this.deps.organize(action.book);
      if ((fresh.action_type !== "move" && fresh.action_type !== "rename")
        || path.resolve(fresh.target_path) !== path.resolve(action.target_path)) {
        throw new CollectionConflict(fresh.reason || "Library destination changed. Review this book.");
      }
    }
    if (existingTarget && !recover) throw new CollectionConflict("A different book already occupies the library destination");
    if (recover) {
      if (!await this.hasAudio(target, group, preview.files, library)) {
        throw new CollectionConflict("The previously moved book is incomplete at its library destination");
      }
      if (await present(staging)) {
        if (!await this.hasReceipt(staging, token, inbox)) {
          throw new CollectionConflict("An unrelated path blocks recovery of the staged book");
        }
        // Destination published by an interrupted cross-device move. The
        // original collection remains, and removing this copy enables rollback.
        await fs.rm(await exactPath(staging, inbox), { recursive: true });
      }
    } else if (!await this.hasReceipt(staging, token, inbox) || !await this.hasAudio(staging, group, preview.files, inbox)) {
      throw new CollectionConflict("The staged book is missing or has changed");
    }
    const { results: [result] } = await runner.importActions([{ action, itemId: item.id, jobId: item.jobId, recoverMoved: recover }]);
    if (!result.moved) throw new Error(result.error ?? "The book did not move");
    group.state = "imported";
    group.message = result.absWarning;
  }

  private async hasReceipt(directory: string, token: string, root: string): Promise<boolean> {
    try {
      const filename = await exactPath(path.join(directory, RECEIPT), root);
      const stat = await fs.lstat(filename);
      return stat.isFile() && stat.size === token.length && await fs.readFile(filename, "utf8") === token;
    } catch (err) {
      if (err instanceof PathSecurityError || errorCode(err) === "ENOENT" || errorCode(err) === "ENOTDIR") return false;
      throw err;
    }
  }

  private async hasAudio(directory: string, group: CollectionGroup, inventory: AudioFile[], root: string): Promise<boolean> {
    const files = new Map(inventory.map(file => [file.path, file]));
    const audio = new Map(group.files.map((file, index) => [audioName(file, index), files.get(file)?.size]));
    const entries = await fs.readdir(await exactPath(directory, root), { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() || entry.isSymbolicLink()) return false;
      if (!AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      const stat = await fs.lstat(await exactPath(path.join(directory, entry.name), root));
      if (!stat.isFile() || stat.size !== audio.get(entry.name)) return false;
      audio.delete(entry.name);
    }
    return audio.size === 0;
  }

  private async stage(source: string, staging: string, token: string, group: CollectionGroup, inventory: AudioFile[], candidate?: CollectionCandidate) {
    const inbox = await fs.realpath(this.deps.inbox());
    const parent = await exactPath(path.dirname(staging), inbox, false);
    await fs.mkdir(parent, { recursive: true });
    await exactPath(parent, inbox);
    if (await present(staging)) {
      if (!await this.hasReceipt(staging, token, inbox)) throw new CollectionConflict("Collection staging destination already exists");
      if (await this.hasAudio(staging, group, inventory, inbox)) return;
      await fs.rm(await exactPath(staging, inbox), { recursive: true });
    }

    const temporary = await exactPath(path.join(parent, ".incoming-" + randomUUID()), inbox, false);
    await fs.mkdir(temporary);
    const files = new Map(inventory.map(file => [file.path, file]));
    try {
      for (const [index, filename] of [...group.files, ...(candidate?.extras ?? [])].entries()) {
        const file = files.get(filename);
        if (!file) throw new CollectionConflict("A proposed collection file is missing");
        const basename = path.basename(filename);
        const name = index < group.files.length ? audioName(filename, index)
          : basename.toLowerCase() === "metadata.json" ? "metadata.json" : basename;
        const destination = await exactPath(path.join(temporary, name), inbox, false);
        await copySnapshot(file, source, destination);
      }
      const sidecar = await exactPath(path.join(temporary, "metadata.json"), inbox, false);
      let metadata: Record<string, unknown> = {};
      if (await present(sidecar) && (await fs.lstat(sidecar)).size <= 1024 * 1024) {
        const existing: unknown = await fs.readFile(sidecar, "utf8").then(text => JSON.parse(text) as unknown).catch(() => null);
        if (existing && typeof existing === "object" && !Array.isArray(existing)) metadata = { ...existing };
      }
      if (candidate?.series && candidate.seriesNumber !== undefined) {
        metadata.series = [{ name: candidate.series, sequence: candidate.seriesNumber }];
      }
      const existingNarrators = normalizeNarratorList(metadata.narrators);
      const legacyNarrators = normalizeNarratorList(metadata.narrator);
      const descriptionNarrators = parseNarratorCredit(metadata.description);
      const candidateNarrators = normalizeNarratorList(candidate?.narrator);
      const resolvedNarrators =
        candidate?.narratorFromName && candidateNarrators.length > 0
          ? candidateNarrators
          : existingNarrators.length > 0
            ? existingNarrators
            : legacyNarrators.length > 0
              ? legacyNarrators
              : candidateNarrators.length > 0
                ? candidateNarrators
                : descriptionNarrators ?? [];
      if (resolvedNarrators.length > 0) {
        metadata.narrators = resolvedNarrators;
      }
      if ("narrator" in metadata) {
        delete metadata.narrator;
      }
      if (descriptionNarrators) {
        metadata.description = null;
      }
      await fs.writeFile(sidecar, JSON.stringify({ ...metadata, title: group.title, authors: [group.author] }, null, 2));
      for (const filename of [...group.files, ...(candidate?.extras ?? [])]) {
        const file = files.get(filename)!;
        const original = await exactPath(path.resolve(source, file.path), source);
        if (!unchanged(await fs.lstat(original), file)) {
          throw new CollectionConflict("A collection file changed while staging");
        }
      }
      await fs.writeFile(await exactPath(path.join(temporary, RECEIPT), inbox, false), token, { flag: "wx" });
      await exactPath(staging, inbox, false);
      if (await present(staging)) throw new CollectionConflict("Collection staging destination already exists");
      await fs.rename(temporary, staging);
    } catch (err) {
      const cleanup = await exactPath(temporary, inbox, false).catch(() => null);
      if (cleanup) await fs.rm(cleanup, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }
  }
}
