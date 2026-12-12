/**
 * What each surface shows for a stage, read through the same functions the app uses, normalized to words and the
 * three facts. A surface that shows nothing for a fact reports null, which never matches the spec.
 *
 * On `main` these adapters read each surface's own word builders. When the surfaces move to the one state function,
 * each adapter shrinks to reading that function's result; the expectations in spec.test-support.ts do not change.
 */
import type { PrismaClient } from "#prisma";
import { getReviewView } from "../documents/review.js";
import type { Action } from "./model.js";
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
  /** What the document page offers the owner and the step's reviewer, by the spec's action names. Sorted. */
  actions: { owner: string[]; reviewer: string[] };
  work: { words: string; facts: ObservedFacts };
  projects: { words: string; facts: ObservedFacts };
  mcp: { code: string; facts: ObservedFacts };
}

/** The document page, as its owner sees it: the stage's headline and line, and its three facts. */
async function observePage(db: PrismaClient, stage: Stage, owner: Person): Promise<Observed["page"]> {
  const view = await getReviewView(db, stage.documentId, { kind: "principal", principalId: owner.id });
  if (!view.stage) {
    return { headline: "(no stage on the page)", line: null, facts: { done: null, holder: null, working: null } };
  }
  return {
    headline: view.stage.headline,
    line: view.stage.line,
    facts: {
      done: view.stage.facts.done,
      holder: namesList(view.stage.facts.holder) || null,
      working: view.stage.facts.working,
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
    // The row's line and facts come from the state model (loader.ts rowState); the tab it sits on is the done fact.
    return {
      words: row.state.line,
      facts: { done: tab === "approved", holder: namesList(row.state.holder) || null, working: row.state.working },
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
      return {
        words: chip.chip ?? "(no chip)",
        facts: { done: chip.facts.done, holder: namesList(chip.facts.holder) || null, working: chip.facts.working },
      };
    }
  }
  return { words: "(not on Projects)", facts: { done: null, holder: null, working: null } };
}

/**
 * list_work's row for the stage's set. MCP returns the Work row through mcpRow (src/mcp/tools/work.ts), which only
 * drops the row actions, so the row is read here directly (importing the MCP tools would pull in the whole server).
 * Its state carries the model's MCP code and the three facts.
 */
async function observeMcp(db: PrismaClient, stage: Stage, owner: Person): Promise<Observed["mcp"]> {
  for (const tab of ["waiting", "active", "approved"] as const) {
    const list = await listWork(db, owner.id, { tab });
    if ("redirect" in list) continue;
    const found = list.rows.find((r: WorkRow) => r.id === stage.setId);
    if (!found) continue;
    const row = found;
    return {
      code: row.state.code,
      facts: { done: row.state.done, holder: namesList(row.state.holder) || null, working: row.state.working },
    };
  }
  return { code: "(not in list_work)", facts: { done: null, holder: null, working: null } };
}

/** The spec's names for the actions the page offers (spec section 13). */
const ACTION_LABEL: Record<Action, string> = {
  run_now: "Run now",
  end_stage: "End stage",
  change_reviewers: "Change reviewers",
  approve: "Approve",
  request_changes: "Request changes",
  approve_without_waiting: "Approve without waiting",
  change_my_verdict: "Change my verdict",
  choose_option: "Choose an option",
  ask_for_new_options: "Ask for new options",
  reopen: "Reopen",
  choose_this_instead: "Choose this instead",
  unarchive: "Unarchive",
  retry: "Retry",
  not_needed: "Not needed",
  unpark: "Unpark",
  change_park_date: "Change date",
  use_project_issue: "Use the project's issue",
  switch_project_issue: "Switch the project's issue",
};

/**
 * The actions the document page offers this person, under the spec's names. A person who cannot open the page is
 * offered nothing. Archive and comments are left out (always available where allowed).
 */
async function observeActions(db: PrismaClient, stage: Stage, who: Person): Promise<string[]> {
  try {
    const view = await getReviewView(db, stage.documentId, { kind: "principal", principalId: who.id });
    return (view.stage?.actions ?? []).map((a) => ACTION_LABEL[a]).sort();
  } catch {
    return [];
  }
}

/** A surface a stage with no set or document does not have (no document page, no Work card, no list_work row). */
const NONE = "(no such surface for a stage with no set)";
const NO_FACTS: ObservedFacts = { done: null, holder: null, working: null };

/**
 * A children stage (no set, no document) is on its project's strip only: its chip, and get_project's stage code and
 * facts (the strip's, which get_project returns as is), found by its stage id.
 */
async function observeSetless(db: PrismaClient, stage: Stage, owner: Person): Promise<Observed> {
  const none = { headline: NONE, line: null, facts: NO_FACTS };
  for (const done of [false, true]) {
    const { rows } = await listProjects(db, owner.id, { done, limit: 100 });
    for (const project of rows) {
      const chip = project.strip.stages.find((s) => s.stageId === stage.stageId);
      if (!chip) continue;
      const facts = {
        done: chip.facts.done,
        holder: namesList(chip.facts.holder) || null,
        working: chip.facts.working,
      };
      return {
        actions: { owner: [], reviewer: [] },
        page: none,
        work: { words: NONE, facts: NO_FACTS },
        projects: { words: chip.chip ?? "(no chip)", facts },
        mcp: { code: chip.code, facts },
      };
    }
  }
  return {
    actions: { owner: [], reviewer: [] },
    page: none,
    work: { words: NONE, facts: NO_FACTS },
    projects: { words: "(not on Projects)", facts: NO_FACTS },
    mcp: { code: "(not in get_project)", facts: NO_FACTS },
  };
}

export async function observe(db: PrismaClient, stage: Stage, owner: Person, reviewer: Person): Promise<Observed> {
  if (stage.shape === "children") return observeSetless(db, stage, owner);
  return {
    actions: { owner: await observeActions(db, stage, owner), reviewer: await observeActions(db, stage, reviewer) },
    page: await observePage(db, stage, owner),
    work: await observeWork(db, stage, owner),
    projects: await observeProjects(db, stage, owner),
    mcp: await observeMcp(db, stage, owner),
  };
}
