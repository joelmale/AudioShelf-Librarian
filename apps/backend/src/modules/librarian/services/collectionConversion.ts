import { spawn } from "node:child_process";
import { constants, type Stats } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import pLimit from "p-limit";
import { assertContained } from "../../../security/paths.js";
import { AUDIO_EXTENSIONS } from "./audioLayout.js";
import type { CollectionFile } from "./collectionAnalyzer.js";

const SAMPLE_RATE = 4_000;
const SAMPLE_SECONDS = 1.6;
const EDGE_SAMPLE_SECONDS = 0.25;
const MAX_SEEK_DRIFT_SECONDS = 3;
const MAX_TRACKS = 600;
const MAX_TARGET_ENTRIES = 500;
const MAX_OUTPUT_BYTES = 128 * 1024;
const PROCESS_TIMEOUT_MS = 10_000;
const BOOK_TIMEOUT_MS = 240_000;
const MIN_CORRELATION = 0.86;
const verificationSlots = pLimit(2);

type Format = "mp3" | "mov";
type Identity = Pick<Stats, "dev" | "ino" | "size" | "mtimeMs" | "ctimeMs">;

interface AudioFile {
  path: string;
  root: string;
  identity: Identity;
}

interface AudioReader {
  duration: (file: FileHandle, format: Format, signal: AbortSignal) => Promise<number>;
  sample: (file: FileHandle, format: Format, start: number, length: number, signal: AbortSignal) => Promise<Int16Array>;
}

interface Conversion {
  source: string;
  tracks: readonly CollectionFile[];
  target: string;
  library: string;
  signal?: AbortSignal;
}

function sameFile(left: Identity, right: Identity): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size
    && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

async function exactFile(file: AudioFile): Promise<void> {
  const resolved = await assertContained(file.path, file.root, { mustExist: true });
  if (path.relative(file.path, resolved)) throw new Error("Audio path changed");
  const stat = await fs.lstat(file.path);
  if (!stat.isFile() || !sameFile(stat, file.identity)) throw new Error("Audio file changed");
}

async function withAudio<T>(file: AudioFile, read: (handle: FileHandle) => Promise<T>): Promise<T> {
  await exactFile(file);
  const handle = await fs.open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !sameFile(stat, file.identity)) throw new Error("Audio file changed");
    const result = await read(handle);
    if (!sameFile(await handle.stat(), file.identity)) throw new Error("Audio file changed during verification");
    await exactFile(file);
    return result;
  } finally {
    await handle.close();
  }
}

function runAudioTool(command: string, args: string[], file: FileHandle, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted();
  // Seek within an inherited read-only descriptor so the tool never reopens a user pathname.
  if (process.platform !== "linux") throw new Error("Pinned audio verification requires Linux");
  return new Promise((resolve, reject) => {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(PROCESS_TIMEOUT_MS)]);
    const child = spawn(command, args, {
      signal: bounded, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore", file.fd],
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    child.stdout!.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) child.kill("SIGKILL");
      else chunks.push(chunk);
    });
    child.on("error", reject);
    child.on("close", code => {
      if (code !== 0 || bytes > MAX_OUTPUT_BYTES || bounded.aborted) {
        reject(new Error("Audio could not be read for conversion verification"));
      } else {
        resolve(Buffer.concat(chunks, bytes));
      }
    });
  });
}

function inputOptions(format: Format): string[] {
  return ["-v", "error", "-protocol_whitelist", "file", "-f", format,
    ...(format === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : [])];
}

const audioReader: AudioReader = {
  async duration(file, format, signal) {
    const output = await runAudioTool(process.env.FFPROBE_PATH || "ffprobe", [
      ...inputOptions(format), "-select_streams", "a", "-show_entries", "stream=codec_name,duration",
      "-of", "json", "/proc/self/fd/3",
    ], file, signal);
    const { streams } = JSON.parse(output.toString()) as { streams?: Array<{ codec_name?: string; duration?: string }> };
    if (streams?.length !== 1 || streams[0].codec_name !== (format === "mp3" ? "mp3" : "aac")) {
      throw new Error("Unsupported audio stream");
    }
    const duration = Number(streams[0].duration);
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("Unknown audio duration");
    return duration;
  },
  async sample(file, format, start, length, signal) {
    const output = await runAudioTool(process.env.FFMPEG_PATH || "ffmpeg", [
      "-nostdin", "-xerror", ...inputOptions(format), "-threads", "1", "-ss", start.toFixed(5),
      "-i", "/proc/self/fd/3", "-map", "0:a:0", "-t", length.toFixed(5),
      "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "pipe:1",
    ], file, signal);
    if (output.length % 2) throw new Error("Invalid audio sample");
    const samples = new Int16Array(output.length / 2);
    for (let index = 0; index < samples.length; index++) samples[index] = output.readInt16LE(2 * index);
    return samples;
  },
};

