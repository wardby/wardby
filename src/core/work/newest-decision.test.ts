/** #721 R16 review-2 I1': one "newest decision" for the Approved card, the state line and MCP. */
import { describe, expect, it } from "vitest";
import { ROUTING_REFUSAL_TEXT, newestDecisionOf } from "./state.js";

describe("newestDecisionOf", () => {
  it("never a superseded entry: a change of mind whose router is starting has no decision yet", () => {
    const jobs = [
      { outcome: null, decision: null },
      { outcome: "superseded", decision: "Not started: Lee's approval took its place." },
      { outcome: "started", decision: "Sent to the team · Critique started." },
    ];
    expect(newestDecisionOf(jobs)).toBeNull();
  });
  it("the newest counted job's decision, or its refusal in the page's words", () => {
    expect(
      newestDecisionOf([
        { outcome: "superseded", decision: "Not started: x" },
        { outcome: "started", decision: "Sent to the team." },
      ]),
    ).toBe("Sent to the team.");
    expect(
      newestDecisionOf([
        { outcome: "router_gone", decision: null },
        { outcome: "started", decision: "Sent to the team." },
      ]),
    ).toBe(ROUTING_REFUSAL_TEXT.router_gone);
    expect(newestDecisionOf([])).toBeNull();
  });
});
