/**
 * A stage of a project starts once (#804). Router runs of one project run side by side (the router queue is keyed by
 * set, not project), and each reads the project when it starts, so two of them can both decide the same stage is due.
 * A prompt check cannot close that gap; this one is made under the project's row lock:
 *
 * - a router's delegate_to_* call that names the stage it starts (`stage`) claims it before any sub-agent starts, and
 *   is refused with stage_exists when the stage already has a set in the project or another run holds it;
 * - a run inside the project that makes a set whose name matches a stage list entry claims that entry in the same way before
 *   the set is made, and is refused with stage_exists instead of making a second set that falls off the project.
 *
 * A claim is held by its run until that run ends; once the stage exists, the stage itself refuses. A run inside the
 * holder's tree (the sub-agent the router delegated to) is never refused by its own claim. Revisions publish into the
 * existing set and never make one, so they are unaffected.
 *
 * Output: ids and stage labels only (labels are the router owner's config; set names are stored redacted).
 */
import type { Prisma, PrismaClient } from "#prisma";
import { liveAgentWhere } from "../live-agent.js";
import { DRIVABLE } from "../run-status.js";
import { projectForRun } from "./create.js";
import { entryIndex, matchIndex, storedStageList, type StageListEntry } from "./stage-list.js";

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;
/** What a claim needs: the runner's narrowed client is enough. */
type ClaimDb = Pick<PrismaClient, "project" | "agent" | "$transaction">;

const MAX_DEPTH = 32;
/** A run that has not ended (pending or running) still holds its claim. */
const LIVE = new Set<string>(DRIVABLE);

/** Bounds for the claim's transaction: a wait for the project's row lock counts toward its timeout. */
const CLAIM_TX = { maxWait: 5_000, timeout: 20_000 } as const;

/** Who already holds a stage: its set when the stage exists, and the run that made the set or holds the claim. */
export interface StageHolder {
  /** The stage list entry's label. */
  stage: string;
  setId: string | null;
  setName: string | null;
  runId: string | null;
}

/** A set named after a stage another run already started or holds (see the module comment). */
export class StageExistsError extends Error {
  constructor(readonly holder: StageHolder) {
    super("stage_exists");
    this.name = "StageExistsError";
  }
}

const keyOf = (label: string) => label.trim().toLowerCase();

/**
 * The project's router's stage list entry label that `name` names, or null (no list, or not on it). `find` is
 * entryIndex for a stage label (delegation) or matchIndex for a set name (the entry's `match`, else its label).
 */
async function listedLabel(
  db: Pick<Db, "project" | "agent">,
  projectId: string,
  name: string,
  find: (list: readonly StageListEntry[], name: string) => number,
): Promise<string | null> {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { routerAgentId: true } });
  if (!project?.routerAgentId) return null;
  const router = await db.agent.findFirst({
    where: liveAgentWhere({ id: project.routerAgentId }),
    select: { stages: true },
  });
  const list = storedStageList(router?.stages);
  if (!list) return null;
  const at = find(list, name);
  return at >= 0 ? list[at].label : null;
}

/** True when `holderRunId` is `runId` or a run above it. */
async function inTreeOf(db: Db, runId: string, holderRunId: string): Promise<boolean> {
  let id: string | null = runId;
  for (let i = 0; id && i < MAX_DEPTH; i++) {
    if (id === holderRunId) return true;
    const row: { parentRunId: string | null } | null = await db.run.findUnique({
      where: { id },
      select: { parentRunId: true },
    });
    id = row?.parentRunId ?? null;
  }
  return false;
}

/**
 * Under the project's row lock: the holder of the stage when `runId` may not start it, else claims it for `runId`
 * (a live claim held by `runId`'s tree is kept as it is; one whose run ended passes to `runId`) and returns null.
 */
