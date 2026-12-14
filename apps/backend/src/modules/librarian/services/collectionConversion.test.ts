import fs, { type FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyConvertedCollectionAudio } from "./collectionConversion.js";

const RATE = 4_000;
const TRACK_SECONDS = 20;
const TRACK_SAMPLES = RATE * TRACK_SECONDS;
let sandbox: string;
let source: string;
let library: string;
let target: string;

function voice(index: number, track: number): number {
  // Deterministic irregular waveform with a varying envelope.
  const envelope = 0.5 + 0.4 * Math.cos(index / 840);
  const noise = Math.imul(index ^ (index >>> 5), 0x46d3a017 * track) >>> 16;
  return Math.round((noise - 32_768) * 0.5 * envelope);
}

function readerFor(options: { replaced?: boolean; short?: boolean; drift?: number; mute?: boolean } = {}) {
  return {
    duration: vi.fn(async (_file: FileHandle, format: "mp3" | "mov") =>
      format === "mp3" ? TRACK_SECONDS : options.short ? 18 : 2 * TRACK_SECONDS),
    sample: vi.fn(async (file: FileHandle, format: "mp3" | "mov", start: number, length: number) => {
      const label = Buffer.alloc(1);
      await file.read(label, 0, 1, 0);
      const offset = Math.round(start * RATE);
      return Int16Array.from({ length: Math.round(length * RATE) }, (_, index) => {
        if (options.mute) return 0;
        const local = offset + index;
        if (format === "mp3") return voice(local, Number(label.toString()));
        const shifted = local - (options.drift ?? 0);
        if (shifted < 0 || shifted >= 2 * TRACK_SAMPLES) return 0;
        const track = Math.floor(shifted / TRACK_SAMPLES) + 1;
        const recording = options.replaced && track === 2 ? 7 : track;
        return voice(shifted % TRACK_SAMPLES, recording) * 0.7;
      });
    }),
  };
}

async function conversion(signal?: AbortSignal) {
  const tracks = await Promise.all(["1.mp3", "2.mp3"].map(async filename => ({
    path: filename, ...await fs.lstat(path.join(source, filename)),
  })));
  return { tracks, source, target, library, signal };
}

beforeEach(async () => {
  sandbox = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "collection-conversion-")));
  source = path.join(sandbox, "inbox");
  library = path.join(sandbox, "library");
  target = path.join(library, "Book");
  await fs.mkdir(source);
  await fs.mkdir(target, { recursive: true });
  await fs.writeFile(path.join(source, "1.mp3"), "1");
  await fs.writeFile(path.join(source, "2.mp3"), "2");
  await fs.writeFile(path.join(target, "Book.m4b"), "converted");
  await fs.writeFile(path.join(target, "cover.jpg"), "cover");
});

afterEach(async () => {
  await fs.rm(sandbox, { recursive: true, force: true });
});

