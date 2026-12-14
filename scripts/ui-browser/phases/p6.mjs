/* global document, window */
/**
 * P6 — integrated acceptance, accessibility, resilience and performance.
 *
 * Drives every consolidated destination across five viewports plus 200% zoom
 * reflow, audits touch-target sizing and modal focus restoration, and measures
 * cold, warm and 4x-CPU-throttled load on a simulated Fast 3G profile.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, installFixtures as installCoreFixtures, json, newReport, verifyRequestSafety } from "../core.mjs";
import {
  SUCCESSFUL_BESTSELLERS_RESPONSE,
} from "../../fixtures/ui-simplification/bestsellers.mjs";
import { P1_SETTINGS } from "../../fixtures/ui-simplification/p1.mjs";
import {
  sampleAttention, sampleCandidateId, sampleChartTitle, sampleImportOutcome,
  sampleListing, sampleListingPath, sampleReleasePath, sampleTitle,
} from "../product-cases.mjs";

function installFixtures(context, origin, report) {
  return installCoreFixtures(context, origin, report, createP6Fixture("baseline", origin));
}

const viewports = [
  { label: "390x844", width: 390, height: 844, isMobile: true },
  { label: "844x390", width: 844, height: 390, isMobile: true, isLandscape: true },
  { label: "768x1024", width: 768, height: 1024, isTablet: true },
  { label: "1024x900", width: 1024, height: 900 },
  { label: "1440x1000", width: 1440, height: 1000, isDesktop: true },
];

const FIXTURE_BOOKS = Array.from({ length: 50 }, (_, i) => ({
  id: `book-${i + 1}`,
  title: `Fixture Book ${i + 1}`,
  author: `Fixture Author ${((i % 5) + 1)}`,
  narrator: "Fixture Narrator",
  duration: 36000,
  path: `/audiobooks/fixture-book-${i + 1}`,
  category: i % 2 === 0 ? "Fiction" : "Sci-Fi",
  tags: [`tag-${(i % 3) + 1}`],
  hasCover: false,
  status: "ready",
}));
const legacyBook = { ...FIXTURE_BOOKS[0], id: "shelf/Book #1", title: "Legacy bookmark sample" };

const FIXTURE_COLLECTIONS = [
  { id: 1, name: "Staff Picks", theme: "favorites", status: "approved", books: FIXTURE_BOOKS.slice(0, 3), createdAt: Date.now() },
  { id: 2, name: "Summer Sci-Fi", theme: "scifi", status: "proposed", books: FIXTURE_BOOKS.slice(3, 6), createdAt: Date.now() },
];

const FIXTURE_HISTORY = [{
  id: "sample-history",
  timestamp: new Date().toISOString(),
  actions: ["The Amber Archive", "The Glass Almanac"].map(title => ({
    action_type: "move", executed: true, success: true,
    book: { title },
    target_path: `/synthetic/library/${title}`,
  })),
}];

const FIXTURE_ACTIVITY = {
  success: true,
  needsAttention: sampleAttention,
  inProgress: [
    {
      id: "acq_1",
      entityType: "acquisition",
      title: "Project Hail Mary",
      subtitle: "2.5 MB/s · ETA 5m",
      status: "running",
      category: "in_progress",
      progress: { percent: 65, speed: "2.5 MB/s", eta: 300 },
      updatedAt: Date.now() - 5000,
    },
  ],
  completed: [
    {
      id: "enc_1",
      entityType: "encode_job",
      title: "Dune",
      subtitle: "Successfully converted to M4B",
      status: "completed",
      category: "completed",
      progress: { percent: 100 },
      updatedAt: Date.now() - 3600000,
    },
  ],
  counts: { needsAttention: sampleAttention.length, inProgress: 1, completed: 1 },
  providers: { operations: "ok", encodes: "ok", ingest: "ok", torrents: "ok" },
  generatedAt: Date.now(),
  retentionWindowMs: 86400000,
};

const FIXTURE_ACQUISITIONS = [
  {
    id: "acq_1",
    editionTitle: "Project Hail Mary (Unabridged)",
    status: "downloading",
    progress: 0.65,
    source: "audiobookbay",
    torrentHash: "0123456789abcdef0123456789abcdef01234567",
    createdAt: Date.now() - 600000,
    updatedAt: Date.now() - 5000,
  },
];

const SAVED_ENTRIES = [
  {
    candidate: {
      id: sampleCandidateId,
      source: "audible",
      title: sampleTitle,
      author: "A. Fixture",
      coverUrl: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='100'%3E%3Crect fill='%23333' width='100' height='100'/%3E%3C/svg%3E",
      description: "A deliberately synthetic signal crosses five charts.",
    },
    intent: {
      candidateId: sampleCandidateId,
      actorId: "internal",
      intent: "want",
      revision: 1,
      createdAt: Date.now() - 86400000,
      updatedAt: Date.now() - 86400000,
    },
    ownership: "unowned",
    isFinished: false,
  },
  {
    candidate: {
      id: "cand_audible_67890",
      source: "audible",
      title: "Words of Radiance",
      author: "Brandon Sanderson",
    },
    intent: {
      candidateId: "cand_audible_67890",
      actorId: "internal",
      intent: "later",
      revision: 1,
      createdAt: Date.now() - 86400000,
      updatedAt: Date.now() - 86400000,
    },
    ownership: "owned",
    isFinished: true,
  },
];

const FIXTURE_SAVED = {
  items: SAVED_ENTRIES,
  saved: SAVED_ENTRIES,
  totals: { all: 2, want: 1, later: 1, pass: 0 },
  counts: { all: 2, want: 1, later: 1, pass: 0 },
  actor: "internal",
  isShared: true,
};

const COLLECTION_CANDIDATES = [
  { id: "big", title: "The Big Over Easy", author: "Jasper Fforde", files: ["01 The Big Over Easy/001.mp3", "01 The Big Over Easy/002.mp3"], extras: [], ready: false, duplicate: "Library folder match", decisionToken: "big-match", evidence: ["Title folder and track numbers agree"] },
  { id: "bear", title: "The Fourth Bear", author: "Jasper Fforde", files: ["02 The Fourth Bear/001.mp3"], extras: [], ready: true, evidence: ["Title folder"] },
];
const COLLECTION_PREVIEW = {
  fingerprint: "nursery-crime-v1",
  candidates: COLLECTION_CANDIDATES,
  unassigned: [],
  extras: ["pack-notes.txt"],
  warnings: [],
  progress: [],
  counts: { imported: 0, held: 0, failed: 0, remaining: 2 },
};
const COLLECTION_IMPORTED = {
  ...COLLECTION_PREVIEW,
  progress: [{ ...COLLECTION_CANDIDATES[1], state: "imported" }],
  counts: { imported: 1, held: 0, failed: 0, remaining: 1 },
};
const ARCHIVED_COLLECTION = { id: "nursery-archive", title: "Nursery Crime", archivedAt: "2026-11-27T01:00:00Z", audioFiles: 3, otherFiles: 1 };

const samplePack = Array.from({ length: 10 }, (_, index) => ({
  id: `volume-${index + 1}`, title: `Volume ${index + 1}`, author: "Sample Author",
  files: [`volume-${index + 1}.m4b`], extras: [], evidence: ["Individual volume"],
}));
const partialPreview = {
  ...COLLECTION_PREVIEW,
  candidates: samplePack,
  progress: samplePack.map((book, index) => ({
    ...book, state: index < 8 ? "imported" : index === 8 ? "failed" : "held",
    message: index < 8 ? undefined : index === 8 ? "Temporary move failure" : "Source changed. Review before importing.",
  })),
  counts: { imported: 8, held: 1, failed: 1, remaining: 2 },
};

function readRequestBody(rawBody) {
  try {
    return JSON.parse(rawBody);
  } catch {
    return null;
  }
}

export function createP6Fixture(scenario, origin) {
  const hasListing = ["listing-delayed", "listing-available"].includes(scenario);
  let verified = scenario === "listing-available";
  let listingChecks = 0;
  let collection = scenario === "partial-pack" ? partialPreview : COLLECTION_PREVIEW;
  let requested;
  return function fixture(pathname, search = "", method = "GET", rawBody = null) {
    if (pathname === "/api/librarian/intake/sample-listing/recheck-listing" && method === "POST" && hasListing) {
      verified ||= ++listingChecks >= 2;
      return { success: true, data: sampleImportOutcome(verified, origin) };
    }
    if (pathname === "/api/librarian/collections/nursery-crime" && method === "POST") {
      const body = readRequestBody(rawBody);
      if (body?.fingerprint === collection.fingerprint && body.mode === "clear" &&
          collection === COLLECTION_PREVIEW && JSON.stringify(body.candidateIds) === '["bear"]') {
        collection = COLLECTION_IMPORTED;
        return { data: { operationId: "collection-progress" } };
      }
      if (body?.fingerprint !== collection.fingerprint || !Array.isArray(body.groups) || !body.groups.length) return undefined;
      if (scenario === "partial-pack") {
        const [retry] = body.groups;
        const failed = collection.progress.find(book => book.state === "failed");
        if (!failed || body.groups.length !== 1 || retry?.title !== failed.title || retry.author !== failed.author ||
          JSON.stringify(retry.files) !== JSON.stringify(failed.files)) return undefined;
        collection = {
          ...collection,
          progress: collection.progress.map(book => book === failed ? { ...book, state: "imported", message: undefined } : book),
          counts: { imported: 9, held: 1, failed: 0, remaining: 1 },
        };
        return { data: { operationId: "collection-progress" } };
      }
      const available = new Set(collection.candidates.flatMap(candidate => candidate.files));
      for (const item of collection.progress) item.files.forEach(file => available.delete(file));
      const approved = [];
      for (const group of body.groups) {
        if (!group?.title || !group.author || !Array.isArray(group.files) || !group.files.length) return undefined;
        if (!group.files.every(file => available.delete(file))) return undefined;
        approved.push({ id: `sample-import-${collection.progress.length + approved.length + 1}`, ...group, state: "imported" });
      }
      const progress = [...collection.progress, ...approved];
      collection = { ...collection, progress, counts: {
        imported: progress.length, held: 0, failed: 0,
        remaining: collection.candidates.filter(candidate => candidate.files.some(file => available.has(file))).length,
      } };
      return { data: { operationId: "collection-progress" } };
    }
    if (pathname === "/api/librarian/download" && method === "POST") {
      const body = readRequestBody(rawBody);
      if (body?.bookUrl !== sampleReleasePath || body.candidateId !== sampleCandidateId) return undefined;
      const duplicate = Boolean(requested);
      requested ??= {
        ...FIXTURE_ACQUISITIONS[0], id: "sample-request", candidateId: sampleCandidateId, editionTitle: sampleTitle,
      };
      return { success: true, duplicate, acquisition: requested };
    }
    if (pathname === "/api/candidates/intent" && method === "POST") {
      return { success: true, changed: true, intent: { candidateId: sampleCandidateId, intent: "want", revision: 2 } };
    }
    if (pathname === "/api/candidates/intent/undo" && method === "POST") {
      return { success: true, changed: true, previousIntent: "want", intent: null };
    }
    if (method === "POST" && [
      "/api/librarian/collections/nursery-crime/decisions",
      "/api/librarian/collections/nursery-crime/cleanup",
      "/api/librarian/inbox/archive/nursery-archive/restore",
    ].includes(pathname)) return baseFixture(pathname, search, method);
    if (method !== "GET") return undefined;
    if (pathname === "/api/librarian/search" && requested && new URLSearchParams(search).get("candidateId") === requested.candidateId) {
      const result = baseFixture(pathname, search);
      return { ...result, results: result.results.map(row => ({ ...row, pendingId: requested.id })) };
    }
    if (pathname === "/api/librarian/collections/nursery-crime") return { data: collection };
    if (pathname === "/api/librarian/collections/nursery-crime/imports/collection-progress") {
      return { data: { state: "complete", preview: collection } };
    }
    if (pathname === "/health" && ["listing-delayed", "standalone"].includes(scenario)) {
      return { ...fixtureHealth, absConnected: false };
    }
    if (pathname === "/api/activity" || pathname === "/api/activity/feed") {
      const completed = hasListing ? [...FIXTURE_ACTIVITY.completed, sampleListing(verified, origin)]
        : scenario === "standalone" ? [{ ...sampleListing(false, origin), importOutcome: { listing: "standalone", label: "Imported" } }]
        : FIXTURE_ACTIVITY.completed;
      const inProgress = requested ? [...FIXTURE_ACTIVITY.inProgress, {
        ...FIXTURE_ACTIVITY.inProgress[0], id: requested.id, rawId: requested.id, title: requested.editionTitle,
      }] : FIXTURE_ACTIVITY.inProgress;
      return { ...FIXTURE_ACTIVITY, completed, inProgress,
        counts: { ...FIXTURE_ACTIVITY.counts, completed: completed.length, inProgress: inProgress.length } };
    }
    if (pathname.startsWith("/api/activity/entities/")) {
      const id = decodeURIComponent(pathname.slice("/api/activity/entities/".length));
      const listing = hasListing ? sampleListing(verified, origin) : null;
      const item = [...sampleAttention, ...FIXTURE_ACTIVITY.inProgress, ...FIXTURE_ACTIVITY.completed, listing].find(entry => entry?.id === id);
      if (item) return { success: true, found: true, entity: item };
    }
    if (pathname.startsWith("/api/librarian/ingest/items/") && pathname.endsWith("/review")) {
      const id = decodeURIComponent(pathname.slice("/api/librarian/ingest/items/".length, -"/review".length));
      const hold = sampleAttention.find(item => item.rawId === id && item.entityType === "ingest_item");
      if (hold) return { success: true, data: {
        id, title: hold.title, reason: hold.subtitle, source: `/synthetic/inbox/${hold.title}`,
        target: `/synthetic/library/${hold.title}`, canImport: id === "sample-hold-1",
        collection: false, duplicate: id === "sample-hold-1",
      } };
    }
    if (pathname === "/api/librarian/acquisitions") {
      return { success: true, data: requested ? [...FIXTURE_ACQUISITIONS, requested] : FIXTURE_ACQUISITIONS };
    }
    if (pathname === `/api/librarian/acquisitions/by-candidate/${sampleCandidateId}`) {
      if (hasListing) return { success: true, data: {
        ...FIXTURE_ACQUISITIONS[0], id: "sample-listing", candidateId: sampleCandidateId,
        editionTitle: sampleTitle, status: "shelved", importOutcome: sampleImportOutcome(verified, origin),
      } };
      return { success: true, data: requested ?? null };
    }
    if (pathname === "/api/librarian/acquisitions/by-candidate/cand_audible_67890") return { success: true, data: null };
    if (pathname === "/api/librarian/acquisitions/acq_1") return { success: true, data: FIXTURE_ACQUISITIONS[0] };
    if (pathname === "/api/librarian/acquisitions/sample-request" && requested) return { success: true, data: requested };
    return baseFixture(pathname, search, method);
  };
}

const fixtureHealth = { absConnected: true, version: "1.1.0", dbWritable: true };

function baseFixture(pathname, search, method = "GET") {
  if (pathname === "/api/librarian/inbox" && method === "GET") {
    return { data: { path: "/inbox", partial: false, systemItems: ["@eaDir", ".DS_Store"], rows: [
      { name: "Nursery Crime", collectionId: "nursery-crime", kind: "directory", layout: "collection", audioFiles: 3, otherFiles: 1, partial: false, status: "review", pendingAudioFiles: 3 },
      { name: "Magic 2.0 Series", collectionId: "magic", kind: "directory", audioFiles: 6, otherFiles: 0, partial: false, status: "retained", importedBooks: 6 },
      { name: "A new audiobook.m4b", kind: "file", audioFiles: 1, otherFiles: 0, partial: false, status: "waiting" },
    ] } };
  }

  if (pathname === "/api/librarian/collections") {
    return { data: [{ id: "nursery-crime", title: "Nursery Crime" }] };
  }
  if (pathname === "/api/librarian/collections/nursery-crime/decisions" && method === "POST") {
    return { data: { ...COLLECTION_IMPORTED, resolvedDuplicates: [COLLECTION_CANDIDATES[0]], counts: { ...COLLECTION_IMPORTED.counts, remaining: 0 } } };
  }
  if (pathname === "/api/librarian/collections/nursery-crime/cleanup") {
    if (method === "GET") return { data: { title: "Nursery Crime", importedBooks: 1, duplicateBooks: 1, audioFiles: 3, otherFiles: 1,
      destination: "/inbox/.intake-archive", blockers: [], token: "fixture-cleanup-token" } };
    if (method === "POST") return { data: ARCHIVED_COLLECTION };
  }
  if (pathname === "/api/librarian/inbox/archive" && method === "GET") return { data: [ARCHIVED_COLLECTION] };
  if (pathname === "/api/librarian/inbox/archive/nursery-archive/restore" && method === "POST") return { data: { restored: true } };
  if (pathname === "/health") return fixtureHealth;
  if (pathname === "/api/librarian/bestsellers") {
    const response = structuredClone(SUCCESSFUL_BESTSELLERS_RESPONSE);
    for (const list of Object.values(response.results)) {
      for (const book of list) {
        if (book.title === sampleChartTitle || book.title === sampleTitle) book.id = sampleCandidateId;
      }
    }
    return response;
  }
  if (pathname === "/api/system/settings") return { success: true, data: P1_SETTINGS };
  if (pathname === "/api/system/settings/history") return { success: true, data: [] };
  if (pathname === "/api/operations") return [];
  if (pathname === "/api/librarian/jobs") return { success: true, data: [] };
  if (pathname === "/api/librarian/scan/history") return { success: true, data: FIXTURE_HISTORY };
  if (pathname === "/api/librarian/downloads/queue" || pathname === "/api/encode/queue" || pathname === "/api/encode/history" || pathname === "/api/log" || pathname === "/api/logs/actions") return [];
  if (pathname === "/api/tags/stats") return { totalBooks: 50, taggedBooks: 50, untaggedBooks: 0, vocabularySize: 5, avgTagTokens: null };
  if (pathname === "/api/readiness") return { status: "ready" };
  if (pathname === "/api/collections") return FIXTURE_COLLECTIONS;
  if (pathname === "/api/collections/templates" || pathname === "/api/tags/vocabulary" || pathname === "/api/vocab/proposed") return [];
  if (pathname === "/api/enrichment/refresh-campaign") return { campaign: null };
  if (pathname === "/api/librarian/recently-added") return { results: FIXTURE_BOOKS.slice(0, 5), total: 5 };
  if (pathname === "/api/librarian/threads" || pathname === "/api/librarian/conversations") return [];

  // P3 candidates & intents
  if (pathname === "/api/candidates/intents") {
    return {
      [sampleCandidateId]: { candidateId: sampleCandidateId, actorId: "internal", intent: "want", revision: 1, updatedAt: Date.now() },
      cand_audible_67890: { candidateId: "cand_audible_67890", actorId: "internal", intent: "later", revision: 1, updatedAt: Date.now() },
    };
  }
  if (pathname === "/api/candidates/saved") return FIXTURE_SAVED;
  if (pathname === "/api/candidates/sources") {
    return [
      { source: "audible", status: "ready", itemCount: 20, lastSuccessAt: Date.now() },
      { source: "apple", status: "ready", itemCount: 10, lastSuccessAt: Date.now() },
    ];
  }
  if (pathname === "/api/system/logs") return [];

  if (pathname === "/api/librarian/search") {
    const params = new URLSearchParams(search ?? "");
    const q = params.get("q") ?? "";
    const page = Number(params.get("page") ?? "1");
    if (!q) return { results: [], totalPages: 1, currentPage: 1 };
    return {
      results: [
        {
          id: "res-1",
          title: `Result for ${q}`,
          author: "A. Fixture",
          url: sampleReleasePath,
          source: "AudiobookBay",
          infoHash: "0123456789abcdef0123456789abcdef01234567",
          size: "500 MB",
          files: ["track1.mp3"],
          status: "available",
        },
      ],
      totalPages: 1,
      currentPage: page,
    };
  }

  if (pathname === "/api/books") {
    const params = new URLSearchParams(search ?? "");
    const offset = Number(params.get("offset") ?? "0");
    const limit = Number(params.get("limit") ?? "20");
    const q = params.get("search") ?? "";
    let filtered = FIXTURE_BOOKS;
    if (q) {
      filtered = filtered.filter(b => b.title.toLowerCase().includes(q.toLowerCase()) || b.author.toLowerCase().includes(q.toLowerCase()));
    }
    return {
      books: filtered.slice(offset, offset + limit),
      total: filtered.length,
      limit,
      offset,
    };
  }

  if (pathname.startsWith("/api/books/")) {
    const id = decodeURIComponent(pathname.replace("/api/books/", ""));
    return id === legacyBook.id ? legacyBook : FIXTURE_BOOKS.find(b => b.id === id);
  }

  return undefined;
}


async function auditJourneys(page, origin, viewport, report, outputDir) {
  const log = msg => report.assertions.push(`[${viewport.label}] ${msg}`);

  // 1. /discover/charts
  await page.goto(`${origin}/discover/charts`, { waitUntil: "networkidle" });
  await expectChartsHeading(page);
  await page.getByText(sampleChartTitle, { exact: true }).first().waitFor();
  const firstCard = page.locator(".bestseller-card").first();
  await firstCard.waitFor();
  const cardBox = await firstCard.boundingBox();
  assert(cardBox, "First bestseller card has no bounding box");
  if (viewport.width === 390) {
    assert(cardBox.y < viewport.height, `Mobile fold: card top (${cardBox.y}px) is below fold (${viewport.height}px)`);
    log("Verified mobile fold: Candidate #1 visible without scrolling");
  }
  await page.screenshot({ path: join(outputDir, "screenshots", `${viewport.label}-charts.png`) });

  // 2. /discover/saved
  await page.goto(`${origin}/discover/saved`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: /Review triaged candidates|Saved/i }).waitFor();
  const savedItems = page.locator(".saved-candidate-card");
  await savedItems.first().waitFor();
  const count = await savedItems.count();
  assert(count >= 1, `Expected at least 1 saved candidate, found ${count}`);
  log(`Verified Saved candidates view: ${count} candidates rendered with intent badges`);
  assert(await savedItems.evaluateAll(cards => cards.every(card => {
    const bounds = card.getBoundingClientRect();
    return [...card.querySelectorAll(".saved-card-footer button, .saved-card-footer a")].every(control => {
      const rect = control.getBoundingClientRect();
      return rect.left >= bounds.left && rect.right <= bounds.right && rect.bottom <= bounds.bottom;
    });
  })), "Saved actions must stay inside their own card");
  const sampleCard = savedItems.filter({ hasText: sampleTitle });
  await sampleCard.getByRole("button", { name: "Find", exact: true }).click();
  await page.waitForURL(url => url.pathname === "/discover/search" && url.searchParams.get("candidateId") === sampleCandidateId);
  const submission = page.waitForRequest(request => request.method() === "POST" && new URL(request.url()).pathname === "/api/librarian/download");
  await page.getByRole("button", { name: "Download via qBittorrent" }).click();
  const submitted = (await submission).postDataJSON();
  assert(submitted.bookUrl === sampleReleasePath && submitted.candidateId === sampleCandidateId && submitted.editionTitle.includes(sampleTitle),
    "Saved request must preserve the selected release and candidate");
  await page.getByRole("button", { name: "Download sent" }).waitFor();
  await page.reload();
  await page.getByRole("link", { name: "View request", exact: true }).waitFor();
  assert(await page.getByRole("button", { name: "Download via qBittorrent" }).count() === 0,
    "A pending request must survive reload without inviting a second submission");
  await page.goto(origin + "/discover/charts");
  await page.locator(".bestseller-card__search").filter({ hasText: sampleChartTitle }).first().click({ timeout: 8000 });
  await page.waitForURL(url => url.pathname === "/discover/search" && url.searchParams.get("candidateId") === sampleCandidateId, { timeout: 8000 });
  await page.getByRole("link", { name: "View request", exact: true }).waitFor({ timeout: 8000 });
  assert(await page.getByRole("button", { name: "Download via qBittorrent" }).count() === 0,
    "Charts and Saved must show the same pending request");
  log("Verified pending Saved request after reload and re-entry through Charts");

  // 3. /library/books
  await page.goto(`${origin}/library/books`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: /Books/i }).waitFor();
  log("Verified Library books catalog navigation");

  // 4. /activity
  await page.goto(`${origin}/activity`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Downloads and processing" }).waitFor();
  await showActivityFeed(page);
  for (const { title } of sampleAttention) await page.getByRole("heading", { name: title, exact: true }).waitFor();
  await page.getByRole("heading", { name: sampleTitle, exact: true }).waitFor();
  log("Verified Activity navigation and status feed");

  // 5. /ask
  await page.goto(`${origin}/ask`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Find your next listen" }).waitFor();
  log("Verified Ask librarian navigation");

  // 6. Legacy redirect: /desk -> /ask
  await page.goto(`${origin}/desk`, { waitUntil: "networkidle" });
  const finalUrl = new URL(page.url());
  assert(finalUrl.pathname === "/ask", `Expected /desk to redirect to /ask, got ${finalUrl.pathname}`);
  log("Verified legacy /desk redirect to /ask");
}

async function showActivityFeed(page) {
  const operationsTab = page.getByRole("button", { name: /^All Operations/ });
  if (await operationsTab.isVisible()) await operationsTab.click();
}

const chartsHeading = page => page.getByRole("heading", { name: /Top Bestsellers/i });

async function expectChartsHeading(page, timeout = 8_000) {
  try {
    await chartsHeading(page).waitFor({ timeout });
  } catch (error) {
    throw new Error("Visible Charts label no longer matches the required heading", { cause: error });
  }
}

async function probeP6Failure(browser, origin, outputDir, probe) {
  const report = newReport("p6-negative");
  const context = await browser.newContext({ serviceWorkers: "block" });
  try {
    await installFixtures(context, origin, report);
    const page = await context.newPage();
    await page.goto(`${origin}/discover/charts`, { waitUntil: "networkidle" });
    await chartsHeading(page).waitFor({ timeout: 8_000 });
    if (probe === "visible-label") {
      await chartsHeading(page).evaluate(element => { element.textContent = "Unexpected label"; });
      await page.getByRole("heading", { name: "Unexpected label", exact: true }).waitFor();
      await expectChartsHeading(page, 500);
    } else {
      await page.evaluate(() => fetch("/api/__undeclared_preview_probe").catch(() => undefined));
    }
    verifyRequestSafety(report);
  } catch (error) {
    report.failures.push(error.message);
    throw error;
  } finally {
    await context.close();
    await writeFile(join(outputDir, "report.json"), JSON.stringify(report, null, 2));
  }
}

/**
 * P6-A2: Accessibility - Focus management, Escape key, and Modal return.
 */
