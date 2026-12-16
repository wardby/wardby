/**
 * Projects and their strips (spec sections 6, 9, 11 and 12), read from the stored `Project` and `Stage` rows only.
 * A project exists once work is handed to a router; a set in no project is loose and never listed here. Nothing is
 * inferred from text links or issue parents.
 *
 * A viewer sees a project when one of the principals they act for owns it, or when they can read a document of one
 * of its stages' sets (the index's rows, loader.ts). A stage they cannot read keeps its mark and codes and loses its
 * name, words, holder and link. Stage state, facts and words come from the state model (states/model.ts, words.ts).
 * Nothing here logs.
 */
import { pinsFor, type PinnedDocument } from "../projects/pins.js";
import type { PrismaClient } from "#prisma";
import { principalNames } from "../documents/comments.js";
import { documentPlacements, loadSetStages, readableFacts } from "../states/load.js";
import { stageView, type ProjectState, type StageFacts, type StageOutcome, type StageShape } from "../states/model.js";
import { showOnIssueAccess } from "./block-access.js";
import {
  childProjectsDone,
  documentListWords,
  documentWords,
  inReviewLabel,
  stagePosition,
  stageWords,
} from "../states/words.js";
import type { PartsDocument, PartsStage, ProjectParts } from "../plans/page-payload.js";
import {
  accessViewer,
  issueHref,
  loadWork,
  pageByTime,
  workViewer,
  type LoadedRow,
  type WorkRow,
  type WorkViewer,
  type WorkWho,
} from "./loader.js";
import { documentAccess } from "../documents/access.js";
import { atLeast } from "../grants.js";
import { buildStrip, projectLine, type Strip, type StripInputStage } from "./strip.js";
import { writingDocuments } from "./working.js";
import { entryIndex, notRunEntries, storedStageList } from "../projects/stage-list.js";

/**
 * An issue as Projects shows it. `url`: the tracker's page for the issue, as stored (the page links it only when it
 * is http(s)).
 *
 * Secrets (CLAUDE.md "Secrets never leave their boundary", a written-down exception): WorkItem `title` and `url` are
 * the tracker's own text, emitted as stored. They are not redacted by exact value here: there is no principled set of
 * secret values to redact a tracker's text against (it is not any one agent's), Wardby's own tracker writes are
 * masked at the source (the agent's values are redacted before Wardby writes an issue), and the issue documents block
 * redacts against the deciding agent's values before writing. The MCP tools wrap them as untrusted tool output.
 */
export interface ProjectIssue {
  workItemId: string;
  provider: string;
  key: string;
  title: string | null;
  url: string | null;
}

export interface ProjectRow {
  id: string;
  name: string;
  /** The stored project state (its MCP code). */
  state: ProjectState;
  /** The project-level line: Open, Parked, Done, or Ended · by X. */
  line: string;
  /** Who owns it, by display name. */
  owner: { name: string };
  /** The router it was handed to, by name, or null (none, or deleted). */
  router: string | null;
  /**
   * The viewer may act on the project itself (Park, Stop, Mark done, Reopen): one of the principals they act for owns
   * it, as projects/actions.ts requires. Only shows or hides the buttons; the action checks again.
   */
  canAct: boolean;
  /** Its parent project's id, or null. The page nests a child under its parent when it lists both. */
  parentId: string | null;
  /** Parked (spec section 5): until when (null: no date) and who parked it, by display name; null when not parked. */
  parked: { until: Date | null; by: string } | null;
  /**
   * Ended by a person (spec section 6): how, who (display name), when, and the reason they gave. The reason is text a
   * person wrote, redacted by exact value before it was stored (projects/actions.ts), and shown only to people who can
   * see the project; MCP wraps it as untrusted text. Null when the project is not ended.
   */
  ended: { kind: "stopped" | "marked_done"; by: string; at: Date | null; reason: string | null } | null;
  issue: ProjectIssue | null;
  /**
   * Its child projects (spec section 6), counted done when done or ended: "2 of 3 child projects done", and a hint
   * once all are (only when it has no children stage, whose own state already says so). Null with no children. Fixed
   * words and counts only.
   */
  childProjects: ChildCount | null;
  strip: Strip;
  /** Who has the current stage (display names), and whether someone is working on it. */
  holder: string[];
  working: boolean;
  /**
   * Its pinned documents in pin order (projects/pins.ts): those the viewer reads that are still in its, or a child
   * project's, stages. Titles, state words, who pinned and the redacted note; MCP lifts the text.
   */
  pinned: PinnedDocument[];
  updatedAt: Date;
  href: string;
}

