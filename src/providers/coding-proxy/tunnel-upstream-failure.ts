/**
 * The one log line the tunnel writes when its own connection to a host fails, shared by the blind tunnel and
 * the TLS interception so both say the same things in the same fields. It carries where the failure happened
 * and the error's class name and Node `code`, never its message (which can hold an address and port), the
 * path, a header or a credential.
 */
import { errorName } from "../../core/run-follow-ups.js";
import type { logger } from "../../core/logger.js";

/**
 * Where a failure happened: `resolve` (DNS and the destination check), `connect` (the TCP connection),
 * `tls` (the handshake with the host), `request` (after the handshake, before or during the answer) or
 * `relay` (a blind tunnel's bytes, after it was established).
 */
export type UpstreamFailurePhase = "resolve" | "connect" | "tls" | "request" | "relay";

export interface UpstreamFailure {
  /** The host the tunnel was for; left out where it is the run's own text. */
  host?: string;
  phase: UpstreamFailurePhase;
  error: unknown;
  /** `performance.now()` when the request or tunnel began. */
  startedAt: number;
  runId?: string;
}

/** An error's Node `code` (`ECONNREFUSED`, `CERT_HAS_EXPIRED`) when it is a fixed one. */
export function errorCode(error: unknown): string | undefined {
  const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
  return typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code) ? code : undefined;
}

export function logUpstreamFailure(
  log: Pick<typeof logger, "warn">,
  event: "intercept.upstream_failed" | "tunnel.upstream_failed",
  failure: UpstreamFailure,
): void {
  const code = errorCode(failure.error);
  log.warn(
    {
      event,
      ...(failure.host ? { host: failure.host } : {}),
      phase: failure.phase,
      errName: errorName(failure.error),
      ...(code ? { code } : {}),
      elapsedMs: Math.round(performance.now() - failure.startedAt),
      ...(failure.runId ? { runId: failure.runId } : {}),
    },
    "tunnel upstream failed",
  );
}
