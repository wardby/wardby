import type { Prisma } from "#prisma";

/** Soft-deleted agents (Agent.deletedAt set) do not exist for any caller. Spread into every agent filter. */
export const LIVE_AGENT = { deletedAt: null } as const satisfies Prisma.AgentWhereInput;

/** `where` narrowed to live agents. */
export function liveAgentWhere<W extends Prisma.AgentWhereInput>(where: W): W & typeof LIVE_AGENT {
  return { ...where, ...LIVE_AGENT };
}

/** SQL predicate for raw queries over "Agent", by table alias: `AND ${LIVE_AGENT_SQL("a")}`. Literal aliases only, never user input. */
export const LIVE_AGENT_SQL = (alias: string): string => `"${alias}"."deletedAt" IS NULL`;
