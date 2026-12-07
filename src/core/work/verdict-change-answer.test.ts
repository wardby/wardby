import { describe, expect, it } from "vitest";
import { verdictChangeAnswerText } from "./state.js";

const next = { title: "Critique", owner: "Frank Owner", agent: "frank-critic" };

describe("verdictChangeAnswerText (#721 R6-5): one sentence at the moment of a verdict change", () => {
  it("in time, to request changes: sent back for a new version, never carried on (#721 R8-5)", () => {
    expect(
      verdictChangeAnswerText({
        change: { to: "changes_requested", late: false, heldFor: null },
        version: 1,
        router: "feature-router",
        next: null,
        author: "loop-explorer",
      }),
    ).toBe("Sent back: feature-router will ask loop-explorer for a new version.");
    // Without the author's name the page may show: "the author".
    expect(
      verdictChangeAnswerText({
        change: { to: "changes_requested", late: false, heldFor: null },
        version: 1,
        router: "feature-router",
        next: null,
      }),
    ).toBe("Sent back: feature-router will ask the author for a new version.");
  });

  it("in time, to approve: the next stage won't start on the earlier verdict", () => {
    expect(
      verdictChangeAnswerText({
        change: { to: "approved", late: false, heldFor: null },
        version: 1,
        router: "frank-router",
        next: null,
      }),
    ).toBe("In time: nothing had started from v1 yet, so the next stage won't start on your earlier verdict.");
  });

  it("a document on its own (no router, not in a loop) needs no answer", () => {
    expect(
      verdictChangeAnswerText({
        change: { to: "approved", late: false, heldFor: null },
        version: 1,
        router: null,
        next: null,
        inLoop: false,
      }),
    ).toBeNull();
  });

  it("too late, to request changes: what goes on hold, and for whom", () => {
    expect(
      verdictChangeAnswerText({
        change: { to: "changes_requested", late: true, heldFor: null },
        version: 1,
        router: "frank-router",
        next,
      }),
    ).toBe(
      "Too late for the run already started: Critique was started from v1 without your change. Once it's in review it goes on hold for Frank Owner, who will see your change.",
    );
    expect(
      verdictChangeAnswerText({
        change: { to: "changes_requested", late: true, heldFor: "Frank Owner" },
        version: 1,
        router: "frank-router",
        next,
      }),
    ).toBe("Too late for the run already started. Critique is on hold for Frank Owner, who will see your change.");
  });

  it("too late, to approve: nothing goes on hold; its owner can send it on", () => {
    expect(
      verdictChangeAnswerText({
        change: { to: "approved", late: true, heldFor: null },
        version: 2,
        router: "frank-router",
        next,
      }),
    ).toBe(
      "Too late for the run already started: Critique was started from v2 without your change. Frank Owner can send it on from Critique.",
    );
  });

  it("too late with no document written from it the viewer can read", () => {
    expect(
      verdictChangeAnswerText({
        change: { to: "changes_requested", late: true, heldFor: null },
        version: 1,
        router: "frank-router",
        next: null,
      }),
    ).toBe(
      "Too late for the run already started: frank-router had already started from v1. The change is recorded, and the next stage's owner is asked to send it on.",
    );
  });
});