async function auditCollectionReview(page, origin, report, outputDir) {
  await page.goto(origin + "/scout/intake");
  await page.getByRole("heading", { name: "Inbox overview" }).waitFor();
  const queueEntry = page.getByRole("button", { name: "Review Nursery Crime", exact: true });
  await queueEntry.waitFor();
  await page.getByText("Awaiting intake", { exact: true }).waitFor();
  await page.getByRole("heading", { name: "Retained sources", exact: true }).waitFor();
  await page.getByRole("button", { name: "Review cleanup for Magic 2.0 Series", exact: true }).waitFor();
  await page.getByText("Recovery and system files (2)", { exact: true }).waitFor();
  await page.screenshot({ path: join(outputDir, "screenshots", "collection-queue.png") });
  await queueEntry.click();
  const review = page.getByRole("region", { name: "Review Nursery Crime" });
  await review.getByRole("heading", { name: "Books in this collection" }).waitFor();
  await page.screenshot({ path: join(outputDir, "screenshots", "collection-review.png") });
  await review.getByRole("button", { name: "Import clear matches (1)", exact: true }).waitFor();
  assert((await review.getByRole("combobox", { name: "Decision for The Big Over Easy" }).inputValue()) === "", "Bulk import must leave duplicate decisions unset");
  const submitted = page.waitForRequest((request) =>
    request.method() === "POST" && new URL(request.url()).pathname === "/api/librarian/collections/nursery-crime");
  await review.getByRole("button", { name: "Import clear matches (1)", exact: true }).click();
  const request = (await submitted).postDataJSON();
  assert(JSON.stringify(request) === JSON.stringify({ fingerprint: COLLECTION_PREVIEW.fingerprint, mode: "clear", candidateIds: [COLLECTION_CANDIDATES[1].id] }),
    "Collection review must send only the approved book");
  await review.getByRole("status").filter({ hasText: "1 Imported" }).waitFor();
  assert(await review.getByRole("group", { name: "The Big Over Easy" }).isVisible(), "Remaining collection book must stay available");
  await review.getByRole("combobox", { name: "Decision for The Big Over Easy" }).selectOption("keep");
  const savedDecision = page.waitForRequest(request =>
    request.method() === "POST" && new URL(request.url()).pathname.endsWith("/decisions"));
  await review.getByRole("button", { name: "Save decisions" }).click();
  assert(JSON.stringify((await savedDecision).postDataJSON().decisions) === JSON.stringify([{ id: "big", outcome: "keep", token: "big-match" }]),
    "Duplicate decisions must include the reviewed match and never submit an import");
  await review.getByText("Kept library copies (1)", { exact: true }).waitFor();
  await review.getByRole("button", { name: "Review cleanup" }).click();
  await page.getByRole("heading", { name: "Cleanup preview" }).waitFor();
  await page.getByRole("button", { name: "Move to archive" }).waitFor();
  await page.screenshot({ path: join(outputDir, "screenshots", "intake-cleanup.png") });
  const move = page.waitForRequest(request =>
    request.method() === "POST" && new URL(request.url()).pathname.endsWith("/cleanup"));
  await page.getByRole("button", { name: "Move to archive" }).click();
  assert((await move).postDataJSON().token === "fixture-cleanup-token", "Archive must send the checked preview token");
  await page.getByRole("heading", { name: "Archive history" }).waitFor();
  await page.getByRole("button", { name: "Restore Nursery Crime to inbox" }).click();
  await page.getByText("Nursery Crime restored to the inbox.", { exact: true }).waitFor();
  report.assertions.push("Intake imports only approved books, saves duplicate decisions separately, and archives and restores the resolved source");
}

