/**
 * What agent-flows.ts needs from an agent row: the one select list_agent_links and the admin connections route
 * share, and the mapping from that row to AgentLinkFacts. Link facts only: no secrets, JQL or Jira account ids.
 */
import type { Prisma } from "#prisma";
import type { AgentLinkFacts } from "./agent-flows.js";

export const AGENT_LINK_FACTS_SELECT = {
  id: true,
  name: true,
  kind: true,
  schedule: true,
  scheduleEnabled: true,
  budgetGroup: { select: { id: true, name: true } },
  codingProfile: { select: { provider: true, repository: true } },
  repositories: {
    select: {
      provider: true,
      repository: true,
      access: true,
      triggers: true,
      reviewFixMaxRounds: true,
      waitForCi: true,
      markReadyWhenPassing: true,
    },
    orderBy: { createdAt: "asc" },
  },
  issueProjects: {
    select: {
      provider: true,
      projectKey: true,
      triggers: true,
      triggerStatuses: true,
      triggerLabels: true,
      allowedTransitions: true,
      onPullRequestOpened: true,
      onPullRequestMerged: true,
    },
  },
  webhooks: { where: { status: "enabled" }, select: { id: true } },
} as const satisfies Prisma.AgentSelect;

export type AgentLinkFactsRow = Prisma.AgentGetPayload<{ select: typeof AGENT_LINK_FACTS_SELECT }>;

export function toLinkFacts(r: AgentLinkFactsRow): AgentLinkFacts {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    codingRepository: r.codingProfile?.repository ?? null,
    budgetGroup: r.budgetGroup,
    scheduled: r.schedule !== null && r.scheduleEnabled,
    webhook: r.webhooks.length > 0,
    repositories: r.repositories.map((l) => ({ ...l, access: l.access === "write" ? "write" : "read" })),
    issueProjects: r.issueProjects,
  };
}
