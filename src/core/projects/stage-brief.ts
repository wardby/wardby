/**
 * The router stage list as it applies to one project, read from the database: the lines its router's task carries
 * (review-routing/task.ts stageListText), and the check of a request's Start at against the router's list.
 * Labels only: the router owner's config and the project's stored stage labels.
 */
import { liveAgentWhere } from "../live-agent.js";
import type { Prisma, PrismaClient } from "#prisma";
import { entryIndex, stageListLines, storedStageList, type StageListLine } from "./stage-list.js";

type Db = PrismaClient | Prisma.TransactionClient;

/** The project's stage list lines for its router's task, or null when its router has no list. */
export async function projectStageLines(db: Db, projectId: string | null): Promise<StageListLine[] | null> {
  if (!projectId) return null;
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: {
      startStage: true,
      routerAgent: { select: { stages: true } },
      stages: { orderBy: { position: "asc" }, select: { label: true } },
    },
  });
  const list = storedStageList(project?.routerAgent?.stages);
  if (!project || !list) return null;
  return stageListLines(
    list,
    project.stages.map((s) => s.label),
    project.startStage,
  );
}

/**
 * The router's list entry a request starts at, by its label as stored on the list. Throws project_stage_unknown when
 * the router has no list or no entry has that label (ignoring case).
 */
export async function resolveStartStage(db: Db, routerAgentId: string, label: string): Promise<string> {
  const router = await db.agent.findFirst({ where: liveAgentWhere({ id: routerAgentId }), select: { stages: true } });
  const list = storedStageList(router?.stages);
  const at = list ? entryIndex(list, label) : -1;
  if (!list || at < 0) throw new Error("project_stage_unknown");
  return list[at].label;
}