function informative(reference: Int16Array): boolean {
  const rms: number[] = [];
  for (let block = 0; block < 8; block++) {
    const from = Math.floor(reference.length * block / 8);
    const to = Math.floor(reference.length * (block + 1) / 8);
    let energy = 0;
    for (let i = from; i < to; i++) energy += reference[i] ** 2;
    rms.push(Math.sqrt(energy / (to - from)));
  }
  const peak = Math.max(...rms);
  // Silence and stationary tones can match unrelated recordings.
  return peak >= 50 && Math.min(...rms) < 0.8 * peak;
}

function correlation(reference: Int16Array, converted: Int16Array, offset: number, step: number): number {
  let count = 0;
  let aSum = 0;
  let bSum = 0;
  let aSquares = 0;
  let bSquares = 0;
  let dot = 0;
  for (let index = 0; index < reference.length; index += step) {
    const a = reference[index];
    const b = converted[index + offset];
    count++;
    aSum += a;
    bSum += b;
    aSquares += a * a;
    bSquares += b * b;
    dot += a * b;
  }
  return (dot - aSum * bSum / count) / Math.sqrt((aSquares - aSum ** 2 / count) * (bSquares - bSum ** 2 / count));
}

function findSampleOffset(
  reference: Int16Array, converted: Int16Array, expected: number, earliest: number, signal: AbortSignal,
): number | undefined {
  const lastOffset = converted.length - reference.length;
  if (earliest > lastOffset) return undefined;
  const center = Math.min(lastOffset, Math.max(earliest, expected));
  for (let distance = 0; distance <= Math.max(center - earliest, lastOffset - center); distance++) {
    if (distance % 128 === 0) signal.throwIfAborted();
    // Search outward from the nominal offset. Sparse correlation finds likely
    // alignment cheaply and the complete waveform confirms each candidate.
    const offsets = distance === 0 ? [center] : [center - distance, center + distance];
    for (const offset of offsets) {
      if (offset >= earliest && offset <= lastOffset
        && correlation(reference, converted, offset, 12) >= MIN_CORRELATION - 0.06
        && correlation(reference, converted, offset, 1) >= MIN_CORRELATION) return offset;
    }
  }
  return undefined;
}

async function findConvertedAudio(target: string, library: string): Promise<AudioFile | undefined> {
  const files: string[] = [];
  let entryCount = 0;
  for await (const entry of await fs.opendir(target)) {
    if (!entry.isFile() || ++entryCount > MAX_TARGET_ENTRIES) return;
    if (AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) files.push(entry.name);
  }
  if (files.length !== 1 || path.extname(files[0]).toLowerCase() !== ".m4b") return;
  const filename = path.join(target, files[0]);
  return { path: filename, root: library, identity: await fs.lstat(filename) };
}

async function matchTrack(
  file: AudioFile,
  duration: number,
  converted: FileHandle,
  convertedDuration: number,
  timeline: { trackStart: number; position: number; matchedThrough: number },
  reader: AudioReader,
  signal: AbortSignal,
): Promise<number | false | undefined> {
  const { trackStart, position, matchedThrough } = timeline;
  const length = Math.min(SAMPLE_SECONDS, duration * 0.65);
  if (length < 0.75) return false;
  const start = Math.max(0, Math.min(duration - length, duration * position - length / 2));
  const reference = await withAudio(file, handle => reader.sample(handle, "mp3", start, length, signal));
  // A short decode must not be mistaken for the requested comparison window.
  if (reference.length < Math.floor((length - 0.05) * SAMPLE_RATE)) return false;
  if (!informative(reference)) return undefined;
  const seek = Math.max(0, trackStart + start - MAX_SEEK_DRIFT_SECONDS);
  const end = Math.min(convertedDuration, trackStart + start + length + MAX_SEEK_DRIFT_SECONDS);
  if (end - seek < length - 0.05) return false;
  const sample = await reader.sample(converted, "mov", seek, end - seek, signal);
  if (sample.length < Math.floor((end - seek - 0.05) * SAMPLE_RATE)) return false;
  const seekSample = Math.round(seek * SAMPLE_RATE);
  const offset = findSampleOffset(reference, sample, Math.round((trackStart + start - seek) * SAMPLE_RATE),
    Math.max(0, matchedThrough - seekSample), signal);
  return offset === undefined ? false : seekSample + offset + reference.length;
}