describe("converted collection audio verification", () => {
  it("checks each source track against its corresponding audio after encoding and time drift", async () => {
    const reader = readerFor({ drift: 1_145 });
    expect(await verifyConvertedCollectionAudio(await conversion(), reader)).toBe(true);
    expect(reader.duration).toHaveBeenCalledTimes(3);
    expect(reader.sample.mock.calls.map(call => call[1])).toEqual(["mp3", "mov", "mp3", "mov", "mov", "mov"]);
    for (const [, , , length] of reader.sample.mock.calls) expect(length).toBeLessThan(8);
  });

  it("rejects different content even when durations and the first track match", async () => {
    const reader = readerFor({ replaced: true });
    expect(await verifyConvertedCollectionAudio(await conversion(), reader)).toBe(false);
    expect(reader.sample).toHaveBeenCalledTimes(4);
  });

  it("tries nearby audio when the first window is uninformative", async () => {
    const reader = readerFor();
    reader.sample.mockImplementationOnce(async () => new Int16Array(1.6 * RATE));
    expect(await verifyConvertedCollectionAudio(await conversion(), reader)).toBe(true);
    expect(reader.sample.mock.calls.map(call => call[1])).toEqual(["mp3", "mp3", "mov", "mp3", "mov", "mov", "mov"]);
  });

  it("rejects truncated conversions and ambiguous silent samples", async () => {
    const short = readerFor({ short: true });
    expect(await verifyConvertedCollectionAudio(await conversion(), short)).toBe(false);
    expect(short.sample).not.toHaveBeenCalled();
    expect(await verifyConvertedCollectionAudio(await conversion(), readerFor({ mute: true }))).toBe(false);
  });

  it.each([0, 2 * TRACK_SECONDS - 0.25])("requires decodable audio at stream edge %s despite an intact duration", async edge => {
    const reader = readerFor();
    const sample = reader.sample.getMockImplementation()!;
    reader.sample.mockImplementation(async (...args) => {
      if (args[1] === "mov" && args[2] === edge && args[3] === 0.25) return new Int16Array(12);
      return sample(...args);
    });
    expect(await verifyConvertedCollectionAudio(await conversion(), reader)).toBe(false);
    expect(reader.sample).toHaveBeenCalledWith(expect.anything(), "mov", edge, 0.25, expect.any(AbortSignal));
  });

  it("requires each short track to match a distinct range in playback order", async () => {
    const reader = readerFor();
    reader.duration.mockImplementation(async (_file, format) => format === "mp3" ? 2 : 4);
    let secondTrackPresent = true;
    reader.sample.mockImplementation(async (_file, format, start, length) => {
      const firstSample = Math.round(start * RATE);
      return Int16Array.from({ length: Math.round(length * RATE) }, (_, index) => {
        const sample = firstSample + index;
        if (format === "mp3") return voice(index, 1);
        if (sample < 5_200) return voice(sample, 1);
        return secondTrackPresent && sample >= 10_800 ? voice(sample - 10_800, 1) : 0;
      });
    });
    expect(await verifyConvertedCollectionAudio(await conversion(), reader)).toBe(true);
    secondTrackPresent = false;
    expect(await verifyConvertedCollectionAudio(await conversion(), reader)).toBe(false);
  });

  it("rejects swapped short tracks even if both match within the allowed drift", async () => {
    const reader = readerFor();
    const request = await conversion();
    reader.duration.mockImplementation(async (_file, format) => format === "mp3" ? 2 : 4);
    let swapped = false;
    reader.sample.mockImplementation(async (file, format, start, length) => {
      const label = Buffer.alloc(1);
      await file.read(label, 0, 1, 0);
      return Int16Array.from({ length: Math.round(length * RATE) }, (_, i) => {
        const offset = Math.round(start * RATE) + i;
        const track = offset < 2 * RATE ? 1 : 2;
        return voice(offset % (2 * RATE), format === "mp3" ? Number(label.toString()) : swapped ? 3 - track : track);
      });
    });
    expect(await verifyConvertedCollectionAudio(request, reader)).toBe(true);
    swapped = true;
    expect(await verifyConvertedCollectionAudio(request, reader)).toBe(false);
  });

  it("rejects extra audio and does not follow linked files", async () => {
    const reader = readerFor();
    const extra = path.join(target, "second.mp3");
    await fs.writeFile(extra, "unrelated");
    expect(await verifyConvertedCollectionAudio(await conversion(), reader)).toBe(false);
    expect(reader.duration).not.toHaveBeenCalled();
    await fs.unlink(extra);

    const linked = path.join(target, "Book.m4b");
    await fs.rename(linked, path.join(sandbox, "outside.m4b"));
    await fs.symlink(path.join(sandbox, "outside.m4b"), linked, "file");
    expect(await verifyConvertedCollectionAudio(await conversion(), reader)).toBe(false);
    expect(reader.duration).not.toHaveBeenCalled();
  });

  it("rechecks earlier tracks after sampling and propagates cancellation", async () => {
    const reader = readerFor();
    const sample = reader.sample.getMockImplementation()!;
    reader.sample.mockImplementation(async (...args) => {
      const result = await sample(...args);
      if (args[1] === "mov" && args[2] > TRACK_SECONDS) await fs.writeFile(path.join(source, "1.mp3"), "changed");
      return result;
    });
    expect(await verifyConvertedCollectionAudio(await conversion(), reader)).toBe(false);
    expect(reader.sample).toHaveBeenCalledTimes(6);

    const control = new AbortController();
    const cancelled = readerFor();
    cancelled.duration.mockImplementationOnce(async () => {
      control.abort();
      throw control.signal.reason;
    });
    await expect(verifyConvertedCollectionAudio(await conversion(control.signal), cancelled)).rejects.toThrow("aborted");
    expect(cancelled.sample).not.toHaveBeenCalled();
  });
});
