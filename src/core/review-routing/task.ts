/**
 * The router's task (#646, spec §3.6): fixed text Wardby writes from its own fields. Titles, option labels and
 * the note are stored (redacted) values; no version content is included — the router reads that through doc_get.
 */
import {
  agentAcceptedDetail,
  agentAcceptedText,
  CHANGES_REQUESTED_TEXT,
  isReviewState,
  outcome,
  superState,
} from "../documents/review-state.js";

export interface RouterTaskInput {
  /** A ReviewEventKind, "option_chosen", or "stage_closed" (a person closed a stage, close-stage.ts). */
  action: string;
  subject: { kind: "document" | "set"; title: string };
  versions: number[];
  /**
   * The documents the router run may read (its grants), by id for doc_get: a set member's (redacted) option
   * label, null outside a set. doc_list does not list them.
   */
  documents: {
    id: string;
    label: string | null;
    title?: string;
    state?: string;
    /** The loop label set on it (stored redacted), shown after the state. */
    loopLabel?: string | null;
    /** Whole working days a Waiting document has waited (waiting-age.ts); absent when it is not Waiting. */
    waitingDays?: number;
    /** Past the router's waitingThresholdDays. */
    overdue?: boolean;
  }[];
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
  /** An agent closed a gate (agent_accepted, #721 §11): the agent, its level and the gate's tier. */
  agentAccepted?: { agentName: string; level: number; tier: number };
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

/**
 * A stored state as the task names it, as stateText does: "closed · finished", "waiting", "working", and a send-back
 * as CHANGES_REQUESTED_TEXT ("working · changes requested"), so a draft and a send-back never read the same.
 */
export function taskStateText(state: string): string {
  if (!isReviewState(state)) return state.replace(/_/g, " ");
  if (state === "changes_requested") return CHANGES_REQUESTED_TEXT.toLowerCase();
  const out = outcome(state);
  const sup = superState(state);
  return out ? `${sup} · ${out}` : sup === "archived" ? "archived" : sup;
}

export function routerTask(input: RouterTaskInput): string {
  const label = input.action.replace(/_/g, " ");
  const versions =
    input.versions.length === 1 ? `version ${input.versions[0]}` : `versions ${input.versions.join(", ")}`;
  const who = input.byName ? oneLine(input.byName) : "an agent";
  const lines = [`Review action: ${label} on ${oneLine(input.subject.title)} (${versions}).`];
  if (input.setName) lines.push(`In the set: ${oneLine(input.setName)}.`);
  const named = input.documents.map((d) => {
    // Every state is given as super state and outcome (as stateText), so a loop label reads against it.
    const state = d.state ? taskStateText(d.state) : undefined;
    // The age says "waiting" only when the state does not already: "waiting, 3 working days".
    const days =
      d.waitingDays === undefined ? undefined : `${d.waitingDays} working day${d.waitingDays === 1 ? "" : "s"}`;
    const waiting = days && !state?.startsWith("waiting") ? `waiting ${days}` : days;
    const stateAndLabel = d.loopLabel ? (state ? `${state} — ${d.loopLabel}` : d.loopLabel) : state;
    const about = [d.label, d.title, stateAndLabel, waiting, d.overdue ? "overdue" : undefined]
      .filter((x): x is string => !!x)
      .map(oneLine);
    return about.length ? `${d.id} (${about.join(", ")})` : d.id;
  });
  lines.push(`Documents: ${named.join(", ")}.`);
  if (input.inputs?.length) {
    const inputs = input.inputs.map((d) => {
      const about = [d.title, d.state ? taskStateText(d.state) : undefined]
        .filter((x): x is string => !!x)
        .map(oneLine);
      return about.length ? `${d.id} (${about.join(", ")})` : d.id;
    });
    lines.push(`Inputs (what the work was based on): ${inputs.join(", ")}.`);
  }
  if (input.chosen) {
    const rejected = input.chosen.rejected.length ? `; ${input.chosen.rejected.join(", ")} were rejected` : "";
    lines.push(`Option "${input.chosen.option}" was chosen${rejected}.`);
  }
  if (input.agentAccepted) {
    const a = input.agentAccepted;
    lines.push(`${agentAcceptedText(oneLine(a.agentName))}. ${agentAcceptedDetail(a.level, a.tier)}.`);
  }
  lines.push(`By: ${who}.`);
  // One line: a multi-line note cannot imitate the task's own lines.
  if (input.note) lines.push(`Note from ${who}: "${oneLine(input.note)}"`);
  if (input.builderStarted) lines.push("The builder for this plan was already started.");
  lines.push(ROUTER_TASK_INSTRUCTION);
  return lines.join("\n");
}
