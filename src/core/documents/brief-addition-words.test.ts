/** "Written from an earlier version" only when an earlier version exists (#721 R15 2.4). */
import { describe, expect, it } from "vitest";
import { briefEditHoldText, briefHeldDraftText, finishProjectRunningText } from "./brief-addition-words.js";

describe("brief version words", () => {
  it("a brief with one version never says an earlier version", () => {
    expect(finishProjectRunningText("Directions", null, 1)).toBe(
      "The project is at Directions, written from this version of this brief.",
    );
    expect(briefEditHoldText("Directions", null, 1)).not.toMatch(/earlier version/u);
    // Reopened to a draft with no new version yet: the project was written from this very version.
    expect(briefHeldDraftText("Directions", 1, 1)).toMatch(
      /^The project is at Directions, written from this version\./u,
    );
    expect(briefHeldDraftText("the work", 1, null)).toMatch(
      /^The work already started is still running from this version\./u,
    );
  });

  it("an earlier version that exists is named, or called earlier", () => {
    expect(finishProjectRunningText("Directions", 1, 2)).toBe(
      "The project is at Directions, written from v1 of this brief.",
    );
    expect(finishProjectRunningText("Directions", null, 2)).toMatch(/an earlier version/u);
    expect(briefHeldDraftText("Directions", 2, 1)).toMatch(/written from an earlier version\./u);
    expect(briefHeldDraftText("Directions", 2)).toMatch(/written from an earlier version\./u);
  });
});