export interface ChildCount {
  done: number;
  total: number;
  line: string;
  hint: string | null;
}

/** The hint once every child project is done or ended, on a project with no children stage. */
export const CHILDREN_DONE_HINT = "All child projects are done. Mark this one done when its own work is finished.";

/**
 * The child count of a project: every child project (states only, as its children stage counts them), so the count
 * is the same for everyone who sees the parent. A parent's state never depends on it.
 */
export function childCount(
  state: ProjectState,
  children: readonly { state: string }[],
  hasChildrenStage: boolean,
): ChildCount | null {
  const total = children.length;
  if (total === 0) return null;
  const done = children.filter((c) => c.state === "done" || c.state === "ended").length;
  const open = state === "open" || state === "parked";
  return {
    done,
    total,
    line: childProjectsDone(done, total),
    hint: done === total && open && !hasChildrenStage ? CHILDREN_DONE_HINT : null,
  };
}

/** A child project (spec section 6) the viewer can see. */
export interface ChildProject {
  id: string;
  name: string;
  state: ProjectState;
  line: string;
  href: string;
}

export type ProjectDetail = ProjectRow & {
  sets: WorkRow[];
  children: ChildProject[];
  /** The documents of its sets the viewer may pin or unpin (write access, projects/pins.ts): ids only. */
  canPin: string[];
};

/** The issue documents block as the project view shows it. `lastError` is a code and HTTP status only. */
export interface BlockView {
  /** The issue the block is on (what Show on issue is called with). */
  workItemId: string;
  state: "body" | "comment" | "off" | "pending";
  lastWrittenAt: string | null;
  lastError: string | null;
  canShow: boolean;
}

/**
 * One project's view, or an issue's: the stored project (null when the issue has none the viewer can see) and the
 * loose sets and documents on the issue (spec section 9: `/d/?issue=` finds the project plus any loose sets).
 */
export interface ProjectView {
  issue: ProjectIssue | null;
  project: ProjectDetail | null;
  loose: WorkRow[];
  block: BlockView | null;
}

export type ProjectRef = { issue: { provider: string; key: string } } | { work: string } | { project: string };

/** Projects per page (as Approved). */
export const PROJECTS_PAGE = 25;

/** The project view by its id: used when the project has no issue. */
export function projectHref(projectId: string): string {
  return `/d/?project=${encodeURIComponent(projectId)}`;
}

const PROJECT_SELECT = {
  id: true,
  ownerId: true,
  state: true,
  parkedUntil: true,
  parkedById: true,
  endedById: true,
  endedAt: true,
  endKind: true,
  endReason: true,
  parentProjectId: true,
  startStage: true,
  updatedAt: true,
  routerAgent: { select: { name: true, stages: true } },
  workItem: { select: { id: true, provider: true, key: true, title: true, url: true } },
  children: { select: { state: true } },
  stages: {
    orderBy: { position: "asc" as const },
    select: {
      id: true,
      position: true,
      label: true,
      shape: true,
      setId: true,
      outcome: true,
      chosenDocumentId: true,
      updatedAt: true,
      nextStage: { select: { label: true } },
    },
  },
} as const;

interface Visible {
  rows: LoadedRow[];
  rowBySet: Map<string, LoadedRow>;
  actsFor: readonly string[];
  viewer: WorkViewer;
}

async function visibleRows(db: PrismaClient, who: WorkWho): Promise<Visible> {
  const viewer = workViewer(who);
  const { rows } = await loadWork(db, viewer);
  const rowBySet = new Map(rows.filter((r) => r.setId).map((r) => [r.setId as string, r]));
  return { rows, rowBySet, actsFor: viewer.actsFor, viewer };
}

/** The projects the viewer may see, optionally narrowed. */
async function visibleProjects(db: PrismaClient, v: Visible, where: Record<string, unknown> = {}) {
  return db.project.findMany({
    where: {
      AND: [
        where,
        {
          OR: [{ ownerId: { in: [...v.actsFor] } }, { stages: { some: { setId: { in: [...v.rowBySet.keys()] } } } }],
        },
        // A project with no stage yet (a request or a router's own run that has written nothing) is not listed.
        { stages: { some: {} } },
      ],
    },
    select: PROJECT_SELECT,
  });
}

