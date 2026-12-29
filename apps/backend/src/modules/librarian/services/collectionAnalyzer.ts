import { createHash } from "node:crypto";
import fs from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { parseBlob } from "music-metadata";
import pLimit from "p-limit";
import { assertContained } from "../../../security/paths.js";
import { AUDIO_EXTENSIONS, isPartFolder } from "./audioLayout.js";
import { extractNarratorFromComments } from "./narratorMetadata.js";

const MAX_ENTRIES = 10_000;
const MAX_DEPTH = 16;
const MAX_METADATA_BYTES = 8 * 1024 * 1024;
const METADATA_CONCURRENCY = 4;
const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp"]);
const metadataLimit = pLimit(METADATA_CONCURRENCY);
const naturalOrder = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export interface CollectionFile {
  path: string;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  dev: number;
  ino: number;
}

export interface CollectionCandidate {
  id: string;
  title: string;
  author: string;
  files: string[];
  extras: string[];
  evidence: string[];
  reviewReason?: string;
  autoImportEligible: boolean;
  /** Strong enough to preselect for a human, never for the inbox poller. */
  selectionEligible?: boolean;
  requiresAllTracks?: true;
  duration?: number;
  narrator?: string;
  narratorFromName?: true;
  series?: string;
  seriesNumber?: number;
}

export interface CollectionPreview {
  candidates: CollectionCandidate[];
  unassigned: string[];
  extras: string[];
  warnings: string[];
  fingerprint: string;
  files: CollectionFile[];
  mixedTrackAlbums: boolean;
  incompleteInventory: boolean;
}

type AudioTags = {
  title?: string;
  album?: string;
  artist?: string;
  trackArtist?: string;
  narrator?: string;
  track?: number;
  trackTotal?: number;
  discTotal?: number;
  disc?: number;
  duration?: number;
};

interface AudioFile {
  path: string;
  tags: AudioTags;
}

