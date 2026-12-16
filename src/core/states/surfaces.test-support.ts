/**
 * What each surface shows for a stage, read through the same functions the app uses, normalized to words and the
 * three facts. A surface that shows nothing for a fact reports null, which never matches the spec.
 *
 * On `main` these adapters read each surface's own word builders. When the surfaces move to the one state function,
 * each adapter shrinks to reading that function's result; the expectations, read from docs/states.md, do not change.
 */
import type { PrismaClient } from "#prisma";
import { getReviewView } from "../documents/review.js";
import { projectActions, type Action } from "./model.js";
import { listProjects } from "../work/projects.js";
import { listWork, type WorkRow } from "../work/rows.js";
import { namesList } from "./doc-expect.test-support.js";
import type { Person, Stage } from "./world.test-support.js";

export interface ObservedFacts {
  done: boolean | null;
  holder: string | null;
  working: boolean | null;
}

export interface Observed {
  /** `code`: the state the page shows (the stage's, or a document's own for an option or an archived one). */
  page: { code: string; label: string; detail: string | null; facts: ObservedFacts };
  /**
   * What the document page offers the owner (the stage's actions and the project's own, which the page shows too)
   * and the step's reviewer, by docs/states.md's action names. Sorted.
   */
  actions: { owner: string[]; reviewer: string[] };
  work: { label: string; facts: ObservedFacts };
  /** `active`: the Active pill on the stage's chip (docs/states.md "The Active pill"), as the owner sees it. */
  projects: { strip: string | null; active: string | null; facts: ObservedFacts };
  mcp: { code: string; facts: ObservedFacts };
}

/** The document page, as its owner sees it: the stage's headline and line, and its three facts. */
async function observePage(db: PrismaClient, stage: Stage, owner: Person): Promise<Observed["page"]> {
  const view = await getReviewView(db, stage.documentId, { kind: "principal", principalId: owner.id });
  if (!view.stage) {
    return {
      code: "(no stage on the page)",
      label: "(no stage on the page)",
      detail: null,
      facts: { done: null, holder: null, working: null },
    };
  }
  return {
    code: view.stage.state,
    label: view.stage.headline,
    detail: view.stage.line,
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
      label: row.state.line,
      facts: { done: tab === "approved", holder: namesList(row.state.holder) || null, working: row.state.working },
    };
  }
  return { label: "(not on the Work page)", facts: { done: null, holder: null, working: null } };
}

