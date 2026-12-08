/**
 * #721 R15 3.6 (D8): every step phrase speaks of the work, never the agents. Each one is rendered with fake agent and
 * router names; none may show them. Agent names belong only in the *DetailText functions (the Routing details).
 */
import { describe, expect, it } from "vitest";
import * as s from "./state.js";
import { addToBriefText, handAgainAfterEditText } from "../documents/brief-addition-words.js";
import { NOTHING_STARTED_LABEL, SEE_WHAT_HAPPENED_TEXT, nothingStartedText } from "./started-nothing-words.js";

const AGENT = "fake-agent-q7";
const ROUTER = "fake-router-q7";
const now = new Date("2026-12-08T12:00:00Z");
const ago = new Date(now.getTime() - 3 * 60_000);
const next = { title: "Critique", owner: "Dana", agent: AGENT };
const hold = { inputs: [{ id: "i", title: "Overview", from: 1, to: 2, inReview: false }], verdicts: [] };

const rendered: Record<string, string> = {
  routerStartsSoonText: s.routerStartsSoonText(),
  lastReviewerText: s.lastReviewerText(),
  finishHandsToText: s.finishHandsToText(),
  routerNextText: s.routerNextText(),
  routerNextOption: s.routerNextText({ option: true }),
  routerDecidesText: s.routerDecidesText(),
  allVerdictsInText: s.allVerdictsInText(["Lee"], true),
  noteAfterStartText: s.noteAfterStartText(next),
  noteQueuedText: s.noteQueuedText(next),
  lateNotePlaceholderText: s.lateNotePlaceholderText(null),
  changesMeaningText: s.changesMeaningText(true),
  withAgentLabel: s.withAgentLabel(true),
  handedToLabel: s.handedToLabel(),
  startedStageLabel: s.startedStageLabel(),
  nextAgentText: s.nextAgentText({ stage: "Critique", startedAt: ago }, now),
  agentWorkingText: s.agentWorkingText({ startedAt: ago }, now),
  handAgainText: s.handAgainText(),
  handedAgainText: s.handedAgainText(),
  nothingStarted_budget: nothingStartedText({ kind: "budget" }),
  nothingStarted_run_failed: nothingStartedText({ kind: "run_failed" }),
  nothingStarted_stopped: nothingStartedText({ kind: "stopped" }),
  nothingStarted_start_refused: nothingStartedText({ kind: "start_refused" }),
  nothingStarted_refused: nothingStartedText({ kind: "refused" }),
  nothingStarted_not_a_router: nothingStartedText({ kind: "not_a_router" }),
  nothingStarted_chose_nothing: nothingStartedText({ kind: "chose_nothing" }),
  NOTHING_STARTED_LABEL,
  SEE_WHAT_HAPPENED_TEXT,
  takeBackHintText: s.takeBackHintText(),
  tooLateToTakeBackText: s.tooLateToTakeBackText(),
  tooLateRouterStartedText: s.tooLateRouterStartedText(),
  stopTheWorkConfirmText: s.stopTheWorkConfirmText(),
  stopTheWorkExplainText: s.stopTheWorkExplainText(),
  nextStageStillWritingText: s.nextStageStillWritingText(),
  sentBackText: s.sentBackText("Dana"),
  verdictChangeLateText: s.verdictChangeLateText(next, true),
  forceExplainText: s.forceExplainText(true),
  rewritingLabel: s.rewritingLabel(),
  stoppedWithoutText: s.stoppedWithoutText(),
  rewriteWithText: s.rewriteWithText(),
  rewritingText: s.rewritingText({ ...hold, rewriting: { name: AGENT, startedAt: ago } }, now),
  stageFromWriting: s.stageFromText({ title: "Critique", agent: AGENT, owner: "Dana", from: 1, status: "writing" }, 2),
  stageFromRewriting: s.stageFromText(
    { title: "Critique", agent: AGENT, owner: "Dana", from: 2, status: "rewriting" },
    2,
  ),
  finishAndHandText: s.finishAndHandText(),
  handedToText: s.handedToText(),
  handedWithGroupText: s.handedWithGroupText(),
  verdictChangeUntilText: s.verdictChangeUntilText(true),
  addToBriefText: addToBriefText({ version: 1 }),
  handAgainAfterEditText: handAgainAfterEditText({ version: 1 }),
  takeBackRefused: s.TAKE_BACK_REFUSED_TEXT,
  rewriteConfirmText: s.rewriteConfirmText({
    name: "Critique",
    stage: true,
    budgetGroup: null,
    h: hold,
    version: 2,
  }),
  reopenPreview: s.reopenPreviewLines({ version: 2, reviewers: ["Lee"], router: ROUTER, replacedBy: null }).join(" "),
  changesMeaningRouted: s.changesMeaningText(true),
  sentToTeamStage: s.sentToTeamText("Critique"),
  SENT_TO_TEAM_TEXT: s.SENT_TO_TEAM_TEXT,
  stripDeciding: s.workingStripText(
    {
      agentName: ROUTER,
      startedAt: ago,
      status: "working",
      stage: { kind: "deciding", agentName: ROUTER, startedAt: ago },
    },
    now.getTime(),
  ),
  stripSettling: s.workingStripText(
    {
      agentName: ROUTER,
      startedAt: ago,
      status: "working",
      stage: { kind: "deciding", agentName: ROUTER, startedAt: ago },
      settling: true,
    },
    now.getTime(),
  ),
  stripNext: s.workingStripText(
    { agentName: AGENT, startedAt: ago, status: "working", stage: { kind: "next", agentName: AGENT, startedAt: ago } },
    now.getTime(),
  ),
  stripStarting: s.workingStripText({ agentName: AGENT, startedAt: ago, status: "starting" }, now.getTime()),
  stripWorking: s.workingStripText({ agentName: AGENT, startedAt: ago, status: "working" }, now.getTime()),
};
for (const d of [
  { kind: "moved_on", agent: AGENT, stage: "Critique" },
  { kind: "sent_back", agent: AGENT },
  { kind: "started", agent: AGENT },
  { kind: "waiting", who: ["Lee"] },
  { kind: "deciding" },
  { kind: "nothing" },
] as const)
  rendered[`decisionText:${d.kind}`] = s.decisionText(ROUTER, d);

describe("the step phrases name the work, never the agents (#721 R15 3.6, D8)", () => {
  it.each(Object.entries(rendered))("%s", (_name, text) => {
    expect(text).not.toContain(AGENT);
    expect(text).not.toContain(ROUTER);
    expect(text.length).toBeGreaterThan(0);
  });

  // wardby has a real Teams feature (create_team): "the team" is never the subject of a step (#721 R16 review-2 ruling).
  it.each(Object.entries(rendered))('%s never says "the team"', (_name, text) => {
    expect(text.toLowerCase()).not.toContain("the team");
  });

  it("the Routing details are where the names go", () => {
    expect(s.decisionDetailText(ROUTER, { kind: "started", agent: AGENT })).toBe(`${ROUTER} started ${AGENT}.`);
    expect(s.routedToDetailText(ROUTER)).toContain(ROUTER);
  });
});
