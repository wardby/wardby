/**
 * Projects and their progress strips (spec §2a). A project is a root issue (one with no parent among the tracked,
 * linked issues) with every set attached to it and to its child tickets; work with no issue yet is a project too,
 * the chain of sets linked through Inputs from its first set (same router's work), named after that first set. When
 * a chain reaches a set that has an issue, the chain is that issue's project: nothing is duplicated.
 *
 * A viewer sees a project when they can read at least one of its documents (the rows of rows.ts). Stages they
 * cannot read keep their mark and lose their name and link. Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { loadContent } from "../documents/files.js";
import { optionGroup } from "../documents/option-family.js";
import { isReviewState } from "../documents/review-state.js";
import { linkedDocumentIds } from "../documents/set-inputs.js";
import { runningPlanTicket } from "../plans/approval.js";
import { CHAIN_DEPTH, CHAIN_SETS } from "./issue-links.js";
import { issueHref, loadWork, pageByTime, setLabel, type LoadedIssue, type LoadedRow, type WorkRow } from "./rows.js";
import { coarseChild, setState, type SetState } from "./state.js";
import { buildStrip, type StripChild, type StripInputStage, type StripStage } from "./strip.js";
import { workingOnItems, workingOnSets } from "./working.js";

export interface ProjectRow {
  id: string;
  name: string;
  issue: WorkRow["issue"];
  strip: ReturnType<typeof buildStrip>;
  waitingOn: string;
  updatedAt: Date;
  href: string;
}

export type ProjectDetail = ProjectRow & { sets: WorkRow[]; children: (StripChild & { strip: StripStage[] })[] };

/** Projects per page (as Approved). */
export const PROJECTS_PAGE = 25;
/** How far up WorkItem.parentKey a root is looked for. */
const MAX_PARENT_DEPTH = 10;

/** The project view of issue-less work, by its first set. */
export function workHref(setId: string): string {
  return `/d/?work=${encodeURIComponent(setId)}`;
}

/** The sets each set's documents link to from their current versions (set-inputs.ts), batched; cached in `cache`. */
export async function inputsOfSets(
  db: PrismaClient,
  setIds: readonly string[],
  cache: Map<string, string[]> = new Map(),
): Promise<Map<string, string[]>> {
  const missing = [...new Set(setIds)].filter((id) => !cache.has(id));
  if (missing.length > 0) {
    const members = await db.document.findMany({
      where: { setId: { in: missing } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, setId: true, currentVersion: { select: { id: true, format: true, markdown: true } } },
    });
    const linked = new Map<string, string[]>();
    for (const m of members) {
      if (!m.currentVersion || !m.setId) continue;
      const content = await loadContent(db, m.currentVersion).catch(() => null);
      if (!content) continue;
      linked.set(m.setId, [...(linked.get(m.setId) ?? []), ...linkedDocumentIds(content)]);
    }
    const targets = [...new Set([...linked.values()].flat())];
    const targetSet = new Map(
      targets.length
        ? (await db.document.findMany({ where: { id: { in: targets } }, select: { id: true, setId: true } })).map(
            (d) => [d.id, d.setId],
          )
        : [],
    );
    for (const id of missing) {
      const sets: string[] = [];
      for (const doc of linked.get(id) ?? []) {
        const s = targetSet.get(doc);
        if (s && s !== id && !sets.includes(s)) sets.push(s);
      }
      cache.set(id, sets);
    }
  }
  return new Map(setIds.map((id) => [id, cache.get(id) ?? []]));
}

interface SetInfo {
  id: string;
  routerAgentId: string | null;
  createdAt: Date;
  issue: LoadedIssue | null;
}

async function setInfos(db: PrismaClient, ids: readonly string[], cache: Map<string, SetInfo>): Promise<void> {
  const missing = [...new Set(ids)].filter((id) => !cache.has(id));
  if (missing.length === 0) return;
  const rows = await db.documentSet.findMany({
    where: { id: { in: missing } },
    select: {
      id: true,
      routerAgentId: true,
      createdAt: true,
      workIssueLinks: {
        where: { detachedAt: null },
        orderBy: { createdAt: "asc" },
        take: 1,
        select: { workItem: { select: { id: true, provider: true, key: true, title: true, parentKey: true } } },
      },
    },
  });
  for (const r of rows) {
    const w = r.workIssueLinks[0]?.workItem;
    cache.set(r.id, {
      id: r.id,
      routerAgentId: r.routerAgentId,
      createdAt: r.createdAt,
      issue: w ? { workItemId: w.id, provider: w.provider, key: w.key, title: w.title, parentKey: w.parentKey } : null,
    });
  }
}

