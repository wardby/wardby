// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { WorkApi, WorkListView } from "./work-api.js";
import { NO_QUERY, WorkIndex } from "./work-index.js";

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
      state: { summary: "Draft", tone: "draft", done: false, archived: false, progress: { approved: 0, total: 1 } },
      waitingOn: "",
      updatedAt: "2026-11-29T11:00:00Z",
      approvedAt: null,
      documents: [],
      rejectedCount: 0,
      working: null,
      ask: null,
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

  it("shows the Projects count only once the Projects list brought one, and keeps it on other tabs", async () => {
    const api = {
      list: () => Promise.resolve(list("Row", 0)),
      recent: () => Promise.resolve({ rows: [] }),
      projects: () => Promise.resolve({ rows: [], next: null, openCount: 3 }),
    } as unknown as WorkApi;
    const index = new WorkIndex(api, { go: () => undefined, refresh: () => undefined, now: () => Date.now() });
    document.body.append(index.el);
    await index.show("active", NO_QUERY);
    const count = () => index.el.querySelector<HTMLElement>("#tab-projects .count");
    expect(count()?.hidden).toBe(true);
    expect(index.el.querySelector("#tab-active .count")?.textContent).toBe("1");
    await index.show("projects", NO_QUERY);
    expect(count()?.hidden).toBe(false);
    expect(count()?.textContent).toBe("3");
    await index.show("active", NO_QUERY);
    expect(count()?.textContent).toBe("3");
  });
});
