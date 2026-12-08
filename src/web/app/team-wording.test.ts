/**
 * #721 R16 review-2 I6' (D8): the web's own lines and buttons name the work, never the agents. Each is rendered with
 * fake agent and router names; none may show them, nor "the team" (wardby has a real Teams feature).
 */
import { describe, expect, it } from "vitest";
import { lockBannerText, redoAskedText } from "./review-model.js";
import { workingText } from "./work-strip.js";
import {
  inputSendText,
  inputSendWhoText,
  sendAgainConfirmText,
  sendSelectedTitleText,
  sentToAgentText,
} from "../../core/documents/input-thread-words.js";

const AGENT = "fake-agent-q7";
const ROUTER = "fake-router-q7";
const at = new Date(Date.now() - 4 * 60_000).toISOString();
const banner = (over: object) =>
  lockBannerText({ state: "approved", version: 2, canAct: true, agentName: AGENT, ...over })?.text ?? "";

const rendered: Record<string, string> = {
  redoAskedText: redoAskedText("Critique", 2),
  workingStarting: workingText({ agentName: AGENT, startedAt: at, status: "starting" }),
  workingWorking: workingText({ agentName: AGENT, startedAt: at, status: "working" }),
  lockBanner: banner({}),
  lockBannerCarried: banner({ state: "replaced", replacedBy: { title: "Proposal", carried: true } }),
  inputSendText: inputSendText(true),
  inputSendWhoText: inputSendWhoText(),
  sendSelectedTitleText: sendSelectedTitleText(2),
  sentToAgentText: sentToAgentText(2),
  sendAgainConfirmText: sendAgainConfirmText("Critique"),
};

describe("the web's lines name the work, never the agents (#721 R16 review-2 I6')", () => {
  it.each(Object.entries(rendered))("%s", (_name, text) => {
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toContain(AGENT);
    expect(text).not.toContain(ROUTER);
    expect(text.toLowerCase()).not.toContain("the team");
  });
});