export interface ChainResult {
  /** Every set the walk reached (the start included). */
  reached: string[];
  /** The nearest reached set's issue: the chain is that issue's work. */
  issue: LoadedIssue | null;
  /** The earliest reached set, when there is no issue. */
  firstSetId: string;
}

/**
 * Walks each set's Inputs back (spec §2a, as rule 3): only to sets with the same non-null routerAgentId, at most
 * CHAIN_DEPTH levels and CHAIN_SETS sets per start, stopping at a set that has an issue. Batched per level.
 */
export async function walkChains(
  db: PrismaClient,
  startIds: readonly string[],
  caches: { inputs?: Map<string, string[]>; sets?: Map<string, SetInfo> } = {},
): Promise<Map<string, ChainResult>> {
  const inputs = caches.inputs ?? new Map<string, string[]>();
  const infos = caches.sets ?? new Map<string, SetInfo>();
  await setInfos(db, startIds, infos);
  const state = new Map<string, { reached: Set<string>; issue: LoadedIssue | null; frontier: string[] }>();
  for (const id of startIds) {
    const info = infos.get(id);
    if (!info) continue;
    state.set(id, {
      reached: new Set([id]),
      issue: info.issue,
      frontier: info.issue || !info.routerAgentId ? [] : [id],
    });
  }
  for (let depth = 0; depth < CHAIN_DEPTH; depth++) {
    const frontier = [...new Set([...state.values()].flatMap((s) => s.frontier))];
    if (frontier.length === 0) break;
    const ins = await inputsOfSets(db, frontier, inputs);
    await setInfos(db, [...ins.values()].flat(), infos);
    for (const [start, s] of state) {
      const router = infos.get(start)?.routerAgentId;
      const next: string[] = [];
      for (const from of s.frontier) {
        for (const cand of ins.get(from) ?? []) {
          if (s.issue || s.reached.has(cand) || s.reached.size >= CHAIN_SETS) continue;
          const info = infos.get(cand);
          if (!info || info.routerAgentId !== router) continue;
          s.reached.add(cand);
          if (info.issue) s.issue = info.issue;
          else next.push(cand);
        }
      }
      s.frontier = s.issue ? [] : next;
    }
  }
  const out = new Map<string, ChainResult>();
  for (const [start, s] of state) {
    const reached = [...s.reached];
    const first = reached
      .map((id) => infos.get(id)!)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))[0];
    out.set(start, { reached, issue: s.issue, firstSetId: first.id });
  }
  return out;
}

/**
 * Each issue's path up to its root: itself, then its parent while the parent is a WorkItem with a live link, at
 * most MAX_PARENT_DEPTH up. Batched per level.
 */
export async function rootPaths(db: PrismaClient, issues: readonly LoadedIssue[]): Promise<Map<string, LoadedIssue[]>> {
  const paths = new Map<string, LoadedIssue[]>(issues.map((i) => [i.workItemId, [i]]));
  for (let depth = 0; depth < MAX_PARENT_DEPTH; depth++) {
    const open = [...paths.values()].filter((p) => {
      const top = p[p.length - 1];
      return top.parentKey !== null;
    });
    if (open.length === 0) break;
    const wanted = open.map((p) => p[p.length - 1]);
    const parents = await db.workItem.findMany({
      where: {
        OR: wanted.map((w) => ({ provider: w.provider, key: w.parentKey as string })),
        workIssueLinks: { some: { detachedAt: null } },
      },
      select: { id: true, provider: true, key: true, title: true, parentKey: true },
    });
    const byKey = new Map(parents.map((p) => [`${p.provider}:${p.key}`, p]));
    let moved = false;
    for (const p of open) {
      const top = p[p.length - 1];
      const parent = byKey.get(`${top.provider}:${top.parentKey}`);
      if (!parent || p.some((x) => x.workItemId === parent.id)) {
        // No linked parent (or a loop): the top is the root.
        p[p.length - 1] = { ...top, parentKey: null };
        continue;
      }
      p.push({
        workItemId: parent.id,
        provider: parent.provider,
        key: parent.key,
        title: parent.title,
        parentKey: parent.parentKey,
      });
      moved = true;
    }
    if (!moved) break;
  }
  return paths;
}

type ProjectKey = { kind: "issue"; root: LoadedIssue } | { kind: "chain"; firstSetId: string; sets: Set<string> };

interface Membership {
  /** Project key (`issue:<workItemId>` or `work:<setId>`) to its key and member rows. */
  projects: Map<string, { key: ProjectKey; rows: LoadedRow[] }>;
  inputs: Map<string, string[]>;
  /** Issue-less sets whose chain reached a set with an issue: stages of that issue's strip too. */
  joined: Map<string, string[]>;
}

