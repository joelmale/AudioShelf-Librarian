import { describe, expect, it, vi } from "vitest";
import { absLibrariesResponseSchema, absLibraryItemSchema } from "../../curator/core/types.js";
import { collectLibraryAudioFormats } from "./libraryAudioFormats.js";

const fixture = (ids: string[]) => ({
  getLibraries: vi.fn().mockResolvedValue(absLibrariesResponseSchema.parse({
    libraries: [{ id: "books", name: "Books", mediaType: "book" }, { id: "podcasts", name: "Podcasts", mediaType: "podcast" }],
  }).libraries),
  getLibraryItems: vi.fn().mockResolvedValue(ids.map((id) => absLibraryItemSchema.parse({ id, media: { metadata: {} } }))),
  getBookAudioFiles: vi.fn(),
});

describe("library audio formats", () => {
  it("counts each book once and distinguishes a measured zero from missing information", async () => {
    const client = fixture(["mp3", "mixed", "ebook", "partial", "omitted", "m4a", "mp3"]);
    const progress = vi.fn();
    const file = (ext: string) => ({ metadata: { ext } });
    client.getBookAudioFiles.mockResolvedValue([
      { id: "mp3", media: { audioFiles: [file(".MP3"), file(".mp3")] } },
      { id: "mixed", media: { audioFiles: [file(".mp3"), file(".m4b")] } },
      { id: "ebook", media: { audioFiles: [] } },
      { id: "partial", media: { audioFiles: [file(".m4b"), {}] } },
      { id: "m4a", media: { audioFiles: [file(".m4a")] } },
      { id: "omitted", media: { audioFiles: null } },
    ]);

    await expect(collectLibraryAudioFormats(client, progress)).resolves.toEqual({
      total: 6, checked: 6,
      formats: [{ extension: "m4a", books: 1 }, { extension: "mp3", books: 1 }],
      mixed: 1, noAudio: 1, unavailable: 2, batchFailed: false,
    });
    expect(client.getLibraryItems.mock.calls).toEqual([["books"]]);
    expect(progress.mock.calls).toEqual([[0, 6], [6, 6]]);
  });

  it("retains measured batches when Audiobookshelf fails partway through", async () => {
    const client = fixture(Array.from({ length: 151 }, (_, i) => String(i)));
    client.getBookAudioFiles
      .mockResolvedValueOnce([{ id: "0", media: { audioFiles: [{ metadata: { ext: ".m4b" } }] } }])
      .mockRejectedValue(new Error("Offline"));

    await expect(collectLibraryAudioFormats(client, vi.fn())).resolves.toMatchObject({
      total: 151, formats: [{ extension: "m4b", books: 1 }], unavailable: 150, batchFailed: true,
    });
    expect(client.getBookAudioFiles.mock.calls.map(([ids]) => ids.length)).toEqual([50, 50, 50]);
  });
});
