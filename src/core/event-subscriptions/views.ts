/**
 * How subscriptions are shown: to their owner (list_subscriptions) and, as watchers, to the owner of the agent they
 * watch (get_agent). Ids, names, kinds and where messages go; a channel shows its id, never anything posted there.
 */
import type { Prisma, PrismaClient } from "#prisma";
import { principalNames } from "../documents/comments.js";
import { channelTarget } from "./match.js";

export type SubscriptionRow = Prisma.EventSubscriptionGetPayload<object>;

export interface SubscriptionFilterView {
  agent?: string;
  repository?: string;
  issueProvider?: string;
  projectKey?: string;
  document?: string;
  mine?: true;
  watching?: true;
  verdicts?: string[];
  statuses?: string[];
}

export function filterView(sub: SubscriptionRow): SubscriptionFilterView {
  const out: SubscriptionFilterView = {};
  if (sub.agentId) out.agent = sub.agentId;
  if (sub.repository) out.repository = sub.repository;
  if (sub.projectKey) {
    out.issueProvider = sub.issueProvider ?? "jira";
    out.projectKey = sub.projectKey;
  }
  if (sub.documentId) out.document = sub.documentId;
  if (sub.mine) out.mine = true;
  if (sub.watching) out.watching = true;
  if (sub.verdicts.length > 0) out.verdicts = sub.verdicts;
  if (sub.statuses.length > 0) out.statuses = sub.statuses;
  return out;
}

export function deliverToView(
  sub: Pick<SubscriptionRow, "targetType" | "target" | "targetAgentId" | "alwaysDirect">,
): Record<string, string | boolean> {
  if (sub.targetType === "channel") {
    const target = channelTarget(sub.target);
    return { type: "channel", provider: target?.provider ?? "slack", channel: target?.channelId ?? "" };
  }
  if (sub.targetType === "agent") {
    return { type: "agent", agent: sub.targetAgentId ?? "", alwaysTellMe: sub.alwaysDirect === true };
  }
  return { type: sub.targetType };
}

/** Who owns each of these principals' subscriptions, as people see them: a team's name, or a person's name. */
export async function ownerNames(
  db: PrismaClient,
  ownerIds: readonly string[],
): Promise<Map<string, { kind: "person" | "team"; name: string }>> {
  const ids = [...new Set(ownerIds)];
  const teams = await db.team.findMany({
    where: { principalId: { in: ids }, personal: false },
    select: { principalId: true, name: true },
  });
  const teamIds = new Set(teams.map((t) => t.principalId));
  const names = await principalNames(
    db,
    ids.filter((id) => !teamIds.has(id)),
  );
  const out = new Map<string, { kind: "person" | "team"; name: string }>();
  for (const t of teams) out.set(t.principalId, { kind: "team", name: t.name });
  for (const [id, name] of names) out.set(id, { kind: "person", name });
  return out;
}

/** Who watches an agent (agent subscriptions on it): shown to the agent's owner, who cannot change them. */
export async function watchersOf(db: PrismaClient, agentId: string) {
  const subs = await db.eventSubscription.findMany({
    where: { agentId, enabled: true },
    orderBy: { createdAt: "asc" },
  });
  const names = await ownerNames(
    db,
    subs.map((s) => s.ownerId),
  );
  return subs.map((s) => ({
    watcher: names.get(s.ownerId) ?? { kind: "person" as const, name: "Former member" },
    events: s.events,
    deliverTo: s.targetType,
  }));
}
