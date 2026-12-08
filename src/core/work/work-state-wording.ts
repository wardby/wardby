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

/**
 * The short line under each control (#721 D3), so Park and Stop read as different at a glance: what it does and how it
 * is undone. True to work-state.ts: both ask no one and start nothing new; Park leaves runs already going to finish,
 * Stop stops them; parked work is unparked, stopped work reopened (its stopped runs are not restarted). The same
 * words for a set and an issue, and in park_work / stop_work results (`workStateText`).
 */
export const WORK_STATE_CONTROL_LINES: Record<WorkStateControl, string> = {
  parked: "Pauses it: nothing new starts, no one is asked. Unpark to resume.",
  stopped: "Ends it: running agents stop, no one is asked. Reopen to undo.",
};

/** The label and the explanation of one control. */
export function workStateControlText(scope: WorkStateScope, state: WorkStateControl): { label: string; help: string } {
  return { label: WORK_STATE_CONTROL_LABELS[state], help: WORK_STATE_CONTROL_HELP[scope][state] };
}

/**
 * The control that clears a park or a stop (the same "open" work-state action either way), on a set row and on an
 * issue's project page: parked work is unparked (a secondary control), stopped work is reopened (the primary one).
 */
export const WORK_STATE_OPEN_TEXT: Record<WorkStateControl | "completed", { label: string; help: string | null }> = {
  parked: { label: "Unpark", help: "Let this work run again. Writes and runs are allowed from now on." },
  stopped: { label: "Reopen", help: null },
  completed: { label: "Reopen", help: null },
};

/** The project page's Reopen for a whole project (an issue's, or work with no issue): says its scope (#721 4f). */
export const REOPEN_PROJECT_TEXT = "Reopen project";

/** What stopping ends (#721 R15 1.4, D7): the project when nothing else in it is open, else this stage alone. */
const ENDS_PROJECT_TEXT = `This ends the project. ${REOPEN_PROJECT_TEXT} brings it back.`;

/**
 * The Stop dialog's words (#721 R15 1.4, D7): what stopping does, then what it ends. `endsProject` when the work is the
 * whole project (an issue) or its last stage still open (work-state.ts stopEndsProject): the project ends then.
 */
export function stopDialogText(endsProject: boolean): string {
  return `Stopped work asks no one and starts no new runs, and the runs still going for it are stopped. ${
    endsProject ? ENDS_PROJECT_TEXT : "It moves to Stopped."
  }`;
}

/**
 * Mark done (#721 recovery 4): ends work that is finished, as Done (not Stopped; #721 R7-7). A set's Mark done is
 * offered only while nothing in it waits on a person or a writer and no agent works on it (work-state.ts
 * completionBlockers). Mark project done (an issue, or work with no issue) is the whole project's wrap-up: offered
 * whatever is still open in it, it stops the runs still going and asks no one any more (#721 R6-1).
 */
export type MarkDoneScope = WorkStateScope | "chain";
export const MARK_DONE_TEXT: Record<MarkDoneScope, { label: string; help: string }> = {
  set: {
    label: "Mark done",
    help: "Nothing in this work waits on anyone. Mark it done: it moves to Done, and agents can't write to it or start runs. It can be reopened later.",
  },
  issue: {
    label: "Mark project done",
    help: "Wrap up this project and every set linked to it: runs still going stop, reviewers still asked are told their review is no longer needed, and it moves to Done projects. It can be reopened later.",
  },
  // Work with no issue (a feature started from a brief): every stage of it.
  chain: {
    label: "Mark project done",
    help: "Wrap up this project, every stage of it: runs still going stop, reviewers still asked are told their review is no longer needed, and it moves to Done projects. It can be reopened later.",
  },
};
/** The Mark done dialog: what it does, and its reason, which is optional. */
export const MARK_DONE_DIALOG_TEXT =
  "Work marked done asks no one and starts no new runs. It stays in Done until a person reopens it.";
/** Mark project done's dialog (#721 R6-1): the whole project's wrap-up, whatever is still open in it. */
export const MARK_PROJECT_DONE_DIALOG_TEXT =
  "Finishes the whole project: no one is asked any more, nothing new starts, and the runs still going for it are " +
  "stopped. Stages that were done read Done; a stage still in review or being written reads Stopped. Reviewers " +
  `still asked are told their review is no longer needed. ${ENDS_PROJECT_TEXT}`;
export const MARK_DONE_REASON_LABEL = "Why (optional)";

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
