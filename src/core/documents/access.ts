import type { PrismaClient, Document } from "#prisma";
import {
  AGENT_DOCUMENT_GRANT_MAX,
  accessFor,
  accessRank,
  agentGranteeKey,
  actsForOwner,
  atLeast,
  isLevel,
  type Acting,
} from "../grants.js";
import { parseStoredDocumentTools } from "./tools-setting.js";
import { liveAgentWhere } from "../live-agent.js";
import { routerForRun } from "../review-routing/lineage.js";
import { actsForPrincipal } from "../teams/standing.js";

/**
 * Who is asking. A principal who opened the document through a share link
 * carries that link's id: they get the higher of their own access and the
 * link's, and only on the link's document while the link is live.
 */
export type Viewer =
  | {
      kind: "principal";
      principalId: string;
      /** Every principal id the caller acts for (its own, then its Teams'); absent = just `principalId`. */
      actsFor?: readonly string[];
      operator?: boolean;
      shareLinkId?: string;
    }
  | { kind: "guest"; guestId: string; shareLinkId: string; permission: "view" | "comment" }
  | { kind: "agent"; agentId: string; runId: string };

/**
 * Agent viewers get their document actions in the agent tools (#625); every person-only path refuses them here,
 * so none can act as a person or a guest by accident.
 */
export function refuseAgentViewer(viewer: Viewer): asserts viewer is Exclude<Viewer, { kind: "agent" }> {
  if (viewer.kind === "agent") throw new Error("document_access_denied");
}

export type DocumentAccess = "none" | "read" | "comment" | "write" | "owner";
export type DocumentDb = Pick<
  PrismaClient,
  "agent" | "document" | "documentShareLink" | "resourceGrant" | "run" | "runDocumentGrant" | "stage" | "teamMember"
>;

export async function documentAccess(db: DocumentDb, documentId: string, viewer: Viewer): Promise<DocumentAccess> {
  const doc = await db.document.findUnique({
    where: { id: documentId },
    select: { id: true, ownerId: true, planSetId: true },
  });
  if (!doc) return "none";
  return accessTo(db, doc, viewer);
}

/** What a share link confers on this document: the stored link decides, never what the caller carries. */
async function linkAccess(
  db: DocumentDb,
  doc: { id: string },
  shareLinkId: string,
): Promise<"none" | "read" | "comment"> {
  const link = await db.documentShareLink.findUnique({ where: { id: shareLinkId } });
  if (!link || link.documentId !== doc.id || link.revokedAt !== null || link.expiresAt.getTime() <= Date.now()) {
    return "none";
  }
  return link.permission === "comment" ? "comment" : link.permission === "view" ? "read" : "none";
}

type AccessDoc = { id: string; ownerId: string; planSetId: string | null };

function higher(a: DocumentAccess, b: DocumentAccess): DocumentAccess {
  return accessRank("document", a) >= accessRank("document", b) ? a : b;
}

/**
 * A plan document is open to comment for the people of the agent that was triggered (PlanSet.accessAgentId,
 * docs/private spec §6): its owner and anyone with any grant on it, everyone grants included. Live, never
 * copied: losing the agent loses the plan. Never more than comment. A removed access agent (SetNull) or a
 * document outside a plan set gives nothing here.
 */
async function planAccess(db: DocumentDb, doc: AccessDoc, principalId: Acting): Promise<"none" | "comment"> {
  if (!doc.planSetId) return "none";
  const plan = await db.document.findUnique({
    where: { id: doc.id },
    select: { planSet: { select: { accessAgent: { select: { id: true, ownerId: true } } } } },
  });
  const agent = plan?.planSet?.accessAgent;
  if (!agent) return "none";
  return atLeast("agent", await accessFor(db, "agent", agent, principalId), "read") ? "comment" : "none";
}

/**
 * What a native agent may do with a document (#625). Never derived from its owner's reach: only the document
 * it is linked to (write; comment inside a plan set), agent grants (capped at comment), and the planners named
 * in its documentTools.plans (comment), the other documents of a native set it writes in (read), and, for a router,
 * the documents its own work made: the runs it started and theirs (read; #646). All are live:
 * the link counts only while the document's owner may execute the agent, and a planner only while the agent's owner
 * may execute it. No setting, or a non-native agent, means none; access "read" caps at read.
 */
