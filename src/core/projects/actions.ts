/**
 * The owner's actions on a project (spec sections 5, 6 and 13): Stop, Mark done, Park, Change date, Unpark and
 * Reopen. Only the project's owner (or someone acting for the owning Team): project_owner_only, or work_not_found to
 * anyone who cannot read any of its stages' documents (issue.ts requireProjectOwnerById).
 *
 * | Action      | From         | Stores                                                                       |
 * | ----------- | ------------ | ---------------------------------------------------------------------------- |
 * | stop        | open, parked | state ended, endKind stopped, endReason, endedById, endedAt; stage ended     |
 * | mark_done   | open, parked | the same with endKind marked_done and no reason                               |
 * | park        | open         | state parked, parkedUntil (optional), parkedById                              |
 * | change_date | parked       | parkedUntil                                                                   |
 * | unpark      | parked       | state open; parkedUntil and parkedById cleared                                |
 * | reopen      | done, ended  | state open; the end fields cleared, and the stages' `ended` outcome cleared   |
 *
 * Anything else is project_action_invalid; arguments that do not fit the action are invalid_request. The state
 * change is one conditional update, so two owners acting at once cannot both succeed from the same state.
 *
 * Secrets (CLAUDE.md "Secrets never leave their boundary"): the end reason is text a person wrote. It is redacted by
 * exact value (the shared redactor) against the secret values of every agent in the project (its router, and the
 * agents of its stages' sets and documents) before it is stored; reading the values failing fails the action. It is
 * shown only to people who can read the project (the document page's stage line, get_project / list_projects, which
 * wrap it as untrusted text). Results and errors here are ids, enums, dates and fixed codes: never the reason.
 * Nothing here logs.
 */
import type { Prisma, PrismaClient } from "#prisma";
import { documentSecretValues } from "../documents/redact.js";
import { redactExactSecretValues } from "../secret-spans.js";
import type { ProjectState } from "../states/model.js";
import { workViewer, type WorkWho } from "../work/loader.js";
import { runReviewActionHook } from "../documents/review-hooks.js";
import { requireProjectOwnerById } from "./issue.js";

export const PROJECT_ACTION_KINDS = ["stop", "mark_done", "park", "change_date", "unpark", "reopen"] as const;
export type ProjectActionKind = (typeof PROJECT_ACTION_KINDS)[number];

/** The longest end reason, in characters. */
export const MAX_END_REASON_CHARS = 500;
/** How far ahead a park date may be. */
export const MAX_PARK_MS = 365 * 24 * 60 * 60 * 1000;

/** The states each action starts from. */
const FROM: Record<ProjectActionKind, ProjectState[]> = {
  stop: ["open", "parked"],
  mark_done: ["open", "parked"],
  park: ["open"],
  change_date: ["parked"],
  unpark: ["parked"],
  reopen: ["done", "ended"],
};

type Cipher = Parameters<typeof documentSecretValues>[1];

export interface ProjectActionInput {
  projectId: string;
  action: ProjectActionKind;
  /** Stop only: why, at most 500 characters. Blank is no reason. */
  reason?: string | null;
  /** Park (optional) and Change date (required): when it comes back to the owner. Future, at most a year away. */
  until?: Date | null;
  who: WorkWho;
  now?: Date;
}

export interface ProjectActionResult {
  projectId: string;
  state: ProjectState;
  parkedUntil: Date | null;
  endKind: "stopped" | "marked_done" | null;
  endedAt: Date | null;
}

export const isProjectActionKind = (v: unknown): v is ProjectActionKind =>
  typeof v === "string" && (PROJECT_ACTION_KINDS as readonly string[]).includes(v);

/**
 * What is wrong with the arguments for this action, in fixed words (no argument value), or null when they fit. The
 * surfaces call it to answer invalid_request with these words; updateProject checks it again.
 */
export function projectActionArgsProblem(
  input: { action: ProjectActionKind; reason?: string | null; until?: Date | null },
  now: Date = new Date(),
): string | null {
  const hasReason = input.reason !== undefined && input.reason !== null;
  const hasUntil = input.until !== undefined && input.until !== null;
  if (hasReason && input.action !== "stop") return "reason is only for stop";
  if (hasReason && (input.reason as string).length > MAX_END_REASON_CHARS) {
    return `reason is at most ${MAX_END_REASON_CHARS} characters`;
  }
  if (hasUntil && input.action !== "park" && input.action !== "change_date") {
    return "until is only for park and change_date";
  }
  if (!hasUntil && input.action === "change_date") return "change_date needs until";
  if (hasUntil) {
    const t = (input.until as Date).getTime();
    if (Number.isNaN(t)) return "until must be a date";
    if (t <= now.getTime()) return "until must be in the future";
    if (t > now.getTime() + MAX_PARK_MS) return "until must be at most a year away";
  }
  return null;
}

/** Every agent in the project: its router, and the agents of its stages' sets and documents. */
async function projectAgentIds(db: PrismaClient, projectId: string): Promise<string[]> {
  const project = await db.project.findUniqueOrThrow({
    where: { id: projectId },
    select: {
      routerAgentId: true,
      stages: {
        select: {
          currentDocument: { select: { agentId: true } },
          set: { select: { agentId: true, documents: { select: { agentId: true } } } },
        },
      },
    },
  });
  const ids = new Set<string>();
  if (project.routerAgentId) ids.add(project.routerAgentId);
  for (const s of project.stages) {
    if (s.currentDocument?.agentId) ids.add(s.currentDocument.agentId);
    if (s.set?.agentId) ids.add(s.set.agentId);
    for (const d of s.set?.documents ?? []) if (d.agentId) ids.add(d.agentId);
  }
  return [...ids];
}

