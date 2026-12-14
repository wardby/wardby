// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { WorkApi, WorkRowView } from "./work-api.js";
import {
  boardLanes,
  laneCount,
  laneOf,
  leadAction,
  readOrder,
  renderCard,
  renderWaitingBoard,
  renderWaitingList,
  waitColumnOf,
  titleParts,
  waitingGroups,
  writeOrder,
  type CardContext,
} from "./work-cards.js";
import type { WorkNav } from "./work-rows.js";

const NOW = Date.parse("2026-12-12T12:00:00Z");
const nav: WorkNav = { go: () => undefined, refresh: () => undefined, now: () => NOW };

type State = WorkRowView["state"];
const row = (id: string, state: Partial<State> = {}, over: Partial<WorkRowView> = {}): WorkRowView => ({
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
    holder: ["Someone"],
    working: false,
    archived: false,
    tab: "active",
    words: { stage: "Plan", headline: "In review · 0 of 1 approved", sentence: "Waiting for Someone." },
    blocking: false,
    comingToYou: false,
    ...state,
  },
  updatedAt: "2026-12-10T12:00:00Z",
  approvedAt: null,
  documents: [
    {
      id: `${id}-d`,
      title: "Doc",
      kind: "document",
      state: "in_review",
      words: "In review",
      option: null,
      version: 2,
      pagePath: `/d/${id}-d`,
      canApprove: false,
      canOpenReview: false,
      canChoose: false,
    },
  ],
  rejectedCount: 0,
  chooseHref: null,
  chooseDocumentId: null,
  canArchive: false,
  archiveIds: [],
  working: null,
  askedAt: null,
  ...over,
});
const doc = (r: WorkRowView, over: Partial<WorkRowView["documents"][number]>) => ({
  ...r,
  documents: [{ ...r.documents[0], ...over }],
});
const ctx = (api: Partial<WorkApi> = {}): CardContext => ({
  api: api as WorkApi,
  nav,
  status: new Map(),
});

describe("the board's lanes", () => {
  it("are decided by the row's facts: done, the viewer's tab, the parked marker, working or nobody, else others", () => {
    expect(laneOf(row("a", { done: true, tab: "approved" }))).toBe("done");
    expect(laneOf(row("b", { tab: "waiting" }))).toBe("turn");
    // A parked row still waiting on the viewer stays in Your turn, so the lane matches Waiting for me.
    expect(laneOf(row("c", { tab: "waiting", markers: ["parked"] }))).toBe("turn");
    expect(laneOf(row("d", { markers: ["parked"] }))).toBe("parked");
    expect(laneOf(row("e", { working: true }))).toBe("working");
    expect(laneOf(row("f", { holder: [] }))).toBe("working");
    expect(laneOf(row("g"))).toBe("others");
  });

  it("place each row once; Done keeps the last 14 days and says so in its count", () => {
    const old = row("old", { done: true, tab: "approved" }, { approvedAt: "2026-11-01T00:00:00Z" });
    const fresh = row("new", { done: true, tab: "approved" }, { approvedAt: "2026-12-11T00:00:00Z" });
    const mine = row("m", { tab: "waiting" });
    const lanes = boardLanes([mine], [mine, row("o")], [fresh, old], NOW);
    expect(lanes.turn.map((r) => r.id)).toEqual(["m"]);
    expect(lanes.others.map((r) => r.id)).toEqual(["o"]);
    expect(lanes.done.map((r) => r.id)).toEqual(["new"]);
    expect(laneCount("done", 1)).toBe("1 · last 14 days");
    expect(laneCount("turn", 3)).toBe("3");
  });
});

