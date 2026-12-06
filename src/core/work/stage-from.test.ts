import { describe, expect, it } from "vitest";
import { stageFromText } from "./state.js";

describe("stageFromText (#721 R6-3): asked about a new version while the next stage is written from another", () => {
  it("being written from an earlier version: which version, it does not wait, and what follows", () => {
    expect(stageFromText({ title: null, agent: "frank-critic", owner: null, from: 1, status: "writing" }, 2)).toBe(
      "frank-critic is writing the next stage from v1, not this v2: it does not wait for your review. Once it's in review it goes on hold for its owner, who decides whether it is rewritten from v2.",
    );
    expect(
      stageFromText({ title: "Critique", agent: "frank-critic", owner: "Frank Owner", from: 1, status: "writing" }, 2),
    ).toBe(
      "frank-critic is writing Critique from v1, not this v2: it does not wait for your review. Once it's in review it goes on hold for Frank Owner, who decides whether it is rewritten from v2.",
    );
  });

  it("written from an earlier version and on hold: an approval here starts nothing new until its owner decides", () => {
    expect(stageFromText({ title: "Critique", agent: null, owner: "Frank Owner", from: 1, status: "held" }, 2)).toBe(
      "Critique was written from v1, not this v2: it does not wait for your review. It is on hold for Frank Owner, who decides whether it is rewritten from v2; until then an approval here starts nothing new.",
    );
  });

  it("rewritten or written from this version while it is still in review", () => {
    expect(
      stageFromText({ title: "Critique", agent: "loop-critic", owner: "Dana Owner", from: 2, status: "rewriting" }, 2),
    ).toBe(
      "loop-critic is rewriting Critique from this v2 now: it does not wait for your review. If you request changes and a newer version follows, Critique goes on hold again for Dana Owner.",
    );
    expect(stageFromText({ title: "Critique", agent: null, owner: "Dana Owner", from: 2, status: "written" }, 2)).toBe(
      "Critique was written from this v2 without waiting for your review. If you request changes and a newer version follows, Critique goes on hold for Dana Owner.",
    );
  });
});
