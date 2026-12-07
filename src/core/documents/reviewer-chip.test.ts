/** The reviewer chip (#721 R8-3): on parked, stopped or done work a missing verdict is final, never "yet". */
import { describe, expect, it } from "vitest";
import { NO_VERDICT_ENDED_TEXT, NO_VERDICT_TEXT, reviewerChip } from "./reviewer-chip.js";

describe("reviewerChip", () => {
  it("open work: a reviewer with no verdict reads 'No verdict yet'", () => {
    expect(reviewerChip({ verdict: "none", versionNumber: null, current: false })).toBe(NO_VERDICT_TEXT);
  });
  it("ended work: a reviewer with no verdict reads 'No verdict', with no promise of one", () => {
    expect(reviewerChip({ verdict: "none", versionNumber: null, current: false, ended: true })).toBe("No verdict");
    expect(NO_VERDICT_ENDED_TEXT).toBe("No verdict");
  });
  it("ended work keeps a given verdict as it was", () => {
    expect(reviewerChip({ verdict: "approved", versionNumber: 2, current: true, ended: true })).toBe("Approved v2");
  });
});
