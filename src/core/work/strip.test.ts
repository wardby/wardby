import { describe, expect, it } from "vitest";
import {
  buildStrip,
  coarseStrip,
  REBUILDING_STAGE_TEXT,
  REBUILT_STAGE_TEXT,
  workingOnRebuilt,
  type StripChild,
  type StripStage,
} from "./strip.js";
import type { SetState } from "./state.js";

const st = (kind: "done" | "review" | "partial" | "draft" | "choose"): SetState => {
  switch (kind) {
    case "done":
      return {
        summary: "Approved",
        tone: "approved",
        done: true,
        archived: false,
        progress: { approved: 2, total: 2 },
        closed: 2,
        superCounts: { working: 0, waiting: 0, closed: 2, archived: 0 },
      };
    case "review":
      return {
        summary: "In review 0 of 2",
        tone: "review",
        done: false,
        archived: false,
        progress: { approved: 0, total: 2 },
        closed: 0,
        superCounts: { working: 0, waiting: 0, closed: 0, archived: 0 },
      };
    case "partial":
      return {
        summary: "Approved 1 of 2",
        tone: "approved",
        done: false,
        archived: false,
        progress: { approved: 1, total: 2 },
        closed: 1,
        superCounts: { working: 0, waiting: 0, closed: 1, archived: 0 },
      };
    case "choose":
      return {
        summary: "Choosing A · B",
        tone: "choose",
        done: false,
        archived: false,
        progress: { approved: 0, total: 1 },
        closed: 0,
        superCounts: { working: 0, waiting: 0, closed: 0, archived: 0 },
      };
    default:
      return {
        summary: "Draft",
        tone: "draft",
        done: false,
        archived: false,
        progress: { approved: 0, total: 2 },
        closed: 0,
        superCounts: { working: 0, waiting: 0, closed: 0, archived: 0 },
      };
  }
};
const stage = (
  setId: string,
  name: string,
  state: SetState,
  createdAt: number,
  inputs: string[] = [],
  readable = true,
) => ({
  setId,
  name,
  readable,
  state,
  createdAt: new Date(createdAt),
  inputs,
  href: `/h/${setId}`,
});
const child = (key: string, coarse: StripChild["coarse"]): StripChild => ({
  key,
  title: key,
  coarse,
  href: null,
  working: null,
});

