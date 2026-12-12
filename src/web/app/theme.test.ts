// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { appearanceSetting } from "./account-page.js";
import { applyTheme, readTheme, setTheme, THEME_KEY } from "./theme.js";

afterEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  document.body.replaceChildren();
});

describe("theme choice", () => {
  it("is System when nothing is saved or the value is unknown", () => {
    expect(readTheme()).toBe("system");
    localStorage.setItem(THEME_KEY, "sepia");
    expect(readTheme()).toBe("system");
  });

  it("saves Light and Dark on <html>; System removes both the key and data-theme", () => {
    setTheme("dark");
    expect(localStorage.getItem(THEME_KEY)).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    setTheme("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    setTheme("system");
    expect(localStorage.getItem(THEME_KEY)).toBeNull();
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it("still applies to the page when storage cannot be written", () => {
    const broken = () => {
      throw new Error("blocked");
    };
    setTheme("dark", broken);
    expect(document.documentElement.dataset.theme).toBe("dark");
    applyTheme("system");
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});

describe("Appearance setting", () => {
  const radios = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>('[role="radio"]')];

  it("is a radio group of Light, Dark and System with the saved choice checked", () => {
    localStorage.setItem(THEME_KEY, "dark");
    const el = appearanceSetting();
    expect(el.querySelector('[role="radiogroup"]')?.getAttribute("aria-label")).toBe("Colour mode");
    expect(radios(el).map((r) => r.textContent)).toEqual(["Light", "Dark", "System"]);
    expect(radios(el).map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    expect(radios(el).map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
  });

  it("applies a click at once and remembers it", () => {
    const el = appearanceSetting();
    document.body.append(el);
    radios(el)[1].click();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem(THEME_KEY)).toBe("dark");
  });

  it("moves and picks with the arrow keys", () => {
    const el = appearanceSetting();
    document.body.append(el);
    const group = el.querySelector<HTMLElement>('[role="radiogroup"]')!;
    radios(el)[2].focus();
    group.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.activeElement).toBe(radios(el)[0]);
    group.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(readTheme()).toBe("system");
  });
});
