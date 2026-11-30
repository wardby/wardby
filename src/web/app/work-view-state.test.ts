import { describe, expect, it } from "vitest";
import { keepExisting, readSaved, restorePlan, writeSaved, VIEW_KEY, type SavedView } from "./work-view-state.js";

const saved: SavedView = {
  tab: "active",
  query: { q: "wire", agent: "a1", repo: "" },
  expanded: ["s1", "s2"],
  folds: { quiet: true, done: false },
  scrollY: 640,
};

/** A Storage stand-in over a Map; `throws` makes every call throw (blocked site data, a private window). */
function storage(throws = false): Storage {
  const m = new Map<string, string>();
  const boom = () => {
    throw new Error("SecurityError");
  };
  return {
    getItem: (k: string) => (throws ? boom() : (m.get(k) ?? null)),
    setItem: (k: string, v: string) => (throws ? boom() : void m.set(k, v)),
    removeItem: (k: string) => (throws ? boom() : void m.delete(k)),
    clear: () => m.clear(),
    key: () => null,
    get length() {
      return m.size;
    },
  };
}

describe("the index's saved view", () => {
  it("round-trips through sessionStorage, and a malformed or missing value reads as none", () => {
    const s = storage();
    expect(readSaved(() => s)).toBeNull();
    writeSaved(() => s, saved);
    expect(readSaved(() => s)).toEqual(saved);
    s.setItem(VIEW_KEY, "{not json");
    expect(readSaved(() => s)).toBeNull();
    s.setItem(VIEW_KEY, JSON.stringify({ ...saved, tab: "nope" }));
    expect(readSaved(() => s)).toBeNull();
    s.setItem(VIEW_KEY, JSON.stringify({ ...saved, expanded: "s1" }));
    expect(readSaved(() => s)).toBeNull();
  });

  it("storage that throws (or is missing) is harmless: nothing saved, nothing restored", () => {
    expect(() => writeSaved(() => storage(true), saved)).not.toThrow();
    expect(readSaved(() => storage(true))).toBeNull();
    expect(
      readSaved(() => {
        throw new Error("no sessionStorage");
      }),
    ).toBeNull();
  });

  it("a bare /d/ restores the saved tab, search and filters, as the address to show", () => {
    expect(restorePlan("", saved)).toEqual({ href: "/d/?tab=active&q=wire&agent=a1", view: saved });
    expect(restorePlan("", null)).toBeNull();
  });

  it("an address that names a tab, search or filter wins; the same one (Back) still restores place and rows", () => {
    expect(restorePlan("?tab=approved", saved)).toBeNull();
    expect(restorePlan("?tab=active&q=other&agent=a1", saved)).toBeNull();
    expect(restorePlan("?q=wire", saved)).toBeNull();
    expect(restorePlan("?tab=active&q=wire&agent=a1", saved)).toEqual({ href: null, view: saved });
  });

  it("drops expanded rows that are no longer there", () => {
    expect(keepExisting(["s1", "gone", "s2"], ["s2", "s1", "s3"])).toEqual(["s1", "s2"]);
    expect(keepExisting([], ["s1"])).toEqual([]);
  });
});
