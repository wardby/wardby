import type { PrismaClient } from "#prisma";
import { codingOverrideAllowed } from "../coding-override.js";
import { atLeast, accessFor } from "../grants.js";
import type { PlanDocument, PlanDocumentInput } from "../../coding/profile.js";
import { liveAgentWhere } from "../live-agent.js";

export type PlanSettingsDb = Pick<PrismaClient, "principal" | "agent" | "resourceGrant">;

export function planFolderFor(setting: Pick<PlanDocument, "path">, n: number): string {
  // PlanDocumentSchema guarantees a path for store "repository"; this guards a malformed stored setting.
  if (!setting.path) throw new Error("plan_path_missing");
  return setting.path.replace("{n}", String(n));
}

/** True when every id is an existing principal that can read the agent. */
export async function checkReviewersCanReadAgent(
  db: PlanSettingsDb,
  agent: { id: string; ownerId: string },
  ids: string[],
): Promise<boolean> {
  const found = await db.principal.findMany({ where: { id: { in: ids } }, select: { id: true } });
  if (found.length !== ids.length) return false;
  for (const id of ids) {
    const access = await accessFor(db, "agent", agent, id);
    if (!atLeast("agent", access, "read")) return false;
  }
  return true;
}

/**
 * Save-time check of an agent's planDocument setting: every reviewer (and the
 * final approver) exists and can read the agent; a build hand-off names a
 * coding agent with buildFromPlan that the planner's owner may execute and
 * give task text to, whose owner may execute the planner in turn. Fills reviewers with the owner when absent (R20).
 */
export async function checkPlanDocumentSetting(
  db: PlanSettingsDb,
  agent: { id: string; ownerId: string | null },
  setting: PlanDocumentInput,
): Promise<PlanDocument> {
  if (!agent.ownerId) throw new Error("plan_reviewer_invalid");
  const reviewers = [...new Set(setting.reviewers ?? [agent.ownerId])];
  const named = [...new Set([...reviewers, ...(setting.finalApproverId ? [setting.finalApproverId] : [])])];
  if (!(await checkReviewersCanReadAgent(db, { id: agent.id, ownerId: agent.ownerId }, named))) {
    throw new Error("plan_reviewer_invalid");
  }
  if (setting.onApproved === "build") {
    const builder = await db.agent.findUnique({
      where: liveAgentWhere({ id: setting.builderAgentId! }),
      include: { codingProfile: { select: { buildFromPlan: true, allowWebhookTaskOverride: true } } },
    });
    if (!builder || builder.kind !== "coding" || !builder.codingProfile?.buildFromPlan) {
      throw new Error("plan_builder_invalid");
    }
    const access = await accessFor(db, "agent", builder, agent.ownerId);
    if (!atLeast("agent", access, "execute") || !codingOverrideAllowed(agent.ownerId, builder)) {
      throw new Error("plan_builder_invalid");
    }
    // The other direction: the build gate only sees plans whose planner the builder's owner can execute
    // (build.ts newestVisiblePlanSet), so a builder that can't see this planner's plans never builds them.
    if (!builder.ownerId) throw new Error("plan_builder_invalid");
    const back = await accessFor(db, "agent", { id: agent.id, ownerId: agent.ownerId }, builder.ownerId);
    if (!atLeast("agent", back, "execute")) throw new Error("plan_builder_invalid");
  }
  return { ...setting, reviewers };
}