describe("buildStrip", () => {
  it("stage labels (#721): staged sets first by their place in loopStages, then the rest in today's order", () => {
    const r = buildStrip({
      stages: [
        { ...stage("q", "QA", st("draft"), 1), stageOrder: 3 },
        stage("x", "notes", st("draft"), 2),
        { ...stage("d", "Design", st("draft"), 3), stageOrder: 2 },
        // A stage the router no longer declares orders as none.
        { ...stage("o", "Old", st("draft"), 4, ["x"]), stageOrder: null },
        { ...stage("e", "Epic", st("done"), 5), stageOrder: 0 },
      ],
      children: [],
    });
    expect(r.stages.map((s) => s.label)).toEqual(["Epic", "Design", "QA", "notes", "Old"]);
    expect(r.here).toBe("d");
  });
  it("stage labels (#721): a set the viewer cannot read orders as unstaged, so its place tells nothing of its stage", () => {
    const r = buildStrip({
      stages: [
        { ...stage("q", "QA", st("draft"), 1), stageOrder: 2 },
        // Declared between Epic and QA, but unreadable: it falls in with the unstaged sets, by creation time.
        { ...stage("h", "Hidden", st("draft"), 2, [], false), stageOrder: 1 },
        stage("x", "notes", st("draft"), 3),
        { ...stage("e", "Epic", st("done"), 4), stageOrder: 0 },
      ],
      children: [],
    });
    expect(r.stages.map((s) => s.setId)).toEqual(["e", "q", "h", "x"]);
    expect(r.stages.map((s) => s.label)).toEqual(["Epic", "QA", null, "notes"]);
  });
  it("linear concepts, epic, stories", () => {
    const r = buildStrip({
      stages: [
        stage("c", "Concepts", st("done"), 1),
        stage("e", "Epic", st("review"), 2, ["c"]),
        stage("s", "Stories", st("draft"), 3, ["e"]),
      ],
      children: [],
    });
    expect(r.stages.map((s) => [s.label, s.mark])).toEqual([
      ["Concepts", "done"],
      ["Epic", "progress"],
      ["Stories", "todo"],
    ]);
    expect(r.here).toBe("e");
    expect(r.stages.map((s) => s.here)).toEqual([false, true, false]);
    expect(r.done).toBe(false);
  });
  it("a parked or stopped set's stage is marked parked or stopped, whatever its progress, and can be here", () => {
    const r = buildStrip({
      stages: [
        { ...stage("a", "QA", st("draft"), 1), workState: "parked" as const },
        { ...stage("b", "Ship", st("partial"), 2, ["a"]), workState: "stopped" as const },
      ],
      children: [],
    });
    expect(r.stages.map((s) => s.mark)).toEqual(["parked", "stopped"]);
    expect(r.here).toBe("a");
    expect(r.done).toBe(false);
  });
  it("a stopped stage is never here, and a project whose every set is done or stopped is finished", () => {
    const r = buildStrip({
      stages: [
        stage("a", "QA", st("done"), 1),
        { ...stage("b", "Ship", st("draft"), 2, ["a"]), workState: "stopped" as const },
      ],
      children: [],
    });
    expect(r.stages.map((s) => s.mark)).toEqual(["done", "stopped"]);
    expect(r.stages.some((s) => s.here)).toBe(false);
    expect(r.here).toBeNull();
    expect(r.done).toBe(true);
  });
  it("Inputs order beats creation order", () => {
    const r = buildStrip({
      stages: [stage("b", "B", st("draft"), 1, ["a"]), stage("a", "A", st("draft"), 2)],
      children: [],
    });
    expect(r.stages.map((s) => s.setId)).toEqual(["a", "b"]);
  });
  it("ties by creation time", () => {
    const r = buildStrip({ stages: [stage("b", "B", st("draft"), 5), stage("a", "A", st("draft"), 1)], children: [] });
    expect(r.stages.map((s) => s.setId)).toEqual(["a", "b"]);
  });
  it("a partly approved set is partial", () => {
    const r = buildStrip({ stages: [stage("a", "A", st("partial"), 1)], children: [] });
    expect(r.stages[0].mark).toBe("partial");
  });
  it("one approved plus one in review is partial", () => {
    const mixed: SetState = {
      summary: "In review 1 of 2",
      tone: "review",
      done: false,
      archived: false,
      progress: { approved: 1, total: 2 },
      closed: 1,
      superCounts: { working: 0, waiting: 0, closed: 1, archived: 0 },
    };
    expect(buildStrip({ stages: [stage("a", "A", mixed, 1)], children: [] }).stages[0].mark).toBe("partial");
  });
  it("uses the caller's href, null when unreadable", () => {
    const r = buildStrip({
      stages: [stage("a", "A", st("draft"), 1), stage("b", "B", st("draft"), 2, [], false)],
      children: [],
    });
    expect(r.stages.map((s) => s.href)).toEqual(["/h/a", null]);
  });
  it("alternatives chosen counts done", () => {
    const chosen: SetState = {
      summary: "Approved · chose B",
      tone: "approved",
      done: true,
      archived: false,
      progress: { approved: 1, total: 1 },
      closed: 1,
      superCounts: { working: 0, waiting: 0, closed: 1, archived: 0 },
    };
    const r = buildStrip({ stages: [stage("a", "Layouts", chosen, 1)], children: [] });
    expect(r.stages[0].mark).toBe("done");
    expect(r.done).toBe(true);
    expect(r.here).toBeNull();
  });
  it("split work: 1 merged, 3 story is a partial Children stage and not done", () => {
    const r = buildStrip({
      stages: [stage("e", "Epic", st("done"), 1)],
      children: [child("1", "merged"), child("2", "story"), child("3", "story"), child("4", "story")],
    });
    const last = r.stages[r.stages.length - 1];
    expect(last).toMatchObject({ label: "Children", mark: "partial", setId: null, href: null, here: true });
    expect(r.here).toBe("children");
    expect(r.done).toBe(false);
    expect(r.children).toHaveLength(4);
  });
  it("all children merged is done", () => {
    const r = buildStrip({
      stages: [stage("e", "Epic", st("done"), 1)],
      children: [child("1", "merged"), child("2", "merged")],
    });
    expect(r.stages[1].mark).toBe("done");
    expect(r.done).toBe(true);
  });
  it("children in flight but none merged is progress", () => {
    const r = buildStrip({ stages: [], children: [child("1", "building"), child("2", "story")] });
    expect(r.stages[0].mark).toBe("progress");
  });
  it("an unreadable middle stage keeps its mark with no label", () => {
    const r = buildStrip({
      stages: [
        stage("a", "A", st("done"), 1),
        stage("b", "Secret name", st("review"), 2, ["a"], false),
        stage("c", "C", st("draft"), 3, ["b"]),
      ],
      children: [],
    });
    // No nameless Current (#721 R7-1); the strip still knows where the work is.
    expect(r.stages[1]).toMatchObject({ label: null, href: null, mark: "progress", sub: "", here: false });
    expect(r.here).toBe("b");
  });
  it("empty strip is not done", () => {
    expect(buildStrip({ stages: [], children: [] })).toMatchObject({ done: false, here: null });
  });
  it("a cycle still yields every stage", () => {
    const r = buildStrip({
      stages: [stage("a", "A", st("draft"), 1, ["b"]), stage("b", "B", st("draft"), 2, ["a"])],
      children: [],
    });
    expect(r.stages).toHaveLength(2);
  });
});

