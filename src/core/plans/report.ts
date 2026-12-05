/**
 * Report mode (`planDocument.review: "none"`): a coding agent's documents are knowledge to read (a code search, an
 * architecture map, an audit), published Finished by author, never reviewed and never built from.
 *
 * Where it is recorded: nowhere new. A plan set is a report set while its planner's current planDocument setting is
 * report mode, read here; no column or migration. Each publish acts on the setting it reads, and what it did stays
 * in the documents' own states and events. A planner switched later behaves by its new setting from then on: to
 * review "required", the next publish takes its finished documents back to review (and Finish of a plan document is
 * refused again); to "none", the next publish finishes its drafts while a document people were asked about keeps its
 * review (only people move it). Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { isReportSetting, readPlanDocument } from "../../coding/profile.js";

type PlanSetDb = Pick<PrismaClient, "planSet">;

/** Whether a planner agent's stored setting is report mode; an unreadable setting is not. */
export function plannerIsReport(planner: { ownerId: string | null; codingProfile: { planDocument: unknown } | null }) {
  try {
    return isReportSetting(readPlanDocument(planner.codingProfile?.planDocument, planner.ownerId));
  } catch {
    return false;
  }
}

/** The prisma select plannerIsReport reads, from a PlanSet's `agent`. */
export const PLANNER_REPORT_SELECT = {
  ownerId: true,
  codingProfile: { select: { planDocument: true } },
} as const;

/** Whether a plan set is a report set: its planner's setting is report mode now. False for a missing set. */
export async function planSetIsReport(db: PlanSetDb, planSetId: string): Promise<boolean> {
  const set = await db.planSet.findUnique({
    where: { id: planSetId },
    select: { agent: { select: PLANNER_REPORT_SELECT } },
  });
  return set ? plannerIsReport(set.agent) : false;
}