/** Which project each readable row belongs to. `focus` makes that issue a project root of its own (its issue view). */
async function membership(db: PrismaClient, rows: LoadedRow[], focus?: LoadedIssue): Promise<Membership> {
  const inputs = new Map<string, string[]>();
  const issueless = rows.filter((r) => r.setId && !r.issue).map((r) => r.setId as string);
  const chains = await walkChains(db, issueless, { inputs });
  const effective = new Map<LoadedRow, LoadedIssue | null>();
  for (const r of rows) effective.set(r, r.issue ?? (r.setId ? (chains.get(r.setId)?.issue ?? null) : null));
  const distinct = new Map<string, LoadedIssue>();
  for (const i of effective.values()) if (i) distinct.set(i.workItemId, i);
  const paths = await rootPaths(db, [...distinct.values()]);

  const projects = new Map<string, { key: ProjectKey; rows: LoadedRow[] }>();
  const joined = new Map<string, string[]>();
  const add = (id: string, key: ProjectKey, row: LoadedRow) => {
    const p = projects.get(id) ?? { key, rows: [] };
    p.rows.push(row);
    projects.set(id, p);
  };
  for (const r of rows) {
    const issue = effective.get(r) ?? null;
    if (issue) {
      if (!r.issue && r.setId) joined.set(issue.workItemId, [...(joined.get(issue.workItemId) ?? []), r.setId]);
      const path = paths.get(issue.workItemId) ?? [issue];
      const root = focus ? path.find((p) => p.workItemId === focus.workItemId) : path[path.length - 1];
      if (root) add(`issue:${root.workItemId}`, { kind: "issue", root }, r);
      continue;
    }
    if (!r.setId || focus) continue;
    const chain = chains.get(r.setId);
    if (!chain) continue;
    const id = `work:${chain.firstSetId}`;
    const existing = projects.get(id);
    const sets = existing?.key.kind === "chain" ? existing.key.sets : new Set<string>();
    for (const s of chain.reached) sets.add(s);
    add(id, { kind: "chain", firstSetId: chain.firstSetId, sets }, r);
  }
  return { projects, inputs, joined };
}

const toDocState = (s: string) => (isReviewState(s) ? s : "draft");

