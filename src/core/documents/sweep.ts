import type { PrismaClient } from "#prisma";
import { logger } from "../logger.js";
import { sweepDryRuns } from "./dry-runs.js";
import { sweepExports } from "./exports.js";

const log = logger.child({ module: "documents-sweep" });

/**
 * Deletes rows that can never be used again: document-page sessions past
 * their absolute expiry (an idle-ended session goes when that passes too; both
 * deletes use the expiresAt index), and expired rate-limit windows, and exports past their hour (jobs stuck queued or running fail), and
 * dry runs kept for a publish by id past their 30 minutes. The
 * self-hosted provider's cleanup sweeps AuthRateLimit too, but in delegating
 * mode nothing else does, and document sends and guest comments count there
 * in both modes. Called by the reconciler each pass. Never throws.
 */
export async function sweepExpiredDocumentRows(
  db: Pick<PrismaClient, "webSession" | "authRateLimit" | "documentExport" | "documentDryRun">,
  now: Date = new Date(),
): Promise<{
  webSessions: number;
  rateLimits: number;
  exports: { deleted: number; failed: number };
  dryRuns: number;
}> {
  try {
    const sessions = await db.webSession.deleteMany({ where: { expiresAt: { lt: now } } });
    const limits = await db.authRateLimit.deleteMany({ where: { expiresAt: { lt: now } } });
    const exports = await sweepExports(db, now);
    const dryRuns = await sweepDryRuns(db, now);
    return { webSessions: sessions.count, rateLimits: limits.count, exports, dryRuns };
  } catch (err) {
    log.warn({ errorName: err instanceof Error ? err.name : typeof err }, "could not sweep expired document rows");
    return { webSessions: 0, rateLimits: 0, exports: { deleted: 0, failed: 0 }, dryRuns: 0 };
  }
}
