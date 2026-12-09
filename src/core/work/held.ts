/**
 * Waiting for me's documents on hold (#721 hold and rerun): a document the viewer owns, in review, whose input changed
 * after it was written (documents/hold.ts). Only its owner is asked: "<Critique> is on hold: <input> changed. Rewrite
 * it, or send it to review as is?", with Rewrite with <agent> and Review as is. While its agent rewrites it nothing is
 * asked. Shared by the web page and list_work (rows.ts waitingSummary).
 *
 * Output: titles of inputs the viewer reads, names, version numbers and times (holdFacts), as its own page shows them
 * to the same viewer. Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import type { Viewer } from "../documents/access.js";
import { documentHolds, holdFacts } from "../documents/hold.js";
import { inputThreadsSendRefusal } from "../documents/input-threads.js";
import type { LoadedRow } from "./loader.js";
import type { HeldAsk } from "./waiting-summary-text.js";

export type { HeldAsk } from "./waiting-summary-text.js";

/** The viewer's own documents on hold among the loaded rows, newest first. */
export async function heldAsks(db: PrismaClient, shown: readonly LoadedRow[], principalId: string): Promise<HeldAsk[]> {
  const mine = shown.flatMap((l) =>
    l.row.documents
      .filter((d) => d.onHold && l.docs.some((x) => x.id === d.id && x.ownerId === principalId))
      .map((d) => ({ l, d })),
  );
  if (mine.length === 0) return [];
  const holds = await documentHolds(
    db,
    mine.map((m) => m.d.id),
  );
  const viewer: Viewer = { kind: "principal", principalId };
  const out: HeldAsk[] = [];
  for (const { l, d } of mine) {
    const hold = holds.get(d.id);
    // Its agent is rewriting it: nothing to decide now.
    if (!hold || hold.rewriting) continue;
    const canRewrite =
      hold.agentName !== null && d.kind === "document" && (await inputThreadsSendRefusal(db, d.id, viewer)) === null;
    out.push({
      documentId: d.id,
      name: l.row.stage ?? d.title,
      ...(l.row.stage ? { stage: true } : {}),
      pagePath: d.pagePath,
      hold: await holdFacts(db, hold, viewer),
      agent: hold.agentName,
      canRewrite,
      // Its agent's budget group, only beside a rewrite the viewer may start (the confirm names it).
      budgetGroup: canRewrite ? hold.agentBudgetGroup : null,
      version: d.version,
      updatedAt: l.row.updatedAt,
    });
  }
  return out.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.documentId.localeCompare(b.documentId));
}
