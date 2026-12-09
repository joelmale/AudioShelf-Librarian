import { z } from "zod";
import { ABSClient } from "../../curator/core/absClient.js";

const BATCH_SIZE = 50;
const CACHE_MS = 5 * 60_000;
const RETRY_MS = 30_000;
const fileSchema = z.object({ metadata: z.object({ ext: z.string() }) });

type Inventory = {
  total: number;
  checked: number;
  formats: Array<{ extension: string; books: number }>;
  mixed: number;
  noAudio: number;
  unavailable: number;
};

type Scan = Inventory & { batchFailed: boolean };

type Result =
  | { status: "checking"; checked: number; total: number | null }
  | ({ status: "ready"; checkedAt: number } & Inventory)
  | { status: "failed" };

type Run = { url: string; token: string; result: Result; expiresAt: number };

function bookFormat(files: unknown): string | undefined {
  if (!Array.isArray(files)) return undefined;
  if (files.length === 0) return "noAudio";

  const formats = new Set<string>();
  for (const file of files) {
    const parsed = fileSchema.safeParse(file);
    if (!parsed.success) return undefined;
    const extension = parsed.data.metadata.ext.trim().toLowerCase().replace(/^\./, "");
    if (!/^[a-z0-9]{1,10}$/.test(extension)) return undefined;
    formats.add(extension);
  }
  return formats.size === 1 ? formats.values().next().value : "mixed";
}

export async function collectLibraryAudioFormats(
  client: Pick<ABSClient, "getLibraries" | "getLibraryItems" | "getBookAudioFiles">,
  onProgress: (checked: number, total: number) => void,
): Promise<Scan> {
  const ids = new Set<string>();
  for (const library of await client.getLibraries()) {
    if (library.mediaType !== "book") continue;
    for (const item of await client.getLibraryItems(library.id)) ids.add(item.id);
  }

  const bookIds = [...ids];
  const total = bookIds.length;
  const counts = new Map<string, number>();
  let mixed = 0;
  let noAudio = 0;
  let checked = 0;
  let consecutiveFailures = 0;
  let batchFailed = false;
  onProgress(checked, total);

  for (let offset = 0; offset < total; offset += BATCH_SIZE) {
    const batch = bookIds.slice(offset, offset + BATCH_SIZE);
    let items: Awaited<ReturnType<ABSClient["getBookAudioFiles"]>>;
    try {
      items = await client.getBookAudioFiles(batch);
      consecutiveFailures = 0;
    } catch {
      batchFailed = true;
      if (++consecutiveFailures === 2) break;
      checked += batch.length;
      onProgress(checked, total);
      continue;
    }
    const byId = new Map(items.map((item) => [item.id, item.media?.audioFiles]));
    for (const id of batch) {
      const format = bookFormat(byId.get(id));
      if (format === "mixed") mixed++;
      else if (format === "noAudio") noAudio++;
      else if (format) counts.set(format, (counts.get(format) ?? 0) + 1);
    }
    checked += batch.length;
    onProgress(checked, total);
  }

  const formats = [...counts].map(([extension, books]) => ({ extension, books }))
    .sort((a, b) => b.books - a.books || a.extension.localeCompare(b.extension));
  const measured = mixed + noAudio + formats.reduce((sum, format) => sum + format.books, 0);
  return { total, checked, formats, mixed, noAudio, unavailable: total - measured, batchFailed };
}

export class LibraryAudioFormats {
  private run?: Run;

  get(url: string, token: string): Result {
    const current = this.run;
    if (current?.url === url && current.token === token && Date.now() < current.expiresAt) {
      return current.result;
    }

    const run: Run = {
      url, token, result: { status: "checking", checked: 0, total: null }, expiresAt: Infinity,
    };
    this.run = run;
    void collectLibraryAudioFormats(new ABSClient(url, token), (checked, total) => {
      run.result = { status: "checking", checked, total };
    }).then(({ batchFailed, ...inventory }) => {
      const checkedAt = Date.now();
      run.result = { ...inventory, status: "ready", checkedAt };
      run.expiresAt = checkedAt + (batchFailed ? RETRY_MS : CACHE_MS);
    }).catch(() => {
      run.result = { status: "failed" };
      run.expiresAt = Date.now() + RETRY_MS;
    });
    return run.result;
  }
}
