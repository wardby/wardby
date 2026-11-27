import { describe, expect, it } from "vitest";
import { classifyProviderFailure } from "../../core/provider-wording.js";
import { GEMINI_QUOTA_EXHAUSTED, GEMINI_RATE_LIMITED, googleUpstreamErrorCode } from "./gemini-upstream-error.js";

// Shapes as Google documents them (google.rpc.Status with typed details); the values are made up.
const quotaFailure = (quotaId: string) => ({
  "@type": "type.googleapis.com/google.rpc.QuotaFailure",
  violations: [{ quotaMetric: "generativelanguage.googleapis.com/generate_content_requests", quotaId }],
});
const status = (message: string, details: unknown[] = []) => ({
  error: { code: 429, message, status: "RESOURCE_EXHAUSTED", details },
});

describe("googleUpstreamErrorCode", () => {
  it("files a zero or per-day quota as quota exhausted, never echoing Google's text", () => {
    const zero = googleUpstreamErrorCode(status("Quota exceeded for metric x, limit: 0, model: gemini-4-neon"));
    expect(zero).toBe(GEMINI_QUOTA_EXHAUSTED);
    expect(
      googleUpstreamErrorCode(
        status("You exceeded your current quota.", [quotaFailure("GenerateRequestsPerDayPerProjectPerModel")]),
      ),
    ).toBe(GEMINI_QUOTA_EXHAUSTED);
    expect(classifyProviderFailure(GEMINI_QUOTA_EXHAUSTED)).toBe("quota");
  });

  it("files a per-minute limit, or a bare RESOURCE_EXHAUSTED, as rate limited", () => {
    expect(
      googleUpstreamErrorCode(
        status("Too many requests.", [quotaFailure("GenerateRequestsPerMinutePerProjectPerModel")]),
      ),
    ).toBe(GEMINI_RATE_LIMITED);
    expect(googleUpstreamErrorCode(status("Resource has been exhausted (e.g. check quota)."))).toBe(
      GEMINI_RATE_LIMITED,
    );
    expect(classifyProviderFailure(GEMINI_RATE_LIMITED)).toBe("rate_limited");
  });

  it("says nothing for any other body", () => {
    expect(
      googleUpstreamErrorCode({ error: { code: 400, status: "INVALID_ARGUMENT", message: "bad" } }),
    ).toBeUndefined();
    expect(googleUpstreamErrorCode({ error: "x" })).toBeUndefined();
    expect(googleUpstreamErrorCode({})).toBeUndefined();
  });
});