describe("coarseStrip", () => {
  it("marks the coarse states before the ticket's done, its own in progress and here, the rest not started", () => {
    const working = { agentName: "builder", startedAt: new Date(0), status: "working" as const };
    const plan = coarseStrip("plan", working);
    expect(plan.map((s) => [s.label, s.mark, s.here])).toEqual([
      ["Story", "done", false],
      ["Plan", "progress", true],
      ["Building", "todo", false],
      ["PR open", "todo", false],
      ["Merged", "todo", false],
    ]);
    expect(plan.map((s) => s.working)).toEqual([null, working, null, null, null]);
    const merged = coarseStrip("merged", null);
    expect(merged.every((s) => s.mark === "done" && !s.here)).toBe(true);
  });
});

describe("workingOnRebuilt", () => {
  const stage = (setId: string, working: StripStage["working"] = null): StripStage => ({
    label: setId,
    mark: "progress",
    sub: "",
    here: false,
    href: null,
    setId,
    working,
  });
  const router = { name: "feature-router", status: "running" } as unknown as NonNullable<StripStage["working"]>;
  // Critic round 12: after a redo, the Directions' router is starting the Critique again; the row says so beside it.
  it("moves the router working on the stage before a rebuilt stage onto that stage", () => {
    const out = workingOnRebuilt([stage("dirs", router), stage("crit")], new Set(["crit"]));
    expect(out.map((s) => s.working)).toEqual([null, router]);
  });
  // Critic round 13: "Stopped · feature-router working" read as a contradiction. A rebuilt stage says what is
  // happening to it: being built again until its new copy is written, then built again.
  it("names a rebuilt stage: Being built again until its new copy is written, then Built again", () => {
    const stopped = { ...stage("crit"), sub: "Stopped" };
    const building = workingOnRebuilt([stage("dirs", router), stopped], new Set(["crit"]));
    expect(building[1].sub).toBe(REBUILDING_STAGE_TEXT);
    expect(REBUILDING_STAGE_TEXT).toBe("Being built again");
    const built = workingOnRebuilt([stage("dirs"), stopped, stage("crit2")], new Set(["crit"]), new Set(["crit"]));
    expect(built[1].sub).toBe(REBUILT_STAGE_TEXT);
    expect(REBUILT_STAGE_TEXT).toBe("Built again");
    expect(built[0].sub).toBe("");
  });
  it("leaves the mark where it is when the next stage is not being rebuilt, or already has its own", () => {
    expect(workingOnRebuilt([stage("dirs", router), stage("crit")], new Set()).map((s) => s.working)).toEqual([
      router,
      null,
    ]);
    const own = { name: "loop-critic", status: "running" } as unknown as NonNullable<StripStage["working"]>;
    expect(
      workingOnRebuilt([stage("dirs", router), stage("crit", own)], new Set(["crit"])).map((s) => s.working),
    ).toEqual([router, own]);
  });
});

