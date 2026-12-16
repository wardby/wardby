/**
 * Whether a hand-off to a router makes a project (#846; help: router-project). Stored on Agent.routerProject.
 * per_request (default): every hand-off makes one (projects/create.ts). none: no hand-off to the router makes one, so
 * the sets its run trees write stay loose sets; the person whose request_work started the work reads them
 * (DocumentSet.requestedById, documents/access.ts). Ids only; nothing is logged.
 */
import type { PrismaClient } from "#prisma";
import { liveAgentWhere } from "./live-agent.js";

export const ROUTER_PROJECTS = ["per_request", "none"] as const;
export type RouterProject = (typeof ROUTER_PROJECTS)[number];

/** request_work's review job key prefix (mcp/tools/request-work.ts). */
export const REQUEST_EVENT_PREFIX = "request:";

const MAX_DEPTH = 32;

type Db = Pick<PrismaClient, "agent" | "run" | "reviewJob" | "documentSet" | "document">;

/** Whether this agent is a router that makes no project. A missing or deleted agent makes projects as before. */
export async function routerMakesNoProject(db: Pick<PrismaClient, "agent">, agentId: string): Promise<boolean> {
  const row = await db.agent.findUnique({
    where: liveAgentWhere({ id: agentId }),
    select: { router: true, routerProject: true },
  });
  return row?.router === true && row.routerProject === "none";
}

/**
 * The person a set made by `runId` is for, when the run's router makes no project: the person whose request_work
 * started the router run at or above it, or, for a router run a review action started, the person recorded on the
 * set, or the document (or its set), that action was on. Null otherwise: a router that makes projects, a router's own run,
 * or a run with no router above it.
 */
export async function requesterForRun(db: Db, runId: string): Promise<string | null> {
  let id: string | null = runId;
  for (let i = 0; id && i < MAX_DEPTH; i++) {
    const row: {
      parentRunId: string | null;
      agent: { router: boolean; routerProject: string };
    } | null = await db.run.findUnique({
      where: { id },
      select: { parentRunId: true, agent: { select: { router: true, routerProject: true } } },
    });
    if (!row) return null;
    if (row.agent.router) {
      if (row.agent.routerProject !== "none") return null;
      return requesterForRouterRun(db, id);
    }
    id = row.parentRunId;
  }
  return null;
}

async function requesterForRouterRun(db: Db, routerRunId: string): Promise<string | null> {
  const job = await db.reviewJob.findFirst({
    where: { routerRunId },
    orderBy: { createdAt: "asc" },
    select: { reviewEventId: true, startedById: true, setId: true, documentId: true },
  });
  if (!job) return null;
  if (job.reviewEventId.startsWith(REQUEST_EVENT_PREFIX)) return job.startedById;
  if (job.setId) {
    const set = await db.documentSet.findUnique({ where: { id: job.setId }, select: { requestedById: true } });
    return set?.requestedById ?? null;
  }
  if (job.documentId) {
    const doc = await db.document.findUnique({
      where: { id: job.documentId },
      select: {
        requestedById: true,
        set: { select: { requestedById: true } },
        planSet: { select: { set: { select: { requestedById: true } } } },
      },
    });
    return doc?.requestedById ?? doc?.set?.requestedById ?? doc?.planSet?.set?.requestedById ?? null;
  }
  return null;
}
