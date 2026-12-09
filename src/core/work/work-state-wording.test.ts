import { describe, expect, it } from "vitest";
import {
  WORK_STATE_CONTROL_HELP,
  WORK_STATE_CONTROL_LABELS,
  WORK_STATE_CONTROL_LINES,
  WORK_STATE_OPEN_TEXT,
  workStateControlText,
} from "./work-state-wording.js";

describe("Park… and Stop… wording", () => {
  it("labels each control with its action, for a set and an issue alike", () => {
    expect(WORK_STATE_CONTROL_LABELS).toEqual({ parked: "Park…", stopped: "Stop…" });
    expect(workStateControlText("set", "parked").label).toBe("Park…");
    expect(workStateControlText("issue", "stopped").label).toBe("Stop…");
  });

  it("explains each control, the issue's naming every set linked to it", () => {
    expect(workStateControlText("set", "parked").help).toBe(
      "Pause this work for now. Agents can't write to it or start runs until someone unparks it. It stays in your active lists. You'll be asked why.",
    );
    expect(workStateControlText("set", "stopped").help).toBe(
      "End this work. Runs still going for it are stopped, and it moves out of your active lists into Done. Agents can't write to it or start runs. It can be reopened later. You'll be asked why.",
    );
    expect(workStateControlText("issue", "parked").help).toBe(
      "Pause this issue and every set linked to it. Agents can't write or start runs for it until someone unparks it. It stays in your active lists. You'll be asked why.",
    );
    expect(workStateControlText("issue", "stopped").help).toBe(
      "End work on this issue and every set linked to it. Runs still going for it are stopped, and it moves into Done. It can be reopened later. You'll be asked why.",
    );
    for (const scope of ["set", "issue"] as const)
      for (const help of Object.values(WORK_STATE_CONTROL_HELP[scope])) expect(help).toMatch(/You'll be asked why\.$/);
  });

  it("says under each control what it does and how it is undone, so the two read as different (#721 D3)", () => {
    expect(WORK_STATE_CONTROL_LINES).toEqual({
      parked: "Pauses it: nothing new starts, no one is asked. Unpark to resume.",
      stopped: "Ends it: running agents stop, no one is asked. Reopen to undo.",
    });
    // Each names the control that undoes it.
    expect(WORK_STATE_CONTROL_LINES.parked).toContain(WORK_STATE_OPEN_TEXT.parked.label);
    expect(WORK_STATE_CONTROL_LINES.stopped).toContain(WORK_STATE_OPEN_TEXT.stopped.label);
  });

  it("clears a park with Unpark (explained) and a stop with Reopen", () => {
    expect(WORK_STATE_OPEN_TEXT.parked).toEqual({
      label: "Unpark",
      help: "Let this work run again. Writes and runs are allowed from now on.",
    });
    expect(WORK_STATE_OPEN_TEXT.stopped.label).toBe("Reopen");
  });
});

describe("the Stop dialog says whether it ends the project (#721 R15 1.4, D7)", () => {
  it("on the last open stage, or the whole project: it ends the project, and Reopen project brings it back", async () => {
    const { stopDialogText, MARK_PROJECT_DONE_DIALOG_TEXT, REOPEN_PROJECT_TEXT } =
      await import("./work-state-wording.js");
    expect(stopDialogText(true)).toBe(
      "Stopped work asks no one and starts no new runs, and the runs still going for it are stopped. This ends the project. Reopen project brings it back.",
    );
    expect(stopDialogText(true)).toContain(REOPEN_PROJECT_TEXT);
    // Mark project done ends it the same way, in the same words.
    expect(MARK_PROJECT_DONE_DIALOG_TEXT).toMatch(/This ends the project\. Reopen project brings it back\.$/);
  });

  it("on a stage with others still open: it moves to Stopped, and the project goes on", async () => {
    const { stopDialogText } = await import("./work-state-wording.js");
    expect(stopDialogText(false)).toBe(
      "Stopped work asks no one and starts no new runs, and the runs still going for it are stopped. It moves to Stopped.",
    );
    expect(stopDialogText(false)).not.toMatch(/ends the project|Done/);
  });
});