describe("stripEndText counts with the stages' own words (#721 step C)", () => {
  it("a stage built again is counted as built again, not as stopped", async () => {
    const { stripEndText } = await import("./strip.js");
    expect(
      stripEndText([
        { mark: "done", sub: "Done" },
        { mark: "stopped", sub: "Stopped" },
        { mark: "stopped", sub: REBUILT_STAGE_TEXT },
        { mark: "stopped", sub: "Stopped" },
      ]).text,
    ).toBe("Ended · 1 done, 2 stopped, 1 built again");
    // No "0 stopped" when the only stopped stage was built again.
    expect(
      stripEndText([
        { mark: "done", sub: "Done" },
        { mark: "stopped", sub: REBUILT_STAGE_TEXT },
      ]).text,
    ).toBe("Ended · 1 done, 1 built again");
    expect(
      stripEndText([
        { mark: "done", sub: "Done" },
        { mark: "stopped", sub: "Stopped" },
      ]).text,
    ).toBe("Ended · 1 done, 1 stopped");
  });

  it("counts stages only: the brief on the strip is never a done stage (#721 R15-known-3)", async () => {
    const { stripEndText } = await import("./strip.js");
    const { briefStage } = await import("./briefs.js");
    const brief = briefStage("/d/brief", "Handed off");
    expect(
      stripEndText([
        brief,
        { label: "Directions", mark: "done", sub: "Done" },
        { label: "Critique", mark: "stopped", sub: "Stopped" },
      ]).text,
    ).toBe("Ended · 1 done, 1 stopped");
    // Every stage after the brief stopped: Stopped, not "Ended · 1 done, 1 stopped".
    expect(stripEndText([brief, { label: "Directions", mark: "stopped", sub: "Stopped" }])).toEqual({
      text: "Stopped",
      ended: true,
      kind: "stopped",
    });
  });
});

describe("lastOpenStage: the stage whose Stop ends the project (#721 R15 1.4, D7)", () => {
  const st = (setId: string | null, mark: StripStage["mark"], label = setId ?? "Brief") => ({ setId, mark, label });
  it("is the one stage not yet done or stopped, the brief never counted", async () => {
    const { lastOpenStage } = await import("./strip.js");
    expect(lastOpenStage([st(null, "done", "Brief"), st("a", "done"), st("b", "progress")])).toBe("b");
    expect(lastOpenStage([st("a", "stopped"), st("b", "todo")])).toBe("b");
  });
  it("is none while two stages are open, a parked one included, or when nothing is open", async () => {
    const { lastOpenStage } = await import("./strip.js");
    expect(lastOpenStage([st("a", "progress"), st("b", "todo")])).toBeNull();
    expect(lastOpenStage([st("a", "parked"), st("b", "progress")])).toBeNull();
    expect(lastOpenStage([st("a", "done"), st("b", "stopped")])).toBeNull();
    // The issue's children stage has no set: stopping a set never ends it.
    expect(lastOpenStage([st("a", "done"), st(null, "progress", "Children")])).toBeNull();
  });
});