async function auditManualPreview(browser, origin, report, viewport) {
  const { openPreview } = await import("../preview.mjs");
  const { context, page, verify } = await openPreview(browser, origin, viewport);
  const controls = () => page.getByText("Sample data · Preview controls", { exact: true }).click();
  const switchTo = async (scenario) => {
    await controls();
    await Promise.all([
      page.waitForEvent("domcontentloaded"),
      page.getByLabel("Scenario", { exact: true }).selectOption(scenario),
    ]);
  };
  try {
    await page.goto(origin + "/scout/intake");
    await switchTo("partial-pack");
    await page.getByRole("button", { name: "Review Nursery Crime", exact: true }).click();
    await page.getByRole("status").filter({ hasText: /8 Imported\s*1 held · 1 failed · 2 remaining/ }).waitFor();
    await page.getByRole("button", { name: "Retry Volume 9", exact: true }).click();
    const afterRetry = page.getByRole("status").filter({ hasText: /9 Imported\s*1 held · 0 failed · 1 remaining/ });
    await afterRetry.waitFor();
    await page.reload();
    await page.getByRole("button", { name: "Review Nursery Crime", exact: true }).click();
    await afterRetry.waitFor();
    report.assertions.push("Ten-book pack retains the eight earlier imports, successful retry and outstanding hold after reload");
    await page.goto(origin + "/activity");
    await switchTo("standalone");
    await page.getByText("Imported", { exact: true }).waitFor();
    assert(await page.getByRole("button", { name: "Check again" }).count() === 0, "Standalone imports need no ABS action");
    await switchTo("listing-delayed");
    await page.getByRole("heading", { name: "Downloads and processing" }).waitFor();
    await showActivityFeed(page);
    await page.getByText("Imported · listing unconfirmed", { exact: true }).waitFor();
    const recheck = page.getByRole("button", { name: "Check again", exact: true });
    assert(await page.getByRole("link", { name: "Open in Audiobookshelf" }).count() === 0, "Unconfirmed imports must not link to Audiobookshelf");
    const isCheck = request => request.method() === "POST" && new URL(request.url()).pathname === "/api/librarian/intake/sample-listing/recheck-listing";
    const actions = [];
    page.on("request", request => {
      if (request.method() === "POST") actions.push(new URL(request.url()).pathname);
    });
    const firstCheck = await Promise.all([page.waitForResponse(response => isCheck(response.request())), recheck.click()]);
    assert((await firstCheck[0].json()).data.listing === "unconfirmed", "First recheck should allow an unresolved listing");
    await recheck.click();
    const verifiedLink = page.getByRole("link", { name: "Open in Audiobookshelf", exact: true });
    await verifiedLink.waitFor();
    assert(await verifiedLink.getAttribute("href") === origin + sampleListingPath, "Activity should point to the verified Audiobookshelf book");
    const popupPromise = page.waitForEvent("popup");
    await verifiedLink.click();
    const popup = await popupPromise;
    await popup.getByRole("heading", { name: sampleTitle, exact: true }).waitFor();
    await popup.close();
    await page.goto(origin + "/discover/saved");
    const savedCard = page.locator(".saved-candidate-card").filter({ hasText: sampleTitle });
    await savedCard.getByText("Listed in Audiobookshelf", { exact: true }).waitFor();
    assert(await savedCard.getByRole("link", { name: "Open in Audiobookshelf" }).getAttribute("href") === origin + sampleListingPath,
      "Saved and Activity must share the verified listing");
    assert(actions.length === 2 && actions.every(path => path === "/api/librarian/intake/sample-listing/recheck-listing"),
      "The browser should only send listing rechecks after a completed import");
    await switchTo("listing-available");
    await controls();
    await page.getByRole("link", { name: "Open sample Audiobookshelf book" }).click();
    await page.getByRole("heading", { name: sampleTitle, exact: true }).waitFor();
    await controls();
    await page.getByRole("button", { name: "Reset sample" }).click();
    await expectChartsHeading(page);
    await page.goto(origin + "/discover/saved");
    await page.locator(".saved-candidate-card").filter({ hasText: sampleTitle }).getByRole("button", { name: "Find", exact: true }).waitFor();
    report.assertions.push("Preview loads a partial pack and resets to the original sample");
    report.assertions.push("Two listing rechecks update both Activity and Saved, link to the verified book and do not resubmit the import");
  } finally {
    await context.close();
    verify();
  }
}

