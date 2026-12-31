import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsStore } from "../../../config/settings.js";
import { QBittorrentService, torrentHashes, torrentMatchesHash } from "./qbittorrent.js";

describe("QBittorrentService live settings", () => {
  const directories: string[] = [];

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const directory of directories.splice(0)) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("uses updated connection settings on the next request and clears the old session", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "audioshelf-qbit-settings-"));
    directories.push(dataDir);
    const store = new SettingsStore(dataDir);
    store.updateSettings({
      qbitUrl: "http://qbit-old:8080",
      qbitUser: "old-user",
      qbitPass: "old-pass",
    });

    const requests: Array<{ url: string; body: BodyInit | null | undefined }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, body: init?.body });
      if (url.endsWith("/api/v2/auth/login")) {
        return new Response("Ok.", { status: 200, headers: { "set-cookie": "SID=test-session; Path=/" } });
      }
      return new Response("", { status: 200 });
    }));

    const service = new QBittorrentService(store);
    await service.addMagnetLink("magnet:?xt=urn:btih:first");

    store.updateSettings({
      qbitUrl: "http://qbit-new:9090/",
      qbitUser: "new-user",
      qbitPass: "new-pass",
    });
    await service.addMagnetLink("magnet:?xt=urn:btih:second");

    expect(requests.map(({ url }) => url)).toEqual([
      "http://qbit-old:8080/api/v2/auth/login",
      "http://qbit-old:8080/api/v2/torrents/add",
      "http://qbit-new:9090/api/v2/auth/login",
      "http://qbit-new:9090/api/v2/torrents/add",
    ]);
    expect((requests[0].body as URLSearchParams).get("username")).toBe("old-user");
    expect((requests[0].body as URLSearchParams).get("password")).toBe("old-pass");
    expect((requests[2].body as URLSearchParams).get("username")).toBe("new-user");
    expect((requests[2].body as URLSearchParams).get("password")).toBe("new-pass");
  });
});

describe("qBittorrent hybrid infohash helpers", () => {
  const V1 = "ff40c8897beec31bfc9fefbc78d1049e05654783";
  const V2_FULL = "0acc127f08a08419951eb227bdf75d731a4d779d112233445566778899aabbcc";
  const V2_TRUNC = V2_FULL.slice(0, 40);

  it("collects deduplicated lowercase hashes across hash, infohash_v1, and full/truncated infohash_v2", () => {
    expect(torrentHashes({ hash: `  ${V1.toUpperCase()}  ` })).toEqual([V1]);
    expect(
      torrentHashes({
        hash: V2_TRUNC.toUpperCase(),
        infohash_v1: ` ${V1.toUpperCase()} `,
        infohash_v2: ` ${V2_FULL.toUpperCase()} `,
      }),
    ).toEqual([V2_TRUNC, V1, V2_FULL]);
    expect(
      torrentHashes({
        hash: V1,
        infohash_v1: "   ",
        infohash_v2: "",
      }),
    ).toEqual([V1]);
  });

  it("matches hash, infohash_v1, full infohash_v2, and truncated infohash_v2 case-insensitively", () => {
    const hybrid = {
      hash: V2_TRUNC,
      infohash_v1: V1,
      infohash_v2: V2_FULL,
    };

    expect(torrentMatchesHash(hybrid, V2_TRUNC.toUpperCase())).toBe(true);
    expect(torrentMatchesHash(hybrid, ` ${V1.toUpperCase()} `)).toBe(true);
    expect(torrentMatchesHash(hybrid, V2_FULL.toUpperCase())).toBe(true);
    expect(torrentMatchesHash(hybrid, V2_TRUNC)).toBe(true);
    expect(torrentMatchesHash(hybrid, "0000000000000000000000000000000000000000")).toBe(false);
    expect(torrentMatchesHash(hybrid, "")).toBe(false);
    expect(torrentMatchesHash(hybrid, "   ")).toBe(false);
    expect(torrentMatchesHash(hybrid, null)).toBe(false);
    expect(torrentMatchesHash(hybrid, undefined)).toBe(false);
  });
});
