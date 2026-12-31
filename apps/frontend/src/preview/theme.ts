export type AdminTheme = "light" | "dark";

export const ADMIN_THEME_STORAGE_KEY = "audioshelf-admin-theme";

export function readAdminTheme(): AdminTheme {
  try {
    return window.localStorage.getItem(ADMIN_THEME_STORAGE_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function saveAdminTheme(theme: AdminTheme): void {
  try {
    window.localStorage.setItem(ADMIN_THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage failures in private browsing or locked-down webviews.
  }
}