function compare(a: string, b: string): number {
  return naturalOrder.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

function stem(file: string): string {
  return path.posix.basename(file, path.posix.extname(file));
}

function normalized(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function isAudio(file: string): boolean {
  return AUDIO_EXTENSIONS.has(path.posix.extname(file).toLowerCase());
}

function chapterNumber(file: string): number | undefined {
  const match = /^(?:(?:chapter|ch|track)\s+)?(\d{1,3})(?:[\s._-]|$)/i.exec(stem(file));
  return match ? Number(match[1]) : undefined;
}

function explicitPart(file: string) {
  const match = /^(.+?)[\s._-]+(?:cd|disc|disk|part|pt)[\s._-]*(\d{1,3})(?:\s*of\s*(\d{1,3}))?$/i.exec(stem(file));
  return match ? { title: match[1], number: Number(match[2]), total: match[3] ? Number(match[3]) : undefined } : undefined;
}

function logicalDirectory(relative: string): string {
  return relative.split("/").slice(0, -1).filter(part => !isPartFolder(part)).join("/");
}

function discFolderNumber(file: string): number | undefined {
  const folder = file.split("/").slice(0, -1).find(isPartFolder);
  const ordinal = folder?.match(/\d+/)?.[0];
  return ordinal ? Number(ordinal) : undefined;
}

function isNamedDiscSet(files: readonly string[]): boolean {
  const discs = files.map(discFolderNumber);
  return files.length > 1 && discs.every(disc => disc !== undefined) && new Set(discs).size === files.length
    && new Set(files.map(file => normalized(path.posix.basename(file)))).size === 1;
}

function isBookContainer(file: string): boolean {
  return path.posix.extname(file).toLowerCase() === ".m4b";
}

/** Spot unsafe directory-level imports with already discovered audio paths. */
export function hasCollectionLayout(audioPaths: readonly string[], root: string): boolean {
  const relative = audioPaths.map(file => path.relative(root, file).split(path.sep).join("/"));
  if (new Set(relative.map(logicalDirectory)).size > 1) return true;
  if (relative.length < 2 || isNamedDiscSet(relative)) return false;
  const parts = relative.map(explicitPart);
  if (parts.every(part => part !== undefined)) {
    const keys = new Set(relative.map((file, index) =>
      normalized(parts[index].title) + path.posix.extname(file).toLowerCase()));
    return keys.size !== 1 || new Set(parts.map(part => part.number)).size !== parts.length;
  }
  // A book container is normally one complete recording. Numbered MP3
  // chapters and disc folders remain eligible for the normal single-book flow.
  return relative.some(isBookContainer);
}

function identity(file: string, stat: fs.Stats): CollectionFile {
  return { path: file, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, dev: stat.dev, ino: stat.ino };
}

function sameIdentity(file: CollectionFile, stat: fs.Stats): boolean {
  return file.size === stat.size && file.mtimeMs === stat.mtimeMs && file.ctimeMs === stat.ctimeMs
    && file.dev === stat.dev && file.ino === stat.ino;
}

function checkPortableName(entry: string): boolean {
  return !/[\\:]/.test(entry) && Array.from(entry).every(character => character.charCodeAt(0) >= 32);
}

async function inventory(root: string, warnings: string[], signal?: AbortSignal): Promise<CollectionFile[]> {
  const files: CollectionFile[] = [];
  let entries = 0;

  async function walk(relative: string, depth: number): Promise<void> {
    signal?.throwIfAborted();
    if (depth > MAX_DEPTH) throw new Error("Collection folders are nested too deeply");
    const absolute = path.join(root, relative);
    try {
      if (path.relative(absolute, await assertContained(absolute, root, { mustExist: true, allowRoot: true }))) {
        warnings.push("Skipped linked directory: " + relative);
        return;
      }
      const stat = await fs.promises.lstat(absolute);
      if (!stat.isDirectory()) {
        warnings.push("Skipped changed directory: " + relative);
        return;
      }
      for await (const item of await fs.promises.opendir(absolute)) {
        signal?.throwIfAborted();
        if (++entries > MAX_ENTRIES) throw new Error("Collection has too many entries");
        if (item.name.startsWith(".") || item.name.startsWith("@")) continue;
        const child = relative ? relative + "/" + item.name : item.name;
        if (!checkPortableName(item.name) || item.isSymbolicLink()) {
          warnings.push("Skipped unsafe entry: " + child);
        } else if (item.isDirectory()) {
          await walk(child, depth + 1);
        } else if (item.isFile()) {
          try {
            const file = path.join(root, child);
            const current = await fs.promises.lstat(file);
            if (!current.isFile() || path.relative(file, await assertContained(file, root, { mustExist: true }))) {
              warnings.push("Skipped changed file: " + child);
              continue;
            }
            files.push(identity(child, current));
          } catch {
            warnings.push("Could not read file: " + child);
          }
        }
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (!relative || !(error instanceof Error) || !("code" in error)) throw error;
      warnings.push("Could not read directory: " + relative);
    }
  }

  await walk("", 0);
  return files.sort((a, b) => compare(a.path, b.path));
}

/**
 * Give the metadata parser random access to an already-verified descriptor.
 * An M4B's metadata can be after its audio, so bounding prefix reads alone
 * would miss it. Slices share a byte budget and never reopen a pathname.
 */
class MetadataBlob extends Blob {
  constructor(
    private readonly handle: FileHandle,
    private readonly start: number,
    private readonly end: number,
    private readonly budget: { available: number },
    private readonly signal?: AbortSignal,
  ) {
    super();
  }

  override get size(): number {
    return this.end - this.start;
  }

  override slice(start = 0, end = this.size): Blob {
    const from = Math.min(this.size, Math.max(0, start < 0 ? this.size + start : start));
    const to = Math.min(this.size, Math.max(from, end < 0 ? this.size + end : end));
    return new MetadataBlob(this.handle, this.start + from, this.start + to, this.budget, this.signal);
  }

  override async arrayBuffer(): Promise<ArrayBuffer> {
    this.signal?.throwIfAborted();
    if (this.size > this.budget.available) throw new Error("Metadata read limit reached");
    this.budget.available -= this.size;
    const buffer = new ArrayBuffer(this.size);
    let read = 0;
    while (read < this.size) {
      const result = await this.handle.read(new Uint8Array(buffer, read), 0, this.size - read, this.start + read);
      if (result.bytesRead === 0) throw new Error("Audio file changed while reading metadata");
      read += result.bytesRead;
      this.signal?.throwIfAborted();
    }
    return buffer;
  }
}

function tagText(value: string | undefined): string | undefined {
  return value && Array.from(value, character => character.charCodeAt(0) < 32 ? " " : character)
    .join("").trim().slice(0, 256) || undefined;
}

async function readTags(root: string, file: CollectionFile, signal?: AbortSignal): Promise<AudioTags> {
  signal?.throwIfAborted();
  const absolute = path.join(root, file.path);
  const validated = await assertContained(absolute, root, { mustExist: true });
  const named = await fs.promises.lstat(absolute);
  if (path.relative(absolute, validated) || !named.isFile() || !sameIdentity(file, named)) {
    throw new Error("Audio file changed");
  }
  const handle = await fs.promises.open(absolute, fs.constants.O_RDONLY
    | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || !sameIdentity(file, opened)) throw new Error("Audio file changed");
    const { common, format } = await parseBlob(
      new MetadataBlob(handle, 0, file.size, { available: MAX_METADATA_BYTES }, signal),
      { skipCovers: true },
    );
    if (!sameIdentity(file, await handle.stat())) throw new Error("Audio file changed");
    return {
      title: tagText(common.title),
      album: tagText(common.album),
      artist: tagText(common.albumartist || common.artist),
      trackArtist: tagText(common.artist),
      narrator: tagText(common.composer?.join(", ") || extractNarratorFromComments(common.comment)),
      track: common.track?.no ?? undefined,
      trackTotal: common.track?.of ?? undefined,
      discTotal: common.disk?.of ?? undefined,
      disc: common.disk?.no ?? undefined,
      duration: format.duration && Number.isFinite(format.duration) ? format.duration : undefined,
    };
  } finally {
    await handle.close();
  }
}

function rank(file: AudioFile): number[] {
  return [
    discFolderNumber(file.path) ?? file.tags.disc ?? 0,
    explicitPart(file.path)?.number ?? file.tags.track ?? chapterNumber(file.path) ?? 0,
  ];
}

function trackOrder(a: AudioFile, b: AudioFile): number {
  const [aDisc, aTrack] = rank(a);
  const [bDisc, bTrack] = rank(b);
  return aDisc - bDisc || aTrack - bTrack || compare(a.path, b.path);
}

function hasUniqueTrackNumbers(files: readonly AudioFile[]): boolean {
  const positions = files.map(file => rank(file));
  return positions.every(([, track]) => track > 0)
    && new Set(positions.map(position => position.join("/"))).size === positions.length;
}

function meaningfulAlbum(album: string | undefined): album is string {
  if (!album) return false;
  return !/^(?:audiobook|unknown|unknown album|untitled|chapters?|tracks?|disc|cd|part|book)(?: \d+)?$/.test(normalized(album))
    && !/\b(?:collection|complete works|box\s*set)\b/i.test(album) && /\p{L}/u.test(album);
}

function hasRelatedTrackNames(files: readonly AudioFile[]): boolean {
  const names = files.map(({ path }) => {
    if (chapterNumber(path) !== undefined) return "";
    const namedTrack = /^(.+?)[\s._-]+(?:ch(?:apter)?[\s._-]*)?\d{1,3}(?:\s*of\s*\d{1,3})?$/i.exec(stem(path));
    return namedTrack ? normalized(namedTrack[1]) : undefined;
  });
  return names.every(name => name !== undefined) && new Set(names).size === 1;
}

function audioIdentity(file: AudioFile): string {
  const { album, artist } = file.tags;
  return meaningfulAlbum(album) && artist ? normalized(album) + "\0" + normalized(artist) : "";
}

const MIN_STANDALONE_SECONDS = 45 * 60;
const COMBINED_RECORDING = /\b(?:omnibus|box[ -]?set|complete collection|complete works|volumes?\s+(?:\d+|one)\s*(?:-|to|through)\s*(?:\d+|\w+))\b/i;

function recordingTitle(title: string): string {
  return normalized(title.replace(/\s*\((?:unabridged|abridged|(?:unpublished\s+)?short fiction)\)\s*$/i, ""));
}

function matchesTitle(filename: string, tag: string | undefined): boolean {
  if (!tag) return false;
  const expected = recordingTitle(filename);
  const actual = recordingTitle(tag);
  return Boolean(expected && actual && (expected === actual
    || tag.includes(":") && recordingTitle(tag.split(":")[0]) === expected));
}

function completeRecording(file: AudioFile): boolean {
  const { duration, track, trackTotal, disc, discTotal } = file.tags;
  return (duration ?? 0) >= MIN_STANDALONE_SECONDS && (track ?? 1) === 1
    && (trackTotal ?? 1) <= 1 && (disc ?? 1) === 1 && (discTotal ?? 1) <= 1
    && explicitPart(file.path) === undefined && chapterNumber(file.path) === undefined
    && !/\b(?:chapter|track|disc|part|cd)\s*\d+\b/i.test(stem(file.path));
}

function standaloneMp3(file: AudioFile): string | undefined {
  if (path.posix.extname(file.path).toLowerCase() !== ".mp3" || !completeRecording(file)) return;
  const match = /^(.+?)\s+-\s+(.+)$/.exec(stem(file.path));
  const { artist, title, album } = file.tags;
  if (!match || !artist || normalized(match[1]) !== normalized(artist)) return;
  const taggedTitle = title ?? album;
  if (taggedTitle && matchesTitle(match[2], taggedTitle) && (!album || matchesTitle(match[2], album) || matchesTitle(album, taggedTitle))) return taggedTitle;
}

function completeTrackSequence(files: AudioFile[]): boolean {
  const byDisc = new Map<number, AudioFile[]>();
  for (const file of files) {
    const [disc] = rank(file);
    const list = byDisc.get(disc) ?? [];
    list.push(file);
    byDisc.set(disc, list);
  }
  const discs = [...byDisc.keys()];
  if (discs.some((disc, index) => disc !== index + 1) && !(discs.length === 1 && discs[0] === 0)) return false;
  if (discs.length > 1 && !files.some(file => file.tags.discTotal === discs.length)) return false;
  return [...byDisc.values()].every(group => group.some(file => file.tags.trackTotal === group.length)
    && group.every((file, index) => rank(file)[1] === index + 1
    && (!file.tags.trackTotal || file.tags.trackTotal === group.length)
    && (!file.tags.discTotal || file.tags.discTotal === discs.length)));
}

function distinct<T>(values: readonly (T | undefined)[]): T[] {
  return [...new Set(values.filter((value): value is T => value !== undefined))];
}

interface Group {
  files: AudioFile[];
  directory: string;
  method: "folder" | "container" | "parts" | "discs" | "tags" | "numberedTracks" | "single" | "recording";
  reviewReason?: string;
  sequence?: string;
  story?: { title: string; author: string; narrator: string };
}

function numberedAlbumTrack(file: AudioFile) {
  const { album, artist, trackArtist, title, track, trackTotal } = file.tags;
  const named = /^(\d{1,3})\s+-\s+(.+?)\s+-\s+(.+)$/.exec(stem(file.path));
  if (!meaningfulAlbum(album) || !trackArtist || !artist || !named) return;
  const author = normalized(trackArtist);
  const taggedArtist = normalized(artist);
  const albumKey = recordingTitle(album);
  const ordinal = Number(named[1]);
  const section = taggedArtist.startsWith(author + " ") ? taggedArtist.slice(author.length + 1) : "";
  if (!/^[1-9]\d{0,2}$/.test(section) || ordinal < 1 || ordinal !== track
    || normalized(named[2]) !== author || recordingTitle(named[3]) !== albumKey) return;

  const numberedTitle = title && /^(.+?)\s+(\d{1,3})[-/](\d{1,3})$/.exec(title);
  if (numberedTitle && (recordingTitle(numberedTitle[1]) !== albumKey || Number(numberedTitle[2]) !== ordinal)) return;
  const titleTotal = numberedTitle ? Number(numberedTitle[3]) : undefined;
  if (trackTotal !== undefined && titleTotal !== undefined && trackTotal !== titleTotal) return;
  const total = trackTotal ?? titleTotal;
  if (total !== undefined && total < ordinal) return;
  return {
    file, ordinal, section: Number(section), total,
    key: JSON.stringify([path.posix.dirname(file.path), path.posix.extname(file.path).toLowerCase(), albumKey, author]),
  };
}

function numberedAlbumGroups(directory: string, tracks: AudioFile[]): Group[] {
  const sequences = new Map<string, NonNullable<ReturnType<typeof numberedAlbumTrack>>[]>();
  for (const file of tracks) {
    const entry = numberedAlbumTrack(file);
    if (!entry) continue;
    const sequence = sequences.get(entry.key) ?? [];
    sequence.push(entry);
    sequences.set(entry.key, sequence);
  }

  const groups: Group[] = [];
  for (const sequence of sequences.values()) {
    const totals = distinct(sequence.map(entry => entry.total));
    const narrators = distinct(sequence.map(({ file }) => file.tags.narrator && normalized(file.tags.narrator)));
    if (totals.length !== 1 || totals[0] !== sequence.length || narrators.length > 1) continue;
    sequence.sort((a, b) => trackOrder(a.file, b.file));
    if (sequence.at(-1)!.section < 2 || sequence.some(({ ordinal, section }, index) => {
      const previous = sequence[index - 1]?.section ?? 0;
      return ordinal !== index + 1 || section < previous || section > previous + 1;
    })) continue;

    groups.push({ files: sequence.map(entry => entry.file), directory, method: "numberedTracks" });
  }
  return groups;
}

function groupsForDirectory(directory: string, files: AudioFile[], unassigned: string[]): Group[] {
  const stories = anthologyGroups(directory, files);
  if (stories) return stories;
  const recording = narratedSequence(directory, files);
  if (recording) return [recording];
  if (files.every(file => isBookContainer(file.path)) && isNamedDiscSet(files.map(file => file.path))) {
    const identities = distinct(files.map(file => audioIdentity(file) || undefined));
    return [{ files, directory, method: "discs",
      reviewReason: identities.length > 1 ? "The disc filenames match, but audio tags disagree." : undefined }];
  }
  const groups: Group[] = [];
  const parts = new Map<string, AudioFile[]>();
  for (const file of files) {
    const part = explicitPart(file.path);
    if (!part) continue;
    // Different encodes of the same work can coexist in one download.
    const key = normalized(part.title) + path.posix.extname(file.path).toLowerCase();
    parts.set(key, [...(parts.get(key) ?? []), file]);
  }
  const assigned = new Set<AudioFile>();
  for (const files of parts.values()) {
    const numbered = files.map(file => explicitPart(file.path)!);
    const indices = new Set(numbered.map(part => part.number));
    const declared = distinct(numbered.map(part => part.total));
    const total = declared[0] ?? files.length;
    const complete = declared.length <= 1 && indices.size === files.length && total === files.length
      && numbered.every(part => part.number > 0 && part.number <= total);
    groups.push({ files, directory, method: "parts",
      reviewReason: complete && files.length > 1 ? undefined : "Check the recording's part numbers for missing or duplicate files." });
    files.forEach(file => assigned.add(file));
  }
  const remaining = files.filter(file => !assigned.has(file));
  const containers = remaining.filter(file => isBookContainer(file.path));
  for (const file of containers) {
    if (chapterNumber(file.path) !== undefined && !meaningfulAlbum(file.tags.album)
      && /^\d+$/.test(stem(file.path))) {
      unassigned.push(file.path);
    } else {
      groups.push({ files: [file], directory, method: "container" });
    }
  }
  const allTracks = remaining.filter(file => !isBookContainer(file.path));
  const numbered = numberedAlbumGroups(directory, allTracks);
  groups.push(...numbered);
  const groupedFiles = new Set(numbered.flatMap(group => group.files));
  const tracks = allTracks.filter(file => !groupedFiles.has(file));
  if (!tracks.length) return groups;
  const tagGroups = new Map<string, AudioFile[]>();
  for (const file of tracks) {
    const standalone = standaloneMp3(file);
    const key = audioIdentity(file) || (standalone && file.tags.artist ? normalized(standalone) + "\0" + normalized(file.tags.artist) : "");
    tagGroups.set(key, [...(tagGroups.get(key) ?? []), file]);
  }
  const groupAlbums = distinct(tracks.map(file => meaningfulAlbum(file.tags.album) ? normalized(file.tags.album) : undefined));
  const groupArtists = distinct(tracks.map(file => file.tags.artist && normalized(file.tags.artist)));
  const groupedTracks = tracks.length > 1
    && (tracks.every(file => Number.isFinite(chapterNumber(file.path)))
      || hasUniqueTrackNumbers(tracks)
      || tracks.every(file => file.path.split("/").some(isPartFolder)));
  const dedicated = directory && !groups.length && groupAlbums.length <= 1 && groupArtists.length <= 1;
  if (dedicated && (tracks.length === 1 || groupedTracks)) {
    groups.push({ files: tracks, directory, method: "folder",
      reviewReason: tracks.length > 1 && !hasUniqueTrackNumbers(tracks) ? "Check the proposed track order." : undefined });
    return groups;
  }

  for (const [key, files] of tagGroups) {
    if (key && files.length > 1 && hasUniqueTrackNumbers(files) && hasRelatedTrackNames(files)) {
      groups.push({ files, directory, method: "tags" });
    } else if (files.length === 1 && standaloneMp3(files[0])) {
      groups.push({ files, directory, method: "recording" });
    } else if (tracks.length === 1 && chapterNumber(files[0].path) === undefined) {
      groups.push({ files, directory, method: "single" });
    } else {
      unassigned.push(...files.map(file => file.path));
    }
  }
  return groups;
}

const narratedReleaseSuffix = /\s+\(v\d+(?:\.\d+)*\s+(?:19|20)\d{2}\)$/i;
const narrationSuffix = /\s+(?:\((?:([^()]+?)\s+-\s+)?(?:read|narrated)\s+by\s+([^()]+)\)|(?:read|narrated)\s+by\s+([^()[\]]+))$/i;
const leadingYear = /^(?:18|19|20)\d{2}\s+-\s+(?=\S)/;
const editionSuffix = /\s+\(?(unabr(?:idged)?|abr(?:idged)?)\)?$/i;
const yearSuffix = /\s+\((?:18|19|20)\d{2}\)$/;

function parseNarratedName(value: string, allowBareCredit = false) {
  const name = value.replace(narratedReleaseSuffix, "").trim();
  const qualifier = /\s+(\[[^[\]]+\])$/.exec(name);
  const label = qualifier ? name.slice(0, qualifier.index) : name;
  const trailingEdition = editionSuffix.exec(label);
  const credited = trailingEdition ? label.slice(0, trailingEdition.index) : label;
  const narration = narrationSuffix.exec(credited);
  if (!narration) return;

  const narrator = (narration[2] ?? narration[3]).replace(/,\s*etc\.?$/i, "").trim();
  const creditPrefix = credited.slice(0, narration.index);
  const cassette = /\s+\((cassette rip)\)$/i.exec(creditPrefix);
  const book = cassette ? creditPrefix.slice(0, cassette.index) : creditPrefix;
  const annotation = narration[1]?.trim();
  const editionNote = annotation && !/^(?:[a-z]{1,6}\s*\d{1,3}$|with\s)/i.test(annotation) ? annotation : undefined;
  const note = editionNote ?? cassette?.[1];
  const editionQualifier = qualifier?.[1] ?? (note ? "[" + note + "]" : undefined);
  const bookEdition = editionSuffix.exec(book);
  const dated = bookEdition ? book.slice(0, bookEdition.index) : book;
  const subject = dated.replace(yearSuffix, "");
  const byline = /^(\S.*)\s+by\s+(\S.*)$/i.exec(subject);
  // With no explicit author, require a parenthesized credit or release decoration.
  if (!allowBareCredit && !byline && !narration[2] && !bookEdition && !trailingEdition && !cassette
    && !narratedReleaseSuffix.test(value) && subject === dated) return;
  const titleText = (byline?.[1] ?? subject).replace(leadingYear, "").trim();
  const series = /^(.+\b(?:trilogy|series|saga|cycle))\s+(\d{1,3})\s+(.+)$/i.exec(titleText);
  const baseTitle = series?.[3] ?? titleText;
  const author = byline?.[2].trim();
  if (!baseTitle || !/\p{L}/u.test(narrator) || (author && !/\p{L}/u.test(author))) return;

  const edition = bookEdition?.[1] ?? trailingEdition?.[1];
  return { baseTitle, abridged: edition?.toLowerCase().startsWith("abr"), qualifier: editionQualifier, author, narrator,
    series: series?.[1], seriesNumber: series ? Number(series[2]) : undefined };
}

type Credits = NonNullable<ReturnType<typeof parseNarratedName>>;
const bareYear = /^(?:18|19|20)\d{2}\s+(?=\p{L})/u;

function titleKey(value: string) {
  return normalized(value.replace(/['’]/g, ""));
}

/** A numbered anthology stays together. Individual, explicitly credited
 * stories in an anthology get separate proposals. Both need review. */
function anthologyGroups(directory: string, files: AudioFile[]): Group[] | undefined {
  const folder = path.posix.basename(directory);
  if (files.length < 2 || !/\bstories\b/i.test(folder) || !files.every(file =>
    path.posix.dirname(file.path) === directory && /\.mp3$/i.test(file.path))) return;
  const credits = parseNarratedName(folder, true);
  if (!credits) return;
  const reviewReason = "Check the story boundaries and playback order in this anthology.";
  const count = /\((\d+) short stories\)$/i.exec(credits.baseTitle);
  if (count) {
    const title = credits.baseTitle.slice(0, count.index);
    const slots = files.map(file => chapterNumber(file.path));
    const ordinals = distinct(slots);
    if (slots.includes(undefined) || ordinals.length !== Number(count[1]) + 2
      || !ordinals.every((n, i) => n === i) || !/intro/i.test(stem(files[0].path))
      || !/notes/i.test(stem(files.at(-1)!.path)) || !files[0].tags.artist
      || !files.every(file => file.tags.artist === files[0].tags.artist && file.tags.album
        && (normalized(file.tags.album) === normalized(folder.replace(narratedReleaseSuffix, ""))
          || normalized(file.tags.album).endsWith("part of " + normalized(title))))) return;
    return [{ directory, files, method: "folder", sequence: "Story and tape numbers", reviewReason,
      story: { title: credits.baseTitle, author: credits.author ?? files[0].tags.artist, narrator: credits.narrator } }];
  }
  const byStory = new Map<string, Group>();
  const authors = new Set<string>();
  for (const file of files) {
    const match = /^(.+)\s+by\s+([^\d()]+?)(?:\s+\(([^)]+)\))?(?:\s+(\d{1,3}))?$/i.exec(stem(file.path));
    if (!match || !file.tags.album || file.tags.album !== files[0].tags.album
      || normalized(file.tags.artist ?? "") !== normalized(folder.replace(narratedReleaseSuffix, ""))) return;
    const reader = /^(?:read|narrated) by (.+)$/i.exec(match[3] ?? "");
    const story = { title: match[1].replace(/^\d+\s+/, "") + (match[3] && !reader ? " [" + match[3] + "]" : ""),
      author: match[2], narrator: reader?.[1] ?? credits.narrator };
    const id = JSON.stringify(story);
    const group: Group = byStory.get(id) ?? { directory, files: [], method: "tags", story, reviewReason };
    if (Number(match[4] ?? 1) !== group.files.length + 1) return;
    group.files.push(file);
    authors.add(normalized(story.author));
    byStory.set(id, group);
  }
  return authors.size > 1 ? [...byStory.values()] : undefined;
}

function sequencePosition(file: AudioFile) {
  const name = stem(file.path).replace(/[-_]denoised\d*$/i, "");
  const disc = /^D(\d{1,3})T(\d{1,3})\s*-\s*(.+)$/i.exec(name);
  if (disc) return { kind: "disc", title: disc[3], disc: +disc[1], track: +disc[2] };
  const catalog = /^(\d{5,})_(\d{3,4})_[A-Z]+\d*$/i.exec(name);
  if (catalog) return { kind: "catalog", title: catalog[1], disc: 1, track: +catalog[2] };
  const part = /^Part\s+(\d{1,3}|I{1,3}|IV|VI{0,3}|IX|X)$/i.exec(name);
  if (part) {
    const position = Number(part[1]) || ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"].indexOf(part[1].toUpperCase());
    return { kind: "part", title: "", disc: 1, track: position };
  }
  const numbered = /^(.+?)[ _-]+(\d{1,3})([ab])?$/i.exec(name);
  if (!numbered) return;
  const side = numbered[3]?.toLowerCase();
  return { kind: side ? "tape" : "number", title: numbered[1], disc: 1,
    track: side ? +numbered[2] * 2 - (side === "a" ? 1 : 0) : +numbered[2] };
}

/** Use the physical release order only inside one credited book directory.
 * Some rips have no ID3 track ordinals, or reuse them on each side of a tape. */
function narratedSequence(directory: string, files: AudioFile[]): Group | undefined {
  if (!directory || files.length < 2 || !files.every(file =>
    path.posix.dirname(file.path) === directory && /\.mp3$/i.test(file.path))) return;
  const folder = path.posix.basename(directory);
  const credits = parseNarratedName(folder);
  if (!credits) return;
  const entries = files.map(file => ({ file, pos: sequencePosition(file) }));
  const first = entries[0].pos;
  if (!first || !entries.every(({ pos }) => pos && pos.kind === first.kind && titleKey(pos.title) === titleKey(first.title))) return;
  const title = titleKey(credits.baseTitle.replace(/^\d{1,2}\s+/, "").replace(/\s+\{[^}]+\}$/, ""));
  const named = first.kind !== "catalog" && first.kind !== "part";
  const differentTitle = named && titleKey(first.title) !== title
    && (Boolean(credits.author) || titleKey(first.title) !== titleKey(credits.baseTitle.replace(bareYear, "")));
  if (!title || (differentTitle && !title.startsWith(titleKey(first.title) + " a novel ")
    && !(first.kind === "tape" && files.every(file => titleKey(file.tags.album ?? "") === title)))) return;
  const artists = distinct(files.map(file => file.tags.artist && normalized(file.tags.artist)));
  const albums = distinct(files.map(file => file.tags.album && normalized(file.tags.album)));
  const narrators = distinct(files.map(file => file.tags.narrator && normalized(file.tags.narrator)));
  // Older ID3v1 copies sometimes truncate a single album tag at 30 characters.
  const sameAlbum = albums.length <= 1 || (albums.length === 2 && albums.some(short =>
    short.length >= 24 && short.length <= 30 && albums.some(long => long !== short && long.startsWith(short))));
  if (!sameAlbum || artists.length > 1 || narrators.length > 1 || (!named && !albums.length)) return;

  entries.sort((a, b) => a.pos!.disc - b.pos!.disc || a.pos!.track - b.pos!.track);
  const continuous = entries.every(({ pos }, i) => {
    const last = entries[i - 1]?.pos;
    return !last ? pos!.disc === 1 && pos!.track === 1
      : pos!.disc === last.disc ? pos!.track === last.track + 1
        : pos!.disc === last.disc + 1 && pos!.track === 1;
  }) && (first.kind !== "tape" || entries.length % 2 === 0);
  const consistent = entries.every(({ file, pos }, i) =>
    (!file.tags.track || file.tags.track === i + 1) && (!file.tags.disc || file.tags.disc === pos!.disc));
  return { directory, files: entries.map(entry => entry.file), method: "folder",
    sequence: first.kind === "disc" ? "Disc and track numbers" : first.kind === "tape" ? "Numbered tape sides"
      : first.kind === "catalog" ? "Catalog track numbers" : "Numbered files",
    reviewReason: !continuous ? "Check the sequence for missing or duplicate tracks or tape sides."
      : differentTitle ? "The track names and folder title differ. Confirm this recording."
      : !consistent || albums.length > 1 ? "Check the file order and inconsistent audio tags." : undefined };
}

function corroboratesAlbum(value: string, credits: Credits, author: string) {
  const album = parseNarratedName(value, true);
  if (album && (normalized(album.narrator) !== normalized(credits.narrator)
    || (album.author && normalized(album.author) !== normalized(author)))) return false;
  const edition = album?.abridged ?? editionSuffix.exec(value)?.[1].toLowerCase().startsWith("abr");
  if (edition !== undefined && edition !== (credits.abridged ?? false)) return false;
  let name = album?.baseTitle ?? value.replace(editionSuffix, "").replace(/\s*\((?:18|19|20)\d{2}\)$/, "");
  const byline = /^(.+)\s+by\s+(.+)$/i.exec(name);
  if (byline && normalized(byline[2]) === normalized(author)) name = byline[1];
  return titleKey(name) === titleKey(credits.baseTitle)
    || Boolean(album && !album.author && titleKey(name.replace(bareYear, "")) === titleKey(credits.baseTitle));
}

function conflictingCredit(value: string | undefined, credits: Credits, author: string) {
  if (!value || !/\sby\s/i.test(value)) return false;
  const label = parseNarratedName(value, true);
  if (label) return titleKey(label.baseTitle) !== titleKey(credits.baseTitle)
    || normalized(label.narrator) !== normalized(credits.narrator)
    || Boolean(label.author && normalized(label.author) !== normalized(author));
  const byline = /^(.+)\s+by\s+(.+)$/i.exec(value);
  return Boolean(byline && (titleKey(byline[1]) !== titleKey(credits.baseTitle) || normalized(byline[2]) !== normalized(author)));
}

function canSelectNarrated(group: Group, ordered: AudioFile[], credits: Credits, author: string,
  taggedAuthor: string, parent: string): boolean {
  if (!author || normalized(author) === normalized(credits.narrator) || ordered.length < 2
    || group.reviewReason || group.method !== "folder"
    || !ordered.every(file => (file.tags.duration ?? 0) > 0 && /\.mp3$/i.test(file.path))) return false;
  // An explicit byline or an author directory must independently support the
  // artist. A repeated reader credit in an artist field is not an author.
  if (normalized(credits.author ?? parent) !== normalized(author)) return false;
  const label = parseNarratedName(taggedAuthor, true);
  if (label && (titleKey(label.baseTitle) !== titleKey(credits.baseTitle)
    || normalized(label.narrator) !== normalized(credits.narrator))) return false;
  if (normalized(label?.author ?? taggedAuthor) !== normalized(author)
    && !(normalized(author) === normalized(parent) && normalized(taggedAuthor).startsWith(normalized(parent) + " ")
      && /\b(?:chronicles|trilogy|series|saga)$/i.test(taggedAuthor))) return false;
  if (!ordered.every(({ tags, path }, index) =>
    tags.artist === taggedAuthor && (!tags.trackArtist || tags.trackArtist === taggedAuthor)
    && !conflictingCredit(tags.title, credits, author) && !conflictingCredit(stem(path), credits, author)
    && (!tags.narrator || normalized(tags.narrator) === normalized(credits.narrator))
    && tags.album && corroboratesAlbum(tags.album, credits, author)
    && (tags.trackTotal === undefined || tags.trackTotal === ordered.length)
    && (tags.discTotal === undefined || tags.discTotal === 1)
    && (tags.disc === undefined || tags.disc === 1)
    && (group.sequence || tags.track === index + 1))) return false;
  if (group.sequence) return true;
  if (ordered.some(file => chapterNumber(file.path) === undefined && sequencePosition(file))) return false;
  // Without a declared total require independent, contiguous filename numbers.
  const numbers = ordered.map(file => chapterNumber(file.path));
  const sequential = numbers.every((number, i) => number === i + 1);
  return numbers.every(number => number === undefined) ? completeTrackSequence(ordered) : sequential;
}

function metadataFor(group: Group, ordered: AudioFile[], audioByDirectory: ReadonlyMap<string, number>,
  releaseYears: ReadonlyMap<string, Set<string>>) {
  const first = ordered[0];
  if (group.story) return {
    ...group.story, narratorFromName: true as const, reviewReason: group.reviewReason,
    evidence: [group.sequence ? "The anthology's numbered stories include an introduction and notes."
      : "The story title and author come from the filenames within the anthology."],
    autoImportEligible: false, selectionEligible: false,
  };
  const titles = distinct(ordered.map(file => file.tags.title));
  const albums = distinct(ordered.map(file => file.tags.album).filter(meaningfulAlbum));
  const authors = distinct(ordered.map(file => file.tags.artist));
  const narrators = distinct(ordered.map(file => file.tags.narrator));
  const taggedAuthor = (group.method === "numberedTracks" ? first.tags.trackArtist : authors[0]) ?? "";
  let bookDirectory = group.directory;
  if (/^(?:tracks?|audio|files|audiobook)$/i.test(path.posix.basename(bookDirectory))) {
    bookDirectory = path.posix.dirname(bookDirectory);
  }
  const folder = path.posix.basename(bookDirectory);
  const ownsDirectory = audioByDirectory.get(bookDirectory) === group.files.length;
  const usesFolderTitle = group.method === "folder" && folder !== ".";
  const name = usesFolderTitle ? folder
    : group.method === "parts" ? explicitPart(first.path)!.title : stem(first.path);
  const prefixed = /^(\d{1,3}(?:\.\d+)?)\s*[-._]\s*(.+)$/.exec(name);
  const suffixed = /^(.+?)\s+-\s+(.+?),\s+(?:book|vol\.?)\s+(\d+(?:\.\d+)?)$/i.exec(name);
  let title = suffixed?.[1] ?? prefixed?.[2] ?? name;
  if (taggedAuthor && normalized(title.split(" - ")[0]) === normalized(taggedAuthor)) {
    title = title.split(" - ").slice(1).join(" - ") || title;
  }
  if (group.method === "tags" && albums.length === 1) title = albums[0];
  if (group.method === "numberedTracks") title = first.tags.album ?? title;
  if (group.method === "recording") title = standaloneMp3(first) ?? title;
  title = title.replace(/\s*\(unabridged\)\s*$/i, "").trim();
  const fromTitle = usesFolderTitle && !ownsDirectory ? undefined : parseNarratedName(title);
  const fromFolder = ownsDirectory ? parseNarratedName(folder) : undefined;
  const folderCredit = fromFolder && (group.method === "folder"
    || matchesTitle(fromFolder.baseTitle, fromTitle?.baseTitle ?? title)) ? fromFolder : undefined;
  const credits = fromTitle ? {
    ...fromTitle,
    author: fromTitle.author ?? folderCredit?.author,
    abridged: fromTitle.abridged ?? folderCredit?.abridged,
    qualifier: fromTitle.qualifier ?? folderCredit?.qualifier,
    series: fromTitle.series ?? folderCredit?.series,
    seriesNumber: fromTitle.seriesNumber ?? folderCredit?.seriesNumber,
  } : folderCredit;
  const authorLabel = parseNarratedName(taggedAuthor, Boolean(credits));
  // "1975 Swag" may be dated, but "2001 A Space Odyssey" may be the
  // complete title. Require corroboration from track names or a collection
  // of dated releases with no track names preserving that year.
  if (credits && !credits.author && bareYear.test(credits.baseTitle)) {
    const short = credits.baseTitle.replace(bareYear, "");
    const datedSeries = (releaseYears.get(path.posix.dirname(bookDirectory))?.size ?? 0) >= 3;
    const exactAlbum = ordered.some(file => titleKey(file.tags.album ?? "") === titleKey(credits.baseTitle));
    const namedTracks = ordered.every(file => titleKey(sequencePosition(file)?.title ?? "") === titleKey(short));
    const includesYear = ordered.some(file => [stem(file.path), file.tags.title ?? ""].some(value =>
      titleKey(value).includes(titleKey(credits.baseTitle))));
    if (!exactAlbum && (namedTracks || (datedSeries && !includesYear))) {
      credits.baseTitle = short;
    }
  }
  let author = credits?.author ?? taggedAuthor;
  const parent = path.posix.basename(path.posix.dirname(bookDirectory)).replace(narratedReleaseSuffix, "");
  const seriesByline = /^(.+\bseries)\s+by\s+(.+)$/i.exec(parent);
  if (credits && !credits.author && ownsDirectory && normalized(parent) === normalized(taggedAuthor) && seriesByline) {
    author = seriesByline[2];
    const numbered = /^(\d{1,2})\s+(.+)$/.exec(credits.baseTitle);
    if (numbered) {
      credits.baseTitle = numbered[2];
      credits.series = seriesByline[1];
      credits.seriesNumber = Number(numbered[1]);
    }
  } else if (credits && !credits.author && ownsDirectory && parent && parent !== "."
    && normalized(taggedAuthor).startsWith(normalized(parent) + " ") && /\b(?:chronicles|trilogy|series|saga)$/i.test(taggedAuthor)) {
    author = parent;
  }
  if (!credits?.author && authorLabel) {
    author = "";
    if (credits && matchesTitle(credits.baseTitle, authorLabel.baseTitle)) {
      author = authorLabel.author ?? "";
    } else if (!credits) {
      const byline = /^(\S.*)\s+by\s+([^()]+?)(?:\s+\([^()]+\))?$/i.exec(stem(first.path));
      const comparisonTitle = title.replace(leadingYear, "").replace(/\s+\([^()]+\)$/, "");
      if (byline && normalized(byline[1]) === normalized(comparisonTitle)) author = byline[2].trim();
    }
  } else if (credits && !credits.author && normalized(credits.narrator) === normalized(taggedAuthor)) {
    author = "";
  }
  const narrator = credits?.narrator ?? narrators[0];
  if (credits) {
    const baseTitle = normalized(title) === normalized(credits.baseTitle) ? title : credits.baseTitle;
    title = baseTitle + (credits.abridged ? " (Abridged)" : "") + (credits.qualifier ? " " + credits.qualifier : "");
  }
  const evidence = [
    "folder" === group.method ? "Audio tracks share a dedicated folder."
      : "parts" === group.method ? "Filenames identify numbered parts with the same base title."
        : "discs" === group.method ? "Matching filenames appear in distinct numbered disc folders."
        : "numberedTracks" === group.method ? "Filenames and tags identify one continuous track sequence across the numbered album sections."
        : "tags" === group.method ? "Audio tracks share an album and author, and their filenames support the track numbering."
          : group.method === "recording" ? "One book-length MP3. Its title and author tags match the filename."
            : "One standalone audio file.",
    "Path title: " + name,
    ...(group.sequence ? [group.sequence + " determine the playback order."] : []),
    ...(credits ? ["Narrator credit: " + credits.narrator] : []),
    ...albums.slice(0, 3).map(album => "Album tag: " + album),
    ...titles.slice(0, 2).map(title => "Title tag: " + title),
    ...authors.slice(0, 2).map(artist => "Artist tag: " + artist),
    ...narrators.slice(0, 2).map(narrator => "Narrator tag: " + narrator),
  ];
  const conflictingContainer = group.method === "container" && albums.some(album => {
    const albumKey = normalized(album);
    const titleKey = normalized(title);
    if (albumKey === titleKey) return false;
    if (/\b(vol(?:ume)?s?|books?)\b/i.test(album + " " + title)) return true;
    return !titleKey.includes(albumKey) && !albumKey.includes(titleKey);
  });
  const duration = ordered.every(file => file.tags.duration !== undefined)
    ? ordered.reduce((sum, file) => sum + (file.tags.duration ?? 0), 0) : undefined;
  const series = credits?.series ?? suffixed?.[2] ?? (group.method === "folder" && prefixed
    ? path.posix.basename(path.posix.dirname(bookDirectory)) : undefined);
  const seriesNumber = credits?.seriesNumber ?? ((suffixed || prefixed) && group.method !== "numberedTracks"
    ? Number(suffixed?.[3] ?? prefixed?.[1]) : undefined);
  const autoImportEligible = !credits && !authorLabel && !group.reviewReason && !conflictingContainer && Boolean(author)
    && ![title, name, ...albums, ...titles].some(value => COMBINED_RECORDING.test(value))
    && (group.method === "recording"
      || (group.method === "container" && completeRecording(first) && matchesTitle(title, first.tags.title ?? first.tags.album))
      || (group.method === "folder" && Boolean(folder) && (duration ?? 0) >= MIN_STANDALONE_SECONDS && ordered.every(file => matchesTitle(title, file.tags.album)
        && normalized(file.tags.artist ?? "") === normalized(author))
        && (ordered.length === 1 ? completeRecording(first) : completeTrackSequence(ordered))));
  const selectionEligible = Boolean(credits && ownsDirectory && (duration ?? 0) >= MIN_STANDALONE_SECONDS
    && ![title, name, ...albums, ...titles].some(value => COMBINED_RECORDING.test(value))
    && canSelectNarrated(group, ordered, credits, author, taggedAuthor, parent));
  if (selectionEligible) evidence.push("The author, album and consecutive tracks agree with the credited book folder.");
  return { title, author, evidence, duration, autoImportEligible, selectionEligible, narrator, narratorFromName: credits ? true as const : undefined,
    series: series === "." ? undefined : series,
    seriesNumber,
    requiresAllTracks: group.method === "numberedTracks" || (group.sequence && selectionEligible) ? true as const : undefined,
    reviewReason: group.reviewReason ?? (conflictingContainer
      ? "The filename and album tag disagree. Confirm the title and whether this is a combined recording." : undefined) };
}

function ownExtras(candidates: CollectionCandidate[], groups: Group[], extras: string[], unassigned: string[]): string[] {
  const leftovers: string[] = [];
  for (const extra of extras) {
    const extension = path.posix.extname(extra).toLowerCase();
    const artwork = IMAGE_EXTENSIONS.has(extension);
    const metadata = extension === ".json";
    if (!artwork && !metadata) {
      leftovers.push(extra);
      continue;
    }
    const directory = logicalDirectory(extra);
    const matching = groups.map((group, index) => ({ group, index })).filter(({ group }) =>
      group.files.some(file => path.posix.dirname(file.path) === path.posix.dirname(extra)
        && normalized(stem(file.path)) === normalized(stem(extra))));
    const structural = groups.map((group, index) => ({ group, index })).filter(({ group }) =>
      directory && (group.directory === directory || group.directory.startsWith(directory + "/")));
    const relatedUnassigned = unassigned.some(file => logicalDirectory(file) === directory
      || logicalDirectory(file).startsWith(directory + "/"));
    const owner = matching.length === 1 ? matching[0]
      : !relatedUnassigned && structural.length === 1 ? structural[0] : undefined;
    if (owner && (artwork || path.posix.basename(extra).toLowerCase() === "metadata.json" || matching.length === 1)) {
      candidates[owner.index].extras.push(extra);
    } else {
      leftovers.push(extra);
    }
  }
  for (const candidate of candidates) {
    const counts = new Map<string, number>();
    for (const extra of candidate.extras) {
      const name = path.posix.basename(extra).toLowerCase();
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    candidate.extras = candidate.extras.filter(extra => {
      if (counts.get(path.posix.basename(extra).toLowerCase()) === 1) return true;
      leftovers.push(extra);
      return false;
    });
  }
  return leftovers.sort(compare);
}

export async function analyzeCollection(input: string, options: {
  signal?: AbortSignal;
  onAudioProgress?: (processed: number, total: number) => void;
} = {}): Promise<CollectionPreview> {
  const { signal, onAudioProgress } = options;
  signal?.throwIfAborted();
  if (!(await fs.promises.lstat(input)).isDirectory()) throw new Error("Collection must be a directory");
  const root = await fs.promises.realpath(input);
  const warnings: string[] = [];
  const files = await inventory(root, warnings, signal);
  const incompleteInventory = warnings.length > 0;
  const audio = files.filter(file => isAudio(file.path));
  let processed = 0;
  onAudioProgress?.(processed, audio.length);
  const taggedAudio = await Promise.all(audio.map(file => metadataLimit(async (): Promise<AudioFile> => {
    signal?.throwIfAborted();
    try {
      return { path: file.path, tags: await readTags(root, file, signal) };
    } catch {
      signal?.throwIfAborted();
      warnings.push("Could not read audio metadata: " + file.path);
      return { path: file.path, tags: {} };
    } finally {
      processed += 1;
      onAudioProgress?.(processed, audio.length);
    }
  })));
  const directories = new Map<string, AudioFile[]>();
  for (const file of taggedAudio) {
    const directory = logicalDirectory(file.path);
    const group = directories.get(directory);
    if (group) group.push(file);
    else directories.set(directory, [file]);
  }
  const mixedTrackAlbums = [...directories.values()].some(group => {
    const albums = group.flatMap(file => {
      const album = file.tags.album;
      if (isBookContainer(file.path) || !meaningfulAlbum(album)) return [];
      return [normalized(album).replace(/\s+(?:disc|cd|disk|part|pt)\s*\d+(?:\s+of\s+\d+)?$/, "")];
    });
    return new Set(albums).size > 1;
  });
  const unassigned: string[] = [];
  const groups = [...directories].flatMap(([directory, files]) => groupsForDirectory(directory, files, unassigned));
  const audioByDirectory = new Map<string, number>();
  const releaseYears = new Map<string, Set<string>>();
  for (const [directory, tracks] of directories) {
    const parent = path.posix.dirname(directory);
    const name = path.posix.basename(directory);
    if (narratedReleaseSuffix.test(parent) && bareYear.test(name) && parseNarratedName(name)) {
      const years = releaseYears.get(parent) ?? new Set<string>();
      years.add(name.slice(0, 4));
      releaseYears.set(parent, years);
    }
    for (let owner = directory; owner && owner !== "."; owner = path.posix.dirname(owner)) {
      audioByDirectory.set(owner, (audioByDirectory.get(owner) ?? 0) + tracks.length);
    }
  }
  const candidates = groups.map((group): CollectionCandidate => {
    const ordered = group.sequence ? group.files : group.files.sort(trackOrder);
    const paths = ordered.map(file => file.path);
    return {
      id: createHash("sha256").update(JSON.stringify([...paths].sort(compare))).digest("hex"),
      files: paths,
      extras: [],
      ...metadataFor(group, ordered, audioByDirectory, releaseYears),
    };
  });
  const byTitle = new Map<string, CollectionCandidate[]>();
  for (const candidate of candidates) {
    const work = candidate.title.replace(/\s+\[[^\]]+\]$/, "").replace(/\s+\(Abridged\)$/i, "");
    const key = JSON.stringify([normalized(work), normalized(candidate.author)]);
    const others = byTitle.get(key) ?? [];
    others.push(candidate);
    byTitle.set(key, others);
  }
  for (const duplicates of byTitle.values()) {
    if (duplicates.length < 2) continue;
    for (const candidate of duplicates) {
      candidate.autoImportEligible = false;
      candidate.selectionEligible = false;
      candidate.reviewReason ??= "Another recording in this collection has the same title and author.";
    }
  }
  const extras = ownExtras(candidates, groups, files.filter(file => !isAudio(file.path)).map(file => file.path), unassigned);
  candidates.sort((a, b) => compare(a.files[0], b.files[0]));
  const fingerprint = createHash("sha256").update(JSON.stringify(files))
    .update(JSON.stringify(candidates.map(({ id, title, author, narrator }) => [id, title, author, narrator])));
  // A preview made before these tracks were grouped must be refreshed before approval.
  for (const candidate of candidates) if (candidate.requiresAllTracks) fingerprint.update(JSON.stringify(candidate.files));
  return {
    candidates,
    unassigned: unassigned.sort(compare),
    extras,
    warnings: warnings.sort(compare),
    fingerprint: fingerprint.digest("hex"),
    files,
    mixedTrackAlbums,
    incompleteInventory,
  };
}
