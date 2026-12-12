// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_LAYOUT, layoutKey, readLayout, renderLayoutSwitch, writeLayout } from "./work-layout.js";

const memory = () => {
  const m = new Map<string, string>();
  return () =>
    ({
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
    }) as unknown as Storage;
};

describe("Cards or List per view", () => {
  it("starts each view in its own layout and remembers a choice per view", () => {
    const s = memory();
    expect(DEFAULT_LAYOUT).toEqual({ waiting: "list", active: "cards", approved: "cards", projects: "list" });
    expect(readLayout("waiting", s)).toBe("list");
    writeLayout("waiting", "cards", s);
    expect(readLayout("waiting", s)).toBe("cards");
    // Another view keeps its own.
    expect(readLayout("projects", s)).toBe("list");
    expect(s().getItem(layoutKey("waiting"))).toBe("cards");
  });

  it("falls back to the default for a stored value it does not know, or when storage is blocked", () => {
    const s = memory();
    s().setItem(layoutKey("active"), "grid");
    expect(readLayout("active", s)).toBe("cards");
    const blocked = () => {
      throw new Error("blocked");
    };
    expect(readLayout("projects", blocked)).toBe("list");
    expect(() => writeLayout("projects", "cards", blocked)).not.toThrow();
  });

  it("draws Cards and List with icons, the current one pressed, and reports a pick", () => {
    const pick = vi.fn();
    const el = renderLayoutSwitch("list", pick);
    expect(el.getAttribute("role")).toBe("group");
    expect(el.getAttribute("aria-label")).toBe("Layout");
    const buttons = [...el.querySelectorAll("button")];
    expect(buttons.map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([
      ["Cards", "false"],
      ["List", "true"],
    ]);
    expect(buttons.every((b) => b.querySelector("svg"))).toBe(true);
    buttons[0].click();
    expect(pick).toHaveBeenCalledWith("cards");
  });
});