type ProjectRecord = Awaited<ReturnType<typeof visibleProjects>>[number];

/** Facts for a stage with no set (a children stage): read from the project alone. */
function setlessFacts(
  p: ProjectRecord,
  s: ProjectRecord["stages"][number],
  nameOf: (id: string | null) => string,
): StageFacts {
  return {
    shape: s.shape as StageShape,
    started: true,
    outcome: (s.outcome as StageOutcome | null) ?? null,
    nextStageLabel: s.nextStage?.label ?? null,
    chosenDocumentId: s.chosenDocumentId,
    counted: [],
    options: [],
    children: p.children.map((c) => c.state as ProjectState),
    owner: { id: p.ownerId, name: nameOf(p.ownerId) },
    router: p.routerAgent?.name ?? null,
    markers: {
      update: null,
      parked: p.state === "parked" ? { until: p.parkedUntil ?? null, by: nameOf(p.parkedById) } : null,
      issueToConfirm: null,
    },
    ended:
      s.outcome === "ended"
        ? {
            by: nameOf(p.endedById),
            kind: p.endKind === "marked_done" ? "marked_done" : "stopped",
            reason: p.endReason,
          }
        : null,
  };
}

/**
 * The router stage list's entries this project has not run (design 7a.4), as strip stages with no stored row:
 * before the start stage, passed over, or after the last stored stage (stage-list.ts notRunEntries). Each sorts among
 * the stored stages by a position just before the stored stage it precedes, or after the last. Labels are the router
 * owner's config, shown like the project's stored stage labels; no document is read.
 */
function notRunInputs(p: ProjectRecord, nameOf: (id: string | null) => string): StripInputStage[] {
  const list = storedStageList(p.routerAgent?.stages);
  if (!list) return [];
  const finished = p.state === "done" || p.state === "ended";
  const entries = notRunEntries(
    list,
    p.stages.map((s) => s.label),
    { finished },
  );
  const last = p.stages.reduce((m, s) => Math.max(m, s.position), 0);
  const step = 1 / (list.length + 1);
  return entries.map(({ index, entry, before }) => ({
    stageId: null,
    setId: null,
    position: before === null ? last + 1 + index : p.stages[before].position - 1 + (index + 1) * step,
    label: entry.label,
    readable: true,
    view: stageView({
      shape: entry.shape,
      started: false,
      outcome: null,
      nextStageLabel: null,
      chosenDocumentId: null,
      counted: [],
      options: [],
      children: [],
      owner: { id: p.ownerId, name: nameOf(p.ownerId) },
      router: p.routerAgent?.name ?? null,
      markers: {
        update: null,
        parked: p.state === "parked" ? { until: p.parkedUntil ?? null, by: nameOf(p.parkedById) } : null,
        issueToConfirm: null,
      },
    }),
    href: null,
  }));
}