export async function agentDocumentAccess(
  db: DocumentDb,
  doc: AccessDoc,
  agentId: string,
  runId?: string,
): Promise<DocumentAccess> {
  const agent = await db.agent.findUnique({
    where: liveAgentWhere({ id: agentId }),
    select: { id: true, ownerId: true, kind: true, documentTools: true },
  });
  const setting = agent?.kind === "native" ? parseStoredDocumentTools(agent.documentTools) : null;
  if (!agent || !setting) return "none";
  const full = await db.document.findUnique({
    where: { id: doc.id },
    select: { agentId: true, ownerId: true, setId: true, routerAgentId: true, planSet: { select: { agentId: true } } },
  });
  if (!full) return "none";
  let best: DocumentAccess = "none";
  // The link is good only while the document's owner still holds execute on the agent (assertNativeWriter's rule).
  if (full.agentId === agentId && (await personCanExecute(db, agent, full.ownerId))) {
    best = full.planSet ? "comment" : "write";
  }
  // A native set is one piece of work: the writer of one of its documents reads the others with the same owner,
  // while that link is good (the owner may still execute the agent).
  if (best === "none" && full.setId && !full.planSet) {
    const sibling = await db.document.findFirst({
      where: { setId: full.setId, agentId, ownerId: full.ownerId, id: { not: doc.id } },
      select: { id: true },
    });
    if (sibling && (await personCanExecute(db, agent, full.ownerId))) best = "read";
  }
  const grant = await db.resourceGrant.findUnique({
    where: {
      resourceType_resourceId_granteeKey: {
        resourceType: "document",
        resourceId: doc.id,
        granteeKey: agentGranteeKey(agentId),
      },
    },
    select: { level: true },
  });
  if (grant && isLevel("document", grant.level)) {
    const capped =
      accessRank("document", grant.level) > accessRank("document", AGENT_DOCUMENT_GRANT_MAX)
        ? AGENT_DOCUMENT_GRANT_MAX
        : grant.level;
    best = higher(best, capped);
  }
  // A named planner counts only while the agent's current owner holds execute on it.
  if (full.planSet && setting.plans.includes(full.planSet.agentId) && agent.ownerId) {
    const planner = await db.agent.findUnique({
      where: liveAgentWhere({ id: full.planSet.agentId }),
      select: { id: true, ownerId: true },
    });
    if (planner && (await personCanExecute(db, planner, agent.ownerId))) best = higher(best, "comment");
  }
  // A router (#646) reads what its work made: the document records it as its router and was created in a run tree
  // the router is at the top of (not only linked to it by its owner, link_document), while it is still a router.
  if (best === "none" && full.routerAgentId === agentId) {
    const first = await db.document.findUnique({
      where: { id: doc.id },
      select: { versions: { orderBy: { number: "asc" }, take: 1, select: { runId: true } } },
    });
    const runId = first?.versions[0]?.runId;
    if (runId && (await routerForRun(db, runId)) === agentId) best = "read";
  }
  // A routed run (#646) reads the documents its review action covers, via a grant on its run or an ancestor.
  if (runId && (await runTreeGrant(db, runId, doc.id))) best = higher(best, "read");
  // A run inside a project (#849) reads the project's stage documents that the project's owner can read, so the agents
  // a router starts for a stage can read the earlier stages without a share.
  if (best === "none" && runId && full.setId && (await projectStageRead(db, doc.id, full.setId, runId))) best = "read";
  if (setting.access === "read" && accessRank("document", best) > accessRank("document", "read")) best = "read";
  return best;
}

/**
 * Whether a run reads a document as one of its project's stage documents (#849): the document's set is a stage of the
 * project the run works for (its own, or the nearest run above it that has one), and the project's owner can read the
 * document (the rule a set's inputs follow). Live: a document leaving the project, or its owner losing read, ends it.
 */
export async function projectStageRead(
  db: DocumentDb,
  documentId: string,
  setId: string,
  runId: string,
): Promise<boolean> {
  const stage = await db.stage.findUnique({
    where: { setId },
    select: { projectId: true, project: { select: { ownerId: true } } },
  });
  if (!stage) return false;
  let id: string | null = runId;
  let projectId: string | null = null;
  for (let i = 0; id && i < 32; i++) {
    const row: { projectId: string | null; parentRunId: string | null } | null = await db.run.findUnique({
      where: { id },
      select: { projectId: true, parentRunId: true },
    });
    if (!row) break;
    if (row.projectId) {
      projectId = row.projectId;
      break;
    }
    id = row.parentRunId;
  }
  if (projectId !== stage.projectId) return false;
  return (await documentAccess(db, documentId, { kind: "principal", principalId: stage.project.ownerId })) !== "none";
}

