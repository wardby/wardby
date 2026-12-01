/**
 * Rule 2 of the work index (spec §1): a ticket a run created with jira_create_issue. The key comes from the tool's
 * result (control-plane data), never from model text. A run with no issue yet takes the new ticket: it gets an
 * attribution (`created_ticket`, so later runs below it inherit it) and its sets link to it (`created_ticket`), then
 * along their Inputs (rule 3). A run that already has an issue keeps it, and so do its sets. Either way, each
 * document the ticket's text links by page path (`/d/<id>`) that the run can read, and that is not already on the
 * ticket through its set, gets its own document-level link to the ticket (a story document and its story ticket,
 * while the stories set stays on the epic).
 * Ids and codes only: nothing here logs the ticket's text, title or the tracker's responses.
 */
import type { PrismaClient } from "#prisma";
import type { IssueTrackerRegistry } from "../../providers/issue-tracker/types.js";
import { RESPONSE_PATH_SNAPSHOT_BUDGET, resolveWorkItem, upsertWorkItemFor } from "../attribution.js";
import { agentDocumentAccess } from "../documents/access.js";
import { linkedDocumentIds } from "../documents/set-inputs.js";
import { logger } from "../logger.js";
import { issueOfRun, issuesOfDocument, joinInputsChain, linkWork, workLinkErrorCode } from "./issue-links.js";

const log = logger.child({ module: "work-created-tickets" });

/** The run's issue, else its parent's (the issue it would have inherited at start). */
async function issueOfRunOrParent(db: PrismaClient, runId: string): Promise<string | null> {
  const own = await issueOfRun(db, runId);
  if (own) return own;
  const run = await db.run.findUnique({ where: { id: runId }, select: { parentRunId: true } });
  return run?.parentRunId ? issueOfRun(db, run.parentRunId) : null;
}

/** The sets a run made: those it created, and those of documents whose version 1 it wrote. Without repeats. */
export async function setsOfRun(db: PrismaClient, runId: string): Promise<string[]> {
  const created = await db.documentSet.findMany({
    where: { createdByRunId: runId },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  const docs = await db.document.findMany({
    where: { setId: { not: null }, versions: { some: { number: 1, runId } } },
    orderBy: { createdAt: "asc" },
    select: { setId: true },
  });
  const ids: string[] = [];
  for (const id of [...created.map((r) => r.id), ...docs.map((d) => d.setId)]) {
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * Records a ticket the run created (rule 2). Never throws: a failure is logged by ids and a code only, so it never
 * fails the create.
 */
export async function recordCreatedTicket(
  db: PrismaClient,
  trackers: IssueTrackerRegistry | undefined,
  input: { runId: string; agentId: string; provider: "jira"; key: string; text: string },
): Promise<void> {
  try {
    const item = await resolveWorkItem(db, trackers, input.provider, input.key, RESPONSE_PATH_SNAPSHOT_BUDGET);
    const workItemId = await db.$transaction((tx) => upsertWorkItemFor(tx, item, new Date()));
    if (!(await issueOfRunOrParent(db, input.runId))) {
      const stored = await db.workItem.findUnique({ where: { id: workItemId }, select: { parentKey: true } });
      // skipDuplicates: a concurrent attribution of the same run wins; an existing one is never overwritten.
      const { count } = await db.runAttribution.createMany({
        data: [{ runId: input.runId, workItemId, parentKeyAtRun: stored?.parentKey ?? null, source: "created_ticket" }],
        skipDuplicates: true,
      });
      if (count > 0) {
        for (const setId of await setsOfRun(db, input.runId)) {
          const linked = await linkWork(db, { setId }, workItemId, "created_ticket", { runId: input.runId });
          // A set that gets an issue carries it along its Inputs (rule 3).
          if (linked === "linked") await joinInputsChain(db, setId, workItemId);
        }
      }
    }
    for (const documentId of linkedDocumentIds({ format: "markdown", markdown: input.text })) {
      // Already on this ticket through its set (or its own link): nothing to add.
      if ((await issuesOfDocument(db, documentId)).includes(workItemId)) continue;
      const doc = await db.document.findUnique({
        where: { id: documentId },
        select: { id: true, ownerId: true, planSetId: true },
      });
      if (!doc) continue;
      if ((await agentDocumentAccess(db, doc, input.agentId, input.runId)) === "none") continue;
      await linkWork(db, { documentId }, workItemId, "created_ticket", { runId: input.runId });
    }
  } catch (err) {
    log.warn({ runId: input.runId, code: workLinkErrorCode(err) }, "created ticket not recorded");
  }
}
