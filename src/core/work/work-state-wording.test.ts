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
