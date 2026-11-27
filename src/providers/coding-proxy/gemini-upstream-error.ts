/**
 * Google's 429 on a Gemini route, as one of two fixed codes (never Google's text, which can name the
 * project, model or quota). Google sends google.rpc.Status: numeric `code`, `status`
 * "RESOURCE_EXHAUSTED", and typed `details` (google.rpc.QuotaFailure names the quota). A zero limit, or
 * a per-day quota, will not clear by retrying: quota exhausted (the run ends at once, as a quota). Any
 * other RESOURCE_EXHAUSTED (per-minute limits, overload) is a rate limit the CLI may retry.
 */
export const GEMINI_QUOTA_EXHAUSTED = "gemini_quota_exhausted";
export const GEMINI_RATE_LIMITED = "gemini_rate_limited";

const QUOTA_FAILURE_TYPE = "type.googleapis.com/google.rpc.QuotaFailure";

export function googleUpstreamErrorCode(record: Record<string, unknown>): string | undefined {
  const error = record.error;
  if (!error || typeof error !== "object" || Array.isArray(error)) return undefined;
  const { status, message, details } = error as { status?: unknown; message?: unknown; details?: unknown };
  if (status !== "RESOURCE_EXHAUSTED") return undefined;
  if (typeof message === "string" && /limit:\s*0\b/.test(message)) return GEMINI_QUOTA_EXHAUSTED;
  const perDay = (Array.isArray(details) ? details : []).some((detail) => {
    if (!detail || typeof detail !== "object") return false;
    const typed = detail as { "@type"?: unknown; violations?: unknown };
    return (
      typed["@type"] === QUOTA_FAILURE_TYPE &&
      Array.isArray(typed.violations) &&
      typed.violations.some((v) => {
        const quotaId = (v as { quotaId?: unknown } | null)?.quotaId;
        return typeof quotaId === "string" && /PerDay/i.test(quotaId);
      })
    );
  });
  return perDay ? GEMINI_QUOTA_EXHAUSTED : GEMINI_RATE_LIMITED;
}
