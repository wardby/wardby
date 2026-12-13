// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { ProjectRowView, WorkApi } from "./work-api.js";
import {
  inFilter,
  nestProjects,
  pinnedLine,
  projectActions,
  renderProjectCards,
  renderProjectTable,
} from "./work-projects.js";

const row = (id: string, extra: Partial<ProjectRowView> = {}): ProjectRowView => ({
  id,
  name: `Project ${id}`,
  state: "open",
  line: "Open",
  issue: null,
  childProjects: null,
  strip: { stages: [], done: false, here: null },
  holder: [],
  working: false,
  updatedAt: "2026-12-01T10:00:00Z",
  href: `/d/?project=${id}`,
  owner: { name: "Owner" },
  router: "a-router",
  canAct: true,
  parentId: null,
  parked: null,
  ...extra,
});

const nav = { go: () => undefined, refresh: () => undefined, now: () => Date.parse("2026-12-02T10:00:00Z") };

describe("the Projects list", () => {
  it("nests a child right after its parent; a child whose parent is not listed is top-level", () => {
    const rows = [
      row("p"),
      row("other"),
      row("c", { parentId: "p" }),
      row("g", { parentId: "c" }),
      row("orphan", { parentId: "gone" }),
    ];
    expect(nestProjects(rows).map(({ row: r, depth }) => `${r.id}:${depth}`)).toEqual([
      "p:0",
      "c:1",
      "g:2",
      "other:0",
      "orphan:0",
    ]);
    // A loop the server never makes still lists each row once.
    expect(nestProjects([row("a", { parentId: "b" }), row("b", { parentId: "a" })])).toHaveLength(2);
  });

  it("offers actions by state only to someone who may act", () => {
    expect(projectActions({ state: "open", canAct: true })).toEqual(["park", "mark_done", "stop"]);
    expect(projectActions({ state: "parked", canAct: true })).toEqual(["unpark", "mark_done", "stop"]);
    expect(projectActions({ state: "ended", canAct: true })).toEqual(["reopen"]);
    expect(projectActions({ state: "open", canAct: false })).toEqual([]);
    expect(inFilter({ state: "parked" }, "parked")).toBe(true);
    expect(inFilter({ state: "parked" }, "open")).toBe(false);
    expect(inFilter({ state: "ended" }, "done")).toBe(true);
  });

  it("draws children with ↳, Park… and Stop… as buttons and Mark project done… in ⋯; none for a non-owner", () => {
    const table = renderProjectTable([row("p"), row("c", { parentId: "p", canAct: false })], {
      api: {} as WorkApi,
      nav,
      done: () => undefined,
      onError: () => undefined,
    });
    const rows = [...table.querySelectorAll("tr.p-row")];
    expect(rows.map((r) => r.querySelector(".p-name")?.textContent)).toEqual(["Project p", "Project c"]);
    expect(rows[1].classList.contains("p-child")).toBe(true);
    expect(rows[1].querySelector(".p-child-mark")?.textContent).toBe("↳");
    expect([...rows[0].querySelectorAll(".card-actions > button")].map((b) => b.textContent)).toEqual([
      "Park…",
      "Stop…",
    ]);
    expect([...rows[0].querySelectorAll(".w-menu-item")].map((b) => b.textContent)).toEqual(["Mark project done…"]);
    expect(rows[1].querySelectorAll(".card-actions button")).toHaveLength(0);
    expect(rows[0].querySelector(".p-meta")?.textContent).toBe("Owner · a-router");
  });
});

describe("pinned documents on a project's card and row", () => {
  const pin = (n: number) => ({
    documentId: `d${n}`,
    title: `Doc ${n}`,
    kind: "document" as const,
    words: "Approved",
    pinnedBy: "Dana",
    note: null,
    pagePath: `/d/d${n}`,
  });
  it("names the first three as links, then how many more; none: nothing", () => {
    expect(pinnedLine(row("a"))).toBeNull();
    const line = pinnedLine(row("b", { pinned: [1, 2, 3, 4, 5].map(pin) }))!;
    expect([...line.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Doc 1", "/d/d1"],
      ["Doc 2", "/d/d2"],
      ["Doc 3", "/d/d3"],
    ]);
    expect(line.textContent).toContain("+2 more");
    expect(line.getAttribute("aria-label")).toBe("Pinned");
  });
  it("shows on the Projects cards and in the table", () => {
    const ctx = { api: {} as WorkApi, nav, done: () => undefined, onError: () => undefined };
    const rows = [row("c", { pinned: [pin(1)] })];
    expect(renderProjectCards(rows, ctx).querySelector(".p-pinned-line a")?.textContent).toBe("Doc 1");
    expect(renderProjectTable(rows, ctx).querySelector(".p-pinned-line a")?.textContent).toBe("Doc 1");
  });
});
