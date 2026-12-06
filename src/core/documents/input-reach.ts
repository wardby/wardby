/**
 * What a document's own agent may read of its Inputs (#721 R6-7). A stage's first run is started by its router and
 * reads the documents the router's action covers through the run tree (access.ts runTreeGrant). A later run of the
 * same agent on that document, started by a person ("Send to <agent>", a reconcile, a rewrite), has no parent run, so
 * without its own grant it could not open the Inputs its document is built on: it saw document_not_found, and its
 * answer left them out.
 *
 * runInputGrantIds: the document ids such a run is granted read on. Exactly the document's Inputs (readableInputs below: its set's Inputs rail, or a lone document's own links) that its owner reads (the router hook's
 * rule for a router run) and that the person who started the run reads too, so an agent never opens for a sender
 * something the sender could not open themselves. Never the document's other links, never anything else.
 *
 * inputsAgentCouldNotOpen: for the page and get_document, the Inputs the viewer reads that the newest run of the
 * document's agent on it (a version it wrote, or threads sent to it) could not open, with the agent's name. Computed
 * when read from that run's access (access.ts agentDocumentAccess), so it covers every cause: no grant, the agent's
 * document tools off, the owner's access gone.
 *
 * Output: ids, titles the viewer reads, and an agent name. Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { agentDocumentAccess, documentAccess, type Viewer } from "./access.js";
import { readableOptionSet, readablePlanSet, readableSetInputs, type SetInputView } from "../plans/set-view.js";
import { liveAgentWhere } from "../live-agent.js";

/** The inputs of `documentId` that `viewer` can read: the Inputs rail's list for its set, else its own links. */
export async function readableInputs(db: PrismaClient, documentId: string, viewer: Viewer): Promise<SetInputView[]> {
  if (viewer.kind === "guest") return [];
  const doc = await db.document.findUnique({ where: { id: documentId }, select: { planSetId: true, setId: true } });
  if (!doc) return [];
  // The rail's members: the set's open documents the viewer reads (web/api.ts barInputs); a lone document is its own.
  const set = doc.planSetId
    ? await readablePlanSet(db, doc.planSetId, viewer)
    : doc.setId
      ? await readableOptionSet(db, doc.setId, viewer)
      : null;
  const members = set ? set.documents.filter((d) => !d.removed).map((d) => d.id) : [documentId];
  return readableSetInputs(db, members.includes(documentId) ? members : [...members, documentId], viewer);
}

/** The ids a run of `documentId`'s agent started by `sender` is granted read on: its Inputs both owner and sender read. */
export async function runInputGrantIds(
  db: PrismaClient,
  input: { documentId: string; ownerId: string; sender: Viewer },
): Promise<string[]> {
  const inputs = await readableInputs(db, input.documentId, { kind: "principal", principalId: input.ownerId });
  const out: string[] = [];
  for (const i of inputs) {
    if (i.id === input.documentId) continue;
    if ((await documentAccess(db, i.id, input.sender)) !== "none") out.push(i.id);
  }
  return out;
}

export interface InputsNotOpened {
  /** The document's agent, whose newest run on it could not open them. */
  agent: string;
  /** The Inputs it could not open that the viewer reads (titles as the viewer sees them). */
  inputs: { id: string; title: string }[];
}

/**
 * The viewer's readable Inputs of `documentId` that the newest run of its agent on it could not open; null when there
 * are none, when it has no native agent with document tools, or before any such run. Never for a share-link guest.
 */
export async function inputsAgentCouldNotOpen(
  db: PrismaClient,
  documentId: string,
  viewer: Viewer,
): Promise<InputsNotOpened | null> {
  if (viewer.kind !== "principal") return null;
  const doc = await db.document.findUnique({ where: { id: documentId }, select: { agentId: true } });
  if (!doc?.agentId) return null;
  const agent = await db.agent.findUnique({
    where: liveAgentWhere({ id: doc.agentId }),
    select: { name: true, kind: true, documentTools: true },
  });
  if (!agent || agent.kind !== "native" || agent.documentTools === null) return null;
  const runId = await newestRunOn(db, documentId, doc.agentId);
  if (!runId) return null;
  const inputs = await readableInputs(db, documentId, viewer);
  const missed: { id: string; title: string }[] = [];
  for (const i of inputs) {
    if (i.id === documentId) continue;
    const row = await db.document.findUnique({
      where: { id: i.id },
      select: { id: true, ownerId: true, planSetId: true },
    });
    if (!row) continue;
    if ((await agentDocumentAccess(db, row, doc.agentId, runId)) === "none") missed.push({ id: i.id, title: i.title });
  }
  return missed.length ? { agent: agent.name, inputs: missed } : null;
}

/** The newest run of `agentId` that wrote a version of the document or was sent its threads. */
async function newestRunOn(db: PrismaClient, documentId: string, agentId: string): Promise<string | null> {
  const [versions, threads] = await Promise.all([
    db.documentVersion.findMany({
      where: { documentId, runId: { not: null } },
      select: { runId: true },
    }),
    db.commentThread.findMany({
      where: { documentId, sentRunId: { not: null } },
      select: { sentRunId: true },
    }),
  ]);
  const ids = [
    ...new Set([...versions.map((v) => v.runId), ...threads.map((t) => t.sentRunId)].filter((x): x is string => !!x)),
  ];
  if (ids.length === 0) return null;
  const run = await db.run.findFirst({
    where: { id: { in: ids }, agentId },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    select: { id: true },
  });
  return run?.id ?? null;
}
