/**
 * What docs/states.md says a stage shows, for one scenario step: the doc's row, with its example names filled in
 * from the scenario world (the doc's "Names in the tables are examples" table). Nothing here holds a word, an action
 * or a fact of its own: all of it is read from the doc (CLAUDE.md "State model").
 */
import { readStates, type Row } from "./doc-tables.test-support.js";

export const DOC = readStates();

/** "Lee", "Lee and Priya", "Dana, Lee and Priya". */
export function namesList(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** What a step knows about the stage it describes: the values the doc's example names stand for. */
export interface StageContext {
  stage: string;
  owner: string;
  writer: string;
  router: string;
  /** The version the stage's document is on. */
  version: number;
  /** Reviewers who still owe a verdict, in the order they were asked. */
  waitingFor: string[];
  approved: number;
  total: number;
  /** The next stage's label, once the router started it. */
  next?: string;
  /** Who asked for changes on the previous version, in the order they asked. */
  askers?: string[];
  /** Open comment threads on the previous version. */
  threads?: number;
  options?: number;
  chosen?: string;
  children?: { done: number; total: number };
  forced?: { by: string; skipped: string[] };
  update?: { from: string; version: number };
  parked?: { by: string; until: Date };
  issues?: { set: string; project: string };
  /** Who ended it, and the reason given. */
  ended?: { by: string; reason: string | null };
  /** What an explicit router is waiting on (its project_waiting reason). */
  waitingOn?: string;
  /** The observed reviewer's role, for the reviewer's actions. */
  role?: "reviewer" | "asker" | "final approver";
  /** The project row whose owner actions join the stage's (the page offers both); none for a set in no project. */
  project?: "Project open" | "Project parked" | "Project done, ended" | "none";
}

export interface Expected {
  code: string;
  /** undefined: the doc says "—", not checked. */
  facts: { done: boolean | undefined; holder: string | null; working: boolean | undefined };
  label: string;
  detail: string | null;
  /** null: the doc's strip cell is "—" (not on the Projects strip). */
  strip: string | null;
  actions: { owner: string[]; reviewer: string[]; never: string[] };
  /** The Active pill row the owner sees on the strip (docs/states.md "The Active pill"), and its words. */
  active: { row: string; pill: string | null };
}

/** docs/states.md's Active pill table: who has an open stage, as one viewer sees it. */
export const ACTIVE_TABLE = (() => {
  const t = DOC.ruleTables.find((x) => x.header[0] === "Has it" && x.header.includes("Pill"));
  if (!t) throw new Error("docs/states.md has no Active pill table");
  return t;
})();

/**
 * The Active pill row and words for a stage, as its owner sees it: `hasIt` is the words row's (or a marker's) Has it
 * cell, `facts` the expected facts.
 */
function activeFromDoc(code: string, hasIt: string, facts: Expected["facts"], c: StageContext): Expected["active"] {
  const pick = (name: string, pill: (cell: string) => string | null) => {
    const r = row(ACTIVE_TABLE.rows, name, "Active pill");
    return { row: r.name, pill: r.cells.Pill === "—" ? null : pill(r.cells.Pill) };
  };
  if (facts.done !== false || code === "not_run") return pick("a stage not run, or done", () => null);
  const mine = hasIt === "owner" || (hasIt === "reviewers" && c.waitingFor.includes(c.owner));
  if (mine) return pick("the viewer", (p) => p);
  if (hasIt === "agent" && facts.working) return pick("agent", (p) => fill(p, c));
  if (hasIt === "router" && facts.working) return pick("router", (p) => fill(p, c));
  const holder = facts.holder;
  if (holder) return pick("someone else", (p) => p.replace("Lee and Priya", holder));
  return pick("nobody, or a stage the viewer can't read", (p) => p);
}

const weekday = (d: Date) => d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });

function need<T>(value: T | undefined, what: string, text: string): T {
  if (value === undefined) throw new Error(`docs/states.md "${text}" needs ${what} from the scenario`);
  return value;
}

/** The Being revised tail: "for Priya's changes and 3 comments" (the doc's Being revised label table). */
function revisedTail(c: StageContext, text: string): string {
  const askers = need(c.askers, "who asked", text).map((n) => n);
  const who =
    askers.length === 1 ? `${askers[0]}'s` : `${askers.slice(0, -1).join("'s, ")}'s and ${askers[askers.length - 1]}'s`;
  const threads = c.threads ?? 0;
  const comments = threads === 0 ? "" : ` and ${threads} ${threads === 1 ? "comment" : "comments"}`;
  return `for ${who} changes${comments}`;
}

