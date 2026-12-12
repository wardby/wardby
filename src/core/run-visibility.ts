/**
 * Run visibility: who may read a run. Shared by the MCP run tools (mcp/tools/run-access.ts re-exports it) and by
 * event subscriptions, which check it before every message, so a message never shows a run its reader could not
 * open.
 */
import type { PrismaClient, Run } from "#prisma";
import { accessFor, atLeast, type GrantDb } from "./grants.js";
import { liveAgentWhere } from "./live-agent.js";

/** Who is asking to read a run: a principal, and whether it is the stdio local operator. */
export interface RunReader {
  principalId: string;
  /** Every principal id the reader acts for (its own, then its Teams'); absent = just `principalId`. */
  actsFor?: readonly string[];
  operator?: boolean;
}

/**
 * Run visibility (resource-sharing grants spec §3.5, A6, widened for join): a run's triggerer keeps
 * seeing it even after losing access to the agent; otherwise anyone with execute on the agent (its
 * owner included, and the stdio operator). Read on the agent is not enough. Execute is the level
 * that may join a run (join_run), so it sees every run of the agent, whoever started it. Only the
 * owner and the reader's own grants count, through every principal the reader acts for (its own and
 * its Teams'): an everyone grant (a public agent) never shows one person's runs to everyone.
 * A soft-deleted agent's runs are readable by nobody, its triggerer included.
 */
export async function canReadRun(
  db: GrantDb & Pick<PrismaClient, "agent">,
  run: Pick<Run, "agentId" | "triggeredById">,
  reader: RunReader,
): Promise<boolean> {
  const agent = await db.agent.findUnique({
    where: liveAgentWhere({ id: run.agentId }),
    select: { id: true, ownerId: true },
  });
  if (!agent) return false;
  if (run.triggeredById !== null && run.triggeredById === reader.principalId) return true;
  return atLeast(
    "agent",
    await accessFor(db, "agent", agent, reader.actsFor ?? reader.principalId, {
      operator: reader.operator === true,
      excludeEveryone: true,
    }),
    "execute",
  );
}
