import type { PrismaClient, Run } from "#prisma";
import type { McpRequestContext } from "../context.js";
import { McpError } from "../errors.js";
import { isOwnerAll } from "../auth/resource-server.js";
import { accessFor, atLeast, type GrantDb } from "../../core/grants.js";
import { liveAgentWhere } from "../../core/live-agent.js";
import { canReadRun, type RunReader } from "../../core/run-visibility.js";

export { canReadRun, type RunReader } from "../../core/run-visibility.js";

/**
 * Detail text (the run steps' detail level): the run's starter, the stdio operator, or anyone with
 * execute on the agent. The same readers as canReadRun, by decision (join): a person who joins a run
 * needs the full text of the messages and the agent's replies. Kept as its own function so that a
 * way to read runs added later does not reach detail text without its own decision. A Team member's
 * execute counts, through the reader's actsFor.
 */
export async function canReadRunDetail(
  db: GrantDb & Pick<PrismaClient, "agent">,
  run: Pick<Run, "agentId" | "triggeredById">,
  reader: RunReader,
): Promise<boolean> {
  // A soft-deleted agent's run detail is readable by nobody, the operator included.
  const agent = await db.agent.findUnique({ where: liveAgentWhere({ id: run.agentId }), select: { ownerId: true } });
  if (!agent) return false;
  if (reader.operator === true) return true;
  if (run.triggeredById !== null && run.triggeredById === reader.principalId) return true;
  return atLeast(
    "agent",
    await accessFor(db, "agent", { id: run.agentId, ownerId: agent.ownerId }, reader.actsFor ?? reader.principalId, {
      excludeEveryone: true,
    }),
    "execute",
  );
}

/** The run, when the caller may read it (canReadRun); otherwise the same 404 a missing run gets. */
export async function findReadableRun(ctx: McpRequestContext, runId: string): Promise<Run> {
  const run = await ctx.db.run.findUnique({ where: { id: runId } });
  const notFound = new McpError(404, `Run "${runId}" not found.`);
  if (!run) throw notFound;
  if (
    !(await canReadRun(ctx.db, run, {
      principalId: ctx.principal.id,
      actsFor: ctx.actsFor,
      operator: ctx.operator === true || isOwnerAll(ctx),
    }))
  )
    throw notFound;
  return run;
}
