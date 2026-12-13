/**
 * Pinned documents on a project: the documents people (or the project's router) keep at the top of the project's
 * page and its card, such as the chosen proposal or a product decision.
 *
 * A pin is display only: a `ProjectPin` row, at most MAX_PINS_PER_PROJECT per project, in the order pinned. It
 * changes no state, records no review event and is never routed. The document must be in a set that is one of the
 * project's stages, or one of its child projects' stages (`project_pin_not_linked`).
 *
 * Who pins: a person with write access to the document, or an agent run working for the project (its router's run,
 * or one below it: projects/create.ts projectForRun) that can read the document. Any other agent gets
 * `document_review_forbidden`; a guest never pins. Unpinning a document that is not pinned succeeds and changes
 * nothing. A pin or an unpin sends the document's id-only `review` event (documents/events.ts), so open pages refetch.
 *
 * Secrets: a pin's note is redacted by exact value against every agent in the project, and against the pinning
 * run's own agent, which may have written nothing in the project (actions.ts storedReason), before it is stored. A note, a title and a name are text people or agents wrote: MCP lifts them out of its
 * structure (mcp/tools/work.ts). Errors are codes. Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { requireDocumentAccess, type Viewer } from "../documents/access.js";
import { principalNames } from "../documents/comments.js";
import { notifyDocumentChange } from "../documents/events.js";
import { documentPlacements } from "../states/load.js";
import { documentListWords } from "../states/words.js";
import { liveAgentNames } from "../work/loader.js";
import { storedReason } from "./actions.js";
import { projectForRun } from "./create.js";

/** At most this many pins on one project (`project_pin_limit`). */
export const MAX_PINS_PER_PROJECT = 10;
/** The longest note, in characters. */
export const MAX_PIN_NOTE_CHARS = 500;

type Cipher = Parameters<typeof storedReason>[1];

/** A pinned document as the project's page, card and MCP show it: ids, its title and state words, who, why. */
export interface PinnedDocument {
  documentId: string;
  title: string;
  kind: "document" | "design";
  /** Its state words (states/words.ts documentListWords). */
  words: string;
  /** The person's display name, or the agent's name for a run's pin: text, as written. */
  pinnedBy: string;
  /** Why it is pinned (redacted before it was stored), or null. */
  note: string | null;
  pagePath: string;
}

const refuse = (code: string): never => {
  throw new Error(code);
};

/** The sets a document may be pinned from: the project's stages' sets, and its child projects' stages' sets. */
async function projectSetIds(db: PrismaClient, projectIds: readonly string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>(projectIds.map((id) => [id, new Set<string>()]));
  if (projectIds.length === 0) return out;
  const stages = await db.stage.findMany({
    where: {
      setId: { not: null },
      OR: [{ projectId: { in: [...projectIds] } }, { project: { parentProjectId: { in: [...projectIds] } } }],
    },
    select: { setId: true, projectId: true, project: { select: { parentProjectId: true } } },
  });
  for (const s of stages) {
    out.get(s.projectId)?.add(s.setId as string);
    if (s.project.parentProjectId) out.get(s.project.parentProjectId)?.add(s.setId as string);
  }
  return out;
}

/** Who may pin or unpin this document on this project. */
async function authorize(db: PrismaClient, projectId: string, documentId: string, viewer: Viewer): Promise<void> {
  if (viewer.kind === "guest") return refuse("document_review_forbidden");
  // Read first: no access at all is document_not_found, as everywhere.
  await requireDocumentAccess(db, documentId, viewer, "read");
  if (viewer.kind === "principal") {
    await requireDocumentAccess(db, documentId, viewer, "write");
    return;
  }
  if ((await projectForRun(db, viewer.runId)) !== projectId) refuse("document_review_forbidden");
}

/**
 * Pins (`pinned: true`) or unpins a document on a project. Returns whether it is pinned now. Refusals:
 * `work_not_found` (no such project), `document_not_found` / `document_access_denied`, `document_review_forbidden`,
 * `project_pin_not_linked`, `project_pin_limit`.
 */
