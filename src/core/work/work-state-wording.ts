/**
 * What the Park… and Stop… controls say (#721): their visible label and the tooltip that explains them, for a set row
 * and for an issue on its project page. One source, so the rows and the issue header never disagree. The browser
 * bundle imports this file, so it must import nothing.
 */

export type WorkStateControl = "parked" | "stopped";
export type WorkStateScope = "set" | "issue";

/** The visible label, which is also the control's accessible name. */
export const WORK_STATE_CONTROL_LABELS: Record<WorkStateControl, string> = {
  parked: "Park…",
  stopped: "Stop…",
};

/** What each control does, shown as its tooltip and given as its accessible description. */
export const WORK_STATE_CONTROL_HELP: Record<WorkStateScope, Record<WorkStateControl, string>> = {
  set: {
    parked:
      "Pause this work for now. Agents can't write to it or start runs until someone unparks it. It stays in your active lists. You'll be asked why.",
    stopped:
      "End this work. Runs still going for it are stopped, and it moves out of your active lists into Done. Agents can't write to it or start runs. It can be reopened later. You'll be asked why.",
  },
  issue: {
    parked:
      "Pause this issue and every set linked to it. Agents can't write or start runs for it until someone unparks it. It stays in your active lists. You'll be asked why.",
    stopped:
      "End work on this issue and every set linked to it. Runs still going for it are stopped, and it moves into Done. It can be reopened later. You'll be asked why.",
  },
};

/** The label and the explanation of one control. */
export function workStateControlText(scope: WorkStateScope, state: WorkStateControl): { label: string; help: string } {
  return { label: WORK_STATE_CONTROL_LABELS[state], help: WORK_STATE_CONTROL_HELP[scope][state] };
}

/**
 * The control that clears a park or a stop (the same "open" work-state action either way), on a set row and on an
 * issue's project page: parked work is unparked (a secondary control), stopped work is reopened (the primary one).
 */
export const WORK_STATE_OPEN_TEXT: Record<WorkStateControl, { label: string; help: string | null }> = {
  parked: { label: "Unpark", help: "Let this work run again. Writes and runs are allowed from now on." },
  stopped: { label: "Reopen", help: null },
};

/** The Input changed flag's chip, on work rows and the document page: "Input changed · 2" (no count: the name alone). */
export const INPUT_CHANGED_LABEL = "Input changed";
export function inputChangedChipText(count: number | null): string {
  return count && count > 0 ? `${INPUT_CHANGED_LABEL} · ${count}` : INPUT_CHANGED_LABEL;
}

/**
 * The control that ends a document's Input changed flag without a new version (clear_input_change), in the footer of
 * the flag's popover on work rows and the document page alike: its label, and the line shown under it (also its
 * accessible description).
 */
export const DISMISS_FLAG_LABEL = "Dismiss flag";
export const DISMISS_FLAG_HELP = "Hides it without a new version. It comes back if an input changes again.";

/** A set's Input changed popover has no Dismiss of its own: its footer says where to dismiss. */
export const SET_DISMISS_FLAG_NOTE = "Dismiss it on each document below.";