/** Builds the rows of these projects, batched across them. */
async function assemble(db: PrismaClient, projects: ProjectRecord[], v: Visible): Promise<ProjectDetail[]> {
  const setIds = projects.flatMap((p) => p.stages.flatMap((s) => (s.setId ? [s.setId] : [])));
  const people = new Set<string>();
  for (const p of projects) {
    people.add(p.ownerId);
    if (p.parkedById) people.add(p.parkedById);
    if (p.endedById) people.add(p.endedById);
  }
  const readable = new Set(v.rows.flatMap((r) => r.row.documents.map((d) => d.id)));
  const [loaded, names, pins] = await Promise.all([
    loadSetStages(db, setIds),
    principalNames(db, [...people]),
    pinsFor(
      db,
      projects.map((p) => p.id),
      readable,
    ),
  ]);
  const nameOf = (id: string | null) => (id ? (names.get(id) ?? "someone") : "someone");

  const details: ProjectDetail[] = projects.map((p) => {
    const state = p.state as ProjectState;
    const issue: ProjectIssue | null = p.workItem
      ? {
          workItemId: p.workItem.id,
          provider: p.workItem.provider,
          key: p.workItem.key,
          title: p.workItem.title,
          url: p.workItem.url,
        }
      : null;
    const href = issue ? issueHref(issue) : projectHref(p.id);
    const reviews = new Map<string, PartsReview>();
    const inputs: StripInputStage[] = p.stages.map((s) => {
      // A stage with documents is a set (projects/create.ts).
      const row = s.setId ? v.rowBySet.get(s.setId) : undefined;
      // A children stage has no set of its own and nothing to hide: whoever sees the project reads it (its label is
      // the router owner's config, its count the project's children). Any other stage with no set lost it (deleted),
      // and its label may be that set's title, so it stays unreadable.
      const readableSet = row !== undefined || (!s.setId && s.shape === "children");
      const stored = s.setId ? loaded.get(s.setId)?.facts : undefined;
      // Only the documents the viewer can read feed a readable stage; an unreadable one shows no names (strip.ts).
      const ids = new Set(row?.row.documents.map((d) => d.id) ?? []);
      const facts =
        (stored && readableSet ? readableFacts(stored, (id) => ids.has(id)) : stored) ?? setlessFacts(p, s, nameOf);
      // Each readable document's reviewers, for the parts list's hover card (names the stage's label already shows).
      if (row) {
        for (const d of facts.counted) {
          if (!ids.has(d.id)) continue;
          reviews.set(d.id, {
            approved: d.reviewers.filter((r) => r.verdict === "approved").length,
            total: d.reviewers.length,
            waitingFor: d.reviewers.filter((r) => r.verdict === null).map((r) => r.name),
          });
        }
      }
      return {
        stageId: s.id,
        setId: s.setId,
        position: s.position,
        label: s.label,
        readable: readableSet,
        view: stageView(facts),
        href: !readableSet ? null : s.setId ? `${href}#stage-${s.setId}` : null,
        // Waits on the viewer: the same rule as the row's Waiting for me (loader.ts rowState), so the Active pill and
        // the Needs you box agree.
        mine: row?.row.state.tab === "waiting",
      };
    });
    const stageList = storedStageList(p.routerAgent?.stages);
    const allInputs = [...inputs, ...notRunInputs(p, nameOf)].map((s) => {
      const at = stageList ? entryIndex(stageList, s.label) : -1;
      return { ...s, optional: stageList !== null && at >= 0 && stageList[at].optional };
    });
    const strip = buildStrip({ state, stages: allInputs });
    const here = strip.stages.find((s) => s.here);
    const sets = p.stages.flatMap((s) => {
      const row = s.setId ? v.rowBySet.get(s.setId) : undefined;
      return row ? [row.row] : [];
    });
    const firstReadable = p.stages.find((s) => s.setId && v.rowBySet.has(s.setId));
    const name = issue
      ? (issue.title ?? issue.key)
      : firstReadable?.setId
        ? (v.rowBySet.get(firstReadable.setId) as LoadedRow).row.title
        : (p.stages[0]?.label ?? "Project");
    const times = [p.updatedAt, ...p.stages.map((s) => s.updatedAt), ...sets.map((r) => r.updatedAt)];
    const detail: ProjectDetail = {
      id: p.id,
      name,
      state,
      line: projectLine(state, p.endedById ? nameOf(p.endedById) : null),
      owner: { name: nameOf(p.ownerId) },
      router: p.routerAgent?.name ?? null,
      canAct: v.actsFor.includes(p.ownerId),
      parentId: p.parentProjectId,
      parked: state === "parked" ? { until: p.parkedUntil ?? null, by: nameOf(p.parkedById) } : null,
      ended:
        state === "ended"
          ? {
              kind: p.endKind === "marked_done" ? "marked_done" : "stopped",
              by: nameOf(p.endedById),
              at: p.endedAt ?? null,
              reason: p.endReason,
            }
          : null,
      issue,
      childProjects: childCount(
        state,
        p.children,
        p.stages.some((s) => s.shape === "children"),
      ),
      strip,
      holder: here?.facts.holder ?? [],
      working: here?.facts.working ?? false,
      pinned: pins.get(p.id) ?? [],
      updatedAt: times.reduce((a, t) => (t > a ? t : a)),
      href,
      sets,
      children: [],
      canPin: [],
    };
    // The document page's parts list (projectParts): each strip stage's page words, whether its stage list entry is
    // optional, and its stored stage. Kept beside the detail, never on it, so the strip and MCP output are unchanged.
    const list = storedStageList(p.routerAgent?.stages);
    const recordById = new Map(p.stages.map((s) => [s.id, s]));
    // buildStrip's own order (the same stable sort), so each entry lines up with strip.stages.
    const ordered = [...allInputs].sort((a, b) => a.position - b.position);
    partsReviews.set(detail, reviews);
    partsExtra.set(
      detail,
      ordered.map((s) => {
        const at = list ? entryIndex(list, s.label) : -1;
        const record = s.stageId ? recordById.get(s.stageId) : undefined;
        return {
          words: s.readable ? stageWords(s.label, s.view) : null,
          optional: list !== null && at >= 0 && list[at].optional,
          chosenDocumentId: record?.chosenDocumentId ?? null,
        };
      }),
    );
    return detail;
  });

  // Child projects: those among the visible ones.
  const byId = new Map(details.map((d) => [d.id, d]));
  for (const p of projects) {
    if (!p.parentProjectId) continue;
    const parent = byId.get(p.parentProjectId);
    const child = byId.get(p.id);
    if (parent && child) {
      parent.children.push({ id: child.id, name: child.name, state: child.state, line: child.line, href: child.href });
    }
  }
  return details;
}

