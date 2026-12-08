// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { StageView, WaitingSummaryView } from "./work-api.js";
import {
  renderBriefRows,
  renderHeldRows,
  renderLateVerdictRows,
  renderSummaryLine,
  renderSummarySections,
  type ShownAll,
} from "./work-summary.js";

const NOW = Date.parse("2026-12-05T12:00:00Z");
const nav = { go: vi.fn(), refresh: vi.fn(), now: () => NOW };
const stage = (label: string, mark: StageView["mark"], here = false): StageView => ({
  label,
  mark,
  sub: "",
  here,
  href: `/d/?work=s#stage-${label}`,
  setId: label,
  working: null,
});
const feature = (i: number): WaitingSummaryView["moving"][number] => ({
  id: `p${i}`,
  name: `Feature ${i}`,
  setName: `feature-${i}`,
  href: `/d/?work=p${i}`,
  stages: [stage("Brief", "done"), stage("Critique", "progress", true)],
  waitingOn: "With loop-critic · changes requested by Lee",
  open: { stage: "Critique", pagePath: `/d/doc${i}` },
  updatedAt: new Date(NOW - i * 60_000).toISOString(),
});
const reviewed: WaitingSummaryView["reviewed"][number] = {
  documentId: "d1",
  title: "Critique",
  setName: "ux1-order-notes",
  pagePath: "/d/d1",
  verdict: "approved",
  version: 2,
  approvedBy: [],
  requestedBy: ["Lee Reviewer"],
  waitingFor: [],
  router: "feature-router",
  updatedAt: new Date(NOW).toISOString(),
};
const summary = (over: Partial<WaitingSummaryView> = {}): WaitingSummaryView => ({
  needs: 1,
  newest: { title: "Proposal", askedAt: new Date(NOW - 3 * 3600_000).toISOString() },
  moving: [feature(1), feature(2)],
  reviewed: [reviewed],
  ...over,
});
const draw = (s: WaitingSummaryView, shown: ShownAll = new Set(), redraw: () => void = () => undefined) => {
  const host = document.createElement("div");
  host.append(...renderSummarySections(s, nav, shown, redraw));
  return host;
};

