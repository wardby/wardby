// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { DIFF_WRAP, applyDiffWrap, diffWrapToggle, storedDiffWrap } from "./diff-wrap.js";
import { h } from "./dom.js";

const memory = (initial: Record<string, string> = {}) => {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
  };
};

describe("storedDiffWrap", () => {
  it("does not wrap unless this browser chose to wrap", () => {
    expect(storedDiffWrap(memory())).toBe("nowrap");
    expect(storedDiffWrap(memory({ [DIFF_WRAP.key]: "wrap" }))).toBe("wrap");
    expect(storedDiffWrap(memory({ [DIFF_WRAP.key]: "sometimes" }))).toBe("nowrap");
    expect(storedDiffWrap(null)).toBe("nowrap");
    const refusing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {},
    };
    expect(storedDiffWrap(refusing)).toBe("nowrap");
  });
});

describe("diffWrapToggle", () => {
  it("starts unwrapped, then wraps and unwraps the view, keeping each choice", () => {
    const view = h("div", { class: "version-view" });
    const store = memory();
    const button = diffWrapToggle(view, store);
    expect(button.textContent).toBe(DIFF_WRAP.label);
    expect(button.type).toBe("button");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(view.classList.contains(DIFF_WRAP.nowrapClass)).toBe(true);
    expect(button.title).toBe(DIFF_WRAP.wrapTitle);
    button.click();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(view.classList.contains(DIFF_WRAP.nowrapClass)).toBe(false);
    expect(store.items.get(DIFF_WRAP.key)).toBe("wrap");
    expect(button.title).toBe(DIFF_WRAP.nowrapTitle);
    button.click();
    expect(view.classList.contains(DIFF_WRAP.nowrapClass)).toBe(true);
    expect(store.items.get(DIFF_WRAP.key)).toBe("nowrap");
  });

  it("starts from a stored choice to wrap, and still switches when storage refuses to keep it", () => {
    const view = h("div", {});
    expect(diffWrapToggle(view, memory({ [DIFF_WRAP.key]: "wrap" })).getAttribute("aria-pressed")).toBe("true");
    const refusing = {
      getItem: () => null,
      setItem: () => {
        throw new Error("full");
      },
    };
    const other = h("div", {});
    const button = diffWrapToggle(other, refusing);
    button.click();
    expect(other.classList.contains(DIFF_WRAP.nowrapClass)).toBe(false);
  });

  it("applyDiffWrap puts a choice on a view", () => {
    const view = h("div", {});
    applyDiffWrap(view, "nowrap");
    expect(view.classList.contains(DIFF_WRAP.nowrapClass)).toBe(true);
    applyDiffWrap(view, "wrap");
    expect(view.classList.contains(DIFF_WRAP.nowrapClass)).toBe(false);
  });
});