export async function pinDocument(
  db: PrismaClient,
  cipher: Cipher,
  input: { projectId: string; documentId: string; pinned: boolean; note?: string | null; viewer: Viewer },
): Promise<{ projectId: string; documentId: string; pinned: boolean }> {
  const { projectId, documentId, viewer } = input;
  const project = await db.project.findUnique({ where: { id: projectId }, select: { id: true } });
  if (!project) return refuse("work_not_found");
  await authorize(db, projectId, documentId, viewer);

  if (!input.pinned) {
    const { count } = await db.projectPin.deleteMany({ where: { projectId, documentId } });
    if (count > 0) await notifyDocumentChange(db, documentId, "review");
    return { projectId, documentId, pinned: false };
  }

  const doc = await db.document.findUniqueOrThrow({ where: { id: documentId }, select: { setId: true } });
  const sets = (await projectSetIds(db, [projectId])).get(projectId) as Set<string>;
  if (!doc.setId || !sets.has(doc.setId)) return refuse("project_pin_not_linked");
  const note =
    input.note === undefined || input.note === null
      ? null
      : await storedReason(
          db,
          cipher,
          projectId,
          input.note.slice(0, MAX_PIN_NOTE_CHARS),
          viewer.kind === "agent" ? [viewer.agentId] : [],
        );

  await db.$transaction(async (tx) => {
    // One pin at a time per project: the count and the position below cannot race.
    await tx.$queryRaw`SELECT "id" FROM "Project" WHERE "id" = ${projectId} FOR UPDATE`;
    const existing = await tx.projectPin.findUnique({ where: { projectId_documentId: { projectId, documentId } } });
    if (existing) {
      if (note !== null && note !== existing.note)
        await tx.projectPin.update({ where: { id: existing.id }, data: { note } });
      return;
    }
    const pins = await tx.projectPin.aggregate({
      where: { projectId },
      _count: { _all: true },
      _max: { position: true },
    });
    if (pins._count._all >= MAX_PINS_PER_PROJECT) refuse("project_pin_limit");
    await tx.projectPin.create({
      data: {
        projectId,
        documentId,
        position: (pins._max.position ?? -1) + 1,
        note,
        ...(viewer.kind === "principal" ? { pinnedByPrincipalId: viewer.principalId } : {}),
        ...(viewer.kind === "agent" ? { pinnedByRunId: viewer.runId } : {}),
      },
    });
  });
  await notifyDocumentChange(db, documentId, "review");
  return { projectId, documentId, pinned: true };
}

/**
 * Each project's pins in pin order, for a viewer who reads `readable` (the documents of their Work rows): only the
 * documents they can read that are still in the project's (or a child project's) stages. Archived ones stay, in
 * their own words.
 */
export async function pinsFor(
  db: PrismaClient,
  projectIds: readonly string[],
  readable: ReadonlySet<string>,
): Promise<Map<string, PinnedDocument[]>> {
  const out = new Map<string, PinnedDocument[]>(projectIds.map((id) => [id, []]));
  if (projectIds.length === 0) return out;
  const pins = await db.projectPin.findMany({
    where: { projectId: { in: [...projectIds] } },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    select: {
      projectId: true,
      documentId: true,
      note: true,
      pinnedByPrincipalId: true,
      pinnedByRunId: true,
      document: {
        select: {
          title: true,
          kind: true,
          reviewState: true,
          setId: true,
          option: true,
          planSetId: true,
          currentVersion: { select: { number: true } },
        },
      },
    },
  });
  if (pins.length === 0) return out;
  const sets = await projectSetIds(db, projectIds);
  const shown = pins.filter(
    (p) => readable.has(p.documentId) && p.document.setId !== null && !!sets.get(p.projectId)?.has(p.document.setId),
  );
  const runIds = [...new Set(shown.flatMap((p) => (p.pinnedByRunId ? [p.pinnedByRunId] : [])))];
  const runs = runIds.length
    ? await db.run.findMany({ where: { id: { in: runIds } }, select: { id: true, agentId: true } })
    : [];
  const [people, agents] = await Promise.all([
    principalNames(
      db,
      shown.flatMap((p) => (p.pinnedByPrincipalId ? [p.pinnedByPrincipalId] : [])),
    ),
    liveAgentNames(
      db,
      runs.map((r) => r.agentId),
    ),
  ]);
  const agentOfRun = new Map(runs.map((r) => [r.id, agents.get(r.agentId) ?? null]));
  const placed = await documentPlacements(
    db,
    shown.map((p) => p.documentId),
  );
  for (const p of shown) {
    const by =
      (p.pinnedByRunId ? agentOfRun.get(p.pinnedByRunId) : null) ??
      (p.pinnedByPrincipalId ? people.get(p.pinnedByPrincipalId) : null) ??
      "someone";
    out.get(p.projectId)?.push({
      documentId: p.documentId,
      title: p.document.title,
      kind: p.document.kind === "design" ? "design" : "document",
      words: documentListWords({
        reviewState: p.document.reviewState,
        version: p.document.currentVersion?.number ?? 1,
        option: p.document.option !== null || p.document.planSetId !== null,
        ...placed.get(p.documentId),
      }),
      pinnedBy: by,
      note: p.note,
      pagePath: `/d/${p.documentId}`,
    });
  }
  return out;
}