describe("Waiting for me's summary", () => {
  it("the top line counts what needs you, names the newest, and counts both sections", () => {
    expect(renderSummaryLine(summary(), NOW).textContent).toBe(
      "1 thing needs you. Newest: Proposal, 3h. 2 of your projects are in progress; 1 document you reviewed is waiting for others.",
    );
  });

  it("a feature row: the name to the project, its set name, chips up to the current stage, who it is with, nothing for you, Open <stage>", () => {
    const host = draw(summary({ reviewed: [] }));
    const section = host.querySelector<HTMLElement>("section.w-moving")!;
    expect(section.querySelector("h3")?.textContent).toBe("Your projects in progress");
    // "Nothing needed from you" on the heading's own line, to its right (#721 E8).
    expect(section.querySelector(".w-quiet-headline .w-quiet-note")?.textContent).toBe("Nothing needed from you");
    const row = section.querySelector("li")!;
    expect(row.querySelector<HTMLAnchorElement>("a.p-name")?.getAttribute("href")).toBe("/d/?work=p1");
    expect(row.querySelector(".w-set-name")?.textContent).toBe("feature 1");
    expect([...row.querySelectorAll(".strip .stage-name")].map((s) => s.textContent)).toEqual(["Brief", "Critique"]);
    const meta = row.querySelector(".w-meta")!.textContent;
    expect(meta).toBe("With loop-critic · changes requested by Lee · Nothing for you to do · Open Critique");
    // Unsent drafts waiting on you (#721 R7-14): the line says so, and never "Nothing for you to do" beside it.
    const unsent = draw(
      summary({
        reviewed: [],
        moving: [{ ...feature(1), waitingOn: "Written but not sent for review: send it or finish it." }],
      }),
    ).querySelector("section.w-moving li .w-meta")!.textContent;
    expect(unsent).toContain("Written but not sent for review");
    expect(unsent).not.toContain("Nothing for you to do");
    // No tick: "Nothing for you to do" is not a done mark.
    expect(row.querySelector(".w-nothing")?.textContent).not.toContain("✓");
    expect(row.querySelector<HTMLAnchorElement>("a.w-open-stage")?.getAttribute("href")).toBe("/d/doc1");
    // A plain click navigates in place, as every other link on the index does.
    nav.go.mockClear();
    row
      .querySelector<HTMLAnchorElement>("a.w-open-stage")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(nav.go).toHaveBeenCalledWith("/d/doc1");
    // The reviewer section has no rows: not drawn at all.
    expect(host.querySelector("section.w-reviewed")).toBeNull();
  });

  it("a reviewed row: the document link, its set, your verdict, the others' state and the router once every verdict is in", () => {
    const host = draw(summary({ moving: [] }));
    expect(host.querySelector("section.w-moving")).toBeNull();
    const row = host.querySelector("section.w-reviewed li")!;
    expect(host.querySelector("section.w-reviewed h3")?.textContent).toBe("Waiting for others");
    expect(row.querySelector<HTMLAnchorElement>("a.w-title-link")?.getAttribute("href")).toBe("/d/d1");
    nav.go.mockClear();
    row
      .querySelector<HTMLAnchorElement>("a.w-title-link")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(nav.go).toHaveBeenCalledWith("/d/d1");
    expect(row.querySelector(".w-set-name")?.textContent).toBe("ux1 order notes");
    expect(row.querySelector(".w-meta")?.textContent).toBe(
      "You approved v2 · Lee Reviewer requested changes · feature-router decides what comes next.",
    );
  });

  it("an agent at work now says who and since when, on a feature row and a reviewed row (#721 CG)", () => {
    const nextStage = {
      agentName: "loop-critic",
      startedAt: new Date(NOW - 4 * 60_000).toISOString(),
      kind: "next" as const,
    };
    const host = draw(summary({ moving: [{ ...feature(1), nextStage }], reviewed: [{ ...reviewed, nextStage }] }));
    expect(host.querySelector("section.w-moving .w-meta")?.textContent).toBe(
      "loop-critic is writing the next stage · started 4 min ago · Nothing for you to do · Open Critique",
    );
    expect(host.querySelector("section.w-reviewed .w-meta")?.textContent).toBe(
      "You approved v2 · loop-critic is writing the next stage · started 4 min ago",
    );
  });

  it("a reviewed row's link leads with its feature when the server says so, and then no set name beside it (#721 FN)", () => {
    const host = draw(summary({ moving: [], reviewed: [{ ...reviewed, linkText: "ux1-order-notes · Critique" }] }));
    const row = host.querySelector("section.w-reviewed li")!;
    expect(row.querySelector("a.w-title-link")?.textContent).toBe("ux1-order-notes · Critique");
    expect(row.querySelector(".w-set-name")).toBeNull();
  });

  it("cuts a long link to 80 characters, with the whole text as its tooltip (#721 FN)", () => {
    const long = `ux1-order-notes · ${"A very long critique title ".repeat(5).trim()}`;
    const host = draw(summary({ moving: [], reviewed: [{ ...reviewed, linkText: long }] }));
    const link = host.querySelector("section.w-reviewed a.w-title-link")!;
    expect(link.textContent.length).toBeLessThanOrEqual(80);
    expect(link.textContent.endsWith("…")).toBe(true);
    expect(link.getAttribute("title")).toBe(long);
  });

  it("shows five rows, then Show all (n) expands in place", () => {
    const shown: ShownAll = new Set();
    let host = draw(summary({ moving: Array.from({ length: 7 }, (_, i) => feature(i)) }), shown);
    expect(host.querySelectorAll("section.w-moving li.w-moving-row")).toHaveLength(5);
    const more = host.querySelector<HTMLButtonElement>("section.w-moving .w-show-all")!;
    expect(more.textContent).toBe("Show all (7)");
    const redraw = vi.fn();
    host = draw(summary({ moving: Array.from({ length: 7 }, (_, i) => feature(i)) }), shown, redraw);
    host.querySelector<HTMLButtonElement>("section.w-moving .w-show-all")!.click();
    expect(redraw).toHaveBeenCalled();
    expect(shown.has("moving")).toBe(true);
    host = draw(summary({ moving: Array.from({ length: 7 }, (_, i) => feature(i)) }), shown);
    expect(host.querySelectorAll("section.w-moving li.w-moving-row")).toHaveLength(7);
    expect(host.querySelector(".w-show-all")).toBeNull();
  });

  it("a just-finished brief's row offers Take it back while its router has started no agent (#721 recovery 3)", () => {
    const takeBack = vi.fn();
    const host = document.createElement("div");
    host.append(
      ...renderSummarySections(
        summary({ moving: [{ ...feature(1), id: "brief-1", canTakeBack: true }, feature(2)] }),
        nav,
        new Set(),
        () => undefined,
        takeBack,
      ),
    );
    const buttons = host.querySelectorAll<HTMLButtonElement>("button.w-take-back");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent).toBe("Take it back");
    buttons[0].click();
    expect(takeBack).toHaveBeenCalledWith("brief-1");
    // No handler (an older page): no button.
    expect(draw(summary({ moving: [{ ...feature(1), canTakeBack: true }] })).querySelector(".w-take-back")).toBeNull();
  });

  it("a feature card offers Mark project done when the server says so (#721 R6-1)", () => {
    const made = vi.fn((f: WaitingSummaryView["moving"][number]) => {
      const b = document.createElement("button");
      b.className = "w-mark-done";
      b.textContent = `Mark project done ${f.id}`;
      return b;
    });
    const host = document.createElement("div");
    host.append(
      ...renderSummarySections(
        summary({ moving: [{ ...feature(1), canComplete: true, complete: { work: "p1" } }, feature(2)] }),
        nav,
        new Set(),
        () => undefined,
        null,
        made,
      ),
    );
    expect([...host.querySelectorAll(".w-mark-done")].map((b) => b.textContent)).toEqual(["Mark project done p1"]);
    expect(made).toHaveBeenCalledTimes(1);
  });

  it("a review closed with its work says so under No longer needed, and asks nothing (#721 R6-4)", () => {
    const shown: ShownAll = new Set();
    let host = document.createElement("div");
    const s = summary({
      closed: [
        {
          documentId: "c1",
          title: "Critique",
          linkText: "gift receipts · Critique",
          pagePath: "/d/c1",
          workState: "stopped",
          closedBy: "Dana Owner",
          closedAt: new Date(NOW).toISOString(),
        },
      ],
    });
    const redraw = () => {
      host = draw(s, shown, redraw);
    };
    redraw();
    // Shut by default (#721 4d): open it as the person would.
    (host.querySelector("section.w-closed .fold-toggle") as HTMLButtonElement).click();
    const section = host.querySelector("section.w-closed")!;
    expect(section.querySelector("a")?.getAttribute("href")).toBe("/d/c1");
    expect(section.querySelector("a")?.textContent).toBe("gift receipts · Critique");
    expect(section.querySelector(".w-meta")?.textContent).toBe(
      "Closed by Dana Owner; your review is no longer needed.",
    );
  });

  it("No longer needed comes last, shut, with its count, and its note shows while shut (#721 4d)", () => {
    const closed = (id: string) => ({
      documentId: id,
      title: "Critique",
      linkText: `gift receipts · ${id}`,
      pagePath: `/d/${id}`,
      workState: "stopped" as const,
      closedBy: "Dana Owner",
      closedAt: new Date(NOW).toISOString(),
    });
    const host = draw(summary({ closed: [closed("c1"), closed("c2")] }));
    expect([...host.querySelectorAll("section.w-quiet")].map((el) => el.classList[1])).toEqual([
      "w-moving",
      "w-reviewed",
      "w-closed",
    ]);
    const section = host.querySelector("section.w-closed")!;
    const toggle = section.querySelector(".fold-toggle")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toBe("No longer needed2");
    expect(section.querySelector(".count")?.textContent).toBe("2");
    expect(section.querySelector("ul")).toBeNull();
    expect(section.querySelector(".w-quiet-note")?.textContent).toBe(
      "Reviews whose work was stopped or marked done. Nothing to do.",
    );
  });

  it("a late verdict change asks with Send on (its title opens it, no extra Open), and counts in the top line (#721 recovery 2)", () => {
    const sendOn = vi.fn();
    const ask = {
      id: "rev-1",
      documentId: "crit-1",
      title: "Critique: gifts",
      pagePath: "/d/crit-1",
      reviewer: "Priya",
      changedTo: "changes_requested" as const,
      inputDocumentId: "dir-1",
      canSend: true,
      updatedAt: new Date(NOW).toISOString(),
    };
    const s = summary({ needs: 0, newest: null, moving: [], reviewed: [], lateVerdicts: [ask] });
    const ul = renderLateVerdictRows(s, nav, sendOn)!;
    expect(ul.querySelector(".w-late-verdict")?.textContent).toBe(
      "Priya changed their verdict to request changes after Critique: gifts was started",
    );
    ul.querySelector<HTMLButtonElement>("button.w-send-on")!.click();
    expect(sendOn).toHaveBeenCalledWith("crit-1", "rev-1");
    // No Open beside it: the title link opens the document (#721 E2).
    expect(ul.querySelector("a.w-open-stage")).toBeNull();
    expect(ul.querySelector("a.p-name")?.getAttribute("href")).toBe("/d/crit-1");
    // The input's owner who does not own the document: the title only.
    const openOnly = renderLateVerdictRows({ ...s, lateVerdicts: [{ ...ask, canSend: false }] }, nav, sendOn)!;
    expect(openOnly.querySelector("button.w-send-on")).toBeNull();
    expect(renderSummaryLine(s, NOW).textContent).toBe("1 thing needs you.");
    expect(renderLateVerdictRows(summary(), nav, sendOn)).toBeNull();
  });

  it("nothing in either section: no sections at all", () => {
    expect(draw(summary({ moving: [], reviewed: [] })).children).toHaveLength(0);
  });

  it("your own briefs: Finish it to start the loop with Open, or Hand again when its router started nothing (#721 proposal 1)", () => {
    const brief = (briefAsk: "finish" | "nothing") => ({
      documentId: `b-${briefAsk}`,
      name: "gift messages on orders",
      pagePath: `/d/b-${briefAsk}`,
      router: "feature-router",
      briefAsk,
      nextStageLabel: briefAsk === "finish" ? "Directions" : null,
      routerRunId: briefAsk === "nothing" ? "run-1" : null,
      updatedAt: new Date(NOW).toISOString(),
    });
    const handAgain = vi.fn();
    const s = summary({ needs: 0, briefs: [brief("finish"), brief("nothing")] });
    expect(renderSummaryLine(s, NOW).textContent).toMatch(/^2 things need you: 2 of your briefs\./);
    const list = renderBriefRows(s, nav, handAgain)!;
    const [finish, nothing] = [...list.querySelectorAll("li")];
    expect(finish.querySelector("a.p-name")?.textContent).toBe("Your brief: gift messages on orders");
    expect(finish.querySelector(".w-meta")?.textContent).toBe("Finish it to start the loop (next: Directions)");
    // No extra Open (#721 E2): its name opens it.
    expect(finish.querySelector("a.w-open-stage")).toBeNull();
    expect(nothing.querySelector(".w-meta")?.textContent).toBe(
      "Nothing started: it chose not to start anything. See the run in Routing details, add what it needs to the brief, then hand it again. · See what happened · Hand to feature-router again",
    );
    expect(nothing.querySelector<HTMLAnchorElement>("a.w-see-routing")?.getAttribute("href")).toBe(
      "/d/b-nothing#rv-routing",
    );
    nothing.querySelector<HTMLButtonElement>("button.w-hand-again")!.click();
    expect(handAgain).toHaveBeenCalledWith("b-nothing");
    expect(renderBriefRows(summary(), nav, handAgain)).toBeNull();
  });
});