describe("Waiting for me's groups", () => {
  it("split into Others wait on you, Only you and the uncounted Coming to you, in the chosen order", () => {
    const a = row("a", { tab: "waiting", blocking: true }, { askedAt: "2026-12-01T00:00:00Z" });
    const b = row("b", { tab: "waiting" }, { askedAt: "2026-12-05T00:00:00Z" });
    const c = row("c", { tab: "waiting" }, { askedAt: "2026-12-02T00:00:00Z" });
    const coming = row("k", { comingToYou: true });
    const g = waitingGroups([a, b, c], [coming, row("x")], "oldest");
    expect(g.map((x) => [x.name, x.counted, x.rows.map((r) => r.id)])).toEqual([
      ["Others wait on you", true, ["a"]],
      ["Only you", true, ["c", "b"]],
      ["Coming to you", false, ["k"]],
    ]);
    expect(g.map((x) => x.note)).toEqual([
      "the next step starts when you act",
      "nothing else waits on these yet",
      "not counted: nothing to do yet",
    ]);
    expect(waitingGroups([a, b, c], [], "newest")[1].rows.map((r) => r.id)).toEqual(["b", "c"]);
  });

  it("the order is remembered per browser; blocked storage reads as oldest first", () => {
    const m = new Map<string, string>();
    const storage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v) };
    expect(readOrder(() => storage as unknown as Storage)).toBe("oldest");
    writeOrder("newest", () => storage as unknown as Storage);
    expect(readOrder(() => storage as unknown as Storage)).toBe("newest");
    const blocked = () => {
      throw new Error("blocked");
    };
    expect(readOrder(blocked)).toBe("oldest");
    expect(() => writeOrder("newest", blocked)).not.toThrow();
  });

  it("is a table with its columns, each group's heading row, and Approve as a second button", () => {
    const r = doc(row("a", { tab: "waiting", blocking: true }, { askedAt: "2026-12-01T00:00:00Z" }), {
      canApprove: true,
      canOpenReview: true,
    });
    // The row's age is read against the clock: pin it so "11 days" holds on any day.
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const table = renderWaitingList(waitingGroups([r], [], "oldest"), ctx());
    vi.useRealTimers();
    expect([...table.querySelectorAll("thead th")].map((t) => t.textContent)).toEqual([
      "Work",
      "What you are asked",
      "State",
      "Waiting",
      "Action",
    ]);
    expect([...table.querySelectorAll(".wl-group-name")].map((t) => t.textContent)).toEqual([
      "Others wait on you",
      "Only you",
    ]);
    const tr = table.querySelector(".wl-row")!;
    expect(tr.querySelector(".wl-ask")?.textContent).toBe("Waiting for Someone.");
    expect(tr.querySelector(".wl-state")?.textContent).toBe("In review · 0 of 1 approved");
    expect(tr.querySelector(".wl-time time")?.textContent).toMatch(/^waiting 11 days$/);
    const actions = [...tr.querySelectorAll(".card-actions > *")];
    expect(actions.slice(0, 2).map((a) => a.textContent)).toEqual(["Open to review", "Approve v2"]);
    // ⋯ last, and Approve is not repeated in it.
    expect(actions[2].classList.contains("w-overflow")).toBe(true);
    expect([...actions[2].querySelectorAll(".w-menu-item")].map((b) => b.textContent)).toEqual(["Attach to issue…"]);
  });
});