const toProjectRow = ({ sets: _s, children: _c, canPin: _p, ...row }: ProjectDetail): ProjectRow => row;
const isOpen = (p: { state: ProjectState }) => p.state === "open" || p.state === "parked";

/** The Projects count alone, for the badge on the index's other tabs: the open and parked projects the viewer sees. */
export async function countOpenProjects(db: PrismaClient, who: WorkWho): Promise<number> {
  const v = await visibleRows(db, who);
  return (await visibleProjects(db, v, { state: { in: ["open", "parked"] } })).length;
}

/**
 * The Projects tab: open and parked projects (or, with `done`, the done and ended ones), newest change first, paged
 * by a cursor on (updatedAt, id).
 */
export async function listProjects(
  db: PrismaClient,
  who: WorkWho,
  opts: { done: boolean; cursor?: string; limit?: number },
): Promise<{ rows: ProjectRow[]; next: string | null; openCount: number }> {
  const v = await visibleRows(db, who);
  const all = await assemble(db, await visibleProjects(db, v), v);
  const wanted = all.filter((p) => isOpen(p) !== opts.done);
  const { page, next } = pageByTime(
    wanted,
    (p) => p.updatedAt,
    (p) => p.id,
    opts.cursor,
    opts.limit ?? PROJECTS_PAGE,
  );
  return { rows: page.map(toProjectRow), next, openCount: all.filter(isOpen).length };
}

/** Child projects need their own rows, so the detail reads every visible project once. */
async function detailOf(db: PrismaClient, v: Visible, projectId: string): Promise<ProjectDetail | null> {
  const all = await assemble(
    db,
    await visibleProjects(db, v, { OR: [{ id: projectId }, { parentProjectId: projectId }] }),
    v,
  );
  const detail = all.find((p) => p.id === projectId) ?? null;
  if (detail) {
    // Pin needs write on the document (projects/pins.ts): the documents of its sets the viewer may pin.
    const ids = [...new Set(detail.sets.flatMap((r) => r.documents.map((d) => d.id)))];
    const viewer = accessViewer(v.viewer);
    const access = await Promise.all(ids.map((id) => documentAccess(db, id, viewer)));
    detail.canPin = ids.filter((_, i) => atLeast("document", access[i], "write"));
  }
  return detail;
}

/** The readable sets among `setIds` that are in no stage. */
async function looseSetIds(db: PrismaClient, setIds: string[]): Promise<Set<string>> {
  if (setIds.length === 0) return new Set();
  const staged = await db.stage.findMany({ where: { setId: { in: setIds } }, select: { setId: true } });
  const inStage = new Set(staged.map((s) => s.setId));
  return new Set(setIds.filter((id) => !inStage.has(id)));
}

/**
 * One project's view: by its issue (the project with that issue, plus the loose sets and documents linked to it), by
 * a set (set → stage → project; a loose set is its own loose row), or by the project's id. Null when the viewer can
 * see none of it.
 */
