// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { WorkApi, WorkCounts, WorkListView } from "./work-api.js";
import { NO_QUERY, throttle, WorkIndex, type IndexSide } from "./work-index.js";

const list = (title: string, waiting: number, tab: "waiting" | "active" = "active"): WorkListView => ({
  rows: [
    {
      id: title,
      kind: "document",
      title,
      issue: null,
      agentId: null,
      agentName: null,
      repository: null,
      state: {
        code: "being_written",
        markers: [],
        line: `${title} · being written · writer`,
        done: false,
        holder: [],
        working: true,
        archived: false,
        tab,
        words: { stage: "Stage", headline: "Headline", sentence: null },
        blocking: false,
        comingToYou: false,
      },
      updatedAt: "2026-11-29T11:00:00Z",
      approvedAt: null,
      documents: [],
      rejectedCount: 0,
      chooseHref: null,
      canArchive: false,
      archiveIds: [],
      working: null,
      askedAt: null,
    },
  ],
  quiet: [],
  next: null,
  counts: { waiting, active: 1, projects: null, approved: 0 },
  filters: { agents: [], repositories: [] },
});

/** A list() whose answers the test releases one by one, in any order. */
function deferredApi() {
  const pending: { tab: string; resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
  const api = {
    list: (tab: string) => new Promise((resolve, reject) => pending.push({ tab, resolve, reject })),
    recent: () => Promise.resolve({ rows: [] }),
  } as unknown as WorkApi;
  return { api, pending };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** The sidebar's last counts, as the index hands them over (work.ts passes them to work-sidebar.ts). */
function sideSpy() {
  const side: { counts: WorkCounts | null } = { counts: null };
  const onSide = (s: IndexSide) => {
    if (s.counts) side.counts = s.counts;
  };
  return { side, onSide };
}
const nav = (go: (href: string) => void = () => undefined) => ({ go, refresh: () => undefined, now: () => Date.now() });
const memory = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: () => null,
    get length() {
      return m.size;
    },
  };
};
const titles = (el: HTMLElement) => [...el.querySelectorAll(".card-feature")].map((t) => t.textContent);

describe("WorkIndex loads", () => {
  it("drops a late response from an older load: no stale rows, counts, error or redirect", async () => {
    const { api, pending } = deferredApi();
    const go = vi.fn();
    const { side, onSide } = sideSpy();
    const index = new WorkIndex(api, nav(go), undefined, undefined, onSide, memory);
    document.body.append(index.el);
    const first = index.show("approved", NO_QUERY);
    await flush();
    const second = index.show("waiting", NO_QUERY);
    await flush();
    expect(pending.map((p) => p.tab)).toEqual(["approved", "waiting", "active"]);
    // The newer load (Waiting for me) answers first; then the older one (Done) answers late.
    pending[1].resolve(list("Waiting row", 1, "waiting"));
    pending[2].resolve(list("Active row", 1));
    await second;
    pending[0].resolve({ redirect: "/d/?issue=jira:OLD-1" });
    await first;
    expect(go).not.toHaveBeenCalled();
    expect(titles(index.el)).toEqual(["Waiting row"]);
    expect(side.counts?.waiting).toBe(1);
  });

  it("a late older failure leaves no error line", async () => {
    const { api, pending } = deferredApi();
    const { side, onSide } = sideSpy();
    const index = new WorkIndex(api, nav(), undefined, undefined, onSide, memory);
    const first = index.show("approved", NO_QUERY);
    await flush();
    const second = index.show("waiting", NO_QUERY);
    await flush();
    pending[1].resolve(list("Fresh", 2, "waiting"));
    pending[2].resolve(list("Other", 2));
    await second;
    pending[0].reject(new Error("boom"));
    await first;
    expect(index.el.querySelector(".w-error[role=alert]")).toBeNull();
    expect(side.counts?.waiting).toBe(2);
  });

  it("fills the Projects count on other views with its own request; on Projects the list's count, no extra request", async () => {
    const projectCount = vi.fn(() => Promise.resolve({ projects: 4 }));
    const api = {
      list: () => Promise.resolve(list("Row", 0)),
      recent: () => Promise.resolve({ rows: [] }),
      projects: () => Promise.resolve({ rows: [], next: null, openCount: 3 }),
      projectCount,
    } as unknown as WorkApi;
    const { side, onSide } = sideSpy();
    const index = new WorkIndex(api, nav(), undefined, undefined, onSide, memory);
    document.body.append(index.el);
    await index.show("active", NO_QUERY);
    await flush();
    expect(projectCount).toHaveBeenCalledTimes(1);
    expect(side.counts?.projects).toBe(4);
    expect(side.counts?.active).toBe(1);
    await index.show("projects", NO_QUERY);
    await flush();
    expect(side.counts?.projects).toBe(3);
    expect(projectCount).toHaveBeenCalledTimes(1);
  });

  it("a failed count request leaves the badge as it was", async () => {
    const api = {
      list: () => Promise.resolve(list("Row", 0)),
      recent: () => Promise.resolve({ rows: [] }),
      projectCount: () => Promise.reject(new Error("boom")),
    } as unknown as WorkApi;
    const { side, onSide } = sideSpy();
    const index = new WorkIndex(api, nav(), undefined, undefined, onSide, memory);
    await index.show("active", NO_QUERY);
    await flush();
    expect(side.counts?.projects).toBeNull();
    expect(index.el.querySelector(".w-error[role=alert]")).toBeNull();
  });
});

