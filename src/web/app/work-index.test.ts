// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { WorkApi, WorkListView } from "./work-api.js";
import { NO_QUERY, PROJECTS_INTRO_TEXT, throttle, WorkIndex } from "./work-index.js";

const list = (title: string, waiting: number): WorkListView => ({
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
        summary: "Draft",
        tone: "draft",
        done: false,
        archived: false,
        progress: { approved: 0, total: 1 },
        closed: 0,
        superCounts: { working: 1, waiting: 0, closed: 0, archived: 0 },
      },
      waitingOn: "",
      updatedAt: "2026-11-29T11:00:00Z",
      approvedAt: null,
      documents: [],
      rejectedCount: 0,
      canArchive: false,
      canHold: true,
      archiveIds: [],
      working: null,
      ask: null,
      askedAt: null,
      spotChecks: [],
      workState: null,
      workStateReason: null,
      parkedWith: null,
      gate: false,
      gateTier: null,
      stage: null,
      waitingDays: null,
      waitingSince: null,
      waitingThresholdDays: null,
      overdue: false,
      inputChanged: false,
      inputChangeCount: 0,
      runFailed: null,
      canResume: false,
    },
  ],
  quiet: [],
  next: null,
  counts: { waiting, active: 1, projects: null, approved: 0 },
  filters: { agents: [], repositories: [], labels: [] },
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

describe("WorkIndex loads", () => {
  it("drops a late response from an older load: no stale rows, counts, error or redirect", async () => {
    const { api, pending } = deferredApi();
    const go = vi.fn();
    const index = new WorkIndex(api, { go, refresh: () => undefined, now: () => Date.now() });
    document.body.append(index.el);
    const first = index.show("active", NO_QUERY);
    await flush();
    const second = index.show("waiting", NO_QUERY);
    await flush();
    expect(pending.map((p) => p.tab)).toEqual(["active", "waiting"]);
    // The newer load (Waiting for me) answers first; then the older one (Active) answers late.
    pending[1].resolve(list("Waiting row", 1));
    await second;
    pending[0].resolve({ redirect: "/d/?issue=jira:OLD-1" });
    await first;
    expect(go).not.toHaveBeenCalled();
    expect([...index.el.querySelectorAll(".w-title")].map((t) => t.textContent)).toEqual(["Waiting row"]);
    expect(index.el.querySelector("#tab-waiting .count")?.textContent).toBe("1");
  });

  it("an arrival a live refresh overtakes returns once the refresh has drawn the rows, not at Loading…", async () => {
    const { api, pending } = deferredApi();
    const index = new WorkIndex(api, { go: () => undefined, refresh: () => undefined, now: () => Date.now() });
    document.body.replaceChildren(index.el);
    let arrived = false;
    const arrival = index.show("active", NO_QUERY).then(() => (arrived = true));
    await flush();
    const refresh = index.refresh();
    await flush();
    expect(pending.map((p) => p.tab)).toEqual(["active", "active"]);
    pending[0].resolve(list("Dropped", 0));
    await flush();
    expect(arrived).toBe(false);
    pending[1].resolve(list("Fresh row", 0));
    await Promise.all([arrival, refresh]);
    expect([...index.el.querySelectorAll(".w-title")].map((t) => t.textContent)).toEqual(["Fresh row"]);
  });

  it("a late older failure leaves no error line", async () => {
    const { api, pending } = deferredApi();
    const index = new WorkIndex(api, { go: () => undefined, refresh: () => undefined, now: () => Date.now() });
    const first = index.show("active", NO_QUERY);
    await flush();
    const second = index.show("waiting", NO_QUERY);
    await flush();
    pending[1].resolve(list("Fresh", 2));
    await second;
    pending[0].reject(new Error("boom"));
    await first;
    expect(index.el.querySelector(".w-error[role=alert]")).toBeNull();
    expect(index.el.querySelector("#tab-waiting .count")?.textContent).toBe("2");
  });

  it("fills the Projects count on other tabs with its own request; on Projects the list's count, no extra request", async () => {
    const projectCount = vi.fn(() => Promise.resolve({ projects: 4 }));
    const api = {
      list: () => Promise.resolve(list("Row", 0)),
      recent: () => Promise.resolve({ rows: [] }),
      projects: () => Promise.resolve({ rows: [], next: null, openCount: 3 }),
      projectCount,
    } as unknown as WorkApi;
    const index = new WorkIndex(api, { go: () => undefined, refresh: () => undefined, now: () => Date.now() });
    document.body.append(index.el);
    await index.show("active", NO_QUERY);
    await flush();
    const count = () => index.el.querySelector<HTMLElement>("#tab-projects .count");
    expect(projectCount).toHaveBeenCalledTimes(1);
    expect(count()?.hidden).toBe(false);
    expect(count()?.textContent).toBe("4");
    expect(index.el.querySelector("#tab-active .count")?.textContent).toBe("1");
    await index.show("projects", NO_QUERY);
    await flush();
    expect(count()?.textContent).toBe("3");
    expect(projectCount).toHaveBeenCalledTimes(1);
  });

  it("the Projects tab opens with one line saying what it lists and why to use it (#721 D5)", async () => {
    const api = {
      list: () => Promise.resolve(list("Row", 0)),
      recent: () => Promise.resolve({ rows: [] }),
      projects: () => Promise.resolve({ rows: [], next: null, openCount: 0 }),
      projectCount: () => Promise.resolve({ projects: 0 }),
    } as unknown as WorkApi;
    const index = new WorkIndex(api, { go: () => undefined, refresh: () => undefined, now: () => Date.now() });
    document.body.append(index.el);
    await index.show("projects", NO_QUERY);
    await flush();
    const first = index.el.querySelector<HTMLElement>(".panel-content > *");
    expect(first?.classList.contains("w-projects-intro")).toBe(true);
    expect(first?.textContent).toBe(PROJECTS_INTRO_TEXT);
  });

  it("a failed count request leaves the badge as it was", async () => {
    const api = {
      list: () => Promise.resolve(list("Row", 0)),
      recent: () => Promise.resolve({ rows: [] }),
      projectCount: () => Promise.reject(new Error("boom")),
    } as unknown as WorkApi;
    const index = new WorkIndex(api, { go: () => undefined, refresh: () => undefined, now: () => Date.now() });
    await index.show("active", NO_QUERY);
    await flush();
    expect(index.el.querySelector<HTMLElement>("#tab-projects .count")?.hidden).toBe(true);
    expect(index.el.querySelector(".w-error[role=alert]")).toBeNull();
  });
});

