/**
 * The Gemini CLI run's Substrate bridge (JOB_LAUNCHER=substrate; PID 1 of the run's one actor): the
 * Codex single-actor bridge (codex.ts), starting the Gemini worker instead, in x-goog-api-key header
 * mode (the template's egress rule fills that header, and X-Api-Key on this bridge's own proxy calls),
 * with the run settings the Gemini driver reads (sub-agents and web tools from the input answer, the
 * command timeout from the setup). The worker is this process's child, so PID 1 is its ancestor and
 * the driver's leftover-process sweep runs (gemini-coding-worker/leftovers.ts).
 *
 * Only Node built-ins and sibling files are imported: the image carries dist/substrate-bridge/ alone.
 */
import { runSingleActorMain } from "./codex.js";
import { GEMINI_WORKER_ENTRY } from "./constants.js";

await runSingleActorMain(process.env, {
  workerEntry: GEMINI_WORKER_ENTRY,
  capabilityHeader: "x-goog-api-key",
  runSettings: true,
  transcriptPath: "/run/wardby/output/session.jsonl",
});