/** Builds the strips, children and rows of the given projects, batched across them. */
async function assemble(db: PrismaClient, m: Membership, readable: LoadedRow[]): Promise<ProjectDetail[]> {
  const rowBySet = new Map(readable.filter((r) => r.setId).map((r) => [r.setId as string, r]));
  const entries = [...m.projects.values()];
  const roots = entries.flatMap((e) => (e.key.kind === "issue" ? [e.key.root] : []));

  // Children: linked tickets whose parent is a root.
  const children = roots.length
    ? await db.workItem.findMany({
        where: {
          OR: roots.map((r) => ({ provider: r.provider, parentKey: r.key })),
          workIssueLinks: { some: { detachedAt: null } },
        },
        orderBy: [{ key: "asc" }],
        select: { id: true, provider: true, key: true, title: true, parentKey: true },
      })
    : [];
  const issueIds = [...new Set([...roots.map((r) => r.workItemId), ...children.map((c) => c.id), ...m.joined.keys()])];
  const links = issueIds.length
    ? await db.workIssueLink.findMany({
        where: { workItemId: { in: issueIds }, detachedAt: null },
        select: {
          workItemId: true,
          setId: true,
          documentId: true,
          document: { select: { reviewState: true } },
        },
      })
    : [];
  const setsOfIssue = new Map<string, string[]>();
  const docsOfIssue = new Map<string, { id: string; state: string }[]>();
  for (const [id, sets] of m.joined) setsOfIssue.set(id, [...sets]);
  for (const l of links) {
    if (l.setId) setsOfIssue.set(l.workItemId, [...(setsOfIssue.get(l.workItemId) ?? []), l.setId]);
    if (l.documentId && l.document) {
      docsOfIssue.set(l.workItemId, [
        ...(docsOfIssue.get(l.workItemId) ?? []),
        { id: l.documentId, state: l.document.reviewState },
      ]);
    }
  }

  // Every stage set, readable or not, with its documents (the mark is not secret; names and links are).
  const stageIds = new Set<string>(issueIds.flatMap((id) => setsOfIssue.get(id) ?? []));
  for (const e of entries) if (e.key.kind === "chain") for (const s of e.key.sets) stageIds.add(s);
  const [stageSets, ins, working] = await Promise.all([
    stageIds.size
      ? db.documentSet.findMany({
          where: { id: { in: [...stageIds] } },
          select: {
            id: true,
            name: true,
            createdAt: true,
            planSet: { select: { number: true } },
            documents: {
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
              select: {
                id: true,
                title: true,
                kind: true,
                reviewState: true,
                option: true,
                updatedAt: true,
                currentVersion: { select: { number: true } },
              },
            },
          },
        })
      : [],
    inputsOfSets(db, [...stageIds], m.inputs),
    workingOnSets(db, [...stageIds]),
  ]);
  const stageInfo = new Map<string, { name: string; state: SetState; createdAt: Date; readable: boolean }>();
  for (const s of stageSets) {
    const row = rowBySet.get(s.id);
    const state =
      row?.row.state ??
      setState(
        s.documents.map((d) => ({
          id: d.id,
          title: d.title,
          kind: d.kind === "design" ? "design" : "document",
          state: toDocState(d.reviewState),
          option: d.option,
          version: d.currentVersion?.number ?? 0,
          updatedAt: d.updatedAt,
          readable: true,
        })),
        optionGroup,
      );
    stageInfo.set(s.id, {
      name: row?.row.title ?? setLabel({ name: s.name, planNumber: s.planSet?.number ?? null }, ""),
      state,
      createdAt: s.createdAt,
      readable: !!row,
    });
  }

  // Child tickets: plans for the key, builds, pull requests, live runs.
  const childKeys = children.map((c) => ({ issueProvider: c.provider, issueKey: c.key }));
  const [plans, prs, childWorking] = await Promise.all([
    childKeys.length
      ? db.planSet.findMany({
          where: { OR: childKeys },
          select: {
            id: true,
            issueProvider: true,
            issueKey: true,
            chainStopped: true,
            documents: {
              where: { removedFromPlan: false, planPath: { not: null } },
              select: { id: true, title: true, kind: true, reviewState: true, updatedAt: true },
            },
          },
        })
      : [],
    childKeys.length
      ? db.issuePullRequest.findMany({
          where: { OR: childKeys },
          select: { issueProvider: true, issueKey: true, state: true },
        })
      : [],
    workingOnItems(
      db,
      children.map((c) => c.id),
    ),
  ]);
  const running = new Map(
    await Promise.all(plans.map(async (p) => [p.id, (await runningPlanTicket(db, p.id)) !== null] as const)),
  );

  const readableIssueIds = new Set<string>();
  for (const r of readable) {
    if (r.issue) readableIssueIds.add(r.issue.workItemId);
    for (const list of r.docIssues.values()) for (const i of list) readableIssueIds.add(i.workItemId);
  }

  const stagesOf = (setIds: string[], projectHref: string): StripInputStage[] =>
    setIds.flatMap((id) => {
      const info = stageInfo.get(id);
      if (!info || info.state.archived) return [];
      return [
        {
          setId: id,
          name: info.name,
          readable: info.readable,
          state: info.state,
          createdAt: info.createdAt,
          inputs: ins.get(id) ?? [],
          href: `${projectHref}#stage-${id}`,
        },
      ];
    });
  const withWorking = (stages: StripStage[]) =>
    stages.map((s) => (s.setId ? { ...s, working: working.get(s.setId) ?? null } : s));

  const out: ProjectDetail[] = [];
  for (const e of entries) {
    const issue = e.key.kind === "issue" ? e.key.root : null;
    const href = issue ? issueHref(issue) : workHref((e.key as { firstSetId: string }).firstSetId);
    const stageSetIds = issue ? (setsOfIssue.get(issue.workItemId) ?? []) : [...(e.key as { sets: Set<string> }).sets];

    const kids: (StripChild & { strip: StripStage[] })[] = [];
    for (const c of issue ? children.filter((c) => c.provider === issue.provider && c.parentKey === issue.key) : []) {
      const visible = readableIssueIds.has(c.id);
      const childHref = issueHref(c);
      const stories = docsOfIssue.get(c.id) ?? [];
      const childPlans = plans.filter((p) => p.issueProvider === c.provider && p.issueKey === c.key);
      const planDone = childPlans.some(
        (p) => p.documents.length > 0 && p.documents.every((d) => d.reviewState === "approved"),
      );
      const childPrs = prs.filter((p) => p.issueProvider === c.provider && p.issueKey === c.key);
      const mark = childWorking.get(c.id) ?? null;
      const coarse = coarseChild({
        storyDone:
          (stories.length > 0 && stories.every((d) => d.state === "approved")) ||
          childPlans.length > 0 ||
          childPrs.length > 0,
        plan: childPlans.length === 0 ? "none" : planDone ? "approved" : "review",
        building: childPlans.some((p) => running.get(p.id)) || (mark !== null && mark.status !== "failed"),
        pr: childPrs.some((p) => p.state === "open")
          ? "open"
          : childPrs.some((p) => p.state === "merged")
            ? "merged"
            : "none",
      });
      const strip = buildStrip({ stages: stagesOf(setsOfIssue.get(c.id) ?? [], childHref), children: [] });
      kids.push({
        key: c.key,
        title: visible ? c.title : null,
        coarse,
        href: visible ? childHref : null,
        working: mark,
        strip: withWorking(strip.stages),
      });
    }

    const built = buildStrip({ stages: stagesOf(stageSetIds, href), children: kids.map(({ strip: _, ...k }) => k) });
    const strip = { ...built, stages: withWorking(built.stages) };
    // Archiving every set of a project removes it.
    if (strip.stages.length === 0 && e.rows.every((r) => r.row.state.archived)) continue;

    const hereStage = strip.stages.find((s) => s.here);
    const waitingOn = !hereStage
      ? ""
      : hereStage.setId
        ? (rowBySet.get(hereStage.setId)?.row.waitingOn ?? "")
        : `children · ${hereStage.sub}`;
    const name = issue
      ? (issue.title ?? issue.key)
      : (strip.stages.find((s) => s.label !== null)?.label ?? e.rows[0].row.title);
    const rows = [...e.rows].sort((a, b) => a.firstDocCreatedAt.getTime() - b.firstDocCreatedAt.getTime());
    out.push({
      id: issue ? issue.workItemId : (e.key as { firstSetId: string }).firstSetId,
      name,
      issue: issue ? { provider: issue.provider, key: issue.key, title: issue.title } : null,
      strip,
      waitingOn,
      updatedAt: rows.reduce((a, r) => (r.row.updatedAt > a ? r.row.updatedAt : a), rows[0].row.updatedAt),
      href,
      sets: rows.map((r) => r.row),
      children: kids,
    });
  }
  return out;
}