describe("the default tab", () => {
  const reviewed = {
    documentId: "d1",
    title: "Brief",
    setName: null,
    pagePath: "/d/d1",
    verdict: "approved" as const,
    version: 1,
    approvedBy: [],
    requestedBy: [],
    waitingFor: ["Lee"],
    router: null,
    updatedAt: "2026-11-29T11:00:00Z",
  };
  const landing = async (waiting: WorkListView) => {
    const asked: string[] = [];
    const api = {
      list: (tab: string) => {
        asked.push(tab);
        return Promise.resolve(tab === "waiting" ? waiting : list("Active row", 0));
      },
      recent: () => Promise.resolve({ rows: [] }),
      projectCount: () => Promise.resolve({ projects: 0 }),
    } as unknown as WorkApi;
    const index = new WorkIndex(api, { go: () => undefined, refresh: () => undefined, now: () => Date.now() });
    document.body.replaceChildren(index.el);
    await index.show(null, NO_QUERY);
    await flush();
    return { selected: index.el.querySelector('[role="tab"][aria-selected="true"]')?.id, asked, index };
  };
  const quiet = (summary: Partial<NonNullable<WorkListView["summary"]>>): WorkListView => ({
    ...list("unused", 0),
    rows: [],
    summary: { needs: 0, newest: null, moving: [], reviewed: [], ...summary },
  });

  it("is Waiting for me when a row asks you, or when a quiet section has rows; else Active", async () => {
    expect((await landing(list("Asks you", 1))).selected).toBe("tab-waiting");
    expect((await landing(quiet({ reviewed: [reviewed] }))).selected).toBe("tab-waiting");
    const empty = await landing(quiet({}));
    expect(empty.selected).toBe("tab-active");
    expect(empty.asked).toEqual(["waiting", "active"]);
  });

  it("the server's first frame decides the default: no request and no Loading…, on either landing", async () => {
    for (const [tab, work] of [
      ["waiting", quiet({ reviewed: [reviewed] })],
      ["active", list("Active row", 0)],
    ] as const) {
      const asked: string[] = [];
      const api = {
        list: (t: string) => {
          asked.push(t);
          return new Promise(() => undefined);
        },
        recent: () => Promise.resolve({ rows: [] }),
        projectCount: () => Promise.resolve({ projects: 0 }),
      } as unknown as WorkApi;
      const index = new WorkIndex(api, { go: () => undefined, refresh: () => undefined, now: () => Date.now() });
      document.body.replaceChildren(index.el);
      index.seed({ tab, work, recent: { rows: [] } });
      const seen: string[] = [];
      const observer = new MutationObserver(() => seen.push(index.el.textContent ?? ""));
      observer.observe(index.el, { childList: true, subtree: true, characterData: true });
      await index.show(null, NO_QUERY);
      await flush();
      observer.disconnect();
      expect(asked).toEqual([]);
      expect(seen.some((t) => t.includes("Loading"))).toBe(false);
      expect(index.el.querySelector('[role="tab"][aria-selected="true"]')?.id).toBe(`tab-${tab}`);
    }
  });

  it("back at the default from another tab: asks Waiting for me again rather than read another tab's list", async () => {
    const { index, asked } = await landing(quiet({ reviewed: [reviewed] }));
    await index.show("active", NO_QUERY);
    await flush();
    asked.length = 0;
    await index.show(null, NO_QUERY);
    await flush();
    expect(asked[0]).toBe("waiting");
    expect(index.el.querySelector('[role="tab"][aria-selected="true"]')?.id).toBe("tab-waiting");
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

describe("the tab row", () => {
  it("is one tablist in two captioned groups: Documents (Waiting for me, Active, Approved), then Projects", () => {
    const api = {
      list: () => Promise.resolve(list("Row", 0)),
      recent: () => Promise.resolve({ rows: [] }),
    } as unknown as WorkApi;
    const go = vi.fn();
    const index = new WorkIndex(api, { go, refresh: () => undefined, now: () => Date.now() });
    document.body.append(index.el);
    const tablist = index.el.querySelector('[role="tablist"]')!;
    expect(index.el.querySelectorAll('[role="tablist"]')).toHaveLength(1);
    const tabs = [...tablist.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabs.map((t) => t.id)).toEqual(["tab-waiting", "tab-active", "tab-approved", "tab-projects"]);
    // The captions are not tabs and not focusable; each tab is described by its group's caption.
    const groups = [...tablist.querySelectorAll<HTMLElement>(".work-tab-group")];
    expect(groups.map((g) => g.getAttribute("role"))).toEqual(["presentation", "presentation"]);
    const captions = [...tablist.querySelectorAll<HTMLElement>(".work-tab-caption")];
    expect(captions.map((c) => c.textContent)).toEqual(["Documents", "Projects"]);
    for (const c of captions) {
      expect(c.getAttribute("aria-hidden")).toBe("true");
      expect(c.tabIndex).toBe(-1);
    }
    const describedBy = (t: HTMLElement) => document.getElementById(t.getAttribute("aria-describedby")!)?.textContent;
    expect(tabs.map(describedBy)).toEqual(["Documents", "Documents", "Documents", "Projects"]);
    // Arrow keys move across all four tabs, in the new order (from Active, the first tab shown here).
    const key = (k: string) => tablist.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
    key("ArrowRight");
    expect(go).toHaveBeenLastCalledWith("/d/?tab=approved");
    key("End");
    expect(go).toHaveBeenLastCalledWith("/d/?tab=projects");
    // A click on a caption opens its group's first tab (#721 E12: "Projects" over the Projects tab did nothing).
    go.mockClear();
    captions[1].click();
    expect(go).toHaveBeenLastCalledWith("/d/?tab=projects");
    captions[0].click();
    expect(go).toHaveBeenLastCalledWith("/d/?tab=waiting");
  });
});

describe("the search box", () => {
  it("emptied while a search is applied (✕, Escape or deleting the text) drops q at once; typing waits for Search", async () => {
    const api = {
      list: () => Promise.resolve(list("Row", 0)),
      recent: () => Promise.resolve({ rows: [] }),
    } as unknown as WorkApi;
    const go = vi.fn();
    const index = new WorkIndex(api, { go, refresh: () => undefined, now: () => Date.now() });
    document.body.append(index.el);
    await index.show("active", { q: "wire", agent: "a1", repo: "", label: "" });
    const input = index.el.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(input.value).toBe("wire");
    input.value = "wires";
    input.dispatchEvent(new Event("input"));
    expect(go).not.toHaveBeenCalled();
    input.value = "";
    input.dispatchEvent(new Event("search"));
    expect(go).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenLastCalledWith("/d/?tab=active&agent=a1");
    // Deleting the text (an input event) does the same.
    input.value = "";
    input.dispatchEvent(new Event("input"));
    expect(go).toHaveBeenCalledTimes(2);

    // Escape in the box empties it and clears the search, in every browser (Firefox has no search event).
    go.mockClear();
    input.value = "wire";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(input.value).toBe("");
    expect(go).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenLastCalledWith("/d/?tab=active&agent=a1");

    // With no search applied, an empty box changes nothing.
    const quiet = vi.fn();
    const other = new WorkIndex(api, { go: quiet, refresh: () => undefined, now: () => Date.now() });
    await other.show("active", NO_QUERY);
    const box = other.el.querySelector<HTMLInputElement>('input[type="search"]')!;
    box.dispatchEvent(new Event("search"));
    box.dispatchEvent(new Event("input"));
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(quiet).not.toHaveBeenCalled();
  });
});

describe("Recently opened names the project (#721 R15 3.3)", () => {
  it("a chip of work started from a brief reads '<feature> · <title>', as the Work rows do", async () => {
    const api = {
      list: () => Promise.resolve(list("Row", 0)),
      recent: () =>
        Promise.resolve({
          rows: [
            {
              documentId: "d1",
              setId: "s1",
              title: "Critique",
              kind: "document",
              issueKey: null,
              visitedAt: new Date().toISOString(),
              feature: "Gift messages",
            },
            {
              documentId: "d2",
              setId: null,
              title: "Loose notes",
              kind: "document",
              issueKey: null,
              visitedAt: new Date().toISOString(),
              feature: null,
            },
          ],
        }),
    } as unknown as WorkApi;
    const index = new WorkIndex(api, { go: () => undefined, refresh: () => undefined, now: () => Date.now() });
    document.body.append(index.el);
    await index.show("active", NO_QUERY);
    await flush();
    const titles = [...index.el.querySelectorAll(".recent-title")].map((e) => e.textContent);
    expect(titles).toEqual(["Gift messages · Critique", "Loose notes"]);
    // The feature and the title are their own parts, so the feature takes the cut and the title never does; the
    // tooltip names both, so chips of one project tell apart on hover (#721 D-R16-3).
    const [chip, loose] = [...index.el.querySelectorAll<HTMLElement>(".recent-item")];
    expect(chip.querySelector(".recent-feature")?.textContent).toBe("Gift messages");
    expect(chip.querySelector(".recent-name")?.textContent).toBe("Critique");
    expect(chip.title).toBe("Gift messages · Critique (document)");
    expect(loose.querySelector(".recent-feature")).toBeNull();
    expect(loose.querySelector(".recent-name")?.textContent).toBe("Loose notes");
  });
});
