/**
 * Who a notifier agent's messages reach: its owner, or each current member of the team that owns it (read live).
 * Never anyone else: message_owner takes no recipient, and the dispatcher checks this again before each message.
 */
import type { PrismaClient } from "#prisma";

export async function ownerRecipients(db: Pick<PrismaClient, "team">, ownerId: string | null): Promise<string[]> {
  if (!ownerId) return [];
  const team = await db.team.findUnique({
    where: { principalId: ownerId },
    select: { members: { select: { principalId: true } } },
  });
  // A team's members (a Personal team's one member is its person); a person is themselves.
  if (!team) return [ownerId];
  return team.members.map((m) => m.principalId);
}
