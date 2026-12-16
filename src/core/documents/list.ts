import type { Prisma, PrismaClient } from "#prisma";
import { agentGranteeKey, grantedIds, ownedByWhere, type Acting } from "../grants.js";
import { agentDocumentAccess } from "./access.js";
import { parseStoredDocumentTools } from "./tools-setting.js";
import { isReviewState, type ReviewState } from "./review-state.js";
import { liveAgentWhere } from "../live-agent.js";

export interface ListedDocument {
  id: string;
  title: string;
  kind: "document" | "design";
  ownerId: string;
  agentId: string | null;
  agentName: string | null;
  repository: string | null;
  path: string | null;
  updatedAt: Date;
  latestVersion: number;
  reviewState: ReviewState;
  /** People may not edit it on the page (setReadOnly). */
  readOnly: boolean;
}

export interface AgentListedDocument extends ListedDocument {
  access: "read" | "comment" | "write";
  /** The native set it is in (null outside one, and for plan documents). */
  set: { id: string; name: string | null } | null;
  option: string | null;
}

const LISTED_SELECT = {
  id: true,
  title: true,
  kind: true,
  ownerId: true,
  agentId: true,
  agent: { select: { name: true } },
  repository: true,
  path: true,
  updatedAt: true,
  reviewState: true,
  readOnly: true,
  currentVersion: { select: { number: true } },
} satisfies Prisma.DocumentSelect;

function toListed(d: Prisma.DocumentGetPayload<{ select: typeof LISTED_SELECT }>): ListedDocument {
  return {
    id: d.id,
    title: d.title,
    kind: d.kind === "design" ? "design" : "document",
    ownerId: d.ownerId,
    agentId: d.agentId,
    agentName: d.agent?.name ?? null,
    repository: d.repository,
    path: d.path,
    updatedAt: d.updatedAt,
    latestVersion: d.currentVersion?.number ?? 0,
    reviewState: isReviewState(d.reviewState) ? d.reviewState : "draft",
    readOnly: d.readOnly,
  };
}

/** Documents `acting` asked for through request_work to a router that makes no project (access.ts askedFor). */
function askedForWhere(acting: Acting): Prisma.DocumentWhereInput[] {
  const { ownerId: requestedById } = ownedByWhere(acting);
  return [{ requestedById }, { set: { requestedById } }, { planSet: { set: { requestedById } } }];
}

/**
 * The documents and designs `principalId` owns or was granted read access to, newest first, at most
 * `limit`. One query for every caller (MCP list_documents, the Viewer's /admin/api/documents). It lists
 * ownership and grants only: the operator bypass that accessFor gives admins does not widen it.
 * Plan documents count too when the principal owns or holds any grant on their plan set's access agent
 * (the rule access.ts applies per document); `ownedOnly` leaves them out. `planNumber` keeps only the
 * documents of plan sets with that number. Titles of agent-linked documents were redacted when written.
 */
