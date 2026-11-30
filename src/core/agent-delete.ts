/**
 * delete_agent's data change. An agent with no runs is deleted; one with runs
 * is soft-deleted (Agent.deletedAt), because Run.agentId keeps the cost and
 * budget record. A soft-deleted agent does not exist for any caller (see
 * live-agent.ts), so everything that can start it or grant access to it goes,
 * and its row stays only as its runs' FK target.
 */
import type { Prisma } from "#prisma";
import { deleteGrantsFor } from "./grants.js";
import { removeSolutionGroupMemberships } from "./solution-groups.js";

type Tx = Prisma.TransactionClient;

export type AgentDeleteResult = { soft: boolean };

/** The agent has a pending or running run: the owner stops it first (stop_run). */
export class AgentRunInProgressError extends Error {
  constructor(readonly runId: string) {
    super(runId);
    this.name = "AgentRunInProgressError";
  }
}

/** Runs inside the caller's Serializable transaction; the caller has checked owner access. */
export async function deleteAgentInTx(tx: Tx, agent: { id: string; name: string }): Promise<AgentDeleteResult> {
  const agentId = agent.id;
  const active = await tx.run.findFirst({
    where: { agentId, status: { in: ["pending", "running"] } },
    select: { id: true },
  });
  if (active) throw new AgentRunInProgressError(active.id);
  const soft = (await tx.run.count({ where: { agentId } })) > 0;

  // Both paths: grants have no FK, and AgentTool/AgentSecret/AgentDatastore/Webhook have no onDelete rule.
  await deleteGrantsFor(tx, "agent", agentId);
  await tx.resourceGrant.deleteMany({ where: { granteeAgentId: agentId } });
  await removeSolutionGroupMemberships(tx, "agent", agentId);
  await tx.webhook.deleteMany({ where: { agentId } });
  await tx.agentRepository.deleteMany({ where: { agentId } });
  await tx.agentIssueProject.deleteMany({ where: { agentId } });
  await tx.deferredReview.deleteMany({ where: { agentId } });
  await tx.agentSubAgent.deleteMany({ where: { OR: [{ parentAgentId: agentId }, { childAgentId: agentId }] } });
  await tx.runHook.deleteMany({ where: { agentId } });
  await tx.notificationChannel.deleteMany({ where: { agentId } });
  await tx.agentTool.deleteMany({ where: { agentId } });
  await tx.agentSecret.deleteMany({ where: { agentId } });
  await tx.agentDatastore.deleteMany({ where: { agentId } });
  await tx.agentMcpServer.deleteMany({ where: { agentId } });
  await tx.agentSkill.deleteMany({ where: { agentId } });

  if (!soft) {
    await tx.agent.delete({ where: { id: agentId } });
    return { soft };
  }
  // Mirror the hard delete's SetNull; budgetGroupId stays so group spend keeps counting its runs.
  await tx.document.updateMany({ where: { agentId }, data: { agentId: null } });
  await tx.planSet.updateMany({ where: { accessAgentId: agentId }, data: { accessAgentId: null } });
  await tx.agent.update({
    where: { id: agentId },
    data: { deletedAt: new Date(), scheduleEnabled: false, name: `${agent.name} (deleted ${agentId})` },
  });
  return { soft };
}