async function hasAudioAtStreamEdges(
  file: FileHandle, duration: number, reader: AudioReader, signal: AbortSignal,
): Promise<boolean> {
  if (duration < EDGE_SAMPLE_SECONDS) return false;
  // An intact container index can keep advertising the original duration
  // even when the underlying audio data was truncated.
  for (const start of [0, duration - EDGE_SAMPLE_SECONDS]) {
    const sample = await reader.sample(file, "mov", start, EDGE_SAMPLE_SECONDS, signal);
    if (sample.length < Math.floor((EDGE_SAMPLE_SECONDS - 0.05) * SAMPLE_RATE)) return false;
  }
  return true;
}

async function verify(conversion: Conversion, reader: AudioReader, signal: AbortSignal): Promise<boolean> {
  const { source, tracks, target, library } = conversion;
  signal.throwIfAborted();
  if (!tracks.length || tracks.length > MAX_TRACKS
    || tracks.some(track => path.extname(track.path).toLowerCase() !== ".mp3")) return false;
  const resolved = await assertContained(target, library, { mustExist: true });
  if (path.relative(target, resolved)) return false;
  const targetBefore = await fs.lstat(target);
  if (!targetBefore.isDirectory()) return false;
  const converted = await findConvertedAudio(target, library);
  if (!converted) return false;
  const originals = tracks.map(identity => ({ path: path.resolve(source, identity.path), root: source, identity }));
  return withAudio(converted, async handle => {
    const convertedDuration = await reader.duration(handle, "mov", signal);
    const durations: number[] = [];
    for (const file of originals) durations.push(await withAudio(file, original => reader.duration(original, "mp3", signal)));
    const total = durations.reduce((sum, duration) => sum + duration, 0);
    if (Math.abs(convertedDuration - total) > MAX_SEEK_DRIFT_SECONDS) return false;

    let start = 0;
    let matchedThrough = 0;
    for (const [index, file] of originals.entries()) {
      signal.throwIfAborted();
      const duration = durations[index];
      const first = index === 0;
      const last = index + 1 === originals.length;
      const position = first === last ? 0.5 : first ? 0.15 : 0.85;
      const positions = first && last && duration >= 12 ? [0.15, 0.5, 0.85] : [position];
      for (const position of positions) {
        let match: number | false | undefined;
        // A pause or a stationary opening tone carries little evidence. Look
        // nearby for speech without retrying a genuine content mismatch.
        for (const alternate of [position, Math.max(0.05, position - 0.1), Math.min(0.95, position + 0.1)]) {
          match = await matchTrack(file, duration, handle, convertedDuration,
            { trackStart: start, position: alternate, matchedThrough }, reader, signal);
          if (match !== undefined) break;
        }
        if (!match) return false;
        // Adjacent tracks can have overlapping seek windows. Each match must
        // cover a distinct range in the converted recording.
        matchedThrough = match;
      }
      start += duration;
    }

    if (!await hasAudioAtStreamEdges(handle, convertedDuration, reader, signal)) return false;
    // Recheck files processed early as well as the converted file. Directory
    // identity detects a second audio file appearing during verification.
    for (const file of originals) await exactFile(file);
    signal.throwIfAborted();
    return sameFile(targetBefore, await fs.lstat(target));
  });
}

/**
 * Verify a receipt-backed MP3 import whose library audio is now a single M4B.
 * The existing receipt and source fingerprint are checked by cleanupCoverage.
 * Every original track needs matching audio at its position in the converted
 * recording. A duration match alone never authorizes cleanup.
 */
export async function verifyConvertedCollectionAudio(conversion: Conversion, reader = audioReader): Promise<boolean> {
  return verificationSlots(async () => {
    conversion.signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(BOOK_TIMEOUT_MS);
    const signal = conversion.signal ? AbortSignal.any([conversion.signal, timeout]) : timeout;
    try {
      return await verify(conversion, reader, signal);
    } catch {
      conversion.signal?.throwIfAborted();
      return false;
    }
  });
}
