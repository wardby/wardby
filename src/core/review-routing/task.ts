import type { StageListLine } from "../projects/stage-list.js";

/**
 * The router's task (#646, spec §3.6): fixed text Wardby writes from its own fields. Titles, option labels and
 * the note are stored (redacted) values; no version content is included — the router reads that through doc_get.
 */
export interface RouterTaskInput {
  /** A ReviewEventKind, or "option_chosen". */
  action: string;
  subject: { kind: "document" | "set"; title: string };
  versions: number[];
  /**
   * The documents the router run may read (its grants), by id for doc_get: a set member's (redacted) option
   * label, null outside a set. doc_list does not list them.
   */
  documents: { id: string; label: string | null; title?: string; state?: string }[];
  /**
   * What the work was based on (set-inputs.ts): documents outside it that its documents link to, which the router
   * may also read. Absent when there are none.
   */
  inputs?: { id: string; title?: string; state?: string }[];
  /** The native set a document action happened in (its name), when the action is on one document of it. */
  setName?: string;
  chosen?: { option: string; rejected: string[] };
  byName: string | null;
  note: string | null;
  builderStarted: boolean;
  /**
   * Later stages whose Update is ready (states/load.ts readyUpdates): the earlier stage's new version is approved,
   * so the router is told to bring each up to date. Absent when there are none.
   */
  updates?: { stage: string; from: string; version: number | null }[];
  /** The router's stage list for the work's project (projects/stage-brief.ts); absent or null without one. */
  stages?: StageListLine[] | null;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** The task's last line: what the router is asked to do. */
export const ROUTER_TASK_INSTRUCTION =
  "Read the documents and decide who gets the work next, and what the work is. You may start only your attached agents. Do nothing if nothing is needed.";

/**
 * One router run's task for review actions that waited while the set's previous router run was running (queue.ts):
 * each action's own task, oldest first, without its closing instruction, then the instruction once. The states in
 * each are as they were when that action happened; the router reads the documents again for their state now.
 */
export function combinedRouterTask(tasks: string[]): string {
  if (tasks.length === 1) return tasks[0];
  const strip = (t: string) =>
    t.endsWith(ROUTER_TASK_INSTRUCTION) ? t.slice(0, -ROUTER_TASK_INSTRUCTION.length).trimEnd() : t;
  return [
    `${tasks.length} review actions happened on this work while your previous run was working. Each is below, oldest first; the document states shown are as they were then, so read the documents again (doc_get) for their state now, and decide once for all of them.`,
    ...tasks.map((t, i) => `--- Action ${i + 1} of ${tasks.length} ---\n${strip(t)}`),
    ROUTER_TASK_INSTRUCTION,
  ].join("\n\n");
}

const STATUS_WORDS: Record<StageListLine["status"], string | null> = {
  started: "started",
  current: "current",
  not_run: "not run",
  next: null,
};

/**
 * The stage list lines of a router's task (spec section 2: with a list, the router picks a stage from it and cannot
 * add one that is not on it): the entries in order with their shape and status, then the naming rule. Nothing
 * without a list. Labels are the router owner's config, each kept on one line.
 */
export function stageListText(stages: readonly StageListLine[] | null | undefined): string[] {
  if (!stages || stages.length === 0) return [];
  const entries = stages.map((st) => {
    const about = [
      st.shape,
      st.optional ? "optional" : null,
      STATUS_WORDS[st.status],
      st.match ? `set name ${oneLine(st.match)}` : null,
    ].filter((x) => x !== null);
    return `${oneLine(st.label)} (${about.join(", ")})`;
  });
  const example =
    stages.find((st) => st.status === "next" && !st.optional) ?? stages.find((st) => st.status === "next");
  const named = example ? ` (${setNamedLike(example)} becomes the ${oneLine(example.label)} stage)` : "";
  const rule = stages.some((st) => st.match)
    ? "Name a stage's set to fit its set name where the list gives one (* stands for any start, such as the feature), else after its label"
    : "Name a stage's set after its label";
  return [
    `Stages (your stage list, in order): ${entries.join(", ")}.`,
    `${rule}${named}; you cannot add a stage that is not on the list.`,
    "When you delegate the work that starts a stage, pass its label as stage; a stage starts once, so if the delegation is refused with stage_exists, it was already started: do not start it again.",
  ];
}

/** How a set that becomes this entry is named, for the example in the naming rule. */
function setNamedLike(st: StageListLine): string {
  if (!st.match) return `a set named ${oneLine(st.label)}`;
  const m = oneLine(st.match);
  return m.startsWith("*") ? `a set whose name ends in ${m.slice(1)}` : `a set named ${m}`;
}

/**
 * The line a request's documents add to the router's task (request_work and trigger_agent `documents`, #796): each
 * by id for doc_get, with its stored (redacted) title kept on one line, as a review action's Documents line is.
 */
export function requestDocumentsText(documents: readonly { id: string; title: string }[]): string[] {
  if (documents.length === 0) return [];
  const named = documents.map((d) => {
    const title = oneLine(d.title);
    return title ? `${d.id} (${title})` : d.id;
  });
  return [`Documents for this request (read them with doc_get): ${named.join(", ")}.`];
}

export function routerTask(input: RouterTaskInput): string {
  const label = input.action.replace(/_/g, " ");
  const versions =
    input.versions.length === 1 ? `version ${input.versions[0]}` : `versions ${input.versions.join(", ")}`;
  const who = input.byName ? oneLine(input.byName) : "an agent";
  const lines = [`Review action: ${label} on ${oneLine(input.subject.title)} (${versions}).`];
  if (input.setName) lines.push(`In the set: ${oneLine(input.setName)}.`);
  const named = input.documents.map((d) => {
    const about = [d.label, d.title, d.state?.replace(/_/g, " ")].filter((x): x is string => !!x).map(oneLine);
    return about.length ? `${d.id} (${about.join(", ")})` : d.id;
  });
  lines.push(`Documents: ${named.join(", ")}.`);
  if (input.inputs?.length) {
    const inputs = input.inputs.map((d) => {
      const about = [d.title, d.state?.replace(/_/g, " ")].filter((x): x is string => !!x).map(oneLine);
      return about.length ? `${d.id} (${about.join(", ")})` : d.id;
    });
    lines.push(`Inputs (what the work was based on): ${inputs.join(", ")}.`);
  }
  if (input.chosen) {
    const rejected = input.chosen.rejected.length ? `; ${input.chosen.rejected.join(", ")} were rejected` : "";
    lines.push(`Option "${input.chosen.option}" was chosen${rejected}.`);
  }
  lines.push(`By: ${who}.`);
  // One line: a multi-line note cannot imitate the task's own lines.
  if (input.note) lines.push(`Note from ${who}: "${oneLine(input.note)}"`);
  if (input.builderStarted) lines.push("The builder for this plan was already started.");
  for (const u of input.updates ?? []) {
    lines.push(`Update the ${oneLine(u.stage)} from ${oneLine(u.from)}${u.version === null ? "" : ` v${u.version}`}.`);
  }
  lines.push(...stageListText(input.stages));
  lines.push(ROUTER_TASK_INSTRUCTION);
  return lines.join("\n");
}
