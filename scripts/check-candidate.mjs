// No host mounts, published ports or network. Run the probes on container loopback.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const [, , image, revision] = process.argv;
assert(image && revision, "Usage: node scripts/check-candidate.mjs IMAGE REVISION");
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", timeout: 90000 }).trim();
const [metadata] = JSON.parse(docker("image", "inspect", image));
assert.equal(metadata.Config.Labels?.["org.opencontainers.image.revision"], revision, "Wrong candidate revision");
const id = docker("create", "--network", "none", "--env", "ABB_OFFLINE=true",
  "--env", "ABS_URL=http://127.0.0.1:1", "--env", "ABS_TOKEN=offline-fixture",
  "--tmpfs", "/inbox:uid=1000,gid=1000", "--tmpfs", "/audiobooks:uid=1000,gid=1000", metadata.Id);
assert.match(id, /^[0-9a-f]{64}$/);

// The injected module only exists inside the disposable container.
async function probe(seed) {
  const { default: assert } = await import("node:assert/strict");
  const { setTimeout: delay } = await import("node:timers/promises");
  const get = async (path) => {
    const response = await fetch("http://127.0.0.1:3050" + path, { signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200, path);
    return response;
  };
  for (let attempt = 0; ; attempt++) {
    try {
      await get("/health");
      break;
    } catch (error) {
      if (attempt >= 40) throw error;
      await delay(500);
    }
  }
  for (const route of ["/", "/activity", "/scout/intake", "/curate/review", "/library/books"]) {
    const html = await (await get(route)).text();
    const asset = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    assert.ok(asset, route);
    assert.match((await get(asset)).headers.get("content-type"), /javascript/);
  }
  const jobs = async () => (await (await get("/api/librarian/jobs")).json()).data;
  if (seed) {
    assert.deepEqual(await jobs(), []);
    const { IngestStore } = await import("/app/apps/backend/dist/modules/librarian/ingestStore.js");
    const store = new IngestStore(undefined, { recoverInterrupted: false });
    const job = store.create("/sample", "sample-library");
    const { listingConnection } = await import("/app/apps/backend/dist/modules/librarian/services/importListings.js");
    const connection = listingConnection({ absUrl: process.env.ABS_URL, absToken: process.env.ABS_TOKEN }, "sample-library");
    assert.equal(connection.mode, "configured");
    for (const title of ["Held", "Matched", "Pending"]) {
      const item = store.addItem(job, {
        book: { title, author: "Sample" }, source_path: "/sample/inbox/" + title,
        target_path: "/sample/" + title, action_type: title === "Held" ? "duplicate" : "move",
        executed: title !== "Held", success: title !== "Held",
      });
      if (title === "Matched") store.transitionItem(item, "complete", null, "sample-match",
        { listing: "verified", target: connection.target, itemId: "sample-match" });
      if (title === "Pending") store.transitionItem(item, "complete", null, null, { listing: "unconfirmed" });
    }
  }
  const records = await jobs();
  assert.equal(records.length, 1);
  const items = records[0].items;
  assert.deepEqual(items.map(i => i.action.book.title).sort(), ["Held", "Matched", "Pending"]);
  const feed = await (await get("/api/activity/feed")).json();
  assert.deepEqual(feed.needsAttention.map(i => i.title), ["Held"]);
  assert.deepEqual(feed.completed.map(i => i.title).sort(), ["Matched", "Pending"]);
  const matched = feed.completed.find(i => i.title === "Matched").importOutcome;
  const pending = feed.completed.find(i => i.title === "Pending").importOutcome;
  assert.equal(matched.listing, "verified");
  assert.equal(matched.absUrl, "http://127.0.0.1:1/item/sample-match");
  assert.equal(pending.listing, "unconfirmed");
  assert.equal(pending.absUrl, undefined);
  const held = feed.needsAttention[0];
  assert.equal(held.actionRequired.targetRoute, "/scout/intake?item=" + held.rawId);
  const review = await (await get("/api/librarian/ingest/items/" + held.rawId + "/review")).json();
  assert.equal(review.data.id, held.rawId);
  assert.equal(review.data.canImport, false);
  console.log(JSON.stringify([records[0].id, ...items.map(i => [i.id, i.state, i.absItemId]).sort()]));
}

try {
  docker("start", id);
  const run = (seed) => execFileSync("docker", ["exec", "-i", id, "node", "--input-type=module"], {
    input: `await (${probe.toString()})(${seed});`, encoding: "utf8", timeout: 60000,
  }).trim();
  const before = run(true);
  docker("cp", fileURLToPath(new URL("./live-readonly-smoke.mjs", import.meta.url)), id + ":/app/data/smoke.mjs");
  console.log(docker("exec", id, "node", "/app/data/smoke.mjs", "--base-url", "http://127.0.0.1:3050"));
  docker("restart", id);
  assert.equal(run(false), before, "Ingest identity or state changed across restart");
  console.log("Candidate and restart checks passed", metadata.Id);
} finally {
  docker("rm", "-f", "-v", id);
}