export async function getProject(db: PrismaClient, who: WorkWho, ref: ProjectRef): Promise<ProjectView | null> {
  const v = await visibleRows(db, who);
  if ("issue" in ref) {
    const item = await db.workItem.findUnique({
      where: { provider_key: { provider: ref.issue.provider, key: ref.issue.key } },
      select: { id: true, provider: true, key: true, title: true, url: true },
    });
    if (!item) return null;
    const owner = await db.project.findUnique({ where: { workItemId: item.id }, select: { id: true } });
    const project = owner ? await detailOf(db, v, owner.id) : null;
    const onIssue = v.rows.filter((r) => r.issue?.workItemId === item.id);
    const loose = await looseSetIds(
      db,
      onIssue.flatMap((r) => (r.setId ? [r.setId] : [])),
    );
    const looseRows = onIssue.filter((r) => !r.setId || loose.has(r.setId)).map((r) => r.row);
    if (!project && looseRows.length === 0) return null;
    const issue = { workItemId: item.id, provider: item.provider, key: item.key, title: item.title, url: item.url };
    return { issue, project, loose: looseRows, block: await blockView(db, item.id, workViewer(who)) };
  }
  if ("project" in ref) {
    const project = await detailOf(db, v, ref.project);
    return project ? { issue: project.issue, project, loose: [], block: null } : null;
  }
  const stage = await db.stage.findUnique({ where: { setId: ref.work }, select: { projectId: true } });
  if (stage) {
    const project = await detailOf(db, v, stage.projectId);
    return project ? { issue: project.issue, project, loose: [], block: null } : null;
  }
  const row = v.rowBySet.get(ref.work);
  if (!row) return null;
  const issue = row.row.issue
    ? {
        workItemId: row.row.issue.workItemId,
        provider: row.row.issue.provider,
        key: row.row.issue.key,
        title: row.row.issue.title,
        url: row.row.issue.url,
      }
    : null;
  return { issue, project: null, loose: [row.row], block: null };
}

async function blockView(
  db: PrismaClient,
  workItemId: string,
  viewer: ReturnType<typeof workViewer>,
): Promise<BlockView | null> {
  const row = await db.issueDocumentsBlock.findUnique({
    where: { workItemId },
    select: {
      mode: true,
      lastWrittenAt: true,
      lastError: true,
      blockRemovedAt: true,
      pendingSince: true,
      nextAttemptAt: true,
    },
  });
  if (!row) return null;
  // Pending: a write was asked for (Show on issue, a change) and nothing has been written since it was asked.
  const asked = row.pendingSince !== null || row.nextAttemptAt !== null;
  const writtenSince =
    row.lastWrittenAt !== null && (row.pendingSince === null || row.lastWrittenAt >= row.pendingSince);
  const state = row.blockRemovedAt
    ? "off"
    : !row.lastWrittenAt || (asked && !writtenSince)
      ? "pending"
      : row.mode === "comment"
        ? "comment"
        : "body";
  return {
    workItemId,
    state,
    lastWrittenAt: row.lastWrittenAt ? row.lastWrittenAt.toISOString() : null,
    lastError: row.lastError,
    canShow: (await showOnIssueAccess(db, workItemId, viewer)) === "allowed",
  };
}

/** Per strip stage, what the document page's parts list needs besides the strip (assemble fills it). */
interface PartsExtra {
  words: { label: string; detail: string | null } | null;
  optional: boolean;
  chosenDocumentId: string | null;
}
const partsExtra = new WeakMap<ProjectDetail, PartsExtra[]>();

/** A readable document's reviewers on its current version, for the parts list's hover card (assemble fills it). */
interface PartsReview {
  approved: number;
  total: number;
  waitingFor: string[];
}
const partsReviews = new WeakMap<ProjectDetail, Map<string, PartsReview>>();

/**
 * The document page's parts list (page-payload.ts ProjectParts) for `documentId`: null when it is in no project's
 * stage, or the viewer sees none of that project. Built from the same rows and strip as the project view, so a stage
 * the viewer cannot read shows no names.
 */
