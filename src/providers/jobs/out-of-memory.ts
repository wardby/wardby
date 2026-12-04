/**
 * A coding run's container killed for running out of memory (#326), as every launcher that can tell
 * reports it: a JobResult diagnostic naming which container. The executor files both under the run
 * error category `out_of_memory` (coding_failure_out_of_memory:<diagnostic id>).
 *
 * - `agent`: the worker container. For Codex it runs the agent and its commands; for Claude Code it
 *   runs only Claude Code itself.
 * - `tool_runner`: Claude Code's tool runner, where the agent's commands (installs, builds, tests) run.
 *
 * Only a kill the platform itself reports as out-of-memory counts (Docker's State.OOMKilled, a
 * Kubernetes container's OOMKilled reason): an exit 137 alone is also what a deadline or a deletion
 * leaves behind.
 */
export const OUT_OF_MEMORY_DIAGNOSTIC = {
  agent: "coding_out_of_memory_agent",
  toolRunner: "coding_out_of_memory_tool_runner",
} as const;

export type OutOfMemoryContainer = keyof typeof OUT_OF_MEMORY_DIAGNOSTIC;

/**
 * Whether the worker's own diagnostic should still be read for a failed job with this launcher
 * diagnostic: none at all, or the worker container's out-of-memory one. The platform marks a container
 * out-of-memory when any process in it was killed for memory, so a worker that lost a command that way,
 * carried on and then failed for its own reason is still flagged; a worker that was itself killed
 * writes no diagnostic. Its own code, when it wrote one, is the more precise. A tool runner killed for
 * memory keeps its code: losing the tool runner is what ended the run.
 */
export function readsWorkerDiagnostic(diagnostic: string | undefined): boolean {
  return diagnostic === undefined || diagnostic === OUT_OF_MEMORY_DIAGNOSTIC.agent;
}

/** The container a diagnostic names, when it is an out-of-memory one. */
export function outOfMemoryContainer(diagnostic: string | undefined): OutOfMemoryContainer | undefined {
  if (diagnostic === OUT_OF_MEMORY_DIAGNOSTIC.agent) return "agent";
  if (diagnostic === OUT_OF_MEMORY_DIAGNOSTIC.toolRunner) return "toolRunner";
  return undefined;
}
