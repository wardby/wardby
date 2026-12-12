/**
 * Projects are made in one place (spec section 6): only a hand-off to a router makes one, in the same step that
 * queues the router's first job, before any run starts. Every entry point goes through `createProject`:
 * request_work, a router's own run (dispatch.ts), and the review hook (which covers writers and planners with a
 * review router and a person setting a document's router). A set a run inside the project makes becomes the
 * project's next stage (`addStageForSet`).
 *
 * Not a project: a person making a document or a loose set, an agent run with no router, a plan set on its own.
 *
 * Output: ids only. Labels are set names and document titles the owner already sees; no document text reaches here.
 */
import { Prisma, type PrismaClient } from "#prisma";

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

const MAX_DEPTH = 32;

export type TriggerKind = "brief" | "document" | "request";

export interface CreateProjectInput {
  ownerId: string;
  routerAgentId: string;
  triggerKind: TriggerKind;
  /** What started it: a document id, a request job id, a router run id. */
  triggerRef?: string | null;
  /** The set handed over: it becomes the first stage's set. */
  setId?: string | null;
  /** A document in no set handed over: it becomes the first stage's current document. */
  documentId?: string | null;
}

/**
 * The project for this hand-off: the one the set (or the document in no set) is already a stage of, else a new one
 * with that set or document as its first stage, or with no stage yet (request_work, a router's own run).
 * Concurrent hand-offs of one set agree on one project (the set is unique to a stage).
 */
export async function createProject(
  db: PrismaClient,
  input: CreateProjectInput,
): Promise<{ projectId: string; created: boolean }> {
  for (let attempt = 1; ; attempt++) {
    const existing = await existingProject(db, input);
    if (existing) return { projectId: existing, created: false };
    try {
      return await db.$transaction(async (tx) => ({ projectId: await insertProject(tx, input), created: true }));
    } catch (err) {
      if (attempt < 3 && err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") continue;
      throw err;
    }
  }
}

/**
 * A project with no stage yet, inside the caller's transaction (a router's own run: the run and its project commit
 * together). Its stages come from the sets its runs make.
 */
export async function createEmptyProjectIn(
  tx: Tx,
  input: Omit<CreateProjectInput, "setId" | "documentId">,
): Promise<string> {
  return insertProject(tx, input);
}

async function existingProject(db: Db, input: CreateProjectInput): Promise<string | null> {
  if (input.setId) {
    const s = await db.stage.findUnique({ where: { setId: input.setId }, select: { projectId: true } });
    return s?.projectId ?? null;
  }
  if (input.documentId) {
    const s = await db.stage.findUnique({
      where: { currentDocumentId: input.documentId },
      select: { projectId: true },
    });
    return s?.projectId ?? null;
  }
  return null;
}

async function insertProject(tx: Tx, input: CreateProjectInput): Promise<string> {
  const workItemId = await freeIssue(tx, input);
  const project = await tx.project.create({
    data: {
      ownerId: input.ownerId,
      routerAgentId: input.routerAgentId,
      triggerKind: input.triggerKind,
      triggerRef: input.triggerRef ?? null,
      workItemId,
    },
    select: { id: true },
  });
  if (input.setId) {
    const first = await stageFor(tx, input.setId);
    await tx.stage.create({
      data: { projectId: project.id, position: 0, label: first.label, shape: first.shape, setId: input.setId },
    });
  } else if (input.documentId) {
    const doc = await tx.document.findUnique({ where: { id: input.documentId }, select: { title: true } });
    await tx.stage.create({
      data: {
        projectId: project.id,
        position: 0,
        label: doc?.title || "Untitled",
        currentDocumentId: input.documentId,
      },
    });
  }
  return project.id;
}

/**
 * The work's issue, as the project's, when no other project holds it yet (one project per issue). Section 9's ask
 * (add to that project, or start without the issue) comes with the issue rules.
 */
async function freeIssue(tx: Tx, input: CreateProjectInput): Promise<string | null> {
  const where: Prisma.WorkIssueLinkWhereInput | null = input.setId
    ? { setId: input.setId, detachedAt: null }
    : input.documentId
      ? { documentId: input.documentId, detachedAt: null }
      : null;
  if (!where) return null;
  const link = await tx.workIssueLink.findFirst({ where, orderBy: { createdAt: "asc" }, select: { workItemId: true } });
  if (!link) return null;
  const held = await tx.project.findUnique({ where: { workItemId: link.workItemId }, select: { id: true } });
  return held ? null : link.workItemId;
}

/**
 * A set's stage label and shape: its name (a plan set's is "Plan"), else its first document's title. The shape is
 * bundle, as a loose set reads (every live document counted, each reviewed on its own), so handing a set to a router
 * changes nothing in how it is reviewed; the options and single shapes come with the router's stage list.
 */
async function stageFor(db: Db, setId: string): Promise<{ label: string; shape: "bundle" }> {
  const set = await db.documentSet.findUnique({
    where: { id: setId },
    select: {
      name: true,
      ownedName: true,
      planSet: { select: { id: true } },
      documents: { orderBy: { createdAt: "asc" }, take: 1, select: { title: true } },
    },
  });
  const plan = set?.planSet != null;
  const label = set?.name ?? set?.ownedName ?? (plan ? "Plan" : set?.documents[0]?.title) ?? "Untitled";
  return { label, shape: "bundle" };
}

/** The project a run works for: its own, or the nearest run above it that has one. */
export async function projectForRun(db: Pick<Db, "run">, runId: string | null): Promise<string | null> {
  let id = runId;
  for (let i = 0; id && i < MAX_DEPTH; i++) {
    const row: { projectId: string | null; parentRunId: string | null } | null = await db.run.findUnique({
      where: { id },
      select: { projectId: true, parentRunId: true },
    });
    if (!row) return null;
    if (row.projectId) return row.projectId;
    id = row.parentRunId;
  }
  return null;
}

/**
 * A set a run inside a project made becomes the project's next stage: the router picked the next step. The stage
 * before it records `nextStageId` and `moved_on` (the model shows Moved on only while that stage is still approved).
 * Nothing happens when the run works for no project or the set is already a stage. Pass `db` a transaction to commit
 * the stage with the set.
 */
export async function addStageForRunSet(db: Db, input: { runId: string; setId: string }): Promise<string | null> {
  const projectId = await projectForRun(db, input.runId);
  if (!projectId) return null;
  if (await db.stage.findUnique({ where: { setId: input.setId }, select: { id: true } })) return null;
  const { label, shape } = await stageFor(db, input.setId);
  const last = await db.stage.findFirst({
    where: { projectId },
    orderBy: { position: "desc" },
    select: { id: true, position: true, nextStageId: true, outcome: true },
  });
  const stage = await db.stage.create({
    data: { projectId, position: last ? last.position + 1 : 0, label, shape, setId: input.setId },
    select: { id: true },
  });
  if (last && last.nextStageId === null) {
    await db.stage.update({
      where: { id: last.id },
      data: { nextStageId: stage.id, outcome: last.outcome ?? "moved_on" },
    });
  }
  return stage.id;
}

/** The project a piece of work (a set, or a document in no set) is a stage of, if any. */
export async function projectOfWork(
  db: Pick<Db, "stage">,
  work: { setId: string | null; documentId: string | null },
): Promise<string | null> {
  if (work.setId)
    return (
      (await db.stage.findUnique({ where: { setId: work.setId }, select: { projectId: true } }))?.projectId ?? null
    );
  if (work.documentId)
    return (
      (await db.stage.findUnique({ where: { currentDocumentId: work.documentId }, select: { projectId: true } }))
        ?.projectId ?? null
    );
  return null;
}