describe("throttle (the Projects count's refetch)", () => {
  it("runs at once, then at most once more per window, at its end (trailing)", () => {
    vi.useFakeTimers();
    try {
      const fn = vi.fn();
      const t = throttle(fn, 30_000);
      for (let i = 0; i < 20; i++) {
        t();
        vi.advanceTimersByTime(1000);
      }
      // 20 calls over 20 s: the first at once, the rest folded into one at the window's end.
      expect(fn).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(10_000);
      expect(fn).toHaveBeenCalledTimes(2);
      // Right after the trailing run: waits for the next window.
      t();
      expect(fn).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(30_000);
      expect(fn).toHaveBeenCalledTimes(3);
      // A quiet minute later: at once again.
      vi.advanceTimersByTime(60_000);
      t();
      expect(fn).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the views", () => {
  it("each view has its heading; Active is a board of five lanes; Waiting for me has an Order that is remembered", async () => {
    const api = {
      list: (tab: string) =>
        Promise.resolve(list(tab === "waiting" ? "Mine" : "Row", 1, tab === "waiting" ? "waiting" : "active")),
      recent: () => Promise.resolve({ rows: [] }),
      projectCount: () => Promise.resolve({ projects: 0 }),
    } as unknown as WorkApi;
    const storage = memory();
    const index = new WorkIndex(api, nav(), undefined, undefined, undefined, () => storage);
    document.body.append(index.el);
    await index.show("active", NO_QUERY);
    expect(index.el.querySelector("h1")?.textContent).toBe("Active");
    expect([...index.el.querySelectorAll(".lane-name")].map((l) => l.textContent)).toEqual([
      "Your turn",
      "Waiting for others",
      "Working",
      "Parked",
      "Done",
    ]);
    const order = index.el.querySelector<HTMLSelectElement>("#waiting-order")!;
    expect(order.closest("label")?.hidden).toBe(true);
    await index.show("waiting", NO_QUERY);
    expect(index.el.querySelector("h1")?.textContent).toBe("Waiting for me");
    expect(order.closest("label")?.hidden).toBe(false);
    expect(order.value).toBe("oldest");
    order.value = "newest";
    order.dispatchEvent(new Event("change"));
    expect(storage.getItem("wardby.work.waitingOrder")).toBe("newest");
    // A new page in the same browser starts on the remembered order.
    const again = new WorkIndex(api, nav(), undefined, undefined, undefined, () => storage);
    expect(again.el.querySelector<HTMLSelectElement>("#waiting-order")?.value).toBe("newest");
  });
});
