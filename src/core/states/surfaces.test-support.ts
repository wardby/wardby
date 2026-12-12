/**
 * What each surface shows for a stage, read through the same functions the app uses, normalized to words and the
 * three facts. A surface that shows nothing for a fact reports null, which never matches the spec.
 *
 * On `main` these adapters read each surface's own word builders. When the surfaces move to the one state function,
 * each adapter shrinks to reading that function's result; the expectations in spec.test-support.ts do not change.
 */
import type { PrismaClient } from "#prisma";
import { getReviewView, type ReviewView } from "../documents/review.js";
import { listProjects } from "../work/projects.js";
import { listWork, type WorkRow } from "../work/rows.js";
import { namesList } from "./spec.test-support.js";
import type { Person, Stage } from "./world.test-support.js";

export interface ObservedFacts {
  done: boolean | null;
  holder: string | null;
  working: boolean | null;
}

export interface Observed {
  page: { headline: string; line: string | null; facts: ObservedFacts };
  work: { words: string; facts: ObservedFacts };
  projects: { words: string; facts: ObservedFacts };
  mcp: { code: string; facts: ObservedFacts };
}

/**
 * The page's review headline on `main`, built as src/web/app/review-model.ts bannerText builds it from the same view
 * (core code cannot import the browser app). Replaced by the state function's words when the page moves to it.
 */
const MAIN_STATE_LABEL: Record<ReviewView["state"], string> = {
  draft: "Draft",
  in_review: "In review",
  changes_requested: "Changes requested",
  approved: "Approved",
  rejected: "Rejected",
  archived: "Archived",
};
function mainHeadline(v: ReviewView): string {
  if (v.state === "approved" && v.forced)
    return `Approved (forced by ${v.forced.byName}) · ${v.forced.notes.join(" · ")}`;
  const head = `${MAIN_STATE_LABEL[v.state]} · v${v.currentVersion}`;
  if (v.state === "draft" || v.state === "archived" || v.state === "rejected" || v.progress.total === 0) return head;
  return `${head} · ${v.progress.approved} of ${v.progress.total} approved`;
}

/** The document page, as its owner sees it: the review headline, and who still owes a verdict. */
async function observePage(db: PrismaClient, stage: Stage, owner: Person): Promise<Observed["page"]> {
  const view = await getReviewView(db, stage.documentId, { kind: "principal", principalId: owner.id });
  const owing = view.reviewers.filter((r) => !(r.current && r.verdict === "approved")).map((r) => r.name);
  return {
    headline: mainHeadline(view),
    line: null,
    facts: {
      done: view.state === "approved",
      holder: view.state === "in_review" || view.state === "changes_requested" ? namesList(owing) || null : null,
      working: null,
    },
  };
}

/** The Work card for the stage's set, as its owner sees it, from whichever tab holds it. */
async function observeWork(db: PrismaClient, stage: Stage, owner: Person): Promise<Observed["work"]> {
  for (const tab of ["waiting", "active", "approved"] as const) {
    const list = await listWork(db, owner.id, { tab });
    if ("redirect" in list) continue;
    const row = list.rows.find((r: WorkRow) => r.id === stage.setId);
    if (!row) continue;
    const words = [row.title, row.state.summary, row.waitingOn, row.working?.agentName]
      .filter((w): w is string => typeof w === "string" && w.length > 0)
      .join(" · ");
    return {
      words: tab === "approved" ? `Done: ${words}` : words,
      facts: {
        done: tab === "approved",
        holder: row.working?.agentName ?? (row.waitingOn || null),
        working: row.working ? row.working.status !== "failed" : false,
      },
    };
  }
  return { words: "(not on the Work page)", facts: { done: null, holder: null, working: null } };
}

/** The stage's chip on its project's strip, as its owner sees it (open projects, then done ones). */
async function observeProjects(db: PrismaClient, stage: Stage, owner: Person): Promise<Observed["projects"]> {
  for (const done of [false, true]) {
    const { rows } = await listProjects(db, owner.id, { done, limit: 100 });
    for (const project of rows) {
      const chip = project.strip.stages.find((s) => s.setId === stage.setId);
      if (!chip) continue;
      const words = [chip.label, chip.mark === "done" ? "✓" : null, chip.sub, chip.working?.agentName]
        .filter((w): w is string => typeof w === "string" && w.length > 0)
        .join(" · ");
      return {
        words,
        facts: {
          done: chip.mark === "done",
          holder: chip.working?.agentName ?? (chip.here ? project.waitingOn || null : null),
          working: chip.working ? chip.working.status !== "failed" : false,
        },
      };
    }
  }
  return { words: "(not on Projects)", facts: { done: null, holder: null, working: null } };
}

/**
 * list_work's row for the stage's set. MCP returns the Work row through mcpRow (src/mcp/tools/work.ts), which only
 * drops the row actions, so the row is read here directly (importing the MCP tools would pull in the whole server).
 * Its state tone stands for the state code.
 */
async function observeMcp(db: PrismaClient, stage: Stage, owner: Person): Promise<Observed["mcp"]> {
  for (const tab of ["waiting", "active", "approved"] as const) {
    const list = await listWork(db, owner.id, { tab });
    if ("redirect" in list) continue;
    const found = list.rows.find((r: WorkRow) => r.id === stage.setId);
    if (!found) continue;
    const row = found;
    return {
      code: row.state.tone,
      facts: {
        done: row.state.done,
        holder: row.working?.agentName ?? (row.waitingOn || null),
        working: row.working ? row.working.status !== "failed" : false,
      },
    };
  }
  return { code: "(not in list_work)", facts: { done: null, holder: null, working: null } };
}

export async function observe(db: PrismaClient, stage: Stage, owner: Person): Promise<Observed> {
  return {
    page: await observePage(db, stage, owner),
    work: await observeWork(db, stage, owner),
    projects: await observeProjects(db, stage, owner),
    mcp: await observeMcp(db, stage, owner),
  };
}