async function auditRecoveryAndBookmarks(page, origin, report) {
  const card = title => page.locator(".v2-activity-card").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  const mutations = [];
  const apiRequests = [];
  page.on("request", request => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith("/api/")) apiRequests.push(pathname);
    if (request.method() === "POST") mutations.push(pathname);
  });
  await page.goto(origin + "/activity");
  await page.getByRole("heading", { name: "Downloads and processing" }).waitFor();
  await card("The Quiet Meridian").getByRole("link", { name: "Review in Intake", exact: true }).click();
  await page.waitForURL(url => url.pathname === "/scout/intake" && url.searchParams.get("item") === "sample-hold-2");
  await page.getByText("/synthetic/inbox/The Quiet Meridian", { exact: true }).waitFor();
  assert(await page.getByText("/synthetic/inbox/The River Observatory", { exact: true }).count() === 0,
    "Review must open the selected Intake item");
  await page.getByRole("button", { name: "Cancel review", exact: true }).click();
  await page.waitForURL(url => url.pathname === "/activity");
  await card("The River Observatory").waitFor();
  await card("The Quiet Meridian").waitFor();
  assert(await page.getByRole("button", { name: "Import anyway", exact: true }).count() === 0,
    "Activity must keep the duplicate override inside item review");
  await card("The River Observatory").getByRole("link", { name: "Review in Intake", exact: true }).click();
  await page.getByText("/synthetic/library/The River Observatory", { exact: true }).waitFor();
  let confirmation;
  page.once("dialog", async dialog => {
    confirmation = dialog.message();
    await dialog.dismiss();
  });
  await page.getByRole("button", { name: "Import anyway", exact: true }).click();
  assert(confirmation?.includes("The River Observatory"), "Duplicate confirmation should identify the affected book");
  await page.getByRole("button", { name: "Cancel review", exact: true }).click();
  await page.waitForURL(url => url.pathname === "/activity");
  await card("The Lantern Atlas").getByRole("link", { name: "Search again", exact: true }).click();
  await page.waitForURL(url => url.pathname === "/discover/search" &&
    url.searchParams.get("q") === "The Lantern Atlas" && url.searchParams.get("candidateId") === "sample-lantern");
  await page.goBack();
  await card("The Cloud Cartographer").getByRole("link", { name: "Check transfer", exact: true }).click();
  await page.waitForURL(url => url.pathname === "/activity/sample-uncertain");
  await page.getByRole("dialog").getByRole("heading", { name: "The Cloud Cartographer", exact: true }).waitFor();
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await page.waitForURL(url => url.pathname === "/activity");
  assert(await page.getByRole("button", { name: /^Book Pipeline/ }).count() === 0, "Activity should have a single feed");
  assert(!apiRequests.includes("/api/librarian/downloads/pipeline"), "Activity must stop polling the retired pipeline view");
  assert(await card("Project Hail Mary").count() === 1, "The sample transfer should appear once");
  await card("Project Hail Mary").getByText(/2\.5 MB\/s/).first().waitFor();
  await card("Project Hail Mary").getByText(/ETA|5 min remaining/).first().waitFor();
  await page.getByRole("button", { name: /Diagnostics & History/ }).click();
  await page.getByText(/History of all manual bulk/).waitFor();
  await page.getByText("The Amber Archive", { exact: true }).waitFor();
  let undoConfirmation;
  page.once("dialog", async dialog => {
    undoConfirmation = dialog.message();
    await dialog.dismiss();
  });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  assert(FIXTURE_HISTORY[0].actions.every(action => undoConfirmation?.includes(action.book.title)),
    "The Undo confirmation must list every affected book");
  await page.getByText("The Amber Archive", { exact: true }).waitFor();
  await page.getByText("The Glass Almanac", { exact: true }).waitFor();
  assert(mutations.length === 0, "Opening, cancelling and checking recovery destinations must not trigger writes");
  report.assertions.push("Recovery opens the exact Intake hold, Search request and uncertain transfer, while keeping the single Activity feed and history");

  const bookPath = `/library/books/${encodeURIComponent(legacyBook.id)}`;
  await page.goto(`${origin}/curate/books/${encodeURIComponent(legacyBook.id)}?search=keep#stored`);
  await page.waitForURL(url => url.pathname === bookPath && url.search === "?search=keep" && url.hash === "#stored");
  await page.getByRole("heading", { name: legacyBook.title, exact: true }).waitFor();
  await page.getByRole("link", { name: "← Books", exact: true }).click();
  await page.waitForURL(url => url.pathname === "/library/books");
  await page.goto(origin + "/scout/intake");
  await page.getByRole("heading", { name: "Inbox overview", exact: true }).waitFor();
  await page.route(origin + "/api/librarian/ingest/items/sample-expired/review", route => {
    assert(route.request().method() === "GET", "Expired review fixture only accepts GET");
    return route.fulfill(json({ success: false, error: "Expired sample" }, 404));
  });
  await page.goto(origin + "/scout/intake?item=sample-expired");
  await page.getByRole("alert").filter({ hasText: "This review is unavailable" }).waitFor();
  assert(await page.getByRole("button", { name: "Import anyway", exact: true }).count() === 0, "A stale link must not surface the wrong import action");
  await page.getByRole("button", { name: "Cancel review", exact: true }).click();
  await page.waitForURL(url => url.pathname === "/activity");
  report.assertions.push("Legacy book bookmark preserves encoded ID, query and fragment, and Intake remains reachable");
  report.assertions.push("Cancelling duplicate review issues no write and an expired link shows no import action");
}

