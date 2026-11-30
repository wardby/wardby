import { describe, expect, it } from "vitest";
import { LIVE_AGENT, LIVE_AGENT_SQL, liveAgentWhere } from "./live-agent.js";

describe("live-agent", () => {
  it("narrows a where to live agents", () => {
    expect(liveAgentWhere({ id: "x" })).toEqual({ id: "x", deletedAt: null });
    expect(LIVE_AGENT).toEqual({ deletedAt: null });
  });

  it("overrides a caller-supplied deletedAt", () => {
    expect(liveAgentWhere({ id: "x", deletedAt: { not: null } })).toEqual({ id: "x", deletedAt: null });
  });

  it("builds the raw SQL predicate for an alias", () => {
    expect(LIVE_AGENT_SQL("a")).toBe('"a"."deletedAt" IS NULL');
  });
});
