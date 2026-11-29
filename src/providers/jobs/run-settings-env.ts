/**
 * The per-run settings every launcher hands a coding run's agent container as environment variables
 * (src/coding/run-settings.ts): never secrets, so they are literal values in a container's arguments
 * or pod spec, and each launcher attests them exactly. Gemini CLI gets its sub-agents setting, its web
 * tools and its per-command timeout; Claude Code its sub-agents setting, only when on (its worker reads
 * an unset WARDBY_SUB_AGENTS as off, so a Claude run with sub-agents off keeps exactly the environment
 * it had before run settings existed, and a container started by an older launcher still attests);
 * Codex gets none.
 */
import { MAX_CLAUDE_COMMAND_TIMEOUT_MS, MIN_CLAUDE_COMMAND_TIMEOUT_MS } from "../../coding/command-timeouts.js";
import { isWebTools } from "../../coding/google-web-tools.js";
import { COMMAND_TIMEOUT_ENV, SUB_AGENTS_ENV, WEB_TOOLS_ENV } from "../../coding/run-settings.js";
import type { JobSpec } from "./types.js";

/** The run-settings variables for a spec that passed assertRunSettings, in a fixed order. */
export function runSettingsEnvironment(spec: JobSpec): Array<[name: string, value: string]> {
  if (spec.provider === "claude-code") return spec.subAgents === true ? [[SUB_AGENTS_ENV, "true"]] : [];
  if (spec.provider === "gemini-cli") {
    return [
      [SUB_AGENTS_ENV, String(spec.subAgents === true)],
      [WEB_TOOLS_ENV, spec.webTools ?? "off"],
      [COMMAND_TIMEOUT_ENV, String(spec.commandTimeouts?.defaultMs)],
    ];
  }
  return [];
}

/**
 * A spec's run settings fit its provider (every launcher's validateSpec calls this): Gemini CLI carries
 * all three; Claude Code may carry subAgents (absent means off) and never webTools; any other provider
 * carries neither.
 */
export function assertRunSettings(spec: JobSpec, fail: () => Error): void {
  const gemini = spec.provider === "gemini-cli";
  const claude = spec.provider === "claude-code";
  if (spec.subAgents !== undefined && typeof spec.subAgents !== "boolean") throw fail();
  if (spec.subAgents !== undefined && !gemini && !claude) throw fail();
  if (spec.webTools !== undefined && (!gemini || !isWebTools(spec.webTools))) throw fail();
  if (gemini) {
    if (spec.subAgents === undefined || spec.webTools === undefined) throw fail();
    const ms = spec.commandTimeouts?.defaultMs;
    const max = spec.commandTimeouts?.maxMs;
    const inBounds = (value: unknown): value is number =>
      typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= MIN_CLAUDE_COMMAND_TIMEOUT_MS &&
      value <= MAX_CLAUDE_COMMAND_TIMEOUT_MS;
    // The default is within the maximum, and neither outlasts the job's own timeout.
    if (!inBounds(ms) || !inBounds(max) || ms > max || max > spec.timeoutSec * 1000) throw fail();
  }
}