export async function projectParts(db: PrismaClient, who: WorkWho, documentId: string): Promise<ProjectParts | null> {
  const doc = await db.document.findUnique({ where: { id: documentId }, select: { setId: true } });
  if (!doc) return null;
  const stage = doc.setId
    ? await db.stage.findUnique({ where: { setId: doc.setId }, select: { projectId: true } })
    : null;
  if (!stage) return null;
  const v = await visibleRows(db, who);
  const projects = await visibleProjects(db, v, { id: stage.projectId });
  if (projects.length === 0) return null;
  const [detail] = await assemble(db, projects, v);
  const extras = partsExtra.get(detail) ?? [];
  const reviews = partsReviews.get(detail) ?? new Map<string, PartsReview>();
  const here = detail.strip.stages.findIndex((s) => s.here);
  const placed = await documentPlacements(
    db,
    detail.strip.stages.flatMap((s) => (s.setId ? (v.rowBySet.get(s.setId)?.docs ?? []).map((d) => d.id) : [])),
  );
  // The documents a live run is writing, for the stages someone is working on (the row's working mark).
  const workingSets = detail.strip.stages.flatMap((s) =>
    s.setId && s.label !== null && v.rowBySet.get(s.setId)?.row.working ? [s.setId] : [],
  );
  const writing = await writingDocuments(db, workingSets);
  const stages = detail.strip.stages.map((s, i): PartsStage => {
    const extra = extras[i];
    const row = s.label === null ? undefined : s.setId ? v.rowBySet.get(s.setId) : undefined;
    const docs = (row?.docs ?? []).map((d): PartsDocument => {
      const stateWords = documentListWords({
        reviewState: d.state,
        version: d.version,
        removed: d.removedFromPlan,
        option: d.option !== null || d.planSetId !== null,
        ...placed.get(d.id),
      });
      const review = reviews.get(d.id);
      return {
        id: d.id,
        title: d.title,
        kind: d.kind,
        state: d.state,
        stateWords,
        version: d.version,
        // In review: the In review label with its own reviewers; anything else reads as its state words.
        label:
          review && review.total > 0 && stateWords === documentWords("in_review", null).label
            ? inReviewLabel(review.approved, review.total, review.waitingFor)
            : stateWords,
        option: d.option,
        removed: d.removedFromPlan || d.state === "rejected" || d.state === "archived",
        chosen: extra?.chosenDocumentId === d.id,
        current: d.id === documentId,
        writing: (s.setId ? writing.get(s.setId)?.has(d.id) : false) ?? false,
        pagePath: `/d/${d.id}`,
      };
    });
    const mark = s.label === null ? null : (row?.row.working ?? null);
    // The row's order (options, then oldest first) for what is in the set, then what left it.
    const order = new Map(row?.row.documents.map((d, n) => [d.id, n]) ?? []);
    docs.sort(
      (a, b) =>
        Number(a.removed) - Number(b.removed) || (order.get(a.id) ?? docs.length) - (order.get(b.id) ?? docs.length),
    );
    const chooseHref = s.code === "choosing" ? (row?.row.chooseHref ?? null) : null;
    return {
      key: s.stageId ?? `entry-${i}`,
      label: s.label,
      mark: s.mark,
      here: s.here,
      optional: extra?.optional ?? false,
      headline: extra?.words?.label ?? null,
      line: extra?.words?.detail ?? null,
      documents: docs,
      chooseHref,
      working:
        mark && mark.status !== "failed"
          ? { agentName: mark.agentName, startedAt: mark.startedAt.toISOString(), status: mark.status }
          : null,
    };
  });
  const total = stages.length;
  // Pin needs write on the document (projects/pins.ts): the documents of its stages the viewer may pin.
  const ids = [...new Set(stages.flatMap((st) => st.documents.map((d) => d.id)))];
  const viewer = accessViewer(v.viewer);
  const access = await Promise.all(ids.map((id) => documentAccess(db, id, viewer)));
  return {
    id: detail.id,
    name: detail.name,
    // Titles, state words and links only: never a pin's note or who pinned it.
    pinned: detail.pinned.map((pin) => ({
      documentId: pin.documentId,
      title: pin.title,
      kind: pin.kind,
      words: pin.words,
      pagePath: pin.pagePath,
    })),
    canPin: ids.filter((_, i) => atLeast("document", access[i], "write")),
    summary: here >= 0 ? `${detail.line} · ${stagePosition(here + 1, total)}` : detail.line,
    issue: detail.issue
      ? { provider: detail.issue.provider, key: detail.issue.key, href: issueHref(detail.issue) }
      : null,
    stages,
  };
}
