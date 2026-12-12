/**
 * The agreed states as data, for the scenario test: the words every surface shows, the three facts every surface
 * must agree on (done, who has it, is someone working), and the actions offered to the owner and to a reviewer. This
 * is the target the clean state model is built to; on `main` most rows fail, and the scenario test lists those as
 * known gaps (known-gaps.test-support.ts).
 *
 * The words are templates: names come from the scenario world, so a row reads "feature-writer-ab12 is writing v1".
 */

export type StateCode =
  | "not_run"
  | "being_written"
  | "in_review"
  | "changes_asked"
  | "being_revised"
  | "choosing"
  | "waiting_on_children"
  | "approved"
  | "moved_on"
  | "last_stage_done"
  | "ended"
  | "not_chosen"
  | "archived";

/** The three facts. `holder` is the name (or names, joined) of whoever has the work; null for nobody. */
export interface Facts {
  done: boolean;
  holder: string | null;
  working: boolean;
}

/** What a step knows about the stage it describes. */
export interface StageContext {
  stage: string;
  owner: string;
  writer: string;
  router: string;
  version: number;
  /** Reviewers who still owe a verdict, in the order they were asked. */
  waitingFor: string[];
  approved: number;
  total: number;
  /** The next stage's label, once the router has started it. */
  next?: string;
  /** Who asked for changes. */
  askedBy?: string;
  /** How many options an options stage offers. */
  options?: number;
  /** Who ended the stage, how, and why. */
  ended?: { by: string; kind: "stopped" | "marked_done"; reason: string | null };
  /** A children stage's child projects: how many are done or ended, of how many. */
  children?: { done: number; total: number };
  /** The project is parked, until a date in the coming week (the Parked marker). */
  parked?: { by: string; until: Date };
  /** An earlier stage, by label, changed after this one started (the Update marker). */
  update?: string;
  /** The stage's project is done or ended: its stages offer nothing (the project's own Reopen comes first). */
  closed?: boolean;
}

export interface Expected {
  code: StateCode;
  facts: Facts;
  page: { headline: string; line: string | null };
  work: string;
  projects: string;
  /** Spec section 13: what the owner, and the reviewer the step names, are offered. Sorted. */
  actions: { owner: string[]; reviewer: string[] };
}

/** "Lee", "Lee and Priya", "Dana, Lee and Priya". */
export function namesList(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

const sorted = (a: string[]) => [...a].sort();
const actions = (owner: string[], reviewer: string[]) => ({ owner: sorted(owner), reviewer: sorted(reviewer) });

/** "Mon": the weekday of a date in the coming week (the scenarios park a few days ahead). */
const weekday = (d: Date) => d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });

/**
 * The expected words, facts and actions for a stage in this state, with its markers (spec sections 5, 12 and 13).
 * Parked (before its date): the state keeps its words; nobody has it; the Work card says "parked until Mon", the chip
 * "Parked"; the owner is offered Unpark and Change date instead of Run now and Retry.
 */
export function expected(code: StateCode, c: StageContext): Expected {
  const base = stateExpected(code, c);
  const closed = c.closed ? { ...base, actions: actions([], []) } : base;
  // The Update marker: the Work card says "update incoming", the chip "update"; the owner may say Not needed.
  const e = c.update
    ? {
        ...closed,
        work: `${closed.work} · update incoming`,
        projects: `${closed.projects} · update`,
        actions: actions([...closed.actions.owner, "Not needed"], closed.actions.reviewer),
      }
    : closed;
  if (!c.parked) return e;
  const owner = e.actions.owner.filter((a) => a !== "Run now" && a !== "Retry");
  return {
    ...e,
    facts: { done: e.facts.done, holder: null, working: false },
    work: `${e.work} · parked until ${weekday(c.parked.until)}`,
    projects: "Parked",
    actions: actions([...owner, "Unpark", "Change date"], e.actions.reviewer),
  };
}