describe("documents on hold keep their project's Mark project done (#721 R16 4.6)", () => {
  const held = (over: Partial<NonNullable<WaitingSummaryView["held"]>[number]> = {}) => ({
    documentId: "h1",
    name: "Critique",
    stage: true as const,
    pagePath: "/d/h1",
    hold: { inputs: [{ title: "Directions", from: 1, to: 2, inReview: false }], verdicts: [] },
    agent: "loop-critic",
    canRewrite: true,
    version: 1,
    updatedAt: new Date(NOW).toISOString(),
    ...over,
  });
  const actions = { rewrite: async () => undefined, reviewAsIs: async () => undefined, message: () => "" };
  it("draws the wrap-up beside the hold item when it carries one, and only then", () => {
    const button = () => {
      const b = document.createElement("button");
      b.textContent = "Mark project done…";
      return b;
    };
    const offered = renderHeldRows(
      summary({
        held: [held({ canComplete: true, complete: { work: "p1" }, projectId: "p1", projectName: "gift wrap" })],
      }),
      nav,
      actions,
      button,
    )!;
    expect(offered.querySelector(".w-actions")?.textContent).toBe("Mark project done…");
    const plain = renderHeldRows(summary({ held: [held()] }), nav, actions, button)!;
    expect(plain.querySelector(".w-actions")).toBeNull();
  });
});