/** The reason as stored: trimmed, blank as none, redacted against every agent in the project. */
async function storedReason(
  db: PrismaClient,
  cipher: Cipher,
  projectId: string,
  reason: string | null | undefined,
): Promise<string | null> {
  const text = reason?.trim() ?? "";
  if (text === "") return null;
  const values: string[] = [];
  for (const agentId of await projectAgentIds(db, projectId)) {
    values.push(...(await documentSecretValues(db, cipher, agentId)));
  }
  return redactExactSecretValues(text, values);
}

/** One owner action on a project. */
export async function updateProject(
  db: PrismaClient,
  cipher: Cipher,
  input: ProjectActionInput,
): Promise<ProjectActionResult> {
  const now = input.now ?? new Date();
  if (!isProjectActionKind(input.action) || projectActionArgsProblem(input, now) !== null) {
    throw new Error("invalid_request");
  }
  const project = await requireProjectOwnerById(db, input.projectId, input.who);
  const principalId = workViewer(input.who).principalId;
  const reason = input.action === "stop" ? await storedReason(db, cipher, project.id, input.reason) : null;
  const until = input.until ?? null;

  const ending = input.action === "stop" || input.action === "mark_done";
  const data = ending
    ? {
        state: "ended",
        endKind: input.action === "stop" ? "stopped" : "marked_done",
        endReason: reason,
        endedById: principalId,
        endedAt: now,
        parkedUntil: null,
        parkedById: null,
      }
    : input.action === "park"
      ? { state: "parked", parkedUntil: until, parkedById: principalId }
      : input.action === "change_date"
        ? { parkedUntil: until }
        : input.action === "unpark"
          ? { state: "open", parkedUntil: null, parkedById: null }
          : { state: "open", endKind: null, endReason: null, endedById: null, endedAt: null };

  const result = await db.$transaction(async (tx): Promise<ProjectActionResult> => {
    const changed = await tx.project.updateMany({
      where: { id: project.id, state: { in: FROM[input.action] } },
      data,
    });
    if (changed.count === 0) throw new Error("project_action_invalid");
    if (ending) {
      // The current stage (the newest one still open) ends with the project; stages already closed keep theirs.
      const current = await tx.stage.findFirst({
        where: { projectId: project.id, outcome: null },
        orderBy: { position: "desc" },
        select: { id: true },
      });
      if (current) await tx.stage.update({ where: { id: current.id }, data: { outcome: "ended" } });
    } else if (input.action === "reopen") {
      // History is kept: documents, versions and other outcomes stay; only the ending is undone.
      await tx.stage.updateMany({ where: { projectId: project.id, outcome: "ended" }, data: { outcome: null } });
    }
    const after = await tx.project.findUniqueOrThrow({
      where: { id: project.id },
      select: { state: true, parkedUntil: true, endKind: true, endedAt: true },
    });
    return {
      projectId: project.id,
      state: after.state as ProjectState,
      parkedUntil: after.parkedUntil,
      endKind: after.endKind === "stopped" || after.endKind === "marked_done" ? after.endKind : null,
      endedAt: after.endedAt,
    };
  });
  if (input.action === "unpark" || input.action === "reopen") await routeHeldAction(db, project.id);
  return result;
}

/**
 * The review action that routing skipped while the project was closed (review-routing/hook.ts routes nothing then,
 * and claims no job), routed now that it is open again: the newest review event on the project's documents with no
 * router job, made after the last one routed. One is enough: the router reads the work as it is now, so a stage
 * approved while parked gets its "picking next step" run instead of waiting for the next review action.
 */
export async function routeHeldAction(db: PrismaClient, projectId: string): Promise<void> {
  const stages = await db.stage.findMany({ where: { projectId }, select: { setId: true, currentDocumentId: true } });
  const setIds = stages.flatMap((s) => (s.setId ? [s.setId] : []));
  const loneIds = stages.flatMap((s) => (!s.setId && s.currentDocumentId ? [s.currentDocumentId] : []));
  if (setIds.length + loneIds.length === 0) return;
  const docs = await db.document.findMany({
    where: { OR: [{ setId: { in: setIds } }, { id: { in: loneIds } }] },
    select: { id: true },
  });
  const docIds = docs.map((d) => d.id);
  if (docIds.length === 0) return;
  const lastJob = await db.reviewJob.findFirst({
    where: { OR: [{ documentId: { in: docIds } }, { setId: { in: setIds } }] },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  const held = await db.documentReviewEvent.findFirst({
    where: { documentId: { in: docIds }, ...(lastJob ? { createdAt: { gt: lastJob.createdAt } } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, documentId: true, actorPrincipalId: true },
  });
  if (!held) return;
  if (await db.reviewJob.findUnique({ where: { reviewEventId: held.id }, select: { id: true } })) return;
  await runReviewActionHook(db, {
    documentId: held.documentId,
    eventIds: [held.id],
    actorId: held.actorPrincipalId,
  });
}

/**
 * Whether a project may start a router or agent run (spec section 5: no agent or router starts on parked work; a
 * done or ended project starts nothing). A project that no longer exists starts nothing either.
 */
export async function projectIsOpen(
  db: Pick<PrismaClient | Prisma.TransactionClient, "project">,
  projectId: string,
): Promise<boolean> {
  const row = await db.project.findUnique({ where: { id: projectId }, select: { state: true } });
  return row?.state === "open";
}
