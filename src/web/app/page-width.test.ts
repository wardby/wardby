// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { h } from "./dom.js";
import { PAGE_WIDTH, pageWidthToggle, storedPageWidth } from "./page-width.js";

const memory = (initial: Record<string, string> = {}) => {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
  };
};

describe("storedPageWidth", () => {
  it("is normal unless this browser chose wide", () => {
    expect(storedPageWidth(memory())).toBe("normal");
    expect(storedPageWidth(memory({ [PAGE_WIDTH.key]: "wide" }))).toBe("wide");
    expect(storedPageWidth(memory({ [PAGE_WIDTH.key]: "huge" }))).toBe("normal");
    expect(storedPageWidth(null)).toBe("normal");
  });

  it("is normal when storage refuses to be read", () => {
    const refusing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {},
    };
    expect(storedPageWidth(refusing)).toBe("normal");
  });
});

describe("pageWidthToggle", () => {
  it("starts at the normal width, then switches the stage to wide and back, keeping each choice", () => {
    const stage = h("div", { class: "stage" });
    const store = memory();
    const button = pageWidthToggle(stage, store);
    expect(button.textContent).toBe(PAGE_WIDTH.label);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.title).toBe(PAGE_WIDTH.wideTitle);
    expect(stage.classList.contains("wide")).toBe(false);

    button.click();
    expect(stage.classList.contains("wide")).toBe(true);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.title).toBe(PAGE_WIDTH.normalTitle);
    expect(store.items.get(PAGE_WIDTH.key)).toBe("wide");

    button.click();
    expect(stage.classList.contains("wide")).toBe(false);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(store.items.get(PAGE_WIDTH.key)).toBe("normal");
  });

  it("opens wide when this browser chose wide before", () => {
    const stage = h("div", { class: "stage" });
    const button = pageWidthToggle(stage, memory({ [PAGE_WIDTH.key]: "wide" }));
    expect(stage.classList.contains("wide")).toBe(true);
    expect(button.getAttribute("aria-pressed")).toBe("true");
  });

  it("still switches when storage refuses to keep the choice", () => {
    const stage = h("div", { class: "stage" });
    const button = pageWidthToggle(stage, {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    });
    button.click();
    expect(stage.classList.contains("wide")).toBe(true);
  });
});
