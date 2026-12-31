/* @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_THEME_STORAGE_KEY, readAdminTheme, saveAdminTheme } from "./theme.js";
import PreviewApp from "./PreviewApp.js";
import { OperatorSessionContext } from "../auth/OperatorSessionContext.js";

vi.mock("../features/curator/api.js", () => ({
  useHealth: () => ({ isLoading: false, data: { absConnected: true } }),
  useOperations: () => ({ data: [] }),
}));

vi.mock("./pages/ScoutPage.js", () => ({
  ScoutPage: () => <div data-testid="scout-stub">Scout</div>,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
}

let root: Root;
let storage: Storage;

beforeEach(() => {
  storage = createMemoryStorage();
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
});

afterEach(() => {
  if (root) act(() => root.unmount());
  document.body.replaceChildren();
  storage.clear();
  vi.restoreAllMocks();
});

async function renderPreview(canSignOut = false, signOut = async () => undefined) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <OperatorSessionContext.Provider value={{ canSignOut, signingOut: false, signOut }}>
        <MemoryRouter initialEntries={["/discover"]}>
          <PreviewApp />
        </MemoryRouter>
      </OperatorSessionContext.Provider>,
    );
  });
  return container;
}

describe("admin theme toggle and persistence", () => {
  it("defaults to light theme and persists toggles across remounts", async () => {
    let container = await renderPreview();
    const rootEl = () => container.querySelector("#ui-v2-root")!;
    const toggleBtn = () => container.querySelector<HTMLButtonElement>(".v2-theme-toggle")!;

    expect(rootEl().getAttribute("data-theme")).toBe("light");
    expect(toggleBtn().getAttribute("aria-pressed")).toBe("false");
    expect(toggleBtn().getAttribute("aria-label")).toBe("Switch to dark theme");

    await act(async () => {
      toggleBtn().click();
    });

    expect(rootEl().getAttribute("data-theme")).toBe("dark");
    expect(toggleBtn().getAttribute("aria-pressed")).toBe("true");
    expect(toggleBtn().getAttribute("aria-label")).toBe("Switch to light theme");
    expect(storage.getItem(ADMIN_THEME_STORAGE_KEY)).toBe("dark");

    act(() => root.unmount());
    document.body.replaceChildren();

    container = await renderPreview();
    expect(rootEl().getAttribute("data-theme")).toBe("dark");

    await act(async () => {
      toggleBtn().click();
    });
    expect(rootEl().getAttribute("data-theme")).toBe("light");
    expect(storage.getItem(ADMIN_THEME_STORAGE_KEY)).toBe("light");
  });

  it("shows Sign out only for ABS root sessions and never shows a listener shelf switch", async () => {
    // Hidden when canSignOut is false.
    let container = await renderPreview(false);
    expect(container.querySelector(".v2-signout-button")).toBeNull();
    act(() => root.unmount());
    document.body.replaceChildren();

    const signOut = vi.fn(async () => undefined);
    container = await renderPreview(true, signOut);

    const signOutBtn = container.querySelector<HTMLButtonElement>(".v2-signout-button")!;
    expect(signOutBtn).toBeTruthy();
    expect(container.textContent).not.toMatch(/listening shelf|listener view|switch to listener/i);

    await act(async () => {
      signOutBtn.click();
    });
    expect(signOut).toHaveBeenCalledTimes(1);

    // Verify mobile More sheet also exposes theme toggle and Sign out.
    const moreBtn = container.querySelector<HTMLButtonElement>('button[aria-label="More options"]')!;
    await act(async () => {
      moreBtn.click();
    });
    const sheet = container.querySelector(".v2-sheet")!;
    expect(sheet).toBeTruthy();
    const sheetButtons = Array.from(sheet.querySelectorAll("button"));
    const darkThemeBtn = sheetButtons.find((b) => b.textContent?.includes("Dark theme"))!;
    expect(darkThemeBtn).toBeTruthy();
    await act(async () => {
      darkThemeBtn.click();
    });
    expect(container.querySelector("#ui-v2-root")!.getAttribute("data-theme")).toBe("dark");

    await act(async () => {
      moreBtn.click();
    });
    const sheetSignOut = Array.from(container.querySelectorAll<HTMLButtonElement>(".v2-sheet button")).find((b) =>
      b.textContent?.includes("Sign out"),
    )!;
    expect(sheetSignOut).toBeTruthy();
    await act(async () => {
      sheetSignOut.click();
    });
    expect(signOut).toHaveBeenCalledTimes(2);
  });

  it("tolerates localStorage failures gracefully", () => {
    Object.defineProperty(window, "localStorage", {
      value: {
        getItem() {
          throw new Error("blocked");
        },
        setItem() {
          throw new Error("blocked");
        },
      },
      configurable: true,
    });

    expect(readAdminTheme()).toBe("light");
    expect(() => saveAdminTheme("dark")).not.toThrow();
  });
});
