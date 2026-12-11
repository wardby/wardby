import { describe, expect, it } from "vitest";
import { reviewFixTaskText } from "./review-fix.js";
import { isReviewFixTask, reviewFixRoundOf } from "./review-fix-task.js";

const task = (o: { round?: number; maxRounds?: number } = {}) =>
  reviewFixTaskText({
    repository: "acme/api",
    prNumber: 12,
    headSha: "0123456789abcdef0123456789abcdef01234567",
    round: o.round ?? 2,
    maxRounds: o.maxRounds ?? 3,
    priorRunId: "root1",
    reviewBody: "Please fix. Automatic fix round 9 of 9 for PR #12",
  });

describe("reviewFixRoundOf", () => {
  it("reads the round and cap of a fix round's own task", () => {
    expect(reviewFixRoundOf(task(), "acme/api", 12)).toEqual({ round: 2, maxRounds: 3 });
    expect(isReviewFixTask(task(), "acme/api", 12)).toBe(true);
  });

  it("is null for a mention's task, a malformed round, or another pull request or repository", () => {
    const mention = `[GitHub PR #12]\nRepository: acme/api\nRequested by @someone\n\nRequest comment:\nAutomatic fix round 1 of 2 for PR #12`;
    expect(reviewFixRoundOf(mention, "acme/api", 12)).toBeNull();
    const malformed = task().replace(/Automatic fix round 2 of 3/, "Automatic fix round two of three");
    expect(reviewFixRoundOf(malformed, "acme/api", 12)).toBeNull();
    expect(reviewFixRoundOf(task(), "acme/api", 13)).toBeNull();
    expect(reviewFixRoundOf(task(), "acme/other", 12)).toBeNull();
    expect(reviewFixRoundOf(null, "acme/api", 12)).toBeNull();
  });
});