/** The stage's chip on its project's strip, as its owner sees it (open projects, then done ones). */
async function observeProjects(db: PrismaClient, stage: Stage, owner: Person): Promise<Observed["projects"]> {
  for (const done of [false, true]) {
    const { rows } = await listProjects(db, owner.id, { done, limit: 100 });
    for (const project of rows) {
      const chip = project.strip.stages.find((s) => s.setId === stage.setId);
      if (!chip) continue;
      return {
        strip: chip.chip ?? "(no chip)",
        active: chip.active,
        facts: { done: chip.facts.done, holder: namesList(chip.facts.holder) || null, working: chip.facts.working },
      };
    }
  }
  return { strip: null, active: null, facts: { done: null, holder: null, working: null } };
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

/** docs/states.md's names for the actions the page offers ("Actions per state"). */
const ACTION_LABEL: Record<Action, string> = {
  run_now: "Run now",
  stop: "Stop",
  change_reviewers: "Change reviewers",
  approve: "Approve",
  request_changes: "Request changes",
  approve_without_waiting: "Approve without waiting",
  change_my_verdict: "Change my verdict",
  choose_option: "Choose an option",
  ask_for_new_options: "Ask for new options",
  reopen: "Reopen",
  choose_this_instead: "Choose this instead",
  choose_this_option: "Choose this option",
  unarchive: "Unarchive",
  retry: "Retry",
  not_needed: "Not needed",
  unpark: "Unpark",
  change_park_date: "Change date",
  use_project_issue: "Use <project issue>",
  switch_project_issue: "Switch project to <set issue>",
};

/** docs/states.md's names for the project's own actions, which the page offers its owner beside the stage's. */
const PROJECT_LABEL: Record<string, string> = {
  park: "Park",
  unpark: "Unpark",
  stop: "Stop",
  mark_done: "Mark done",
  change_date: "Change date",
  reopen: "Reopen",
  attach_issue: "Attach issue",
};

/**
 * The actions the document page offers this person, under the spec's names. A person who cannot open the page is
 * offered nothing. Archive and comments are left out (always available where allowed).
 */
async function observeActions(db: PrismaClient, stage: Stage, who: Person): Promise<string[]> {
  try {
    const view = await getReviewView(db, stage.documentId, { kind: "principal", principalId: who.id });
    // The issue buttons name both issues, as the page writes them from the view's issue choice (review-model.ts).
    const choice = view.stage?.issueChoice;
    const key = (ref: string) => ref.slice(ref.indexOf(":") + 1);
    const own = (view.stage?.actions ?? []).map((a) =>
      a === "use_project_issue" && choice?.project
        ? `Use ${key(choice.project)}`
        : a === "switch_project_issue" && choice
          ? `Switch project to ${key(choice.set)}`
          : ACTION_LABEL[a],
    );
    // The project's own actions as the state model offers them (projectActions): the page shows Attach issue in its
    // issue block rather than with the others, and Change date beside Unpark.
    const state = view.stage?.project?.state;
    const project = (state ? projectActions(state) : [])
      .flatMap((a) => (a === "unpark" ? ["unpark", "change_date"] : [a]))
      .map((a) => PROJECT_LABEL[a] ?? a);
    return [...new Set([...own, ...project])].sort();
  } catch {
    return [];
  }
}

/**
 * Where a document that is not its own card shows on the Work page (docs/states.md "Off the board"): whether any tab
 * lists it as a card of its own, and its words in its set's card, as its owner sees them.
 */
export async function underItsSet(
  db: PrismaClient,
  stage: Stage,
  owner: Person,
): Promise<{ ownCard: boolean; words: string | null }> {
  let ownCard = false;
  let words: string | null = null;
  for (const tab of ["waiting", "active", "approved"] as const) {
    const list = await listWork(db, owner.id, { tab });
    if ("redirect" in list) continue;
    for (const row of list.rows) {
      if (row.id === stage.documentId) ownCard = true;
      const d = row.id === stage.setId ? row.documents.find((x) => x.id === stage.documentId) : undefined;
      if (d) words = d.words;
    }
  }
  return { ownCard, words };
}

/** A surface a stage with no set or document does not have (no document page, no Work card, no list_work row). */
const NONE = "(no such surface for a stage with no set)";
const NO_FACTS: ObservedFacts = { done: null, holder: null, working: null };

/**
 * A children stage (no set, no document) is on its project's strip only: its chip, and get_project's stage code and
 * facts (the strip's, which get_project returns as is), found by its stage id.
 */
async function observeSetless(db: PrismaClient, stage: Stage, owner: Person): Promise<Observed> {
  const none = { code: NONE, label: NONE, detail: null, facts: NO_FACTS };
  for (const done of [false, true]) {
    const { rows } = await listProjects(db, owner.id, { done, limit: 100 });
    for (const project of rows) {
      const chip = project.strip.stages.find((s) =>
        stage.shape === "not_run" ? s.stageId === null && s.label === stage.label : s.stageId === stage.stageId,
      );
      if (!chip) continue;
      const facts = {
        done: chip.facts.done,
        holder: namesList(chip.facts.holder) || null,
        working: chip.facts.working,
      };
      return {
        actions: { owner: [], reviewer: [] },
        page: none,
        work: { label: NONE, facts: NO_FACTS },
        projects: { strip: chip.chip ?? "(no chip)", active: chip.active, facts },
        mcp: { code: chip.code, facts },
      };
    }
  }
  return {
    actions: { owner: [], reviewer: [] },
    page: none,
    work: { label: NONE, facts: NO_FACTS },
    projects: { strip: null, active: null, facts: NO_FACTS },
    mcp: { code: "(not in get_project)", facts: NO_FACTS },
  };
}

export interface ObservedProject {
  code: string;
  line: string;
}

/** The project's row on Projects, as its owner sees it (open projects, then done ones). */
export async function observeProject(
  db: PrismaClient,
  projectId: string | null,
  owner: Person,
): Promise<ObservedProject | null> {
  for (const done of [false, true]) {
    const { rows } = await listProjects(db, owner.id, { done, limit: 100 });
    const row = rows.find((r) => r.id === projectId);
    if (row) return { code: row.state, line: row.line };
  }
  return null;
}

export async function observe(db: PrismaClient, stage: Stage, owner: Person, reviewer: Person): Promise<Observed> {
  if (stage.shape === "children" || stage.shape === "not_run") return observeSetless(db, stage, owner);
  return {
    actions: { owner: await observeActions(db, stage, owner), reviewer: await observeActions(db, stage, reviewer) },
    page: await observePage(db, stage, owner),
    work: await observeWork(db, stage, owner),
    projects: await observeProjects(db, stage, owner),
    mcp: await observeMcp(db, stage, owner),
  };
}
