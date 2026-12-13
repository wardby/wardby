// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkApi, WorkRowView } from "./work-api.js";
import { renderCard, renderRowTable, type CardContext } from "./work-cards.js";
import { peekTarget, renderPeek } from "./work-peek.js";
import type { WorkNav } from "./work-rows.js";

const NOW = Date.parse("2026-12-12T12:00:00Z");
const nav: WorkNav = { go: () => undefined, refresh: () => undefined, now: () => NOW };
const ctx = (api: Partial<WorkApi> = {}, n: WorkNav = nav): CardContext => ({
  api: api as WorkApi,
  nav: n,
  status: new Map(),
});

type Doc = WorkRowView["documents"][number];
const docOf = (id: string, over: Partial<Doc> = {}): Doc => ({
  id,
  title: `Doc ${id}`,
  kind: "document",
  state: "in_review",
  words: `Words for ${id}`,
  option: null,
  version: 2,
  pagePath: `/d/${id}`,
  canApprove: false,
  canOpenReview: false,
  canChoose: false,
  ...over,
});

const row = (id: string, over: Partial<WorkRowView> = {}, state: Partial<WorkRowView["state"]> = {}): WorkRowView => ({
  id,
  kind: "set",
  title: `Feature ${id}`,
  issue: null,
  agentId: null,
  agentName: null,
  repository: null,
  state: {
    code: "in_review",
    markers: [],
    line: "line",
    done: false,
    holder: ["Ana", "Bo"],
    working: false,
    archived: false,
    tab: "active",
    words: { stage: "Plan", headline: "Server headline x", sentence: "Server sentence y." },
    blocking: false,
    comingToYou: false,
    ...state,
  },
  updatedAt: "2026-12-10T12:00:00Z",
  approvedAt: null,
  documents: [docOf(`${id}-1`), docOf(`${id}-2`, { kind: "design", state: "approved", words: "Approved words" })],
  rejectedCount: 0,
  canArchive: false,
  archiveIds: [],
  working: null,
  askedAt: null,
  ...over,
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("which clicks open the peek", () => {
  it("a click on a card's body names that card; its title link, ⋯ and menu items do not", () => {
    const card = renderCard(row("a", { canArchive: true, archiveIds: ["a-1"] }), ctx());
    document.body.append(card);
    expect(peekTarget(card.querySelector(".st-block"))).toBe(card);
    expect(peekTarget(card)).toBe(card);
    expect(peekTarget(card.querySelector(".card-link strong"))).toBeNull();
    expect(peekTarget(card.querySelector(".w-more"))).toBeNull();
    expect(peekTarget(card.querySelector(".w-menu-item"))).toBeNull();
    expect(peekTarget(document.body)).toBeNull();
    expect(peekTarget(null)).toBeNull();
  });

  it("a click on a list row's cells names the row; its links and buttons do not", () => {
    const table = renderRowTable([{ id: "g", name: null, note: null, rows: [row("b")] }], ctx(), {
      caption: "x",
      columns: ["1", "2", "3", "4", "5"],
    });
    document.body.append(table);
    const tr = table.querySelector<HTMLElement>("tr.wl-row")!;
    expect(peekTarget(tr.querySelector(".wl-ask"))).toBe(tr);
    expect(peekTarget(tr.querySelector(".wl-state .st-chip"))).toBe(tr);
    expect(peekTarget(tr.querySelector(".card-link"))).toBeNull();
    expect(peekTarget(tr.querySelector(".w-more"))).toBeNull();
  });

  it("cards and list rows can be reached with Tab, each with its own focus key", () => {
    const card = renderCard(row("c"), ctx());
    expect(card.tabIndex).toBe(0);
    expect(card.dataset.focusKey).toBe("row:c:card");
    const table = renderRowTable([{ id: "g", name: null, note: null, rows: [row("d")] }], ctx(), {
      caption: "x",
      columns: ["1", "2", "3", "4", "5"],
    });
    const tr = table.querySelector<HTMLElement>("tr.wl-row")!;
    expect(tr.tabIndex).toBe(0);
    expect(tr.dataset.focusKey).toBe("row:d:card");
  });
});

describe("the peek panel", () => {
  it("has the title linking to the document page, and the card's own state words", () => {
    const peek = renderPeek(row("a"), ctx(), { onClose: () => undefined });
    const link = peek.querySelector<HTMLAnchorElement>(".peek-title a")!;
    expect(link.getAttribute("href")).toBe("/d/a-1");
    expect(link.textContent).toContain("Feature a");
    expect(peek.querySelector(".st-chip")?.textContent).toBe("Server headline x");
    expect(peek.querySelector(".st-sentence")?.textContent).toBe("Server sentence y.");
  });

  it("says who has it, and nothing when nobody does", () => {
    expect(renderPeek(row("a"), ctx(), { onClose: () => undefined }).querySelector(".peek-holder")?.textContent).toBe(
      "With Ana and Bo",
    );
    expect(
      renderPeek(row("b", {}, { holder: [] }), ctx(), { onClose: () => undefined }).querySelector(".peek-holder"),
    ).toBeNull();
  });

  it("lists each document with a link and its own chip words", () => {
    const peek = renderPeek(row("a"), ctx(), { onClose: () => undefined });
    const items = [...peek.querySelectorAll<HTMLElement>(".peek-docs li")];
    expect(items.map((li) => li.querySelector("a")?.getAttribute("href"))).toEqual(["/d/a-1", "/d/a-2"]);
    expect(items.map((li) => li.querySelector("a")?.textContent)).toEqual(["Doc a-1", "Doc a-2"]);
    expect(items.map((li) => li.querySelector(".st-chip")?.textContent)).toEqual(["Words for a-1", "Approved words"]);
  });

  it("colours each document's chip by its own state (a colour only)", () => {
    const r = row("t", {
      documents: (["in_review", "changes_requested", "approved", "rejected", "draft"] as const).map((state, i) =>
        docOf(`t-${i}`, { state }),
      ),
    });
    const peek = renderPeek(r, ctx(), { onClose: () => undefined });
    expect([...peek.querySelectorAll(".peek-docs .st-chip")].map((c) => c.className)).toEqual([
      "st-chip tone-review",
      "st-chip tone-changes",
      "st-chip tone-ok",
      "st-chip tone-end",
      "st-chip tone-work",
    ]);
  });

  it("offers exactly the actions the card's ⋯ lists", () => {
    const r = row("a", {
      documents: [docOf("a-1", { canApprove: true })],
      canArchive: true,
      archiveIds: ["a-1"],
      project: { id: "pj", parked: false, canAct: true },
    });
    const card = renderCard(r, ctx());
    const menu = [...card.querySelectorAll(".w-menu-item")].map((b) => b.textContent);
    const peek = renderPeek(r, ctx(), { onClose: () => undefined });
    expect([...peek.querySelectorAll(".peek-actions button")].map((b) => b.textContent)).toEqual(menu);
    expect(menu).toEqual(["Approve v2", "Attach to issue…", "Park…", "Stop…", "Archive…"]);
  });

  it("has no actions section when ⋯ would list nothing", () => {
    const r = row("a", { issue: { provider: "jira", key: "K-1", title: null, url: null } });
    expect(renderPeek(r, ctx(), { onClose: () => undefined }).querySelector(".peek-actions")).toBeNull();
  });

  it("runs the menu's own handler: Approve posts the version the row carries, then refreshes", async () => {
    const approve = vi.fn(() => Promise.resolve({}));
    const refresh = vi.fn();
    const peek = renderPeek(
      row("a", { documents: [docOf("a-1", { canApprove: true })] }),
      ctx({ approve }, { ...nav, refresh }),
      { onClose: () => undefined },
    );
    document.body.append(peek);
    peek.querySelector<HTMLButtonElement>(".peek-actions button")!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(approve).toHaveBeenCalledWith("a-1", 2);
    expect(refresh).toHaveBeenCalled();
  });

  it("closes from its Close button", () => {
    const onClose = vi.fn();
    const peek = renderPeek(row("a"), ctx(), { onClose });
    peek.querySelector<HTMLButtonElement>(".peek-close")!.click();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("is a labelled region whose heading can take focus", () => {
    const peek = renderPeek(row("a"), ctx(), { onClose: () => undefined });
    const head = peek.querySelector<HTMLElement>(".peek-title")!;
    expect(peek.getAttribute("aria-labelledby")).toBe(head.id);
    expect(head.tabIndex).toBe(-1);
  });
});
