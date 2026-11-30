import { describe, expect, it } from "vitest";
import { modelKey, parseModelKey } from "./solution-groups.js";

describe("solution group model keys", () => {
  it("round-trips, keeping ':' and '/' in the model id", () => {
    expect(parseModelKey(modelKey("anthropic", "claude-x"))).toEqual({ provider: "anthropic", modelId: "claude-x" });
    expect(parseModelKey("openai:ft:org/model")).toEqual({ provider: "openai", modelId: "ft:org/model" });
  });
  it("rejects a bad provider or an empty side", () => {
    expect(parseModelKey("Bad Provider:m")).toBeNull();
    expect(parseModelKey(":m")).toBeNull();
    expect(parseModelKey("p:")).toBeNull();
    expect(parseModelKey("nocolon")).toBeNull();
  });
});