async function auditFocusAndModals(page, origin, report) {
  await page.goto(`${origin}/discover/charts`, { waitUntil: "networkidle" });

  // Test Settings Dialog open & close via Escape
  const settingsBtn = page.getByRole("button", { name: /Settings/i });
  await settingsBtn.click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  assert(await dialog.isVisible(), "Settings dialog did not open");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction(element => document.activeElement === element, await settingsBtn.elementHandle());
  report.assertions.push("Settings modal: opens and closes on Escape and returns focus to the trigger");
}

/**
 * P6-A3: Accessibility - Interactive Target Sizing (comfort 44px, minimum 24px)
 */
async function auditTargetSizes(page, origin, report) {
  await page.goto(`${origin}/discover/charts`, { waitUntil: "networkidle" });
  const buttons = await page.evaluate(() => {
    const elements = Array.from(document.querySelectorAll("button, a.nav-link, a.bestseller-card__search"));
    return elements.map(el => {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      const isVisible = rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
      return {
        tag: el.tagName.toLowerCase(),
        text: (el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 30),
        width: rect.width,
        height: rect.height,
        isVisible,
      };
    }).filter(e => e.isVisible);
  });

  const belowMin = buttons.filter(b => b.width < 24 || b.height < 24);
  const belowComfort = buttons.filter(b => b.width < 44 || b.height < 44);

  assert(belowMin.length === 0, `Interactive targets below 24px minimum: ${JSON.stringify(belowMin)}`);
  report.assertions.push(
    `Interactive target sizing: ${buttons.length} elements inspected, 0 below 24px minimum, ${buttons.length - belowComfort.length} meet 44px comfort target`
  );
}