/** The doc's example names in `text`, replaced by the scenario's values (longest first). */
export function fill(text: string, c: StageContext): string {
  let t = text;
  const sub = (from: RegExp, to: () => string) => {
    if (from.test(t)) t = t.replace(from, to);
  };
  sub(/without waiting by Dana \(Lee, Priya skipped\)/, () => {
    const f = need(c.forced, "who approved without waiting", text);
    return `without waiting by ${f.by} (${f.skipped.join(", ")} skipped)`;
  });
  sub(/for Priya's (and Lee's )?changes( and \d+ comments?)?/, () => revisedTail(c, text));
  sub(/Priya asked for changes/, () => `${namesList(need(c.askers, "who asked", text))} asked for changes`);
  sub(/\d+ of \d+ approved/, () => `${c.approved} of ${c.total} approved`);
  sub(/waiting for Lee and Priya/, () => `waiting for ${namesList(c.waitingFor)}`);
  sub(/pick one of \d+ directions/, () => `pick one of ${need(c.options, "the options", text)} directions`);
  sub(/\d+ of \d+ done/, () => {
    const k = need(c.children, "the child projects", text);
    return `${k.done} of ${k.total} done`;
  });
  sub(/to Critique/, () => `to ${need(c.next, "the next stage", text)}`);
  sub(/B was picked/, () => `${need(c.chosen, "the chosen option", text)} was picked`);
  sub(/from Directions v\d+/, () => {
    const u = need(c.update, "the update", text);
    return `from ${u.from} v${u.version}`;
  });
  sub(/Parked by Dana (until|· was due) Mon/, () => {
    const p = need(c.parked, "the park", text);
    return t.includes("was due")
      ? `Parked by ${p.by} · was due ${weekday(p.until)}`
      : `Parked by ${p.by} until ${weekday(p.until)}`;
  });
  sub(/JIRA-9 or JIRA-123/, () => {
    const i = need(c.issues, "the issues", text);
    return `${i.set} or ${i.project}`;
  });
  sub(/waiting on: target user is empty/, () => `waiting on: ${need(c.waitingOn, "what the router waits on", text)}`);
  sub(/stopped by Dana/, () => `stopped by ${need(c.ended, "who ended it", text).by}`);
  sub(/marked done by Dana/, () => `marked done by ${need(c.ended, "who ended it", text).by}`);
  sub(/(going|Goes) back for v\d+/, () => `${t.match(/(going|Goes)/)?.[0]} back for v${c.version + 1}`);
  sub(/(?<!back for |from \S+ )\bv\d+\b/g, () => `v${c.version}`);
  sub(/feature-writer/g, () => c.writer);
  sub(/feature-router/g, () => c.router);
  sub(/\bDana\b/g, () => c.owner);
  return t;
}

const row = (rows: Row[], name: string, what: string): Row => {
  const found = rows.find((r) => r.name === name);
  if (!found) throw new Error(`docs/states.md has no ${what} row "${name}"`);
  return found;
};

/** The actions row for a words or marker row: the longest action row name it starts with. */
export function actionRowFor(name: string): Row | undefined {
  return DOC.actionRows.filter((r) => name.startsWith(r.name)).sort((a, b) => b.name.length - a.name.length)[0];
}

const dropNotes = (s: string) =>
  s
    .replace(/\([^)]*\)/g, "")
    .replace(/, until .*$/, "")
    .trim();
const list = (cell: string, c: StageContext): string[] =>
  cell === "—" || cell === ""
    ? []
    : cell
        .split(" · ")
        .map((a) => dropNotes(fillActions(a, c)))
        .filter((a) => a !== "" && a !== "—");
/** In actions the issue keys stand for the stage's two issues. */
const fillActions = (a: string, c: StageContext) =>
  a.replace(/JIRA-123/, c.issues?.project ?? "JIRA-123").replace(/JIRA-9/, c.issues?.set ?? "JIRA-9");

/** The reviewer cell by role: "Approve · Request changes; the final approver: Approve without waiting". */
function reviewerActions(cell: string, c: StageContext): string[] {
  const out: string[] = [];
  for (const part of cell.split(";").map((p) => p.trim())) {
    const m = part.match(/^the (asker|final approver):\s*(.*)$/i);
    if (m) {
      if (c.role === m[1].toLowerCase()) out.push(...list(m[2], c));
    } else out.push(...list(part, c));
  }
  return out;
}

