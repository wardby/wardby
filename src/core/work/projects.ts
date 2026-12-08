/**
 * Projects and their progress strips (spec §2a). A project is a root issue (one with no parent among the tracked,
 * linked issues) with every set attached to it and to its child tickets; work with no issue yet is a project too,
 * the chain of sets linked through Inputs from its first set (same router's work), named after that first set. When
 * a chain reaches a set that has an issue, the chain is that issue's project: nothing is duplicated.
 *
 * A viewer sees a project when they can read at least one of its documents (the rows of loader.ts). Stages they
 * cannot read keep their mark and lose their name and link. Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { showOnIssueAccess } from "./block-access.js";
import { memberOption, optionGroup } from "../documents/option-family.js";
import { asWorkHold, isEndedWork, isReviewState, outcome, stateBadge, superState } from "../documents/review-state.js";
import { inputsOfSets, rootPaths, walkChains, workHref, type ChainResult, type SetInfo } from "./chains.js";
import {
  canArchiveAll,
  issueHref,
  loadWork,
  pageByTime,
  inProgress,
  SET_LABEL_PLAN_SELECT,
  setLabelOf,
  workViewer,
  type LoadedIssue,
  type LoadedRow,
  type WorkRow,
  type WorkViewer,
  type WorkWho,
} from "./loader.js";
import { pinsFor, statusDocsFor, type PinnedDoc, type StatusDoc } from "./pins.js";
import { issueAgentIds, redactReasons } from "./park-reason.js";
import { canChangeIssueWork, completionBlockers } from "./work-state.js";
import type { Viewer } from "../documents/access.js";
import type { Cipher } from "../documents/review.js";
import { coarseChild, setState, waitingOnText, withWorkState, type SetState, type WaitingOn } from "./state.js";
import {
  buildStrip,
  coarseStrip,
  lastOpenStage,
  workingOnRebuilt,
  type StripChild,
  type StripInputStage,
  type StripStage,
} from "./strip.js";
import { REDO_REASON } from "../documents/brief-addition-words.js";
import { rebuiltCopyOf } from "../documents/next-stage.js";
import { isOverdue } from "./waiting-age.js";
import { issueViewTitle, stageIndex } from "./stage-title.js";
import { liveAgentWhere } from "../live-agent.js";
import { nextStageOf, type MovingFeature } from "./waiting-summary-text.js";
import { parseLoopStages } from "../review-routing/loop-rules.js";

/** A stored loopStages value as declared; one that no longer parses reads as none. */
function lenientStages(raw: unknown): string[] {
  try {
    return parseLoopStages(raw);
  } catch {
    return [];
  }
}
import { workingOnItems, workingOnSets } from "./working.js";
import { briefHandoffs, briefsOfRootRuns } from "../documents/brief-handoff.js";
import { handoffFacts } from "../documents/state-facts.js";
import { rootRunsOfSets } from "./earlier-sets.js";
import { briefStage } from "./briefs.js";
import { briefFeatureName, documentStateLine } from "./state.js";
import { changesWaitingDocs } from "../documents/review-round.js";

export interface ProjectRow {
  id: string;
  name: string;
  /**
   * `url`: the tracker's page for the issue, as stored (the page links it only when it is http(s)).
   *
   * Secrets (CLAUDE.md "Secrets never leave their boundary", a written-down exception): WorkItem `title` and `url` are
   * the tracker's own text, emitted as stored. They are not redacted by exact value here: there is no principled set of
   * secret values to redact a tracker's text against (it is not any one agent's), Wardby's own tracker writes are
   * masked at the source (the agent's values are redacted before Wardby writes an issue), and the issue documents block
   * redacts against the deciding agent's values before writing. The MCP tools wrap them as untrusted tool output.
   */
  issue: { provider: string; key: string; title: string | null; url: string | null } | null;
  strip: ReturnType<typeof buildStrip>;
  waitingOn: string;
  updatedAt: Date;
  href: string;
  /**
   * Mark project done for issue-less work (#721, work started from a brief): the viewer may write every set of its
   * chain (work-state.ts chainScope, `complete_work` with `work`) and one has not ended yet (#721 R6-1).
   * Absent for an issue's project (its page's park.canComplete) and when it does not apply.
   */
  canComplete?: true;
  /**
   * Reopen for issue-less work that a person stopped or marked done (#721 critic check G5): every stage of it ended and
   * the viewer may write each (`work` state open, as Mark project done's scope). Absent otherwise.
   */
  canReopen?: true;
}

/** The issue documents block as the project view shows it (spec §3). `lastError` is a code and HTTP status only. */
export interface BlockView {
  /** The issue the block is on (what Show on issue is called with). */
  workItemId: string;
  state: "body" | "comment" | "off" | "pending";
  lastWrittenAt: string | null;
  lastError: string | null;
  canShow: boolean;
}

/**
 * One project's page (#721 §4, §12): `status` the readable status pages with an excerpt of each, newest first (an
 * issue-less project's too), and `pinned` the issue's pins in pin order (never on a project with no issue). The
 * excerpt is document content: shown only to people who can read the document.
 */
export type ProjectView = ProjectDetail & {
  block: BlockView | null;
  pinned: PinnedDoc[];
  status: StatusDoc[];
  /** The issue's own Parked or Stopped mark and its reason (people's text, as written); null for a project with no issue. */
  park: {
    workItemId: string;
    state: "parked" | "stopped" | "completed" | null;
    reason: string | null;
    /** Park…, Stop… or Reopen is the viewer's to use: write on every set and document linked (work-state.ts). */
    canChange: boolean;
    /**
     * Mark project done (#721 recovery 4, R6-1): canChange and the issue not parked, stopped or done. Whatever is
     * still open in it does not keep it back: the wrap-up stops its runs and asks no one any more.
     */
    canComplete: boolean;
  } | null;
};

