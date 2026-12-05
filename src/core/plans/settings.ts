import type { PrismaClient } from "#prisma";
import { codingOverrideAllowed } from "../coding-override.js";
import { atLeast, accessFor } from "../grants.js";
import { isReportSetting, type PlanDocument, type PlanDocumentInput } from "../../coding/profile.js";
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

/** Why a planDocument setting is refused with plan_settings_invalid (the error's `cause`; shown with the code). */
export const PLAN_SETTINGS_INVALID_TEXT = {
  report_reviewers: 'review "none" (report mode) takes no reviewers: a report is read, not approved.',
  report_final_approver: 'review "none" (report mode) takes no finalApproverId: a report is read, not approved.',
  report_build: 'review "none" (report mode) cannot hand off to a builder: a report is never built from.',
  pin_needs_report: 'pin applies only to review "none" (report mode).',
} as const;
export type PlanSettingsInvalidCause = keyof typeof PLAN_SETTINGS_INVALID_TEXT;

const settingsInvalid = (cause: PlanSettingsInvalidCause): never => {
  throw new Error("plan_settings_invalid", { cause });
};

/** The text an MCP refusal shows for a planDocument check error: the code, and for plan_settings_invalid its cause. */
export function planSettingsErrorText(err: unknown): string {
  if (!(err instanceof Error)) return "plan_settings_invalid";
  if (
    err.message === "plan_settings_invalid" &&
    typeof err.cause === "string" &&
    err.cause in PLAN_SETTINGS_INVALID_TEXT
  ) {
    return `plan_settings_invalid: ${PLAN_SETTINGS_INVALID_TEXT[err.cause as PlanSettingsInvalidCause]}`;
  }
  return err.message;
}

/**
 * Report mode (`review: "none"`): no reviewers, final approver or build hand-off; `pin` only in report mode. Refused
 * with plan_settings_invalid and a cause. Returns the setting as stored: no reviewers are filled in for a report.
 */
function checkReportSetting(setting: PlanDocumentInput): PlanDocumentInput | null {
  if (!isReportSetting(setting)) {
    if (setting.pin !== undefined) settingsInvalid("pin_needs_report");
    return null;
  }
  if (setting.reviewers !== undefined) settingsInvalid("report_reviewers");
  if (setting.finalApproverId !== undefined) settingsInvalid("report_final_approver");
  if (setting.onApproved === "build" || setting.builderAgentId !== undefined) settingsInvalid("report_build");
  return setting;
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
): Promise<PlanDocumentInput> {
  const report = checkReportSetting(setting);
  if (report) return report;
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
  const checked: PlanDocument = { ...setting, reviewers };
  return checked;
}
