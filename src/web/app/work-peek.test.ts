// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { toneOf } from "./ui-parts.js";
import type { PeekDocumentView, WorkApi, WorkRowView } from "./work-api.js";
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
  chooseHref: null,
  chooseDocumentId: null,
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

const box = (id: string, over: Partial<PeekDocumentView> = {}): PeekDocumentView => ({
  id,
  title: `Doc ${id}`,
  version: 3,
  by: "planner",
  at: "2026-12-06T12:00:00Z",
  pagePath: `/d/${id}`,
  reviewers: [],
  ...over,
});

describe("the peek panel", () => {
  it("has a bar: Peek, the issue key, and an icon Close named Close peek", () => {
    const r = row("a", { issue: { provider: "jira", key: "PAY-241", title: null, url: null } });
    const peek = renderPeek(r, ctx(), { onClose: () => undefined });
    const bar = peek.querySelector(".peek-bar")!;
    expect(bar.querySelector(".peek-label")?.textContent).toBe("Peek");
    expect(bar.querySelector(".peek-key")?.textContent).toBe("PAY-241");
    const close = bar.querySelector<HTMLButtonElement>(".peek-close")!;
    expect([close.getAttribute("aria-label"), close.title, close.textContent]).toEqual([
      "Close peek",
      "Close peek",
      "",
    ]);
    expect(renderPeek(row("b"), ctx(), { onClose: () => undefined }).querySelector(".peek-key")).toBeNull();
  });

  it("has the title linking to the document page, and the card's own state words", () => {
    const peek = renderPeek(row("a"), ctx(), { onClose: () => undefined });
    const link = peek.querySelector<HTMLAnchorElement>(".peek-title a")!;
    expect(link.getAttribute("href")).toBe("/d/a-1");
    expect(link.textContent).toContain("Feature a");
    expect(link.textContent).toContain("· Plan");
    const headline = peek.querySelector(".peek-headline")!;
    expect(headline.textContent).toBe("Server headline x");
    expect(headline.className).toBe("peek-headline tone-review");
    expect(peek.querySelector(".peek-state .st-sentence")?.textContent).toBe("Server sentence y.");
  });

  it("under the title: the first document's version, who wrote it, and when, once the details have come", () => {
    expect(renderPeek(row("a"), ctx(), { onClose: () => undefined }).querySelector(".peek-meta")).toBeNull();
    const peek = renderPeek(row("a"), ctx(), { onClose: () => undefined, details: [box("a-1"), box("a-2")] });
    const meta = peek.querySelector(".peek-meta")!;
    expect(meta.textContent).toMatch(/^v3 by planner · \d+ days ago$/);
    expect(meta.querySelector("time")?.getAttribute("datetime")).toBe("2026-12-06T12:00:00Z");
  });

  it("lists the reviewers with their own chips; (you) marks the viewer; loading and a failure say so", () => {
    const details = [
      box("a-1", {
        reviewers: [
          { name: "Dana", chip: "Waiting", you: true, verdict: "none", current: false },
          { name: "Lee", chip: "Approved v3", you: false, verdict: "approved", current: true },
          {
            name: "Kim",
            chip: "Changes requested v2 · older version",
            you: false,
            verdict: "changes_requested",
            current: false,
          },
        ],
      }),
      box("a-2"),
    ];
    const peek = renderPeek(row("a"), ctx(), { onClose: () => undefined, details });
    const sec = peek.querySelector(".peek-reviewers")!;
    expect(sec.querySelector(".peek-sub")?.textContent).toBe("Reviewers");
    const items = [...sec.querySelectorAll("li")];
    expect(items.map((li) => li.querySelector(".peek-avatar")?.textContent)).toEqual(["D", "L", "K"]);
    expect(items.map((li) => li.querySelector(".peek-name")?.textContent)).toEqual(["Dana (you)", "Lee", "Kim"]);
    expect(items.map((li) => li.querySelector(".peek-chip")?.textContent)).toEqual([
      "Waiting",
      "Approved v3",
      "Changes requested v2 · older version",
    ]);
    expect(items.map((li) => li.querySelector(".peek-chip")?.className)).toEqual([
      "peek-chip tone-changes",
      "peek-chip tone-ok",
      "peek-chip tone-end",
    ]);
    // With more than one document, each document's reviewers are under its title.
    expect(sec.querySelector(".peek-doc-name")?.textContent).toBe("Doc a-1");
    expect(
      renderPeek(row("a"), ctx(), { onClose: () => undefined, details: "loading" }).querySelector(".peek-reviewers")
        ?.textContent,
    ).toBe("ReviewersLoading…");
    expect(
      renderPeek(row("a"), ctx(), { onClose: () => undefined, details: "error" }).querySelector(".peek-reviewers")
        ?.textContent,
    ).toBe("ReviewersReviewers can't be shown right now.");
    // Nobody asked: no section.
    expect(
      renderPeek(row("a"), ctx(), { onClose: () => undefined, details: [box("a-1")] }).querySelector(".peek-reviewers"),
    ).toBeNull();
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

  it("colours each document's chip by its own state with the shared toneOf (a colour only, no table of its own)", () => {
    const r = row("t", {
      documents: (["in_review", "changes_requested", "approved", "rejected", "draft"] as const).map((state, i) =>
        docOf(`t-${i}`, { state }),
      ),
    });
    const peek = renderPeek(r, ctx(), { onClose: () => undefined });
    expect([...peek.querySelectorAll(".peek-docs .st-chip")].map((c) => c.className)).toEqual(
      r.documents.map((d) => `st-chip tone-${toneOf(d.state)}`),
    );
  });

  it("offers the card's lead first, then exactly the actions the card's ⋯ lists, as words", () => {
    const r = row("a", {
      documents: [docOf("a-1", { canApprove: true })],
      canArchive: true,
      archiveIds: ["a-1"],
      project: { id: "pj", parked: false, canAct: true },
    });
    const card = renderCard(r, ctx());
    const menu = [...card.querySelectorAll(".w-menu-item")].map((b) => b.textContent);
    const peek = renderPeek(r, ctx(), { onClose: () => undefined });
    const actions = peek.querySelector(".peek-actions")!;
    const lead = actions.firstElementChild as HTMLAnchorElement;
    expect([lead.tagName, lead.textContent, lead.getAttribute("href")]).toEqual([
      "A",
      "Open to review",
      card.querySelector(".w-lead")?.getAttribute("href"),
    ]);
    // Its own focus key: never the card's (focus would jump back to the card on a redraw).
    expect(lead.dataset.focusKey).toBe("peek:a:lead");
    const buttons = [...actions.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.map((b) => b.textContent)).toEqual(menu);
    expect(buttons.every((b) => b.classList.contains("peek-btn"))).toBe(true);
    expect(menu).toEqual(["Approve v2", "Attach to issue…", "Park…", "Stop…", "Archive…"]);
  });

  it("each action shows the same icon as the card's, beside its words, and is named by them", () => {
    const r = row("a", {
      documents: [docOf("a-1", { canApprove: true })],
      canArchive: true,
      archiveIds: ["a-1"],
      project: { id: "pj", parked: false, canAct: true },
    });
    const card = renderCard(r, ctx());
    const glyph = (el: Element | null | undefined) => el?.querySelector("svg.icon")?.innerHTML ?? null;
    const peek = renderPeek(r, ctx(), { onClose: () => undefined });
    const actions = [...peek.querySelectorAll<HTMLElement>(".peek-actions > *")];
    // The lead: the card's own lead icon (Open to review: reviewers).
    expect(glyph(actions[0])).not.toBeNull();
    expect(glyph(actions[0])).toBe(glyph(card.querySelector(".w-lead")));
    // Every ⋯ action: its menu item's icon.
    const items = [...card.querySelectorAll(".w-menu-item")];
    expect(actions.slice(1).map((b) => glyph(b))).toEqual(items.map((i) => glyph(i)));
    expect(items.every((i) => glyph(i) !== null)).toBe(true);
    for (const b of actions) {
      expect(b.getAttribute("aria-label")).toBe(b.textContent);
      expect(b.classList.contains("with-icon")).toBe(true);
    }
  });

  it("Choose… goes where the card's does (the options compare page) and keeps the card's choose icon", () => {
    const r = row("c", {
      documents: [docOf("c-1", { canChoose: true })],
      chooseHref: "/d/overview-c?step=choose",
      chooseDocumentId: "overview-c",
    });
    const glyph = (el: Element | null | undefined) => el?.querySelector("svg.icon")?.innerHTML ?? null;
    const lead = renderPeek(r, ctx(), { onClose: () => undefined }).querySelector(".peek-actions > a")!;
    expect(lead.textContent).toBe("Choose…");
    expect(lead.getAttribute("href")).toBe("/d/overview-c?step=choose");
    expect(lead.getAttribute("href")).toBe(renderCard(r, ctx()).querySelector(".w-lead")?.getAttribute("href"));
    expect(glyph(lead)).toBe(glyph(renderCard(r, ctx()).querySelector(".w-lead")));
    expect(lead.getAttribute("aria-label")).toBe("Choose…");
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