function stateExpected(code: StateCode, c: StageContext): Expected {
  switch (code) {
    case "being_written":
      return {
        code,
        facts: { done: false, holder: c.writer, working: true },
        page: { headline: "Being written", line: `${c.writer} is writing v${c.version}` },
        work: `${c.stage} · being written · ${c.writer}`,
        projects: `${c.stage} · writing`,
        actions: actions(["End stage"], []),
      };
    case "in_review":
      return {
        code,
        facts: { done: false, holder: namesList(c.waitingFor), working: false },
        page: {
          headline: `In review · ${c.approved} of ${c.total} approved`,
          line: `Waiting for ${namesList(c.waitingFor)}`,
        },
        work: `${c.stage} · in review · waiting for ${c.waitingFor.join(", ")}`,
        projects: `${c.stage} · in review`,
        actions: actions(["Change reviewers", "End stage"], ["Approve", "Request changes"]),
      };
    case "changes_asked": {
      if (!c.askedBy) throw new Error("changes_asked needs who asked");
      const waiting = c.waitingFor.length > 0;
      const once = waiting ? ` once ${namesList(c.waitingFor)} ${c.waitingFor.length > 1 ? "answer" : "answers"}` : "";
      return {
        code,
        facts: { done: false, holder: waiting ? namesList(c.waitingFor) : c.router, working: false },
        page: {
          headline: "Changes asked",
          line: `${c.askedBy} asked for changes. Goes back for v${c.version + 1}${once}.`,
        },
        work: waiting
          ? `${c.stage} · changes asked · waiting for ${c.waitingFor.join(", ")}`
          : `${c.stage} · changes asked · going back for v${c.version + 1}`,
        projects: `${c.stage} · changes`,
        // The reviewer here is the one who asked: they may take it back until v2 starts.
        actions: actions(["End stage"], ["Change my verdict"]),
      };
    }
    case "choosing":
      return {
        code,
        facts: { done: false, holder: c.owner, working: false },
        page: { headline: "Choosing", line: `Pick one of ${c.options ?? 0} directions` },
        work: `${c.stage} · choosing · waiting for ${c.owner}`,
        projects: `${c.stage} · choosing`,
        actions: actions(["Choose an option", "Ask for new options", "End stage"], []),
      };
    case "waiting_on_children": {
      if (!c.children) throw new Error("waiting_on_children needs the child count");
      const left = c.children.total - c.children.done;
      return {
        code,
        facts: { done: false, holder: null, working: false },
        page: { headline: "Waiting on child projects", line: `${c.children.done} of ${c.children.total} done` },
        work: `${c.stage} · ${c.children.done} of ${c.children.total} done`,
        projects: `Waiting on ${left} ${left === 1 ? "ticket" : "tickets"}`,
        actions: actions(["End stage"], []),
      };
    }
    case "approved":
      return {
        code,
        facts: { done: false, holder: c.router, working: true },
        page: { headline: "Approved · picking next step", line: `${c.router} is choosing what comes next` },
        work: `${c.stage} · approved · ${c.router} choosing`,
        projects: `${c.stage} ✓ · next…`,
        actions: actions([], ["Change my verdict"]),
      };
    case "moved_on":
      if (!c.next) throw new Error("moved_on needs the next stage");
      return {
        code,
        facts: { done: true, holder: null, working: false },
        page: { headline: `Approved · moved on to ${c.next} →`, line: null },
        work: `Done: ${c.stage} · moved on to ${c.next}`,
        projects: `${c.stage} ✓ → ${c.next}`,
        actions: actions(["Reopen"], ["Change my verdict"]),
      };
    case "last_stage_done":
      return {
        code,
        facts: { done: true, holder: null, working: false },
        page: { headline: "Approved · project done", line: null },
        work: `Done: ${c.stage} · project done`,
        projects: "Done",
        // The project is done: its own Reopen comes first (a project action), so the stage offers nothing.
        actions: actions([], []),
      };
    case "ended": {
      if (!c.ended) throw new Error("ended needs who ended it");
      const how = c.ended.kind === "stopped" ? `stopped by ${c.ended.by}` : `project marked done by ${c.ended.by}`;
      return {
        code,
        facts: { done: true, holder: null, working: false },
        page: { headline: `Ended · ${how}`, line: c.ended.reason },
        work: `Done: ${c.stage} · ${how}`,
        projects: "Ended",
        // The project is ended: its own Reopen comes first (a project action), so the stage offers nothing.
        actions: actions([], []),
      };
    }
    default:
      throw new Error(`state ${code} is not in the scenario test yet`);
  }
}
