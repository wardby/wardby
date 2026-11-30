/** Solution groups: shared member-key rules and the delete-path cleanup (members have no FK, like ResourceGrant). */
import type { Prisma } from "#prisma";

export const SOLUTION_MEMBER_TYPES = ["agent", "tool", "skill", "mcp_server", "service", "model", "image"] as const;
export type SolutionMemberType = (typeof SOLUTION_MEMBER_TYPES)[number];

const PROVIDER = /^[a-z0-9_-]+$/;

export function modelKey(provider: string, modelId: string): string {
  return `${provider}:${modelId}`;
}

/** Splits on the first ":" (model ids may contain ":" or "/"). Null when the shape is wrong. */
export function parseModelKey(key: string): { provider: string; modelId: string } | null {
  const at = key.indexOf(":");
  if (at < 1) return null;
  const provider = key.slice(0, at);
  const modelId = key.slice(at + 1);
  return PROVIDER.test(provider) && modelId.length > 0 ? { provider, modelId } : null;
}

/** Call in the member's delete transaction so no membership outlives it. */
export async function removeSolutionGroupMemberships(
  tx: Pick<Prisma.TransactionClient, "solutionGroupMember">,
  type: SolutionMemberType,
  key: string,
): Promise<void> {
  await tx.solutionGroupMember.deleteMany({ where: { memberType: type, memberKey: key } });
}