/**
 * P6-A4: Text Reflow at 200% Zoom.
 */
async function audit200PercentZoom(browser, origin, report) {
  const context = await browser.newContext({
    viewport: { width: 640, height: 360 }, // CSS viewport at 200% zoom on a 1280x720 screen
    deviceScaleFactor: 2,
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  await installFixtures(context, origin, report);

  await page.goto(`${origin}/discover/charts`, { waitUntil: "networkidle" });
  const hasHorizontalScrollbar = await page.evaluate(() => {
    return document.documentElement.scrollWidth > document.documentElement.clientWidth;
  });

  assert(!hasHorizontalScrollbar, "Horizontal scrollbar detected at 200% zoom reflow");
  report.assertions.push("Reflow: 200% zoom reflow verified without horizontal document scrollbar");
  await context.close();
}

/**
 * P6-B: Performance & Throttling Lab Measurement.
 */
async function measurePerformance(browser, origin, report) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  await installFixtures(context, origin, report);

  // Measure Cold Load
  const coldStart = Date.now();
  await page.goto(`${origin}/discover/charts`, { waitUntil: "networkidle" });
  await page.locator(".bestseller-card").first().waitFor();
  const coldDuration = Date.now() - coldStart;

  // Measure Warm Load
  const warmStart = Date.now();
  await page.goto(`${origin}/discover/charts`, { waitUntil: "networkidle" });
  await page.locator(".bestseller-card").first().waitFor();
  const warmDuration = Date.now() - warmStart;

  // Measure Throttled Load (4x CPU slowdown, Fast 3G / 1.6 Mbps profile)
  const client = await context.newCDPSession(page);
  await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await client.send("Network.emulateNetworkConditions", {
    offline: false,
    downloadThroughput: (1.6 * 1024 * 1024) / 8, // 1.6 Mbps
    uploadThroughput: (750 * 1024) / 8,          // 750 Kbps
    latency: 150,                                // 150 ms
  });

  const throttledStart = Date.now();
  await page.goto(`${origin}/discover/charts`, { waitUntil: "networkidle" });
  await page.locator(".bestseller-card").first().waitFor();
  const throttledDuration = Date.now() - throttledStart;

  report.performance = {
    coldLoadMs: coldDuration,
    warmLoadMs: warmDuration,
    throttledLoadMs: throttledDuration,
    profile: "4x CPU slowdown, 1.6 Mbps down / 750 Kbps up, 150 ms latency",
  };

  report.assertions.push(
    `Performance: Cold load ${coldDuration}ms, Warm load ${warmDuration}ms, 4x CPU Throttled load ${throttledDuration}ms`
  );

  await context.close();
}

// --------------------------------------------------------------------------------------------------
// Main Execution
// --------------------------------------------------------------------------------------------------


async function runP6({ browser, origin, outputDir, probe }) {
  if (probe) return probeP6Failure(browser, origin, outputDir, probe);
  await mkdir(join(outputDir, "screenshots"), { recursive: true });

  const report = { ...newReport("p6"), performance: {} };
  const server = { origin };

  {
    // 1. Audit Viewports & Core Journeys
    for (const vp of viewports) {
      console.log(`[P6 Harness] Auditing viewport: ${vp.label} (${vp.width}x${vp.height})...`);
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        isMobile: Boolean(vp.isMobile),
        serviceWorkers: "block",
      });
      const page = await context.newPage();
      await installFixtures(context, server.origin, report);

      try {
        await auditJourneys(page, server.origin, vp, report, outputDir);
        report.viewports.push({ label: vp.label, status: "PASS" });
      } catch (err) {
        report.failures.push(`[${vp.label}] ${err.message}`);
        report.viewports.push({ label: vp.label, status: "FAIL", error: err.message });
      } finally {
        await context.close();
      }
    }

    // 2. Audit Accessibility (Target Sizes, Focus/Modals)
    console.log(`[P6 Harness] Auditing Accessibility (Target Sizes & Focus)...`);
    const a11yContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: "block" });
    const a11yPage = await a11yContext.newPage();
    await installFixtures(a11yContext, server.origin, report);

    try {
      await auditFocusAndModals(a11yPage, server.origin, report);
      await auditTargetSizes(a11yPage, server.origin, report);
      await auditCollectionReview(a11yPage, server.origin, report, outputDir);
      await auditRecoveryAndBookmarks(a11yPage, server.origin, report);
    } catch (err) {
      report.failures.push(`[a11y] ${err.message}`);
    } finally {
      await a11yContext.close();
    }

    try {
      await auditManualPreview(browser, server.origin, report);
      const mobile = { width: 390, height: 844 };
      await auditManualPreview(browser, server.origin, report, mobile);
      const recovery = await browser.newContext({ viewport: mobile, serviceWorkers: "block" });
      try {
        await installFixtures(recovery, server.origin, report);
        await auditRecoveryAndBookmarks(await recovery.newPage(), server.origin, report);
      } finally {
        await recovery.close();
      }
    } catch (err) {
      report.failures.push(`[preview] ${err.message}`);
    }

    // 3. Audit 200% Zoom Reflow
    console.log(`[P6 Harness] Auditing 200% Zoom Reflow...`);
    try {
      await audit200PercentZoom(browser, server.origin, report);
    } catch (err) {
      report.failures.push(`[reflow] ${err.message}`);
    }

    // 4. Measure Performance
    console.log(`[P6 Harness] Measuring Performance & Throttling Profiles...`);
    try {
      await measurePerformance(browser, server.origin, report);
    } catch (err) {
      report.failures.push(`[performance] ${err.message}`);
    }

    // Check for blocked requests
    const blocked = report.requests.filter(r => r.startsWith("BLOCKED"));
    if (blocked.length > 0) {
      report.failures.push(`Blocked unhandled requests: ${blocked.join(", ")}`);
    }

    // Write reports
    await writeFile(join(outputDir, "report.json"), JSON.stringify(report, null, 2));

    const summaryMd = [
      "# P6 Integrated Acceptance Report",
      "",
      `**Date**: ${report.timestamp}`,
      `**Status**: ${report.failures.length === 0 ? "PASSED (100% Green)" : "FAILED"}`,
      "",
      "## Viewport Audit",
      ...report.viewports.map(v => `- **${v.label}**: ${v.status}`),
      "",
      "## Assertions & Findings",
      ...report.assertions.map(a => `- ${a}`),
      "",
      "## Lab Performance Metrics",
      `- **Cold Load**: ${report.performance.coldLoadMs} ms`,
      `- **Warm Load**: ${report.performance.warmLoadMs} ms`,
      `- **4x CPU Throttled Load**: ${report.performance.throttledLoadMs} ms`,
      `- **Simulated Profile**: ${report.performance.profile}`,
      "",
      report.failures.length > 0
        ? `## Failures\n${report.failures.map(f => `- ❌ ${f}`).join("\n")}`
        : "## Verdict\nAll accessibility, resilience, reflow, and performance requirements satisfied.",
    ].join("\n");

    await writeFile(join(outputDir, "summary.md"), summaryMd);

    console.log("\n" + summaryMd);

    if (report.failures.length > 0) {
      process.exitCode = 1;
    }
  }
}


export const phase = {
  id: "p6",
  title: "Integrated acceptance and performance",
  defaultOutput: "ui-p6-browser",
  viewports,
  run: runP6,
};
