/* global document, window */
import { assert, installFixtures, newReport, verifyRequestSafety } from "./core.mjs";
import { sampleCandidateId, sampleListingPath, sampleReleasePath, sampleScenarios, sampleTitle } from "./product-cases.mjs";
import { createP6Fixture } from "./phases/p6.mjs";

export async function openPreview(browser, origin, viewport) {
  let scenario = "baseline";
  let currentFixture = createP6Fixture(scenario, origin);
  const report = newReport("manual-preview");
  const context = await browser.newContext({ serviceWorkers: "block", ...(viewport && { viewport }) });
  await installFixtures(context, origin, report, (...args) => currentFixture(...args));
  await context.route(url => url.origin === origin && [sampleListingPath, sampleReleasePath].includes(url.pathname), async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (request.method() !== "GET") {
      report.requests.push(`BLOCKED sample page ${request.method()} ${pathname}`);
      await route.abort();
      return;
    }
    const candidate = currentFixture(`/api/librarian/acquisitions/by-candidate/${sampleCandidateId}`);
    const unavailable = pathname === sampleListingPath && candidate?.data?.importOutcome?.listing !== "verified";
    await route.fulfill({
      status: unavailable ? 404 : 200,
      contentType: "text/html; charset=utf-8",
      body: unavailable
        ? '<!doctype html><html lang="en"><meta charset="utf-8"><title>Sample listing unavailable</title><main><h1>Sample listing unavailable</h1></main></html>'
        : `<!doctype html><html lang="en"><meta charset="utf-8"><title>${sampleTitle}</title><main><h1>${sampleTitle}</h1><p>Synthetic book page</p></main></html>`,
    });
  });

  await context.exposeBinding("audioShelfPreviewScenario", ({ page, frame }, next) => {
    assert(frame === page.mainFrame() && new URL(frame.url()).origin === origin, "Preview controls require the local sample page");
    if (next !== undefined) {
      const target = next === "reset" ? "baseline" : next;
      assert(Object.hasOwn(sampleScenarios, target), "Unknown sample scenario");
      scenario = target;
      currentFixture = createP6Fixture(scenario, origin);
    }
    return scenario;
  });

  await context.addInitScript(({ origin, choices, sampleListingPath }) => {
    if (window.top !== window || window.location.origin !== origin) return;
    window.addEventListener("DOMContentLoaded", async () => {
      const active = await window.audioShelfPreviewScenario();
      const controls = document.createElement("details");
      controls.style.cssText =
        "position:fixed;right:12px;bottom:76px;z-index:2147483647;max-width:calc(100vw - 24px);" +
        "font:14px system-ui;background:#19252e;color:#fff;padding:8px 12px;border:1px solid #576e7a;border-radius:8px";
      const summary = document.createElement("summary");
      summary.textContent = "Sample data · Preview controls";
      controls.append(summary);

      const label = document.createElement("label");
      label.textContent = "Scenario ";
      const select = document.createElement("select");
      select.setAttribute("aria-label", "Scenario");
      for (const [value, name] of Object.entries(choices)) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = name;
        select.append(option);
      }
      select.value = active;
      select.addEventListener("change", async () => {
        await window.audioShelfPreviewScenario(select.value);
        window.location.reload();
      });
      label.append(select);
      controls.append(label, document.createElement("br"));

      const button = (label, action) => {
        const element = document.createElement("button");
        element.type = "button";
        element.textContent = label;
        element.addEventListener("click", action);
        return element;
      };
      controls.append(
        button("Reload sample", () => window.location.reload()),
        button("Reset sample", async () => {
          await window.audioShelfPreviewScenario("reset");
          window.localStorage.clear();
          window.sessionStorage.clear();
          window.location.assign("/discover/charts");
        }),
      );
      if (active === "listing-available") {
        const link = document.createElement("a");
        link.href = sampleListingPath;
        link.textContent = "Open sample Audiobookshelf book";
        link.style.color = "inherit";
        controls.append(document.createElement("br"), link);
      }
      document.body.append(controls);
    }, { once: true });
  }, { origin, choices: sampleScenarios, sampleListingPath });

  const page = await context.newPage();
  await page.goto(`${origin}/discover/charts`);
  return { context, page, verify: () => verifyRequestSafety(report) };
}

export async function runPreview({ browser, origin }) {
  const { context, page, verify } = await openPreview(browser, origin);
  await new Promise(resolve => {
    if (page.isClosed()) resolve();
    else page.once("close", resolve);
  });
  await context.close();
  verify();
}