async function claimIn(tx: Tx, projectId: string, label: string, runId: string): Promise<StageHolder | null> {
  await tx.$queryRaw`SELECT "id" FROM "Project" WHERE "id" = ${projectId} FOR UPDATE`;
  const key = keyOf(label);
  const stages = await tx.stage.findMany({
    where: { projectId },
    orderBy: { position: "asc" },
    select: { label: true, setId: true, set: { select: { name: true, ownedName: true, createdByRunId: true } } },
  });
  const stage = stages.find((s) => keyOf(s.label) === key);
  if (stage) {
    return {
      stage: label,
      setId: stage.setId,
      setName: stage.set?.name ?? stage.set?.ownedName ?? null,
      runId: stage.set?.createdByRunId ?? null,
    };
  }
  const claim = await tx.stageClaim.findUnique({
    where: { projectId_labelKey: { projectId, labelKey: key } },
    select: { id: true, runId: true },
  });
  if (!claim) {
    await tx.stageClaim.create({ data: { projectId, labelKey: key, runId } });
    return null;
  }
  if (await inTreeOf(tx, runId, claim.runId)) return null;
  const holder = await tx.run.findUnique({ where: { id: claim.runId }, select: { status: true } });
  if (holder && LIVE.has(holder.status)) return { stage: label, setId: null, setName: null, runId: claim.runId };
  await tx.stageClaim.update({ where: { id: claim.id }, data: { runId } });
  return null;
}

/** The fixed words of a stage_exists refusal, with who holds the stage. */
export function stageExistsResult(holder: StageHolder): Record<string, unknown> {
  return {
    error: "stage_exists",
    message: holder.setId
      ? `The ${holder.stage} stage was already started in this project; nothing was started. Do not start it again: to revise it, work in its existing set.`
      : `Another run is already starting the ${holder.stage} stage in this project; nothing was started. Do not start it again.`,
    stage: holder.stage,
    ...(holder.setId ? { setId: holder.setId } : {}),
    ...(holder.setName ? { setName: holder.setName } : {}),
    ...(holder.runId ? { runId: holder.runId } : {}),
  };
}

const STAGE_UNKNOWN = JSON.stringify({
  error: "project_stage_unknown",
  message:
    "stage must be a label on this project's router stage list; nothing was started. Leave stage out for work that starts no stage.",
});

/**
 * A router's delegation that starts the stage `stage` (the delegate_to_* `stage` argument): claims it for the router's
 * run just before its sub-agent starts (the caller checks every other refusal first, so a refused delegation never
 * holds the stage). Returns the tool result refusing it (stage_exists; project_stage_unknown when the project's router
 * has no such entry, or the delegating agent has no stage list of its own, so was never offered `stage`), or null to
 * go on. A run working for no project claims nothing.
 */
export async function claimStageForDelegation(
  db: ClaimDb,
  input: { runId: string; agentId: string; projectId: string | null; stage: string },
): Promise<string | null> {
  const own = await db.agent.findFirst({
    where: liveAgentWhere({ id: input.agentId }),
    select: { router: true, stages: true },
  });
  // A list kept while router is off (#799) does nothing: only a router names a stage.
  if (!own?.router || !storedStageList(own.stages)) return STAGE_UNKNOWN;
  if (!input.projectId) return null;
  const label = await listedLabel(db, input.projectId, input.stage, entryIndex);
  if (!label) return STAGE_UNKNOWN;
  const projectId = input.projectId;
  const holder = await db.$transaction((tx) => claimIn(tx, projectId, label, input.runId), CLAIM_TX);
  return holder ? JSON.stringify(stageExistsResult(holder)) : null;
}

/**
 * Before a run makes a set named `name`: when the run works for a project whose router's stage list has that entry,
 * claims it for the run, or throws StageExistsError when the stage already has a set in the project or another run
 * holds it. Nothing for a run working for no project, or a name on no list.
 */
export async function claimStageForSet(db: PrismaClient, input: { runId: string; name: string }): Promise<void> {
  const projectId = await projectForRun(db, input.runId);
  if (!projectId) return;
  const label = await listedLabel(db, projectId, input.name, matchIndex);
  if (!label) return;
  const holder = await db.$transaction((tx) => claimIn(tx, projectId, label, input.runId), CLAIM_TX);
  if (holder) throw new StageExistsError(holder);
}
