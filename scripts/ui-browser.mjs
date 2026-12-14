#!/usr/bin/env node
/**
 * Offline synthetic-browser UI harness — single entry point for every phase.
 *
 * Usage:
 *   node scripts/ui-browser.mjs --phase p6
 *   npm run ui:browser -- --phase p2 --output-dir temp/custom
 *
 * Options:
 *   --phase <p0|p1|p2|p6>   Which phase's assertions to run (default: p6).
 *   --dist <path>           Prebuilt frontend to serve (default: apps/frontend/dist).
 *   --output-dir <path>     Evidence directory (default: temp/<phase default>).
 *   --playwright-prefix <p> Playwright install outside the repo.
 *   --scenario <a,b>        P0 only: subset of fixture scenarios (default: all).
 *
 * The harness never starts a backend and never reaches a real service: it serves
 * a prebuilt dist over loopback and fail-closes every request its phase did not
 * declare as a fixture. See scripts/ui-browser/core.mjs.
 */

import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  defaultDist,
  defaultPlaywrightPrefix,
  loadPlaywright,
  option,
  repositoryRoot,
  staticServer,
} from "./ui-browser/core.mjs";

const PHASES = ["p0", "p1", "p2", "p6"];

const USAGE = `Usage: npm run ui:browser -- --phase <${PHASES.join("|")}> [options]

  --phase <id>            Which phase's assertions to run (default: p6).
  --dist <path>           Prebuilt frontend to serve (default: apps/frontend/dist).
  --output-dir <path>     Evidence directory (default: temp/<phase default>).
  --playwright-prefix <p> Playwright install outside the repo.
  --scenario <a,b>        P0 only: subset of fixture scenarios (default: all).
  --preview               Open the P6 sample library in a local browser window.
  --probe-failure <case>  P6 only: visible-label or undeclared-request (expected to fail).
  --help                  Show this message.

Serves a prebuilt dist over loopback and fail-closes every request the selected
phase did not declare as a fixture. No backend is started.`;

if (process.argv.includes("--help")) {
  console.log(USAGE);
  process.exit(0);
}

const requested = (option("--phase") ?? "p6").toLowerCase();
if (!PHASES.includes(requested)) {
  console.error(`Unknown phase "${requested}".

${USAGE}`);
  process.exit(2);
}

const { phase } = await import(`./ui-browser/phases/${requested}.mjs`);
const preview = process.argv.includes("--preview");
const probe = option("--probe-failure");
if ((preview || probe !== undefined || process.argv.includes("--probe-failure")) &&
  (requested !== "p6" || (preview && process.argv.includes("--probe-failure")) ||
    (process.argv.includes("--probe-failure") && !["visible-label", "undeclared-request"].includes(probe)))) {
  console.error("Use --preview or --probe-failure <visible-label|undeclared-request> with P6.");
  process.exit(2);
}

const dist = resolve(option("--dist") ?? defaultDist);
const outputDir = resolve(option("--output-dir") ?? join(repositoryRoot, "temp", phase.defaultOutput));
const playwrightPrefix = resolve(
  option("--playwright-prefix") ?? process.env.PLAYWRIGHT_PACKAGE_DIR ?? defaultPlaywrightPrefix,
);

if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = join(playwrightPrefix, "browsers");
}

console.log(`[${phase.id}] ${phase.title}`);
console.log(`[${phase.id}] dist: ${dist}`);
console.log(`[${phase.id}] output: ${outputDir}`);

await mkdir(outputDir, { recursive: true });

const { chromium } = loadPlaywright(playwrightPrefix);
const server = await staticServer(dist);
let browser;
try {
  browser = await chromium.launch({ headless: !preview });
  if (preview) {
    const { runPreview } = await import("./ui-browser/preview.mjs");
    await runPreview({ browser, origin: server.origin });
  } else {
    await phase.run({ browser, origin: server.origin, outputDir, viewports: phase.viewports, probe });
  }
} finally {
  try {
    await browser?.close();
  } finally {
    await server.close();
  }
}
