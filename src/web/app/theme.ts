/**
 * Light, Dark or System, remembered per browser (localStorage). Light and Dark set `data-theme` on <html>; System
 * removes it, so styles.css follows the device's `prefers-color-scheme`. The page's bootstrap script (page.ts
 * THEME_BOOT) applies the saved choice before the first paint, so a dark page never flashes light; this module
 * changes it later (the Account page) and keeps every open page of this browser in step through the storage event.
 */

export type ThemeChoice = "light" | "dark" | "system";

/** The localStorage key; page.ts reads the same key before the first paint. */
export const THEME_KEY = "wardby.theme";

export const THEME_CHOICES: readonly { id: ThemeChoice; label: string; note: string }[] = [
  { id: "light", label: "Light", note: "Light" },
  { id: "dark", label: "Dark", note: "Dark" },
  { id: "system", label: "System", note: "System · follows your device" },
];

export const isThemeChoice = (v: unknown): v is ThemeChoice => v === "light" || v === "dark" || v === "system";

/** The saved choice; System when none is saved, the value is unknown, or storage cannot be read. */
export function readTheme(storage: () => Storage = () => localStorage): ThemeChoice {
  try {
    const v = storage().getItem(THEME_KEY);
    return isThemeChoice(v) ? v : "system";
  } catch {
    return "system";
  }
}

/** Puts a choice on the page: data-theme for Light and Dark, none for System. */
export function applyTheme(choice: ThemeChoice, root: HTMLElement = document.documentElement): void {
  if (choice === "system") delete root.dataset.theme;
  else root.dataset.theme = choice;
}

/** Saves and applies a choice. Storage that cannot be written still applies it to this page. */
export function setTheme(choice: ThemeChoice, storage: () => Storage = () => localStorage): void {
  try {
    if (choice === "system") storage().removeItem(THEME_KEY);
    else storage().setItem(THEME_KEY, choice);
  } catch {
    /* applied to this page only */
  }
  applyTheme(choice);
}

/** The theme the page shows now: the choice, or the device's for System. */
export function shownTheme(choice: ThemeChoice = readTheme()): "light" | "dark" {
  if (choice !== "system") return choice;
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Keeps this page in step when another page of this browser changes the choice. */
export function followThemeChanges(): void {
  window.addEventListener("storage", (e) => {
    if (e.key === THEME_KEY || e.key === null) applyTheme(readTheme());
  });
}
