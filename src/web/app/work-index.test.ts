// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { ArchivedListView, PeekDocumentView, WorkApi, WorkCounts, WorkListView } from "./work-api.js";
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
      chooseDocumentId: null,
      canArchive: false,
      archiveIds: [],
      working: null,
      askedAt: null,
    },
  ],
  quiet: [],
  next: null,
  counts: { waiting, active: 1, projects: null, approved: 0, archived: 0 },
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

describe("the Archived view", () => {
  const archivedPage = (ids: string[], next: string | null, total: number): ArchivedListView => ({
    rows: ids.map((id) => ({
      id,
      title: `Doc ${id}`,
      kind: "document" as const,
      version: 1,
      pagePath: `/d/${id}`,
      archivedAt: "2026-12-10T12:00:00Z",
      canUnarchive: true,
      set: null,
    })),
    next,
    counts: { waiting: 0, active: 1, projects: null, approved: 0, archived: total },
    filters: { agents: [], repositories: [] },
  });

  it("lists archived documents in a table, pages as you scroll, with no Cards or List switch", async () => {
    const archived = vi.fn((opts: { cursor?: string } = {}) =>
      Promise.resolve(opts.cursor ? archivedPage(["c"], null, 3) : archivedPage(["a", "b"], "next-1", 3)),
    );
    const api = {
      list: () => Promise.resolve(list("Row", 0)),
      archived,
      recent: () => Promise.resolve({ rows: [] }),
      projectCount: () => Promise.resolve({ projects: 0 }),
    } as unknown as WorkApi;
    const { side, onSide } = sideSpy();
    const index = new WorkIndex(api, nav(), undefined, undefined, onSide, memory);
    document.body.replaceChildren(index.el);
    await index.show("archived", NO_QUERY);
    expect(index.el.querySelector("h1")?.textContent).toBe("Archived");
    expect(index.el.querySelector(".view-summary")?.textContent).toBe("· 3");
    expect(side.counts?.archived).toBe(3);
    const rowIds = () => [...index.el.querySelectorAll(".ar-table tbody a")].map((a) => a.getAttribute("href"));
    expect(rowIds()).toEqual(["/d/a", "/d/b"]);
    expect(index.el.querySelector(".layout-host")?.hasChildNodes()).toBe(false);
    index.el.querySelector<HTMLButtonElement>(".more-sentinel button")!.click();
    await vi.waitFor(() => expect(rowIds()).toEqual(["/d/a", "/d/b", "/d/c"]));
    expect(archived).toHaveBeenLastCalledWith({ ...NO_QUERY, cursor: "next-1" });
  });

  it("says so when nothing is archived", async () => {
    const api = {
      list: () => Promise.resolve(list("Row", 0)),
      archived: () => Promise.resolve(archivedPage([], null, 0)),
      recent: () => Promise.resolve({ rows: [] }),
      projectCount: () => Promise.resolve({ projects: 0 }),
    } as unknown as WorkApi;
    const index = new WorkIndex(api, nav(), undefined, undefined, undefined, memory);
    document.body.replaceChildren(index.el);
    await index.show("archived", NO_QUERY);
    expect(index.el.querySelector(".empty")?.textContent).toBe("Nothing is archived.");
  });
});