export async function listDocumentsFor(
  db: PrismaClient,
  principalId: Acting,
  opts: {
    ownedOnly?: boolean;
    agentId?: string;
    repository?: string;
    planNumber?: number;
    /** Only the documents linked to this issue, or whose set is. */
    issue?: { provider: string; key: string };
    limit: number;
  },
): Promise<{ rows: ListedDocument[]; truncated: boolean }> {
  const granted = opts.ownedOnly ? [] : await grantedIds(db, "document", principalId, "read");
  const viaAgent = opts.ownedOnly ? [] : await grantedIds(db, "agent", principalId, "read");
  const owned = ownedByWhere(principalId);
  const found = await db.document.findMany({
    where: {
      OR: [
        owned,
        { id: { in: granted } },
        ...(opts.ownedOnly ? [] : [{ planSet: { accessAgent: { OR: [owned, { id: { in: viaAgent } }] } } }]),
        // What the principal asked a router that makes no project for (router-project.ts; access.ts askedFor).
        ...(opts.ownedOnly ? [] : askedForWhere(principalId)),
      ],
      ...(opts.agentId !== undefined ? { agentId: opts.agentId } : {}),
      ...(opts.repository !== undefined ? { repository: opts.repository } : {}),
      ...(opts.planNumber !== undefined ? { planSet: { number: opts.planNumber } } : {}),
      ...(opts.issue
        ? (() => {
            const item = { provider: opts.issue.provider, key: opts.issue.key };
            const live = { detachedAt: null, pending: false, workItem: item };
            // A project's stage is on the project's issue (spec section 9).
            const project = { project: { workItem: item } };
            return {
              AND: [
                {
                  OR: [
                    { workIssueLinks: { some: live } },
                    { set: { workIssueLinks: { some: live } } },
                    { set: { stage: project } },
                    { setId: null, currentOfStage: project },
                  ],
                },
              ] satisfies Prisma.DocumentWhereInput[],
            };
          })()
        : {}),
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    take: opts.limit + 1,
    select: LISTED_SELECT,
  });
  return {
    rows: found.slice(0, opts.limit).map(toListed),
    truncated: found.length > opts.limit,
  };
}

/**
 * What a native agent can reach (#625): the documents linked to it, those granted to it, the plan
 * documents of the planners named in its documentTools.plans, and for a router the documents its work made (#646),
 * each with the access the agent really has (never its owner's) and its native set. Newest first, at most `limit`;
 * a document the agent cannot read is left out. `set` keeps only the documents of native sets with that id or name.
 */
export async function listDocumentsForAgent(
  db: PrismaClient,
  agentId: string,
  opts: { limit: number; set?: string },
): Promise<{ rows: AgentListedDocument[]; truncated: boolean }> {
  const agent = await db.agent.findUnique({
    where: liveAgentWhere({ id: agentId }),
    select: { kind: true, documentTools: true },
  });
  const setting = agent?.kind === "native" ? parseStoredDocumentTools(agent.documentTools) : null;
  if (!setting) return { rows: [], truncated: false };
  const grants = await db.resourceGrant.findMany({
    where: { resourceType: "document", granteeKey: agentGranteeKey(agentId) },
    select: { resourceId: true },
  });
  const where: Prisma.DocumentWhereInput = {
    OR: [
      { agentId },
      { id: { in: grants.map((g) => g.resourceId) } },
      // The other documents of the native sets it writes in (agentDocumentAccess checks each one).
      { set: { documents: { some: { agentId } } }, planSetId: null },
      ...(setting.plans.length ? [{ planSet: { agentId: { in: setting.plans } } }] : []),
      // What a router's work made (agentDocumentAccess checks it was its own run tree).
      { routerAgentId: agentId },
    ],
    ...(opts.set !== undefined ? { planSetId: null, set: { OR: [{ id: opts.set }, { name: opts.set }] } } : {}),
  };
  const rows: AgentListedDocument[] = [];
  const pageSize = opts.limit + 1;
  // Access is computed per row, so a row the agent cannot read is skipped and the next page fills its place.
  for (let cursor: string | undefined; rows.length < pageSize;) {
    const page = await db.document.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: pageSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { ...LISTED_SELECT, planSetId: true, option: true, set: { select: { id: true, name: true } } },
    });
    for (const d of page) {
      const access = await agentDocumentAccess(db, { id: d.id, ownerId: d.ownerId, planSetId: d.planSetId }, agentId);
      if (access === "read" || access === "comment" || access === "write") {
        // A native set only: a plan's shared set is its plan, not a set the agent names.
        const set = d.set && !d.planSetId ? { id: d.set.id, name: d.set.name } : null;
        rows.push({ ...toListed(d), access, set, option: set ? d.option : null });
      }
      if (rows.length >= pageSize) break;
    }
    if (page.length < pageSize) break;
    cursor = page[page.length - 1].id;
  }
  return { rows: rows.slice(0, opts.limit), truncated: rows.length > opts.limit };
}
