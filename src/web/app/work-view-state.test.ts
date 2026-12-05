import { describe, expect, it } from "vitest";
import {
  keepExisting,
  MAX_PAGES,
  pageKey,
  PAGES_KEY,
  prunePage,
  readPage,
  readSaved,
  restorePlan,
  writePage,
  writeSaved,
  VIEW_KEY,
  type PageState,
  type SavedView,
} from "./work-view-state.js";

const saved: SavedView = { tab: "active", query: { q: "wire", agent: "a1", repo: "", label: "" } };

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
    s.setItem(VIEW_KEY, JSON.stringify({ ...saved, query: { q: 1 } }));
    expect(readSaved(() => s)).toBeNull();
    // A view saved before rows and scroll moved to the per-page map still reads (its extra fields are ignored).
    s.setItem(VIEW_KEY, JSON.stringify({ ...saved, expanded: ["s1"], scrollY: 3 }));
    expect(readSaved(() => s)).toEqual(saved);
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

describe("the per-page map", () => {
  const page = (n: number): PageState => ({
    expanded: [`r${n}`],
    folds: { quiet: n % 2 === 0, done: false },
    scrollY: n,
  });

  it("keys each index tab and each project view on its own", () => {
    expect(pageKey({ kind: "index", tab: "active" })).toBe("index:active");
    expect(pageKey({ kind: "index", tab: "projects" })).toBe("index:projects");
    expect(pageKey({ kind: "project", ref: { issue: "jira:PROJ-1" } })).toBe("issue:jira:PROJ-1");
    expect(pageKey({ kind: "project", ref: { work: "set1" } })).toBe("work:set1");
  });

  it("round-trips one page without touching the others", () => {
    const s = storage();
    writePage(() => s, "index:active", page(1));
    writePage(() => s, "issue:jira:P-1", page(2));
    expect(readPage(() => s, "index:active")).toEqual(page(1));
    expect(readPage(() => s, "issue:jira:P-1")).toEqual(page(2));
    expect(readPage(() => s, "index:approved")).toBeNull();
    writePage(() => s, "index:active", page(3));
    expect(readPage(() => s, "issue:jira:P-1")).toEqual(page(2));
    expect(readPage(() => s, "index:active")).toEqual(page(3));
  });

  it("keeps the 50 most recently used pages", () => {
    const s = storage();
    for (let i = 0; i < MAX_PAGES + 5; i++) writePage(() => s, `work:s${i}`, page(i));
    // Reading does not count as use; writing does: s5 is written again, so it outlives s6.
    writePage(() => s, "work:s5", page(5));
    writePage(() => s, "work:new", page(99));
    const stored = JSON.parse(s.getItem(PAGES_KEY)!) as unknown[];
    expect(stored).toHaveLength(MAX_PAGES);
    expect(readPage(() => s, "work:s0")).toBeNull();
    expect(readPage(() => s, "work:s6")).toBeNull();
    expect(readPage(() => s, "work:s5")).toEqual(page(5));
    expect(readPage(() => s, "work:new")).toEqual(page(99));
  });

  it("drops the rows that no longer exist", () => {
    expect(prunePage(page(1), ["r2"]).expanded).toEqual([]);
    expect(prunePage({ ...page(1), expanded: ["a", "gone", "b"] }, ["b", "a"]).expanded).toEqual(["a", "b"]);
  });

  it("storage that throws, or a malformed map, is harmless", () => {
    expect(() => writePage(() => storage(true), "index:active", page(1))).not.toThrow();
    expect(readPage(() => storage(true), "index:active")).toBeNull();
    const s = storage();
    s.setItem(PAGES_KEY, "{bad");
    expect(readPage(() => s, "index:active")).toBeNull();
    writePage(() => s, "index:active", page(1));
    expect(readPage(() => s, "index:active")).toEqual(page(1));
    s.setItem(PAGES_KEY, JSON.stringify([["index:active", { expanded: "x" }]]));
    expect(readPage(() => s, "index:active")).toBeNull();
  });
});