describe("cards", () => {
  it("title reads feature · stage (just the feature when they are equal) and links the first document", () => {
    expect(titleParts(row("a"))).toEqual({ feature: "Feature a", stage: "Plan" });
    expect(titleParts(row("a", { words: { stage: "Feature a", headline: "h", sentence: null } }))).toEqual({
      feature: "Feature a",
      stage: null,
    });
    const card = renderCard(row("a"), ctx());
    const link = card.querySelector<HTMLAnchorElement>("a.card-link")!;
    expect(link.getAttribute("href")).toBe("/d/a-d");
    expect(link.textContent).toBe("Feature a· Plan");
    expect(link.querySelector("svg")).not.toBeNull();
  });

  it("shows the state block from the server's words, never its own", () => {
    const card = renderCard(
      row("a", {
        words: { stage: "Plan", headline: "Being written · w is writing v1 · Parked by A", sentence: "Detail." },
      }),
      ctx(),
    );
    expect([...card.querySelectorAll(".st-block > *")].map((e) => e.textContent)).toEqual([
      "Being written · w is writing v1 · Parked by A",
      "Detail.",
    ]);
  });

  it("has one lead (Choose…, else Open to review, else none) and ⋯ always last, with an empty slot in its place", () => {
    const review = doc(row("a"), { canOpenReview: true, canApprove: true });
    expect(leadAction(review)?.textContent).toBe("Open to review");
    expect(leadAction(review)?.getAttribute("href")).toBe("/d/a-d?tab=review");
    const choose = {
      ...doc(row("b"), { canChoose: true }),
      chooseHref: "/d/overview?step=choose",
      chooseDocumentId: "overview",
    };
    expect(leadAction(choose)?.textContent).toBe("Choose…");
    expect(leadAction(choose)?.getAttribute("href")).toBe("/d/overview?step=choose");
    expect(leadAction(row("c"))).toBeNull();
    // Finished work, and work waiting on others, has no review lead, though the owner may still reject from the page.
    expect(leadAction(doc(row("e", { done: true, tab: "approved" }), { canOpenReview: true }))).toBeNull();
    expect(leadAction(doc(row("f", { tab: "active" }), { canOpenReview: true }))).toBeNull();
    expect(leadAction(doc(row("g", { tab: "waiting" }), { canOpenReview: true }))?.textContent).toBe("Open to review");
    // An open choice leads, even where its options are open to review.
    expect(
      leadAction({
        ...doc(row("d"), { canOpenReview: true, canChoose: true }),
        chooseHref: "/d/d-d?step=choose",
        chooseDocumentId: "d-d",
      })?.textContent,
    ).toBe("Choose…");
    const card = renderCard(review, ctx());
    const last = card.querySelector(".card-actions")!.lastElementChild!;
    expect(last.classList.contains("w-overflow")).toBe(true);
    // Nothing to list: the slot keeps ⋯'s place.
    const bare = renderCard({ ...row("c"), issue: { provider: "jira", key: "K-1", title: null, url: null } }, ctx());
    expect(bare.querySelector(".card-actions")!.lastElementChild!.classList.contains("w-more-slot")).toBe(true);
  });

  it("⋯ lists only what the viewer may do: Approve, Attach or Detach, and Archive…", () => {
    const labels = (r: WorkRowView) => {
      const card = renderCard(r, ctx());
      return [...card.querySelectorAll<HTMLElement>(".w-menu-item")].map((b) => b.textContent);
    };
    expect(labels(row("a"))).toEqual(["Attach to issue…"]);
    expect(
      labels({
        ...doc(row("b"), { canApprove: true }),
        issue: { provider: "jira", key: "K-1", title: null, url: null, workItemId: "w" },
        canArchive: true,
        archiveIds: ["b-d"],
      }),
    ).toEqual(["Approve v2", "Detach", "Archive…"]);
  });

  it("⋯ lists the project's Park… and Stop… (Unpark when parked) for its owner only", () => {
    const labels = (r: WorkRowView) =>
      [...renderCard(r, ctx()).querySelectorAll<HTMLElement>(".w-menu-item")].map((b) => b.textContent);
    expect(labels({ ...row("p"), project: { id: "pj", parked: false, canAct: true } })).toEqual([
      "Attach to issue…",
      "Park…",
      "Stop…",
    ]);
    expect(labels({ ...row("q"), project: { id: "pj", parked: true, canAct: true } })).toEqual([
      "Attach to issue…",
      "Unpark",
      "Stop…",
    ]);
    expect(labels({ ...row("r"), project: { id: "pj", parked: false, canAct: false } })).toEqual(["Attach to issue…"]);
  });

  it("Approve in ⋯ posts the version the row carries, then refreshes", async () => {
    const approve = vi.fn(() => Promise.resolve({}));
    const refresh = vi.fn();
    const c = { api: { approve } as unknown as WorkApi, nav: { ...nav, refresh }, status: new Map() };
    const card = renderCard(doc(row("a"), { canApprove: true }), c);
    document.body.append(card);
    card.querySelector<HTMLElement>(".w-menu-item")!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(approve).toHaveBeenCalledWith("a-d", 2);
    expect(refresh).toHaveBeenCalled();
    card.remove();
  });

  it("the time says waiting since asked, started while an agent works, else the last change", () => {
    const waiting = renderCard(row("a", { tab: "waiting" }, { askedAt: "2026-12-11T12:00:00Z" }), ctx(), "turn");
    expect(waiting.querySelector("time")?.dataset.lead).toBe("waiting");
    const working = renderCard(
      row(
        "b",
        { working: true },
        { working: { agentName: "w", startedAt: "2026-12-12T11:50:00Z", status: "working" } },
      ),
      ctx(),
      "working",
    );
    expect(working.querySelector("time")?.dataset.lead).toBe("started");
    const plain = renderCard(row("c"), ctx(), "others");
    expect(plain.querySelector("time")?.dataset.lead).toBeUndefined();
    expect(plain.querySelector("time")?.getAttribute("datetime")).toBe("2026-12-10T12:00:00Z");
  });
});

