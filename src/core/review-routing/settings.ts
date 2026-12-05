/**
 * Router settings (#646, spec §2): a router is a native agent with a description (request_work ranks by it) and
 * documentTools (it reads documents); a writer's reviewRouter names a router its owner can execute. Errors are the
 * fixed code review_router_invalid with a fixed cause; nothing is logged.
 */
import type { PrismaClient } from "#prisma";
import { canExecute } from "../documents/access.js";
import { parseLoopLabels } from "../documents/labels.js";
import { liveAgentWhere } from "../live-agent.js";

export type RouterInvalidCause = "description" | "documents" | "kind" | "review_router" | "waiting_threshold";

/** The most days a router's waitingThresholdDays may be. */
export const MAX_WAITING_THRESHOLD_DAYS = 60;

const invalid = (cause: RouterInvalidCause): never => {
  throw new Error("review_router_invalid", { cause });
};

export async function checkRouterSettings(
  db: Pick<PrismaClient, "agent"> & Parameters<typeof canExecute>[0],
  input: {
    agentId: string | null;
    ownerId: string;
    kind: "native" | "coding";
    description: string | null;
    documentTools: unknown;
    router: boolean;
    reviewRouterId: string | null;
    /** Days a Waiting document may wait before it is overdue (1-60); null for no threshold. */
    waitingThresholdDays?: number | null;
    /** The labels this router's loops use (labels.ts parseLoopLabels); null or absent for the defaults. */
    loopLabels?: unknown;
  },
): Promise<void> {
  if (input.router) {
    if (input.kind !== "native") invalid("kind");
    if (!input.description || input.description.trim() === "") invalid("description");
    if (input.documentTools === null || input.documentTools === undefined) invalid("documents");
  }
  const days = input.waitingThresholdDays;
  if (
    days !== null &&
    days !== undefined &&
    (!Number.isInteger(days) || days < 1 || days > MAX_WAITING_THRESHOLD_DAYS)
  ) {
    invalid("waiting_threshold");
  }
  // Throws loop_labels_invalid with the failing rule as its cause.
  if (input.loopLabels !== null && input.loopLabels !== undefined) parseLoopLabels(input.loopLabels);
  if (input.reviewRouterId !== null) {
    if (input.reviewRouterId === input.agentId) invalid("review_router");
    const target = await db.agent.findUnique({
      where: liveAgentWhere({ id: input.reviewRouterId }),
      select: { id: true, ownerId: true, router: true },
    });
    if (!target?.router || !(await canExecute(db, target, input.ownerId))) invalid("review_router");
  }
}