/** A routed run's read access (#646): a grant on this run or any run above it in its tree. */
export async function runTreeGrant(
  db: Pick<PrismaClient, "run" | "runDocumentGrant">,
  runId: string,
  documentId: string,
): Promise<boolean> {
  let id: string | null = runId;
  for (let i = 0; id && i < 32; i++) {
    if (
      await db.runDocumentGrant.findUnique({
        where: { runId_documentId: { runId: id, documentId } },
        select: { id: true },
      })
    ) {
      return true;
    }
    const row: { parentRunId: string | null } | null = await db.run.findUnique({
      where: { id },
      select: { parentRunId: true },
    });
    id = row?.parentRunId ?? null;
  }
  return false;
}

/**
 * Whether `acting` can execute `agent`. Pass every principal the caller acts for (a request's actsForOf), so a
 * team-owned agent counts for its members; for a person outside a request, use personCanExecute.
 */
export async function canExecute(
  db: Pick<PrismaClient, "resourceGrant">,
  agent: { id: string; ownerId: string | null },
  acting: Acting,
): Promise<boolean> {
  return atLeast("agent", await accessFor(db, "agent", agent, acting), "execute");
}

/**
 * Whether a person can execute `agent` when the check runs outside their request (route time, a run, a stored
 * setting): their own principal plus every team they belong to, read live, so a removed member loses it at once.
 * A team principal (a team-owned document or agent) is a member of nothing and counts as itself. No person: nobody.
 */
export async function personCanExecute(
  db: Pick<PrismaClient, "resourceGrant" | "teamMember">,
  agent: { id: string; ownerId: string | null },
  principalId: string | null,
): Promise<boolean> {
  return principalId !== null && canExecute(db, agent, await actsForPrincipal(db, principalId));
}

async function accessTo(db: DocumentDb, doc: AccessDoc, viewer: Viewer): Promise<DocumentAccess> {
  if (viewer.kind === "agent") return agentDocumentAccess(db, doc, viewer.agentId, viewer.runId);
  if (viewer.kind !== "principal") return linkAccess(db, doc, viewer.shareLinkId);
  const acting = viewer.actsFor ?? viewer.principalId;
  let best: DocumentAccess = await accessFor(db, "document", doc, acting, {
    operator: viewer.operator,
  });
  if (viewer.shareLinkId) best = higher(best, await linkAccess(db, doc, viewer.shareLinkId));
  // The person who asked a router that makes no project reads what its work wrote (router-project.ts).
  if (best === "none" && (await askedFor(db, doc.id, acting))) best = "read";
  // The plan lookup runs only for plan documents, and only when the cheaper checks gave less than comment.
  if (accessRank("document", best) < accessRank("document", "comment")) {
    best = higher(best, await planAccess(db, doc, acting));
  }
  return best;
}

/**
 * Whether `acting` asked for this document: request_work to a router that makes no project, whose run tree wrote it
 * in a set (DocumentSet.requestedById; a plan's shared set for a plan document) or in no set (Document.requestedById).
 */
async function askedFor(db: DocumentDb, documentId: string, acting: Acting): Promise<boolean> {
  const row = await db.document.findUnique({
    where: { id: documentId },
    select: {
      requestedById: true,
      set: { select: { requestedById: true } },
      planSet: { select: { set: { select: { requestedById: true } } } },
    },
  });
  if (!row) return false;
  return [row.requestedById, row.set?.requestedById, row.planSet?.set?.requestedById].some((id) =>
    actsForOwner(acting, id ?? null),
  );
}

export async function requireDocumentAccess(
  db: DocumentDb,
  documentId: string,
  viewer: Viewer,
  need: "read" | "comment" | "write" | "owner",
): Promise<Document> {
  const doc = await db.document.findUnique({ where: { id: documentId } });
  if (!doc) throw new Error("document_not_found");
  const access = await accessTo(db, doc, viewer);
  if (access === "none") throw new Error("document_not_found");
  if (!atLeast("document", access, need)) throw new Error("document_access_denied");
  return doc;
}
