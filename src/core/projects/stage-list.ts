/**
 * A router's stage list (spec section 2, "Router config"): an optional, ordered list of the stages its work goes
 * through, set with create_agent / update_agent and stored on `Agent.stages`. With a list, the router's task carries
 * it, the sets its work makes become the matching stages, a request may start at a later stage (`startAt`), and the
 * Projects strip shows the stages not run yet. Without one, the router decides freely, as before.
 *
 * Pure: parsing, reading what is stored, and the choices that depend only on the list. Labels are the router owner's
 * config, shown to people who can see the project; they are never secret values.
 */
import type { StageShape } from "../states/model.js";

export const STAGE_SHAPES = ["single", "options", "bundle", "children"] as const satisfies readonly StageShape[];
export const MAX_STAGES = 20;
export const MAX_STAGE_LABEL_CHARS = 60;

export interface StageListEntry {
  label: string;
  shape: StageShape;
  /** Added only when the router chooses it (e.g. a Wait for tickets stage after it created tickets). */
  optional: boolean;
}

/** A stage list that cannot be stored; the message says which entry and why (no value is repeated). */
export class StageListError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "StageListError";
  }
}

const isShape = (v: unknown): v is StageShape =>
  typeof v === "string" && (STAGE_SHAPES as readonly string[]).includes(v);

/**
 * The list as given to create_agent / update_agent, checked: 1–20 entries of `{ label, shape, optional? }`, labels
 * 1–60 characters after trimming and unique case-insensitively. Throws StageListError.
 */
export function parseStageList(raw: unknown): StageListEntry[] {
  if (!Array.isArray(raw)) throw new StageListError("stages must be a list of { label, shape, optional? }");
  if (raw.length < 1 || raw.length > MAX_STAGES) {
    throw new StageListError(`stages must have 1 to ${MAX_STAGES} entries (null clears the list)`);
  }
  const seen = new Set<string>();
  return raw.map((entry, i) => {
    const at = `stages[${i}]`;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new StageListError(`${at} must be an object { label, shape, optional? }`);
    }
    const { label, shape, optional, ...rest } = entry as Record<string, unknown>;
    const extra = Object.keys(rest);
    if (extra.length > 0) throw new StageListError(`${at} has an unknown field (only label, shape and optional)`);
    if (typeof label !== "string" || label.trim().length < 1 || label.trim().length > MAX_STAGE_LABEL_CHARS) {
      throw new StageListError(`${at}.label must be 1 to ${MAX_STAGE_LABEL_CHARS} characters`);
    }
    if (!isShape(shape)) throw new StageListError(`${at}.shape must be one of ${STAGE_SHAPES.join(", ")}`);
    if (optional !== undefined && typeof optional !== "boolean") {
      throw new StageListError(`${at}.optional must be true or false`);
    }
    const key = label.trim().toLowerCase();
    if (seen.has(key))
      throw new StageListError(`${at}.label repeats an earlier label (labels are unique, ignoring case)`);
    seen.add(key);
    return { label: label.trim(), shape, optional: optional === true };
  });
}

/** The stored list (`Agent.stages`), or null when there is none or it no longer reads as a list. */
export function storedStageList(stored: unknown): StageListEntry[] | null {
  if (stored === null || stored === undefined) return null;
  try {
    return parseStageList(stored);
  } catch {
    return null;
  }
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The entry whose label equals `label`, ignoring case and surrounding spaces; -1 when none does. */
export function entryIndex(list: readonly StageListEntry[], label: string | null | undefined): number {
  if (!label) return -1;
  return list.findIndex((e) => same(e.label, label));
}

/**
 * Which list entry a new set becomes (step 7 design, 7a.3), or null for none (the set stays loose):
 * - the project's first set, when it has a start stage: that entry;
 * - else the entry whose label equals the set's name, unless that entry is already started;
 * - else the next entry after the last stored stage that is not optional;
 * - nothing past the end of the list.
 * `storedLabels` are the project's stored stages' labels, in position order.
 */
export function entryForSet(
  list: readonly StageListEntry[],
  input: { name: string | null; storedLabels: readonly string[]; startStage: string | null },
): number | null {
  const started = new Set(input.storedLabels.map((l) => entryIndex(list, l)).filter((i) => i >= 0));
  if (input.storedLabels.length === 0 && input.startStage) {
    const start = entryIndex(list, input.startStage);
    if (start >= 0) return start;
  }
  const named = entryIndex(list, input.name);
  if (named >= 0) return started.has(named) ? null : named;
  const last = started.size > 0 ? Math.max(...started) : -1;
  for (let i = last + 1; i < list.length; i++) if (!list[i].optional && !started.has(i)) return i;
  return null;
}

/** One list entry as the router's task shows it. */
export interface StageListLine {
  label: string;
  shape: StageShape;
  optional: boolean;
  /** started: has a stored stage; current: the newest stored stage; not_run: before the start stage or skipped. */
  status: "started" | "current" | "not_run" | "next";
}

/**
 * The list as the router's task shows it: each entry with whether it is started, the current one, not run (before
 * the start stage, or passed over), or still to come. `storedLabels` in position order.
 */
export function stageListLines(
  list: readonly StageListEntry[],
  storedLabels: readonly string[],
  startStage: string | null,
): StageListLine[] {
  const matched = storedLabels.map((l) => entryIndex(list, l));
  const current = [...matched].reverse().find((i) => i >= 0) ?? -1;
  const started = new Set(matched.filter((i) => i >= 0));
  const start = entryIndex(list, startStage);
  const reached = Math.max(current, start - 1);
  return list.map((e, i) => ({
    label: e.label,
    shape: e.shape,
    optional: e.optional,
    status: i === current ? "current" : started.has(i) ? "started" : i <= reached ? "not_run" : "next",
  }));
}

/**
 * The list entries the Projects strip shows as Not run (design 7a.4): non-optional entries with no stored stage,
 * before the start stage, passed over between stored stages, or after the last stored stage (not on a finished
 * project). Each comes with where it sits among the stored stages: `before` is the index (in position order) of the
 * stored stage it goes in front of, or null after the last one. Nothing past the list; nothing when no stored stage
 * matches the list (the list does not describe this project).
 */
export function notRunEntries(
  list: readonly StageListEntry[],
  storedLabels: readonly string[],
  opts: { finished: boolean },
): { index: number; entry: StageListEntry; before: number | null }[] {
  const matched = storedLabels.map((l) => entryIndex(list, l));
  if (!matched.some((i) => i >= 0)) return [];
  const started = new Set(matched.filter((i) => i >= 0));
  const last = Math.max(...matched);
  const out: { index: number; entry: StageListEntry; before: number | null }[] = [];
  list.forEach((entry, index) => {
    if (entry.optional || started.has(index)) return;
    if (index > last && opts.finished) return;
    const before = matched.findIndex((m) => m > index);
    out.push({ index, entry, before: before >= 0 ? before : null });
  });
  return out;
}