/** "anything about reviews", "any review action": every review action. */
const REVIEW_ACTIONS = ["Approve", "Request changes", "Approve without waiting", "Change my verdict"];
function never(cell: string): string[] {
  if (cell === "—" || cell === "") return [];
  return cell.split(/, | · /).flatMap((a) => {
    const n = dropNotes(a).replace(/ on the old version$/, "");
    return /^any(thing about)? reviews?( action)?$/.test(n) ? REVIEW_ACTIONS : [n];
  });
}

const fact = (cell: string): boolean | undefined => (cell === "yes" ? true : cell === "no" ? false : undefined);

function holder(cell: string, c: StageContext): string | null {
  switch (cell) {
    case "agent":
      return c.writer;
    case "owner":
      return c.owner;
    case "reviewers":
      return namesList(c.waitingFor);
    case "router":
      return c.router;
    default:
      return null;
  }
}

const sorted = (a: string[]) => [...new Set(a)].sort();
const LABEL = "Label (document page and Work card)";
const DETAIL = "Detail line (document page only)";

/** The doc's words, facts and actions for the words row `name`, with its markers (marker table names). */
export function expectFromDoc(name: string, c: StageContext, markers: string[] = []): Expected {
  const s = row(DOC.stateRows, name, "words");
  let label = fill(s.cells[LABEL], c);
  const d = s.cells[DETAIL];
  let detail = d === "—" ? null : d === "the reason, if one was given" ? (c.ended?.reason ?? null) : fill(d, c);
  let strip = s.cells["Projects strip"] === "—" ? null : fill(s.cells["Projects strip"], c);
  if (strip) strip = strip.replace(/^[^·]+·/, `${c.stage} ·`);
  let hasIt = s.cells["Has it"];
  let facts: Expected["facts"] = {
    done: fact(s.cells.Done),
    holder: holder(s.cells["Has it"], c),
    working: fact(s.cells.Working),
  };
  const a = actionRowFor(name);
  let owner = a ? list(a.cells["Owner is offered"], c) : [];
  const reviewer = a ? reviewerActions(a.cells["Reviewer is offered"], c) : [];
  let nev = a ? never(a.cells["Never offered"]) : [];
  for (const m of markers) {
    const mr = row(DOC.markerRows, m, "marker");
    label = `${label} ${fill(mr.cells["Adds to the label"], c)}`;
    if (mr.cells[DETAIL] !== "—") detail = fill(mr.cells[DETAIL], c);
    if (strip) strip = `${strip} ${mr.cells["Projects strip adds"]}`;
    const ownHolder = ["the state's own", "—"].includes(mr.cells["Has it"]);
    facts = {
      done: facts.done,
      holder: ownHolder ? facts.holder : holder(mr.cells["Has it"], c),
      working: ["the state's own", "—"].includes(mr.cells.Working) ? facts.working : fact(mr.cells.Working),
    };
    if (!ownHolder) hasIt = mr.cells["Has it"];
    const ma = actionRowFor(`+ ${m}`);
    if (ma) {
      owner.push(...list(ma.cells["Owner is offered"], c));
      nev.push(...never(ma.cells["Never offered"]));
    }
  }
  let reviewerOffered = reviewer;
  if (c.project && c.project !== "none") {
    const pr = row(DOC.actionRows, c.project, "actions");
    owner.push(...list(pr.cells["Owner is offered"], c));
    // The project row's Never offered binds its stages' reviewers (a done project: reopen it first).
    const projectNever = never(pr.cells["Never offered"]);
    reviewerOffered = reviewer.filter((r) => !projectNever.includes(r));
    nev.push(...projectNever.filter((n) => REVIEW_ACTIONS.includes(n)));
  }
  owner = owner.filter((o) => !nev.includes(o));
  nev = nev.filter((n) => !owner.includes(n) && !reviewerOffered.includes(n));
  const code = s.cells.Code.replace(/`/g, "");
  return {
    code,
    active: activeFromDoc(code, hasIt, facts, c),
    facts,
    label,
    detail,
    strip,
    actions: { owner: sorted(owner), reviewer: sorted(reviewerOffered), never: sorted(nev) },
  };
}
