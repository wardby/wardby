import { describe, expect, it } from "vitest";
import { stageView, type DocumentFacts, type StageFacts } from "../states/model.js";
import { buildStrip, projectLine, type StripInputStage } from "./strip.js";

const doc = (reviewState: string, reviewers: DocumentFacts["reviewers"] = []): DocumentFacts => ({
  id: `d-${reviewState}`,
  reviewState,
  version: 1,
  run: reviewState === "draft" ? { agent: "feature-writer", status: "running" } : null,
  reviewers,
});
const facts = (over: Partial<StageFacts>): StageFacts => ({
  shape: "single",
  started: true,
  outcome: null,
  nextStageLabel: null,
  chosenDocumentId: null,
  counted: [],
  options: [],
  children: [],
  owner: { id: "dana", name: "Dana" },
  router: "feature-router",
  markers: { update: null, parked: null, issueToConfirm: null },
  ...over,
});
const stage = (position: number, label: string, f: StageFacts, readable = true): StripInputStage => ({
  stageId: `st-${position}`,
  setId: `set-${position}`,
  position,
  label,
  readable,
  view: stageView(f),
  href: `/p#stage-set-${position}`,
});

const movedOn = facts({ outcome: "moved_on", nextStageLabel: "Critique", counted: [doc("approved")] });
const inReview = facts({ counted: [doc("in_review", [{ id: "lee", name: "Lee", verdict: null }])] });

describe("buildStrip", () => {
  it("one chip per stored stage, in position order, with the state model's words and codes", () => {
    const strip = buildStrip({
      state: "open",
      stages: [stage(1, "Critique", inReview), stage(0, "Directions", movedOn)],
    });
    expect(strip.stages.map((s) => s.chip)).toEqual(["Directions · Moved on", "Critique · In review"]);
    expect(strip.stages.map((s) => s.code)).toEqual(["moved_on", "in_review"]);
    expect(strip.stages.map((s) => s.mark)).toEqual(["done", "progress"]);
    expect(strip.stages[1].facts).toMatchObject({ done: false, holder: ["Lee"], working: false });
    expect(strip.stages.map((s) => s.here)).toEqual([false, true]);
    expect(strip.here).toBe("st-1");
    expect(strip.done).toBe(false);
  });

  it("an unreadable stage keeps its mark and codes, not its name, words, holder or link", () => {
    const [hidden] = buildStrip({ state: "open", stages: [stage(0, "Secret plan", inReview, false)] }).stages;
    expect(hidden).toMatchObject({ label: null, chip: null, href: null, code: "in_review", mark: "progress" });
    expect(hidden.facts.holder).toEqual([]);
    expect(JSON.stringify(hidden)).not.toContain("Secret");
  });

  it("holder ids never leave the server, readable stage or not", () => {
    const strip = buildStrip({
      state: "open",
      stages: [stage(0, "Open", inReview), stage(1, "Hidden", inReview, false)],
    }).stages;
    for (const st of strip) expect(st.facts).not.toHaveProperty("holderIds");
    expect(strip[0].facts.holder).toEqual(["Lee"]);
  });

  it("a parked project's stages read Parked with the parked marker", () => {
    const parked = facts({
      counted: inReview.counted,
      markers: { update: null, parked: { until: null, by: "Dana" }, issueToConfirm: null },
    });
    const strip = buildStrip({ state: "parked", stages: [stage(0, "Directions", parked)] });
    expect(strip.stages[0]).toMatchObject({ chip: "Directions · In review · Parked", markers: ["parked"], here: true });
    expect(strip.stages[0].facts).toMatchObject({ holder: [], working: false });
    expect(strip.done).toBe(false);
  });

  it("a done or ended project has no current stage", () => {
    const ended = facts({ outcome: "ended", ended: { by: "Frank", kind: "stopped", reason: null } });
    const strip = buildStrip({ state: "ended", stages: [stage(0, "Critique", ended)] });
    expect(strip.stages[0]).toMatchObject({ chip: "Critique · Ended", code: "ended", here: false, mark: "done" });
    expect(strip).toMatchObject({ done: true, here: null });
  });
});

describe("buildStrip: parallel stages", () => {
  const writing = facts({ counted: [doc("draft")] });
  const ownersTurn = facts({ counted: [doc("in_review", [{ id: "dana", name: "Dana", verdict: null }])] });

  it("every open stage gets the Active pill, by who has it; a stage not run or done gets none", () => {
    const notRun = facts({ started: false });
    const strip = buildStrip({
      state: "open",
      stages: [
        stage(0, "Directions", movedOn),
        { ...stage(1, "Brief", ownersTurn), mine: true },
        stage(2, "Stories", inReview),
        stage(3, "Explore", writing),
        stage(4, "Hidden", inReview, false),
        stage(5, "Release", notRun),
      ],
    });
    expect(strip.stages.map((s) => s.active)).toEqual([
      null,
      "Active · Needs you",
      "Active · waiting for Lee",
      "Active · feature-writer writing",
      "Active",
      null,
    ]);
  });

  it("here is the earliest open stage that waits on the viewer, else the earliest open stage", () => {
    const stages = [stage(0, "Brief", inReview), { ...stage(1, "Stories", ownersTurn), mine: true }];
    expect(buildStrip({ state: "open", stages }).here).toBe("st-1");
    expect(buildStrip({ state: "open", stages: stages.map((s) => ({ ...s, mine: false })) }).here).toBe("st-0");
    // An unreadable stage is never picked for the viewer.
    const hidden = { ...stage(1, "Hidden", ownersTurn, false), mine: true };
    expect(buildStrip({ state: "open", stages: [stage(0, "Brief", inReview), hidden] }).here).toBe("st-0");
  });

  it("the working router reads choosing", () => {
    const approved = facts({ counted: [doc("approved")] });
    const [s] = buildStrip({ state: "open", stages: [stage(0, "Plan", approved)] }).stages;
    expect(s.active).toBe("Active · feature-router choosing");
  });

  it("a done or ended project's stages get no pill", () => {
    const strip = buildStrip({ state: "ended", stages: [stage(0, "Critique", inReview)] });
    expect(strip.stages[0].active).toBeNull();
  });
});

describe("projectLine", () => {
  it("reads the stored project state (spec section 12)", () => {
    expect(projectLine("open", null)).toBe("Open");
    expect(projectLine("parked", "Dana")).toBe("Parked");
    expect(projectLine("done", null)).toBe("Done");
    expect(projectLine("ended", "Frank")).toBe("Ended · by Frank");
  });
});