describe("Waiting for me as a board", () => {
  const mine = { tab: "waiting" as const, blocking: true };
  it("puts each row in the column of what it asks: Review, Choose or Send or decide; Coming to you is Review", () => {
    expect(waitColumnOf(row("a", { ...mine, code: "in_review" }), "blocking")).toBe("review");
    expect(waitColumnOf(row("b", { ...mine, code: "choosing" }), "only")).toBe("choose");
    expect(waitColumnOf(row("c", { ...mine, code: "changes_asked" }), "only")).toBe("decide");
    expect(waitColumnOf(row("d", { code: "being_revised", comingToYou: true }), "coming")).toBe("review");
  });
  it("draws the columns with their counts and each group as a row across them", () => {
    const rows = [
      row("a", { ...mine, code: "in_review" }),
      row("b", { ...mine, blocking: false, code: "choosing" }),
      row("c", { code: "being_revised", comingToYou: true }),
    ];
    const board = renderWaitingBoard(waitingGroups(rows.slice(0, 2), rows.slice(2), "oldest"), ctx());
    const heads = [...board.querySelectorAll(".wb-col-head")].map((x) => x.textContent);
    // Coming to you is not counted.
    expect(heads).toEqual(["Review1", "Choose1", "Send or decide0"]);
    expect([...board.querySelectorAll(".wb-group .card-group-name")].map((x) => x.textContent)).toEqual([
      "Others wait on you",
      "Only you",
      "Coming to you",
    ]);
    expect(board.querySelector('.wb-group-blocking .wb-review [data-row-id="a"]')).not.toBeNull();
    expect(board.querySelector('.wb-group-only .wb-choose [data-row-id="b"]')).not.toBeNull();
    expect(board.querySelector('.wb-group-coming .wb-review [data-row-id="c"]')).not.toBeNull();
    // An empty cell holds nothing (so it folds away on a narrow screen).
    expect(board.querySelector(".wb-group-blocking .wb-decide")!.childElementCount).toBe(0);
  });
});

describe("the lead button", () => {
  it("opens the document the viewer owes a verdict on, not an earlier one they may only open", () => {
    const r = row("v", { tab: "waiting" });
    const two = {
      ...r,
      documents: [
        { ...r.documents[0], id: "first", pagePath: "/d/first", canOpenReview: true, canApprove: false },
        { ...r.documents[0], id: "mine", pagePath: "/d/mine", canOpenReview: true, canApprove: true },
      ],
    };
    expect(leadAction(two)!.getAttribute("href")).toBe("/d/mine?tab=review");
  });
});
