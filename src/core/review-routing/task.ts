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
import { cutUntrustedText } from "../untrusted-content.js";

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
  /**
   * The owner of the brief this work started from finished a new version and chose to build the stage after this one
   * again from it (a brief_changed event, documents/start-over.ts): the stage started before was stopped.
   */
  briefChanged?: BriefChanged;
  /** An agent closed a gate (agent_accepted, #721 §11): the agent, its level and the gate's tier. */
  agentAccepted?: { agentName: string; level: number; tier: number };
  /**
   * A settled last verdict (#721, settle.ts): every reviewer's verdict on the version, each with its stored (redacted)
   * note as it was when the router started. `note` is then only the action's own (a change of reviewers' note).
   */
  verdicts?: { name: string; verdict: "approved" | "changes_requested"; note: string | null }[];
  /** When the verdicts and their notes were read (#721 change 2): the line says so, as a time of day only. */
  verdictsAsOf?: Date;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** The most of one verdict's note, and of the whole verdicts line, a settled verdict's task carries (#721). */
export const VERDICT_NOTE_CHARS = 2_000;
export const VERDICTS_LINE_CHARS = 16_000;
const capped = (text: string, limit: number) => {
  const cut = cutUntrustedText(text, limit - 1);
  return cut.cut ? `${cut.text}…` : cut.text;
};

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

/** One run an earlier router run on this work started: only these fields ever reach the task (never its text). */
export interface EarlierStart {
  agentName: string;
  /** Whole minutes since it started. */
  minutesAgo: number;
  /** The run's stored status (RunStatus). */
  status: string;
  /** The document the earlier router run was started from, and its event's version; null when unknown. */
  from: { title: string | null; versionNumber: number } | null;
}

/** The most earlier starts one task names. */
export const MAX_EARLIER_STARTS = 5;

/** How the earlier-starts line begins: a task carries at most one (a resumed task's old one is replaced). */
export const EARLIER_STARTS_PREFIX = "Your earlier runs on this work already started:";

const STATUS_WORDS: Record<string, string> = {
  pending: "starting",
  running: "running",
  succeeded: "succeeded",
  failed: "failed",
  refused: "refused",
  lost: "lost",
  budget_exhausted: "out of budget",
  cancelled: "stopped",
};

/** A time of day as people write it: "06:18 UTC". */
export function utcClockText(at: Date): string {
  return `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")} UTC`;
}

/** A relative time in plain words: "just now", "1 minute ago", "3 hours ago", "2 days ago". */
export function agoText(minutes: number): string {
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"} ago`;
  if (minutes < 1) return "just now";
  if (minutes < 60) return unit(minutes, "minute");
  if (minutes < 60 * 24) return unit(Math.floor(minutes / 60), "hour");
  return unit(Math.floor(minutes / (60 * 24)), "day");
}

/**
 * The line that tells a router what its earlier runs on this piece of work already started (newest first, at most
 * MAX_EARLIER_STARTS, then how many more), so a run queued behind another does not start the same agent again. Only
 * names, times, statuses, titles and version numbers: never a run's task, output or error. Null when there are none.
 */
export function earlierStartsLine(starts: EarlierStart[], total = starts.length): string | null {
  if (starts.length === 0) return null;
  const shown = starts.slice(0, MAX_EARLIER_STARTS).map((e) => {
    const status = STATUS_WORDS[e.status] ?? e.status.replace(/_/g, " ");
    const from = e.from
      ? e.from.title !== null
        ? `, from "${oneLine(e.from.title)}" version ${e.from.versionNumber}`
        : `, from version ${e.from.versionNumber}`
      : "";
    return `${oneLine(e.agentName)} ${agoText(e.minutesAgo)} (${status})${from}`;
  });
  const more = total - shown.length;
  return `${EARLIER_STARTS_PREFIX} ${shown.join("; ")}${more > 0 ? `; and ${more} more` : ""}. You still decide: a new version or a failed start may need a new start, but do not start the same work again.`;
}

/**
 * The task with the earlier-starts line placed just before the closing instruction (at the end when the task does
 * not end with it). Any earlier-starts line already in the task (a resumed run's) is replaced.
 */
export function withEarlierStartsLine(task: string, line: string | null): string {
  const kept = task
    .split("\n")
    .filter((l) => !l.startsWith(EARLIER_STARTS_PREFIX))
    .join("\n");
  if (line === null) return kept;
  if (kept.endsWith(ROUTER_TASK_INSTRUCTION)) {
    const head = kept.slice(0, -ROUTER_TASK_INSTRUCTION.length).replace(/\n+$/, "");
    const sep = kept.slice(head.length, kept.length - ROUTER_TASK_INSTRUCTION.length) || "\n";
    return `${head}${sep}${line}${sep}${ROUTER_TASK_INSTRUCTION}`;
  }
  return `${kept}\n${line}`;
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
  if (input.verdicts?.length) {
    // One line: a multi-line note cannot imitate the task's own lines. Each note, and the line, is capped as other
    // untrusted text in a task is (a cut ends with "…").
    const each = input.verdicts.map((v) => {
      const said = `${oneLine(v.name)} ${v.verdict === "approved" ? "approved" : "requested changes"}`;
      return v.note
        ? `${said} — note: "${capped(oneLine(v.note), VERDICT_NOTE_CHARS)}"`
        : `${said} (no note${input.verdictsAsOf ? " at that time" : ""})`;
    });
    // When they were read, as a time of day (a note added later is not here): a person's clock time, never a stamp an
    // agent would copy into a document as it is.
    const asOf = input.verdictsAsOf
      ? ` (as of ${utcClockText(input.verdictsAsOf)}; a note added after that is not here)`
      : "";
    lines.push(capped(`Every reviewer has given a verdict${asOf}: ${each.join("; ")}.`, VERDICTS_LINE_CHARS));
    // A request for changes always sends the document back (#721 R8-5): close_stage refuses to carry it on.
    if (input.verdicts.some((v) => v.verdict === "changes_requested")) lines.push(SENT_BACK_INSTRUCTION);
  }
  // One line: a multi-line note cannot imitate the task's own lines. With the verdicts listed, this is the action's
  // own note (a change of reviewers' note): a verdict's note is already in the list.
  if (input.note) lines.push(`Note from ${who}: "${oneLine(input.note)}"`);
  if (input.builderStarted) lines.push("The builder for this plan was already started.");
  if (input.briefChanged) lines.push(briefChangedInstruction(input.briefChanged));
  lines.push(ROUTER_TASK_INSTRUCTION);
  return lines.join("\n");
}

/** What a router does with a request for changes (#721 R8-5), said in its task whenever a verdict asks for them. */
export const SENT_BACK_INSTRUCTION =
  "A reviewer requested changes: send it back to its author for a new version, or close the stage as declined. Do not start the next stage from it or carry it into one.";

/** A redo's facts for its router (documents/start-over.ts): the brief, its new version, and the stage to build again. */
export interface BriefChanged {
  id: string;
  title: string;
  version: number;
  /** The stage built again: its label, its stopped set, and the agent that wrote it (null when unknown). */
  stage: { label: string; setId: string; agentName: string | null } | null;
}

/**
 * What a router does when the brief changed and its owner asked for a later stage again (redo). The stage is named,
 * with its set and agent: told only "the stage after this one", a router rebuilt the stage it was asked on (critic
 * round 11).
 */
export function briefChangedInstruction(b: BriefChanged): string {
  const brief = `Its brief ${b.id} (${oneLine(b.title)}) has a new version, version ${b.version}.`;
  const kept =
    "These documents stay as they are: they are approved and their reviews still count, so do not build it or its stage again.";
  if (!b.stage)
    return `${brief} Its owner asked for the stage after this one to be built again from it; that stage was stopped. Start it again, as you started it before, and tell its agent to read the brief's new version. ${kept}`;
  const label = oneLine(b.stage.label);
  const by = b.stage.agentName ? `, written by ${oneLine(b.stage.agentName)}` : "";
  const who = b.stage.agentName ? oneLine(b.stage.agentName) : "the agent that wrote it";
  return `${brief} Its owner asked for ${label} (set ${b.stage.setId}${by}) to be built again from it: that set was stopped. Start ${who} again for ${label} from these documents, as you did before, and tell it to read the brief's new version. ${kept}`;
}
