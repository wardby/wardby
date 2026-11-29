import { describe, expect, it } from "vitest";
import type { JobSpec } from "./types.js";
import { assertRunSettings, runSettingsEnvironment } from "./run-settings-env.js";

const base: JobSpec = {
  kind: "coding-agent",
  runId: "run-1",
  image: `sha256:${"a".repeat(64)}`,
  inputArtifact: "input.json",
  timeoutSec: 600,
  limits: { cpus: 1, memoryMb: 2048, pids: 128, diskMb: 2048 },
  labels: {},
};
const fail = () => new Error("isolation");

describe("run settings a launcher hands the agent", () => {
  it("gives Gemini CLI all three, Claude Code sub-agents only when on, Codex none", () => {
    expect(
      runSettingsEnvironment({
        ...base,
        provider: "gemini-cli",
        subAgents: true,
        webTools: "search",
        commandTimeouts: { defaultMs: 300_000, maxMs: 600_000 },
      }),
    ).toEqual([
      ["WARDBY_SUB_AGENTS", "true"],
      ["WARDBY_WEB_TOOLS", "search"],
      ["WARDBY_COMMAND_TIMEOUT_MS", "300000"],
    ]);
    expect(runSettingsEnvironment({ ...base, provider: "claude-code", subAgents: true })).toEqual([
      ["WARDBY_SUB_AGENTS", "true"],
    ]);
    // Claude Code off (the spec carries no key): nothing, so a container started before run settings
    // existed still attests, and the worker reads an unset WARDBY_SUB_AGENTS as off.
    expect(runSettingsEnvironment({ ...base, provider: "claude-code" })).toEqual([]);
    expect(runSettingsEnvironment({ ...base, provider: "claude-code", subAgents: false })).toEqual([]);
    expect(runSettingsEnvironment({ ...base, provider: "codex" })).toEqual([]);
    expect(runSettingsEnvironment(base)).toEqual([]);
  });

  it("accepts the specs the executor builds", () => {
    const gemini = {
      ...base,
      provider: "gemini-cli",
      subAgents: false,
      webTools: "off",
      commandTimeouts: { defaultMs: 600_000, maxMs: 600_000 },
    } as const;
    expect(() => assertRunSettings(gemini, fail)).not.toThrow();
    expect(() => assertRunSettings({ ...base, provider: "claude-code" }, fail)).not.toThrow();
    expect(() => assertRunSettings({ ...base, provider: "claude-code", subAgents: true }, fail)).not.toThrow();
    expect(() => assertRunSettings({ ...base, provider: "codex" }, fail)).not.toThrow();
    expect(() => assertRunSettings(base, fail)).not.toThrow();
  });

  it("refuses a spec whose settings don't fit its provider", () => {
    const gemini = {
      ...base,
      provider: "gemini-cli",
      subAgents: true,
      webTools: "off",
      commandTimeouts: { defaultMs: 600_000, maxMs: 600_000 },
    } as const;
    expect(() => assertRunSettings({ ...gemini, commandTimeouts: undefined }, fail)).toThrow("isolation");
    expect(() => assertRunSettings({ ...gemini, webTools: "everything" as never }, fail)).toThrow("isolation");
    expect(() => assertRunSettings({ ...gemini, webTools: undefined }, fail)).toThrow("isolation");
    expect(() => assertRunSettings({ ...gemini, subAgents: undefined }, fail)).toThrow("isolation");
    expect(() => assertRunSettings({ ...gemini, subAgents: "true" as never }, fail)).toThrow("isolation");
    expect(() => assertRunSettings({ ...gemini, commandTimeouts: { defaultMs: 999, maxMs: 999 } }, fail)).toThrow(
      "isolation",
    );
    expect(() =>
      assertRunSettings({ ...gemini, commandTimeouts: { defaultMs: 7_200_001, maxMs: 7_200_001 } }, fail),
    ).toThrow("isolation");
    // maxMs is bounded too, the default is within it, and neither outlasts the job's timeout.
    for (const commandTimeouts of [
      { defaultMs: 600_000, maxMs: 999 },
      { defaultMs: 600_000, maxMs: 300_000 },
      { defaultMs: 300_000, maxMs: base.timeoutSec * 1000 + 1 },
    ]) {
      expect(() => assertRunSettings({ ...gemini, commandTimeouts }, fail), JSON.stringify(commandTimeouts)).toThrow(
        "isolation",
      );
    }
    expect(() => assertRunSettings({ ...base, provider: "codex", subAgents: true }, fail)).toThrow("isolation");
    expect(() => assertRunSettings({ ...base, provider: "codex", webTools: "off" }, fail)).toThrow("isolation");
    expect(() => assertRunSettings({ ...base, webTools: "off" }, fail)).toThrow("isolation");
    expect(() => assertRunSettings({ ...base, subAgents: true }, fail)).toThrow("isolation");
    // Its sub-agents setting is valid: the web tools alone are what Claude Code refuses.
    expect(() => assertRunSettings({ ...base, provider: "claude-code", subAgents: true }, fail)).not.toThrow();
    expect(() =>
      assertRunSettings({ ...base, provider: "claude-code", subAgents: true, webTools: "search" }, fail),
    ).toThrow("isolation");
    expect(() => assertRunSettings({ ...base, provider: "claude-code", subAgents: "yes" as never }, fail)).toThrow(
      "isolation",
    );
  });
});