describe("the peek", () => {
  /** A list of rows named by their titles (each row's id is its title). */
  const many = (names: string[], tab: "waiting" | "active" = "active"): WorkListView => ({
    ...list("x", 0, tab),
    rows: names.map((n) => ({
      ...list(n, 0, tab).rows[0],
      documents: [
        {
          id: `${n}-d`,
          title: `Doc ${n}`,
          kind: "document" as const,
          state: "draft" as const,
          words: "Draft",
          option: null,
          version: 1,
          pagePath: `/d/${n}-d`,
          canApprove: false,
          canOpenReview: false,
          canChoose: false,
        },
      ],
    })),
  });
  /** An index on the Active board whose Active list answers from `lists` (changeable between loads). */
  async function activeIndex(
    lists: { active: string[]; updatedAt?: string },
    peek: (ids: readonly string[]) => Promise<{ documents: PeekDocumentView[] }> = () =>
      Promise.resolve({ documents: [] }),
  ) {
    const api = {
      list: (tab: string) => {
        const l = tab === "active" ? many(lists.active) : many([], tab === "waiting" ? "waiting" : "active");
        if (lists.updatedAt) for (const r of l.rows) r.updatedAt = lists.updatedAt;
        return Promise.resolve(l);
      },
      recent: () => Promise.resolve({ rows: [] }),
      projectCount: () => Promise.resolve({ projects: 0 }),
      peek,
    } as unknown as WorkApi;
    const index = new WorkIndex(api, nav(), undefined, undefined, undefined, memory);
    document.body.replaceChildren(index.el);
    await index.show("active", NO_QUERY);
    return index;
  }
  const card = (index: WorkIndex, id: string) => index.el.querySelector<HTMLElement>(`[data-row-id="${id}"]`)!;
  const peekTitle = (index: WorkIndex) => index.el.querySelector(".peek .peek-title")?.textContent ?? null;
  const key = (el: HTMLElement, k: string) =>
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));

  it("a click on a card's body selects it and opens the peek, with focus in the panel", async () => {
    const index = await activeIndex({ active: ["One", "Two"] });
    expect(index.el.querySelector(".peek")).toBeNull();
    card(index, "One").querySelector<HTMLElement>(".st-block")!.click();
    expect(peekTitle(index)).toContain("One");
    expect(card(index, "One").classList.contains("is-selected")).toBe(true);
    expect(card(index, "One").getAttribute("aria-current")).toBe("true");
    expect(index.el.querySelector(".work-panel")?.classList.contains("peek-open")).toBe(true);
    expect(document.activeElement?.classList.contains("peek-title")).toBe(true);
  });

  it("a click on another card switches it; the first is no longer selected", async () => {
    const index = await activeIndex({ active: ["One", "Two"] });
    card(index, "One").click();
    card(index, "Two").click();
    expect(peekTitle(index)).toContain("Two");
    expect(card(index, "One").classList.contains("is-selected")).toBe(false);
    expect(card(index, "One").hasAttribute("aria-current")).toBe(false);
    expect(card(index, "Two").classList.contains("is-selected")).toBe(true);
  });

  it("a click on the title does not open it", async () => {
    const index = await activeIndex({ active: ["One"] });
    card(index, "One").querySelector<HTMLElement>(".card-feature")!.click();
    expect(index.el.querySelector(".peek")).toBeNull();
  });

  it("Space on the focused card opens it; Escape closes it and puts focus back on the card", async () => {
    const index = await activeIndex({ active: ["One", "Two"] });
    card(index, "One").focus();
    key(card(index, "One"), " ");
    expect(peekTitle(index)).toContain("One");
    key(document.activeElement as HTMLElement, "Escape");
    expect(index.el.querySelector(".peek")).toBeNull();
    expect(document.activeElement).toBe(card(index, "One"));
    expect(card(index, "One").classList.contains("is-selected")).toBe(false);
    card(index, "Two").focus();
    key(card(index, "Two"), " ");
    expect(peekTitle(index)).toContain("Two");
  });

  it("Escape in a filter or search field leaves the peek open", async () => {
    const index = await activeIndex({ active: ["One"] });
    card(index, "One").focus();
    key(card(index, "One"), " ");
    expect(peekTitle(index)).toContain("One");
    const field = index.el.querySelector<HTMLSelectElement>(".work-filters select")!;
    field.focus();
    key(field, "Escape");
    expect(peekTitle(index)).toContain("One");
    // A search box in the page (as the top bar's) is a field too.
    const search = document.createElement("input");
    search.type = "search";
    index.el.querySelector(".view-tools")!.append(search);
    key(search, "Escape");
    expect(peekTitle(index)).toContain("One");
  });

  it("Escape a menu or dialog already handled leaves the peek open", async () => {
    const index = await activeIndex({ active: ["One"] });
    card(index, "One").focus();
    key(card(index, "One"), " ");
    expect(peekTitle(index)).toContain("One");
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    menu.tabIndex = -1;
    index.el.querySelector(".peek")!.append(menu);
    menu.addEventListener("keydown", (e) => {
      if (e.key === "Escape") e.preventDefault();
    });
    key(menu, "Escape");
    expect(peekTitle(index)).toContain("One");
    // Not handled: it closes.
    key(index.el.querySelector<HTMLElement>(".peek")!, "Escape");
    expect(index.el.querySelector(".peek")).toBeNull();
  });

  it("Enter on the focused card opens its page (its title link), not the peek", async () => {
    const index = await activeIndex({ active: ["One"] });
    const followed: string[] = [];
    const link = card(index, "One").querySelector<HTMLAnchorElement>("a.card-link")!;
    link.addEventListener("click", (e) => {
      e.preventDefault();
      followed.push(link.getAttribute("href") ?? "");
    });
    card(index, "One").focus();
    key(card(index, "One"), "Enter");
    expect(followed).toEqual(["/d/One-d"]);
    expect(index.el.querySelector(".peek")).toBeNull();
  });

  it("fetches the row's details when it opens, once per change of the row; a failure says so", async () => {
    const box = (id: string): PeekDocumentView => ({
      id,
      title: "Doc",
      version: 4,
      by: "planner",
      at: "2026-12-06T12:00:00Z",
      pagePath: `/d/${id}`,
      reviewers: [{ name: "Lee", chip: "Approved v4", you: false, verdict: "approved", current: true }],
    });
    const peek = vi.fn((ids: readonly string[]) => Promise.resolve({ documents: ids.map(box) }));
    const lists = { active: ["One"], updatedAt: "2026-12-10T00:00:00Z" };
    const index = await activeIndex(lists, peek);
    card(index, "One").click();
    expect(index.el.querySelector(".peek-reviewers")?.textContent).toContain("Loading…");
    await flush();
    expect(peek).toHaveBeenCalledWith(["One-d"]);
    expect(index.el.querySelector(".peek-meta")?.textContent).toMatch(/^v4 by planner · /);
    expect(index.el.querySelector(".peek-reviewers .peek-name")?.textContent).toBe("Lee");
    // A live refresh with the row unchanged keeps them; a changed row fetches again.
    await index.refresh();
    await flush();
    expect(peek).toHaveBeenCalledTimes(1);
    expect(index.el.querySelector(".peek-reviewers .peek-name")?.textContent).toBe("Lee");
    lists.updatedAt = "2026-12-11T00:00:00Z";
    peek.mockImplementationOnce(() => Promise.reject(new Error("boom")));
    await index.refresh();
    await flush();
    expect(peek).toHaveBeenCalledTimes(2);
    expect(index.el.querySelector(".peek-reviewers")?.textContent).toContain("Reviewers can't be shown right now.");
  });

  it("Close closes it and puts focus back on the card", async () => {
    const index = await activeIndex({ active: ["One"] });
    card(index, "One").click();
    index.el.querySelector<HTMLButtonElement>(".peek-close")!.click();
    expect(index.el.querySelector(".peek")).toBeNull();
    expect(index.el.querySelector(".work-panel")?.classList.contains("peek-open")).toBe(false);
    expect(document.activeElement).toBe(card(index, "One"));
  });

  it("stays open across a live refresh, and closes when its row is gone", async () => {
    const lists = { active: ["One", "Two"] };
    const index = await activeIndex(lists);
    card(index, "Two").click();
    await index.refresh();
    expect(peekTitle(index)).toContain("Two");
    expect(card(index, "Two").classList.contains("is-selected")).toBe(true);
    lists.active = ["One"];
    await index.refresh();
    expect(index.el.querySelector(".peek")).toBeNull();
  });

  it("works the same in the list layout, and closes when the view changes", async () => {
    const index = await activeIndex({ active: ["One"] });
    index.el.querySelector<HTMLButtonElement>(".layout-host button:last-child")!.click();
    const tr = index.el.querySelector<HTMLElement>('tr[data-row-id="One"]')!;
    tr.querySelector<HTMLElement>(".wl-state")!.click();
    expect(peekTitle(index)).toContain("One");
    expect(index.el.querySelector('tr[data-row-id="One"]')?.classList.contains("is-selected")).toBe(true);
    await index.show("waiting", NO_QUERY);
    expect(index.el.querySelector(".peek")).toBeNull();
  });
});
