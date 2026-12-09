import { describe, expect, it } from "vitest";
import { isCarried } from "./carried.js";

describe("isCarried (#721 FR1)", () => {
  const doc = { setId: "s1", agentId: "writer" };
  it("is carried when the latest replaced event is a stage close", () => {
    expect(isCarried(doc, { setId: "s1", agentId: "writer" }, "stage")).toBe(true);
  });
  it("is carried, before that mark, only into another set by another agent", () => {
    expect(isCarried(doc, { setId: "s2", agentId: "critic" }, null)).toBe(true);
    expect(isCarried(doc, { setId: "s2", agentId: null }, undefined)).toBe(true);
    // What Mark replaced by allows (same set or same agent) is a real replacement.
    expect(isCarried(doc, { setId: "s1", agentId: "critic" }, null)).toBe(false);
    expect(isCarried(doc, { setId: "s2", agentId: "writer" }, null)).toBe(false);
    expect(isCarried({ setId: null, agentId: "writer" }, { setId: "s2", agentId: "critic" }, null)).toBe(false);
  });
});