export type ProjectDetail = ProjectRow & { sets: WorkRow[]; children: (StripChild & { strip: StripStage[] })[] };

/** Projects per page (as Approved). */
export const PROJECTS_PAGE = 25;
type ProjectKey = { kind: "issue"; root: LoadedIssue } | { kind: "chain"; firstSetId: string; sets: Set<string> };

interface Membership {
  /** Project key (`issue:<workItemId>` or `work:<setId>`) to its key and member rows. */
  projects: Map<string, { key: ProjectKey; rows: LoadedRow[] }>;
  inputs: Map<string, string[]>;
  /** Issue-less sets whose chain reached a set with an issue: stages of that issue's strip too. */
  joined: Map<string, string[]>;
}

/**
 * The sets with no live issue made by these routers' work: chain starts, whoever can read them. Archived sets (every
 * document archived, or none) are left out: they are never a stage, and walking them would read their content.
 */
async function issuelessSetsOf(db: PrismaClient, routers: readonly string[]): Promise<string[]> {
  if (routers.length === 0) return [];
  const rows = await db.documentSet.findMany({
    where: {
      routerAgentId: { in: [...routers] },
      workIssueLinks: { none: { detachedAt: null } },
      documents: { some: { reviewState: { not: "archived" } } },
    },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/**
 * Which project each readable row belongs to. A project's shape is the same for every viewer: the chains are walked
 * from every issue-less set of the routers involved (the readable rows' and those of the sets linked to the
 * projects' issues), not only from the sets this viewer reads. `focus` makes that issue a project root of its own
 * (its issue view).
 */
async function membership(db: PrismaClient, rows: LoadedRow[], focus?: LoadedIssue): Promise<Membership> {
  const inputs = new Map<string, string[]>();
  const caches = {
    inputs,
    origins: new Map<string, string[]>(),
    runs: new Map<string, string | null>(),
    sets: new Map<string, SetInfo>(),
  };
  const chains = new Map<string, ChainResult>();
  const walk = async (ids: string[]) => {
    const todo = [...new Set(ids)].filter((id) => !chains.has(id));
    for (const [id, c] of await walkChains(db, todo, caches)) chains.set(id, c);
  };
  const routers = new Set(rows.flatMap((r) => (r.routerAgentId ? [r.routerAgentId] : [])));
  const readableIssueless = rows.filter((r) => r.setId && !r.issue).map((r) => r.setId as string);
  await walk([...readableIssueless, ...(await issuelessSetsOf(db, [...routers]))]);

  const effective = new Map<LoadedRow, LoadedIssue | null>();
  for (const r of rows) effective.set(r, r.issue ?? (r.setId ? (chains.get(r.setId)?.issue ?? null) : null));
  const distinct = new Map<string, LoadedIssue>();
  for (const i of effective.values()) if (i) distinct.set(i.workItemId, i);
  const paths = await rootPaths(db, [...distinct.values()]);
  const rootOf = (issue: LoadedIssue) => {
    const path = paths.get(issue.workItemId) ?? [issue];
    return focus ? path.find((p) => p.workItemId === focus.workItemId) : path[path.length - 1];
  };

  // The routers of the sets linked to these projects' issues and their children: their chains may join the strips.
  const roots = new Map<string, LoadedIssue>();
  for (const i of distinct.values()) {
    const root = rootOf(i);
    if (root) roots.set(root.workItemId, root);
  }
  if (roots.size > 0) {
    const linked = await db.documentSet.findMany({
      where: {
        routerAgentId: { not: null, notIn: [...routers] },
        workIssueLinks: {
          some: {
            detachedAt: null,
            workItem: {
              OR: [
                { id: { in: [...roots.keys()] } },
                ...[...roots.values()].map((r) => ({ provider: r.provider, parentKey: r.key })),
              ],
            },
          },
        },
      },
      distinct: ["routerAgentId"],
      select: { routerAgentId: true },
    });
    await walk(
      await issuelessSetsOf(
        db,
        linked.flatMap((l) => (l.routerAgentId ? [l.routerAgentId] : [])),
      ),
    );
  }

  // Chain-joined sets per issue, and each issue-less chain's sets, from every walk.
  const joined = new Map<string, string[]>();
  const chainSets = new Map<string, Set<string>>();
  for (const [start, c] of chains) {
    if (c.issue) {
      // Every start is issue-less, so it is a stage of the issue its chain reached.
      joined.set(c.issue.workItemId, [...(joined.get(c.issue.workItemId) ?? []), start]);
      continue;
    }
    const sets = chainSets.get(c.firstSetId) ?? new Set<string>();
    for (const id of c.reached) sets.add(id);
    chainSets.set(c.firstSetId, sets);
  }

  const projects = new Map<string, { key: ProjectKey; rows: LoadedRow[] }>();
  const add = (id: string, key: ProjectKey, row: LoadedRow) => {
    const p = projects.get(id) ?? { key, rows: [] };
    p.rows.push(row);
    projects.set(id, p);
  };
  for (const r of rows) {
    const issue = effective.get(r) ?? null;
    if (issue) {
      const root = rootOf(issue);
      if (root) add(`issue:${root.workItemId}`, { kind: "issue", root }, r);
      continue;
    }
    if (!r.setId || focus) continue;
    const chain = chains.get(r.setId);
    if (!chain) continue;
    const sets = chainSets.get(chain.firstSetId) ?? new Set(chain.reached);
    add(`work:${chain.firstSetId}`, { kind: "chain", firstSetId: chain.firstSetId, sets }, r);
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
  const issueUrl = new Map(
    issueIds.length
      ? (await db.workItem.findMany({ where: { id: { in: issueIds } }, select: { id: true, url: true } })).map(
          (w) => [w.id, w.url] as const,
        )
      : [],
  );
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
            workState: true,
            stage: true,
            routerAgentId: true,
            planSet: { select: SET_LABEL_PLAN_SELECT },
            documents: {
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
              select: {
                id: true,
                title: true,
                kind: true,
                reviewState: true,
                statusPage: true,
                option: true,
                planPath: true,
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
  // Each stage router's current loopStages (#721): a set with a stage it still declares takes that place on the strip.
  const stageRouters = [...new Set(stageSets.flatMap((s) => (s.stage && s.routerAgentId ? [s.routerAgentId] : [])))];
  const loopStagesOf = new Map(
    stageRouters.length
      ? (
          await db.agent.findMany({
            where: liveAgentWhere({ id: { in: stageRouters } }),
            select: { id: true, loopStages: true },
          })
        ).map((a) => [a.id, lenientStages(a.loopStages)] as const)
      : [],
  );
  const stageInfo = new Map<
    string,
    {
      name: string;
      state: SetState;
      createdAt: Date;
      readable: boolean;
      workState: "parked" | "stopped" | "completed" | null;
      stageOrder: number | null;
      /** The set's own name (or a plan's number), for a project named after its first set. */
      setName: string;
    }
  >();
  // Sent back with nobody working on it yet: "Waiting · changes requested" on the strip too (#721 WS).
  const changesWaiting = await changesWaitingDocs(
    db,
    stageSets.flatMap((s) => s.documents.map((d) => ({ id: d.id, setId: s.id, state: d.reviewState }))),
  );
  for (const s of stageSets) {
    const row = rowBySet.get(s.id);
    // The mark comes from every document of the set, so every viewer sees the same strip; only the name, the link
    // and the summary line under it come from the viewer's readable row.
    const whole = setState(
      s.documents.map((d) => ({
        id: d.id,
        title: d.title,
        kind: d.kind === "design" ? "design" : "document",
        state: toDocState(d.reviewState),
        option: memberOption(d),
        version: d.currentVersion?.number ?? 0,
        updatedAt: d.updatedAt,
        readable: true,
        statusPage: d.statusPage,
        changesWaiting: changesWaiting.has(d.id),
      })),
      optionGroup,
    );
    const workState = asWorkHold(s.workState);
    const state = row ? { ...whole, summary: row.row.state.summary } : withWorkState(whole, workState);
    const setName = row?.row.title ?? setLabelOf(s, "");
    stageInfo.set(s.id, {
      // The stage label replaces the set name on the strip (stage-title.ts); only a readable stage shows either.
      name: issueViewTitle({ title: setName, stage: s.stage }).title,
      setName,
      // Only a readable stage orders by its label (strip.ts orderStages): an unreadable one orders as unstaged.
      stageOrder: row ? stageIndex(s.stage, (s.routerAgentId && loopStagesOf.get(s.routerAgentId)) || []) : null,
      state,
      createdAt: s.createdAt,
      readable: !!row,
      workState,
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
  // As plans/approval.ts runningPlanTicket (inFlightTicketRun), for every plan at once.
  const running = new Set(
    plans.length
      ? (
          await db.codingRun.findMany({
            where: {
              planSetId: { in: plans.map((p) => p.id) },
              planTicket: { not: null },
              run: { status: { in: ["pending", "running"] } },
            },
            select: { planSetId: true },
          })
        ).map((r) => r.planSetId)
      : [],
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
          workState: info.workState,
          createdAt: info.createdAt,
          stageOrder: info.stageOrder,
          inputs: ins.get(id) ?? [],
          href: `${projectHref}#stage-${id}`,
        },
      ];
    });
  // The agent's name and start time only on stages the viewer can read (spec §2c: anyone who can read the set).
  // Stages a redo stopped (start-over.ts): the work before each is for it (critic round 12).
  const rebuilt = new Set(
    (
      await db.documentSet.findMany({
        where: { id: { in: [...stageInfo.keys()] }, workState: "stopped", workStateReason: REDO_REASON },
        select: { id: true },
      })
    ).map((x) => x.id),
  );
  // Of those, the ones whose new copy is written: their stage reads Built again, not Being built again (round 13).
  const copied = new Set<string>();
  for (const id of rebuilt) if (await rebuiltCopyOf(db, id)) copied.add(id);
  const withWorking = (stages: StripStage[]) =>
    workingOnRebuilt(
      stages.map((s) =>
        s.setId && stageInfo.get(s.setId)?.readable ? { ...s, working: working.get(s.setId) ?? null } : s,
      ),
      rebuilt,
      copied,
    );

  // The brief each project started from (#721 proposal 1, brief-handoff.ts: its first set's root run is the run of a
  // job on the brief): the brief is the strip's first stage, and issue-less work is named after it.
  const firstSetOf = (e: (typeof entries)[number]): string | null => {
    if (e.key.kind === "chain") return e.key.firstSetId;
    const ids = (setsOfIssue.get(e.key.root.workItemId) ?? []).filter((id) => stageInfo.has(id));
    return ids.sort((a, b) => stageInfo.get(a)!.createdAt.getTime() - stageInfo.get(b)!.createdAt.getTime())[0] ?? null;
  };
  const firstSets = [...new Set(entries.flatMap((e) => firstSetOf(e) ?? []))];
  const briefOfSet = await briefsOfRootRuns(db, await rootRunsOfSets(db, firstSets));
  const briefIds = [...new Set(briefOfSet.values())];
  const briefRows = briefIds.length
    ? await db.document.findMany({
        where: { id: { in: briefIds } },
        select: { id: true, reviewState: true, setId: true, planSetId: true },
      })
    : [];
  const briefHand = await briefHandoffs(db, briefRows);
  const readableDoc = new Map(
    readable.flatMap((r) => (r.setId === null ? r.row.documents.map((d) => [d.id, { r, d }] as const) : [])),
  );
  const briefStageOf = (setId: string | null): { stage: StripStage; name: string | null } | null => {
    const briefId = setId ? briefOfSet.get(setId) : undefined;
    if (!briefId) return null;
    const row = briefRows.find((b) => b.id === briefId);
    const hand = briefHand.get(briefId);
    // Once its hand-off started a stage, the brief is simply done (#721 R7-6): "✓ Brief", the next stage beside it
    // says what started. Before that, what the hand-off is doing.
    const sub =
      row && !hand?.started
        ? documentStateLine({
            state: isReviewState(row.reviewState) ? row.reviewState : "draft",
            handoff: hand ? handoffFacts(hand) : null,
          }).label
        : "";
    const seen = readableDoc.get(briefId);
    // A brief the viewer cannot read keeps its place and mark, not its link or its title.
    return { stage: briefStage(seen ? seen.d.pagePath : null, seen ? sub : ""), name: seen ? seen.d.title : null };
  };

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
        building: childPlans.some((p) => running.has(p.id)) || (mark !== null && mark.status !== "failed"),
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
        working: visible ? mark : null,
        strip: withWorking(strip.stages),
      });
    }

    const built = buildStrip({ stages: stagesOf(stageSetIds, href), children: kids.map(({ strip: _, ...k }) => k) });
    const brief = briefStageOf(firstSetOf(e));
    const strip = { ...built, stages: [...(brief ? [brief.stage] : []), ...withWorking(built.stages)] };
    // Archiving every set of a project removes it.
    if (strip.stages.length === 0 && e.rows.every((r) => r.row.state.archived)) continue;

    const hereStage = strip.stages.find((s) => s.here);
    const waitingOn = !hereStage
      ? ""
      : hereStage.setId
        ? (rowBySet.get(hereStage.setId)?.row.waitingOn ?? "")
        : waitingOnText({ on: "children", detail: hereStage.sub });
    const name = issue
      ? (issue.title ?? issue.key)
      : brief?.name
        ? // Work started from a brief the viewer reads is named after it (#721 proposal 1), never the set's slug.
          briefFeatureName(brief.name)
        : // Otherwise after its first set: its name, never its stage label.
          (strip.stages.flatMap((s) =>
            s.label !== null && s.setId ? [stageInfo.get(s.setId)?.setName ?? s.label] : [],
          )[0] ?? e.rows[0].row.title);
    const rows = [...e.rows].sort((a, b) => a.firstDocCreatedAt.getTime() - b.firstDocCreatedAt.getTime());
    out.push({
      id: issue ? issue.workItemId : (e.key as { firstSetId: string }).firstSetId,
      name,
      issue: issue
        ? { provider: issue.provider, key: issue.key, title: issue.title, url: issueUrl.get(issue.workItemId) ?? null }
        : null,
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

/** One readable document linked to an issue, as its own row (a lone-document row of that issue's view). */
function loneDocumentRow(r: LoadedRow, d: LoadedRow["docs"][number], issue: LoadedIssue, viewer: WorkViewer): WorkRow {
  // The row actions the set's row computed for this document (none for a rejected one, which that row leaves out).
  const listed = r.row.documents.find((x) => x.id === d.id);
  const state = setState(
    [
      {
        id: d.id,
        title: d.title,
        kind: d.kind,
        state: d.state,
        option: memberOption(d),
        version: d.version,
        updatedAt: d.updatedAt,
        readable: true,
        statusPage: d.statusPage,
        changesWaiting: listed?.changesWaiting === true,
      },
    ],
    optionGroup,
  );
  // What this one document waits on: its set's line when the set waits on review too; otherwise its writer.
  const own = r.row.waitingFor;
  const waitingFor: WaitingOn | null =
    state.done || state.archived || r.row.workState
      ? null
      : state.tone === "review" || state.tone === "choose"
        ? r.row.state.tone === state.tone && own
          ? own
          : { on: state.tone === "choose" ? "choice" : "review", who: [] }
        : // Sent back while reviewers still owe this document a verdict: its own line (the router waits for them).
          state.tone === "changes" && r.verdictsOf.get(d.id)
          ? r.verdictsOf.get(d.id)!
          : {
              on: "author",
              who: r.row.agentName ?? "its owner",
              changesRequested: state.tone === "changes",
              // Who asked for changes: the set's names, when this is the set's only document sent back.
              requestedBy:
                state.tone === "changes" &&
                own?.on === "author" &&
                r.row.documents.filter((x) => x.state === "changes_requested").length === 1
                  ? (own.requestedBy ?? [])
                  : [],
            };
  const waitingOn = waitingFor ? waitingOnText(waitingFor) : "";
  return {
    id: d.id,
    kind: "document",
    title: d.title,
    issue: {
      workItemId: issue.workItemId,
      provider: issue.provider,
      key: issue.key,
      title: issue.title,
      url: issue.url ?? null,
    },
    // The document's own agent when it has a live one (id and name of the same agent; r.agents holds live agents
    // only), else the row's.
    ...(() => {
      const own = d.agentId ? r.agents.find((a) => a.id === d.agentId) : undefined;
      return own ? { agentId: own.id, agentName: own.name } : { agentId: r.row.agentId, agentName: r.row.agentName };
    })(),
    repository: d.repository ?? r.row.repository,
    state,
    waitingOn,
    waitingFor,
    updatedAt: d.updatedAt,
    approvedAt: state.done ? d.updatedAt : null,
    documents: [
      {
        id: d.id,
        title: d.title,
        kind: d.kind,
        state: d.state,
        option: d.option,
        label: d.label,
        superState: superState(d.state),
        outcome: outcome(d.state),
        version: d.version,
        pagePath: `/d/${d.id}`,
        canApprove: listed?.canApprove ?? false,
        approveHandsTo: listed?.approveHandsTo ?? null,
        canOpenReview: listed?.canOpenReview ?? false,
        canChoose: listed?.canChoose ?? false,
        asksYou: listed?.asksYou ?? false,
        othersWaitOnYou: listed?.othersWaitOnYou ?? false,
        waitingDays: listed?.waitingDays ?? null,
        waitingSince: listed?.waitingSince ?? null,
        inputChanged: listed?.inputChanged ?? false,
        inputChangeCount: listed?.inputChangeCount ?? 0,
        onHold: listed?.onHold ?? false,
        statusPage: d.statusPage,
        acceptedByAgent: listed?.acceptedByAgent ?? null,
        ...(listed?.partOf ? { partOf: listed.partOf } : {}),
        ...(listed?.changesWaiting ? { changesWaiting: true as const } : {}),
        ...(listed?.carried ? { carried: true as const } : {}),
        // The set row's label for it (the one state line); a rejected document the set row leaves out reads its own.
        stateLabel: listed?.stateLabel ?? stateBadge(d.state, { acceptedByAgent: listed?.acceptedByAgent ?? null }),
      },
    ],
    rejectedCount: 0,
    canArchive: canArchiveAll([d], viewer.actsFor),
    archiveIds: d.state === "archived" ? [] : [d.id],
    canHold: false,
    canComplete: false,
    working: null,
    ...(() => {
      // A review or choice the row asks of a Waiting document; else this document's own spot checks (#721 §11).
      const spotChecks = r.row.spotChecks.filter((c) => c.documentId === d.id);
      const reviewAsk = d.state === "in_review" && r.row.ask !== "spot_check" ? r.row.ask : null;
      const ask = reviewAsk ?? (spotChecks.length ? ("spot_check" as const) : null);
      return {
        ask,
        askedAt: ask ? r.row.askedAt : null,
        othersWaitOnYou: ask !== null && (listed?.othersWaitOnYou ?? false),
        spotChecks,
      };
    })(),
    workState: r.row.workState,
    workStateReason: r.row.workStateReason,
    workStateBy: r.row.workStateBy,
    parkedWith: r.row.parkedWith,
    gate: false,
    gateTier: null,
    stage: null,
    waitingDays: listed?.waitingDays ?? null,
    waitingSince: listed?.waitingSince ?? null,
    waitingThresholdDays: r.row.waitingThresholdDays,
    overdue: isOverdue(listed?.waitingDays ?? null, r.row.waitingThresholdDays),
    inputChanged: listed?.inputChanged ?? false,
    inputChangeCount: listed?.inputChangeCount ?? 0,
    onHold: listed?.onHold ?? false,
    // A document row is no set: there is no stage to resume on it.
    runFailed: null,
    canResume: false,
  };
}

/**
 * The view of an issue whose only links are document-level (D10: a ticket Wardby created that links one of the
 * run's documents). Its rows are the linked documents the viewer can read, each its own row; its strip is the
 * ticket's coarse state (as the parent's child row has it, when the parent is tracked). Null when the viewer reads
 * none of them.
 */
async function documentProject(
  db: PrismaClient,
  rows: LoadedRow[],
  issue: LoadedIssue,
  viewer: WorkViewer,
): Promise<ProjectDetail | null> {
  const lone: { row: WorkRow; createdAt: Date }[] = [];
  for (const r of rows) {
    for (const d of r.docs) {
      if (!(r.docIssues.get(d.id) ?? []).some((i) => i.workItemId === issue.workItemId)) continue;
      lone.push({ row: loneDocumentRow(r, d, issue, viewer), createdAt: d.createdAt });
    }
  }
  if (lone.length === 0) return null;
  lone.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.row.id.localeCompare(b.row.id));
  const sets = lone.map((l) => l.row);

  // The coarse state and working mark the parent's view gives this child.
  let child: (StripChild & { strip: StripStage[] }) | undefined;
  if (issue.parentKey) {
    const parent = await db.workItem.findUnique({
      where: { provider_key: { provider: issue.provider, key: issue.parentKey } },
      select: { id: true, provider: true, key: true, title: true, parentKey: true },
    });
    if (parent) {
      const focus = { workItemId: parent.id, ...parent };
      const projects = await assemble(db, await membership(db, rows, focus), rows);
      child = projects.find((p) => p.id === parent.id)?.children.find((c) => c.key === issue.key && c.href !== null);
    }
  }
  const coarse =
    child?.coarse ??
    coarseChild({ storyDone: sets.every((r) => r.state.done), plan: "none", building: false, pr: "none" });
  const stages = coarseStrip(coarse, child?.working ?? null);
  const done = coarse === "merged";
  return {
    id: issue.workItemId,
    name: issue.title ?? issue.key,
    issue: { provider: issue.provider, key: issue.key, title: issue.title, url: issue.url ?? null },
    strip: { stages, children: [], done, here: done ? null : coarse },
    waitingOn: sets.find((r) => r.waitingOn)?.waitingOn ?? "",
    updatedAt: sets.reduce((a, r) => (r.updatedAt > a ? r.updatedAt : a), sets[0].updatedAt),
    href: issueHref(issue),
    sets,
    children: [],
  };
}

const toProjectRow = ({ sets: _s, children: _c, ...row }: ProjectDetail): ProjectRow => row;

/**
 * Whether issue-less work can be marked done as a whole (#721 Mark project done, chain scope): it has sets, the viewer
 * may change each (canHold, the rule setWorkState checks), and at least one of them has not ended yet (not stopped or
 * finished). Open stages do not keep it back (#721 R6-1): the project's wrap-up ends them, stopping their runs
 * (work-state.ts setWorkState). The server checks the write again.
 */
function chainCompletable(p: ProjectDetail, viewerMayAct: boolean): boolean {
  if (p.issue || !viewerMayAct) return false;
  const sets = p.sets.filter((r) => r.kind === "set" && !r.state.archived);
  // Only while the project is open (#721 R7-1): a project that has ended (every stage done, nothing at work) has nothing
  // to wrap up, so Mark project done is never offered on it.
  return (
    projectOpen(p) && sets.length > 0 && sets.every((r) => r.canHold) && sets.some((r) => !isEndedWork(r.workState))
  );
}
/**
 * Whether ended issue-less work can be reopened as a whole: the project has ended, a person stopped or marked done at
 * least one stage of it, and each stage is the viewer's to change. A stage its reviewers finished counts as ended too
 * (#721 R15 1.4, D7): stopping the last open stage after others were done ends the project, and Reopen project brings
 * it back; reopen_work then reopens the stopped stages and leaves the done ones as they are.
 */
function chainReopenable(p: ProjectDetail, viewerMayAct: boolean): boolean {
  if (p.issue || !viewerMayAct || projectOpen(p)) return false;
  const sets = p.sets.filter((r) => r.kind === "set" && !r.state.archived);
  return (
    sets.some((r) => isEndedWork(r.workState)) &&
    sets.every((r) => r.canHold && (isEndedWork(r.workState) || r.state.done))
  );
}
const withCompletable = (p: ProjectDetail, viewerMayAct: boolean): ProjectDetail =>
  chainCompletable(p, viewerMayAct)
    ? { ...p, canComplete: true }
    : chainReopenable(p, viewerMayAct)
      ? { ...p, canReopen: true }
      : p;

/**
 * Every project of a load's rows, assembled once per rows list (#721 R16 SC4): the feature card, the held ask's
 * Mark project done and the counts name a project from the same assembly, never a second walk that could differ.
 */
const projectsOfRows = new WeakMap<LoadedRow[], Promise<ProjectDetail[]>>();
async function allProjects(db: PrismaClient, rows: LoadedRow[]): Promise<ProjectDetail[]> {
  let made = projectsOfRows.get(rows);
  if (!made) {
    made = (async () => assemble(db, await membership(db, rows), rows))();
    projectsOfRows.set(rows, made);
    // A failed assembly is not kept: the next caller tries again.
    made.catch(() => projectsOfRows.delete(rows));
  }
  return made;
}

/** Marks the set whose Stop ends the project (#721 R15 1.4, D7): its one stage still open, while the project is. */
function withStopEnds(p: ProjectDetail): ProjectDetail {
  const last = projectOpen(p) ? lastOpenStage(p.strip.stages) : null;
  if (!last) return p;
  return { ...p, sets: p.sets.map((r) => (r.id === last && r.kind === "set" ? { ...r, stopEndsProject: true } : r)) };
}

/** The sets of these rows whose Stop ends their project (#721 R15 1.4): the Work index's Stop dialogs say so. */
export async function stopEndingSets(db: PrismaClient, rows: LoadedRow[]): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const p of await allProjects(db, rows))
    for (const r of withStopEnds(p).sets) if (r.stopEndsProject) ids.add(r.id);
  return ids;
}

/** The states of a stage's document that leads it: the one in review (or decided), ahead of its drafts. */
const OVERVIEW_STATES = new Set(["in_review", "changes_requested", "approved"]);

/**
 * Waiting for me's "Your features" (#721 X, proposal 1): the open projects (as the Projects tab builds them, from the same
 * loaded rows as the tab's list) that the viewer owns and that ask nothing of them, newest activity first. A project
 * is the viewer's when they own a document of its first stage (the set it started with, e.g. its brief): the
 * narrowest reading of "a feature the viewer owns" (not any stage they own a document of, and not a team they act
 * for). Stopped or archived work, and a project with any row asking the viewer, are left out. Each row's stages stop
 * at the current one: the product does not know the plan, so no stage still to come is drawn.
 */
export async function movingFeatures(
  db: PrismaClient,
  rows: LoadedRow[],
  principalId: string,
): Promise<MovingFeature[]> {
  // A moving feature starts at a row of theirs that asks nothing of them: with none among the rows no project can
  // be one, and no chain needs walking (most viewers on most loads).
  if (!rows.some((r) => r.row.ask === null && r.docs.some((d) => d.ownerId === principalId))) return [];
  const bySet = new Map(rows.flatMap((r) => (r.setId ? [[r.setId, r] as const] : [])));
  const out: MovingFeature[] = [];
  // The viewer's own documents on hold (#721 E6): an owner item (Waiting for me's held rows), so never a feature
  // that needs nothing from them. A hold its agent is rewriting asks nothing of them yet (held.ts skips it too), so
  // its feature stays here.
  const heldMine = new Set(
    rows
      .flatMap((l) =>
        l.row.documents.filter(
          (d) => d.onHold && !d.holdRewriting && l.docs.some((x) => x.id === d.id && x.ownerId === principalId),
        ),
      )
      .map((d) => d.id),
  );
  for (const p of await allProjects(db, rows)) {
    if (p.sets.some((r) => r.ask !== null || r.documents.some((d) => heldMine.has(d.id)))) continue;
    // An agent at work on one of its sets now (#721 CG): the newest live mark. While one works the feature is moving
    // even when every set so far is done (a finished brief whose router is deciding, or the agent it started).
    const liveSet = p.sets
      .filter((r) => r.working !== null && r.working.status !== "failed")
      .sort((a, b) => b.working!.startedAt.getTime() - a.working!.startedAt.getTime())[0];
    // The run tree says whether it is the router deciding or the agent it started (working.ts stage, #721 CG).
    const nextStage = liveSet ? nextStageOf(liveSet.working) : null;
    if (!nextStage && p.strip.done) continue;
    // Nothing left moving: every set ended, stopped or parked (parked work waits on a person, not on the chain).
    if (!nextStage && p.sets.every((r) => r.state.archived || r.state.done || r.workState !== null)) continue;
    const first = p.strip.stages.find((st) => st.setId !== null);
    const firstRow = first?.setId ? bySet.get(first.setId) : undefined;
    // Theirs through its brief too (#721 proposal 1): the brief, the strip's first stage, is a document they own.
    const lead = p.strip.stages[0];
    const ownsBrief =
      lead !== undefined &&
      lead.setId === null &&
      lead.href !== null &&
      rows.some(
        (r) =>
          r.setId === null &&
          r.row.documents.some((d) => d.pagePath === lead.href) &&
          r.docs.some((d) => d.ownerId === principalId),
      );
    if (!firstRow || !(ownsBrief || firstRow.docs.some((d) => d.ownerId === principalId))) continue;
    const hereAt = p.strip.stages.findIndex((st) => st.here);
    const here = hereAt >= 0 ? p.strip.stages[hereAt] : undefined;
    const stages = here ? p.strip.stages.slice(0, hereAt + 1) : p.strip.stages.filter((st) => st.mark !== "todo");
    const hereRow = here?.setId ? bySet.get(here.setId) : undefined;
    // "Open <stage>" opens the stage's document in review (the overview), not its first draft (#721 proposal 1).
    const docs = hereRow?.row.documents ?? [];
    const doc =
      docs.find((d) => !d.statusPage && OVERVIEW_STATES.has(d.state)) ??
      docs.find((d) => !d.statusPage && !d.partOf) ??
      docs.find((d) => !d.statusPage) ??
      docs[0];
    out.push({
      id: p.id,
      name: p.name,
      setName: firstRow.row.title !== p.name ? firstRow.row.title : null,
      href: p.href,
      stages,
      waitingOn: p.waitingOn,
      // The stage's label names the link; a stage with none (a set no stage kind names) falls back to its set's title.
      open: doc && hereRow ? { stage: here?.label ?? hereRow.row.title, pagePath: doc.pagePath } : null,
      nextStage,
      ...(await wrapUpOf(db, p, principalId)),
      updatedAt: p.updatedAt,
    });
  }
  return out.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.id.localeCompare(b.id));
}

/**
 * Mark project done on a document on hold (#721 R16 4.6): its feature's card gives way to the hold item on Waiting for
 * me (movingFeatures leaves a project with a held document of the viewer's out), so the item carries the wrap-up, the
 * same as the card would (wrapUpOf). By held document id; only those with a wrap-up to offer.
 */
export async function heldWrapUps(
  db: PrismaClient,
  rows: LoadedRow[],
  principalId: string,
  held: readonly { documentId: string }[],
): Promise<
  Map<string, { projectId: string; projectName: string; canComplete: true; complete: MovingFeature["complete"] }>
> {
  const out = new Map<
    string,
    { projectId: string; projectName: string; canComplete: true; complete: MovingFeature["complete"] }
  >();
  if (held.length === 0) return out;
  const wanted = new Set(held.map((a) => a.documentId));
  for (const p of await allProjects(db, rows)) {
    const ids = p.sets.flatMap((r) => r.documents.filter((d) => wanted.has(d.id)).map((d) => d.id));
    if (ids.length === 0) continue;
    const wrap = await wrapUpOf(db, p, principalId);
    if (!wrap.canComplete || !wrap.complete) continue;
    for (const id of ids)
      out.set(id, { projectId: p.id, projectName: p.name, canComplete: true, complete: wrap.complete });
  }
  return out;
}

/**
 * Mark project done on a feature card (#721 R6-1): the owner's, as on the project page (chainCompletable for work with
 * no issue; for an issue, write on everything linked to it and the issue not parked, stopped or done), with the
 * target complete_work takes. Empty when it does not apply.
 */
async function wrapUpOf(
  db: PrismaClient,
  p: ProjectDetail,
  principalId: string,
): Promise<Pick<MovingFeature, "canComplete" | "complete">> {
  if (!p.issue) return chainCompletable(p, true) ? { canComplete: true, complete: { work: p.id } } : {};
  const item = await db.workItem.findUnique({ where: { id: p.id }, select: { workState: true } });
  if (!item || item.workState !== null || !(await canChangeIssueWork(db, p.id, principalId, false))) return {};
  return { canComplete: true, complete: { issue: `${p.issue.provider}:${p.issue.key}` } };
}

/**
 * An open project: its strip not done, or an agent at work on it now (its router deciding what starts next, or the
 * agent it started), or a brief of it still with its router (#721 K1): never Finished while that run is live.
 */
export const projectOpen = (p: Pick<ProjectDetail, "strip" | "sets">): boolean =>
  !p.strip.done || p.sets.some(inProgress);

/**
 * The Projects count alone, for the badge on the index's other tabs: the open projects the viewer can see, never
 * filtered, counted as listProjects counts its `openCount`.
 */
export async function countOpenProjects(db: PrismaClient, who: WorkWho): Promise<number> {
  const { rows } = await loadWork(db, who);
  return (await allProjects(db, rows)).filter(projectOpen).length;
}

/** The Projects tab: open projects (or the Done group), newest change first, paged by a cursor on (updatedAt, id). */
export async function listProjects(
  db: PrismaClient,
  who: WorkWho,
  /** `viewerMayAct`: false for a caller who may never change work (an agent, a share link): no canComplete. */
  opts: { done: boolean; cursor?: string; limit?: number; viewerMayAct?: boolean },
): Promise<{ rows: ProjectRow[]; next: string | null; openCount: number; doneCount: number }> {
  const { rows } = await loadWork(db, who);
  const all = await allProjects(db, rows);
  const projects = all.filter((p) => projectOpen(p) !== opts.done);
  const { page, next } = pageByTime(
    projects,
    (p) => p.updatedAt,
    (p) => p.id,
    opts.cursor,
    opts.limit ?? PROJECTS_PAGE,
  );
  // The Projects tab's count (open projects the viewer can see), computed only here: the other tabs leave it null.
  // doneCount is the Done projects fold's count (#721 4d), shown before the fold is opened.
  const openCount = all.filter(projectOpen).length;
  return {
    rows: page.map((p) => toProjectRow(withCompletable(p, opts.viewerMayAct !== false))),
    next,
    openCount,
    doneCount: all.length - openCount,
  };
}

/**
 * One project's view (spec §2 Issue view): by an issue (that issue is the root, so a child ticket opens its own
 * view), or by a set of issue-less work (the chain it belongs to; the issue's project once the chain has one).
 * Null when the viewer can read none of its documents.
 */
export async function getProject(
  db: PrismaClient,
  who: WorkWho,
  ref: { issue: { provider: string; key: string } } | { work: string },
  /** Redacts the park reasons on read, the issue's and each set's; without one every reason is left out. */
  cipher?: Cipher,
  /** The caller as the server checks them (an agent or a share link can never park, stop or reopen: park.canChange). */
  actor?: Viewer,
): Promise<ProjectView | null> {
  const viewer = workViewer(who);
  const { rows } = await loadWork(db, viewer, cipher);
  if ("issue" in ref) {
    const item = await db.workItem.findUnique({
      where: { provider_key: { provider: ref.issue.provider, key: ref.issue.key } },
      select: { id: true, provider: true, key: true, title: true, parentKey: true, url: true },
    });
    if (!item) return null;
    const focus = { workItemId: item.id, ...item };
    const found = await assemble(db, await membership(db, rows, focus), rows);
    const issueProject = found.find((p) => p.id === item.id);
    const project = issueProject ? withStopEnds(issueProject) : await documentProject(db, rows, focus, viewer);
    return project ? { ...project, ...(await pageExtras(db, project, item.id, viewer, cipher, actor)) } : null;
  }
  const projects = await allProjects(db, rows);
  const chain =
    projects.find((p) => (!p.issue && p.id === ref.work) || p.strip.stages.some((s) => s.setId === ref.work)) ??
    projects.find((p) => p.sets.some((r) => r.id === ref.work)) ??
    null;
  const mayAct = !actor || (actor.kind === "principal" && !actor.shareLinkId);
  return chain
    ? { ...withCompletable(withStopEnds(chain), mayAct), ...(await pageExtras(db, chain, null, viewer, cipher, actor)) }
    : null;
}

/** The block, the pins and the status pages of a project's page: computed for the one project only. */
async function pageExtras(
  db: PrismaClient,
  project: ProjectDetail,
  workItemId: string | null,
  viewer: WorkViewer,
  cipher: Cipher | undefined,
  actor: Viewer | undefined,
): Promise<Pick<ProjectView, "block" | "pinned" | "status" | "park">> {
  const setIds = [
    ...new Set([
      ...project.strip.stages.flatMap((s) => (s.setId ? [s.setId] : [])),
      ...project.sets.flatMap((r) => (r.kind === "set" ? [r.id] : [])),
    ]),
  ];
  const [block, pinned, status, item] = await Promise.all([
    workItemId ? blockView(db, workItemId, viewer) : null,
    workItemId ? pinsFor(db, { workItemId, viewer }) : [],
    statusDocsFor(db, { workItemId, setIds, viewer }),
    workItemId
      ? db.workItem.findUnique({ where: { id: workItemId }, select: { workState: true, workStateReason: true } })
      : null,
  ]);
  const state = asWorkHold(item?.workState);
  const park: ProjectView["park"] = workItemId
    ? {
        workItemId,
        state,
        reason: state ? await parkReason(db, cipher, workItemId, item?.workStateReason ?? null) : null,
        canChange: await canChangeIssueWork(db, workItemId, viewer, state !== null, actor),
        canComplete: false,
      }
    : null;
  // The project's wrap-up (#721 R6-1): offered whatever is still open in it; it stops the runs still going.
  // Never on a project that has already ended (#721 R7-1): offered while its strip is open, an agent works on it, or
  // anything linked to the issue (a lone document too) still waits on someone.
  if (
    park &&
    state === null &&
    park.canChange &&
    (projectOpen(project) || (await completionBlockers(db, setIds, { workItemId })) > 0)
  )
    park.canComplete = true;
  return { block, pinned, status, park };
}

/**
 * The issue's park reason as a viewer reads it: redacted again, on every read, against the agent of every set and
 * document live-linked to the issue now (it was redacted only against those linked when it was written). No cipher,
 * no reason.
 */
async function parkReason(
  db: PrismaClient,
  cipher: Cipher | undefined,
  workItemId: string,
  stored: string | null,
): Promise<string | null> {
  if (stored === null || !cipher) return null;
  const [reason] = await redactReasons(db, cipher, [{ text: stored, agentIds: await issueAgentIds(db, workItemId) }]);
  return reason;
}

async function blockView(db: PrismaClient, workItemId: string, viewer: WorkViewer): Promise<BlockView | null> {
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
