// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { useLibraryHealth, useLibraryAudioFormats } = vi.hoisted(() => ({ useLibraryHealth: vi.fn(), useLibraryAudioFormats: vi.fn() }));
vi.mock("../../features/curator/api.js", () => ({ useLibraryHealth, useLibraryAudioFormats }));
import { HealthReportPage } from "./HealthReportPage.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
function mount() { const element = document.createElement("div"); document.body.append(element); const root = createRoot(element); act(() => root.render(<MemoryRouter><HealthReportPage /></MemoryRouter>)); return { element, root }; }
function unmount(root: Root) { act(() => root.unmount()); document.body.replaceChildren(); }
const health = (status: "Great" | "Unknown", structureIssues: number | null, score = 100) => ({ isLoading: false, data: { overallScore: 100, health: { metadata: { score: 100, status: "Great" }, files: { score: 100, status: "Great" }, structure: { score, status }, duplicates: { score: 0, status: "Great" } }, totals: { structureIssues } } });

beforeEach(() => { useLibraryAudioFormats.mockReturnValue({ isPending: true }); });

afterEach(() => { vi.clearAllMocks(); document.body.replaceChildren(); });
describe("HealthReportPage structure measurement", () => {
  it("uses the measured issue total rather than the structure score", () => { useLibraryHealth.mockReturnValue(health("Great", 3, 97)); const { element, root } = mount(); expect(element.textContent).toContain("3 issues"); expect(element.textContent).not.toContain("97 Issues"); unmount(root); });
  it("labels an unmeasured structure Unknown", () => { useLibraryHealth.mockReturnValue(health("Unknown", null)); const { element, root } = mount(); expect(element.textContent).toContain("Unknown · not measured"); expect(element.textContent).not.toContain("100 Issues"); unmount(root); });
});

describe("HealthReportPage audio formats", () => {
  it("shows format counts alongside unavailable books", () => {
    useLibraryHealth.mockReturnValue(health("Great", 0));
    useLibraryAudioFormats.mockReturnValue({
      data: { status: "ready", total: 4, formats: [{ extension: "mp3", books: 2 }], mixed: 1, noAudio: 0, unavailable: 1 },
    });
    const { element, root } = mount();
    expect(element.textContent).toContain("Indexed audio file details available for 3 of 4 books");
    const counts = Array.from(element.querySelectorAll("dt"), (label) => [label.textContent, label.nextElementSibling?.textContent]);
    expect(counts).toEqual([["M4B only", "0"], ["MP3 only", "2"], ["Mixed formats", "1"], ["No audio files", "0"], ["Format unavailable", "1"]]);
    unmount(root);
  });

  it("shows a poll error even when the last response was still checking", () => {
    useLibraryHealth.mockReturnValue(health("Great", 0));
    useLibraryAudioFormats.mockReturnValue({ isError: true, data: { status: "checking", checked: 1, total: 2 } });
    const { element, root } = mount();
    expect(element.querySelector('[role="alert"]')?.textContent).toContain("Could not check audio formats");
    unmount(root);
  });
});