const toProjectRow = ({ sets: _s, children: _c, ...row }: ProjectDetail): ProjectRow => row;

async function allProjects(db: PrismaClient, rows: LoadedRow[]): Promise<ProjectDetail[]> {
  return assemble(db, await membership(db, rows), rows);
}

/** The Projects tab: open projects (or the Done group), newest change first, paged by a cursor on (updatedAt, id). */
export async function listProjects(
  db: PrismaClient,
  principalId: string,
  opts: { done: boolean; cursor?: string; limit?: number },
): Promise<{ rows: ProjectRow[]; next: string | null }> {
  const { rows } = await loadWork(db, principalId);
  const projects = (await allProjects(db, rows)).filter((p) => p.strip.done === opts.done);
  const { page, next } = pageByTime(
    projects,
    (p) => p.updatedAt,
    (p) => p.id,
    opts.cursor,
    opts.limit ?? PROJECTS_PAGE,
  );
  return { rows: page.map(toProjectRow), next };
}

/** The Projects tab's count for listWork: open projects among the viewer's rows. */
export async function countOpenProjects(db: PrismaClient, rows: LoadedRow[]): Promise<number> {
  return (await allProjects(db, rows)).filter((p) => !p.strip.done).length;
}

/**
 * One project's view (spec §2 Issue view): by an issue (that issue is the root, so a child ticket opens its own
 * view), or by a set of issue-less work (the chain it belongs to; the issue's project once the chain has one).
 * Null when the viewer can read none of its documents.
 */
export async function getProject(
  db: PrismaClient,
  principalId: string,
  ref: { issue: { provider: string; key: string } } | { work: string },
): Promise<ProjectDetail | null> {
  const { rows } = await loadWork(db, principalId);
  if ("issue" in ref) {
    const item = await db.workItem.findUnique({
      where: { provider_key: { provider: ref.issue.provider, key: ref.issue.key } },
      select: { id: true, provider: true, key: true, title: true, parentKey: true },
    });
    if (!item) return null;
    const focus = { workItemId: item.id, ...item };
    const found = await assemble(db, await membership(db, rows, focus), rows);
    return found.find((p) => p.id === item.id) ?? null;
  }
  const projects = await allProjects(db, rows);
  return (
    projects.find((p) => (!p.issue && p.id === ref.work) || p.strip.stages.some((s) => s.setId === ref.work)) ??
    projects.find((p) => p.sets.some((r) => r.id === ref.work)) ??
    null
  );
}
