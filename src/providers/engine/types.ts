/**
 * Engine seam — the control flow *inside* a run: turns, tool calls,
 * branching. A future LangGraph adapter is a swap at this seam, not a
 * rewrite of the runner. Distinct from the `Executor` seam (Phase 2),
 * which is *around* a run (how it survives a crash and resumes) — see the
 * Phase 3 design doc's layer-boundaries section.
 *
 * The engine owns the entire turn loop AND the budget lifecycle
 * (pre-flight refuse, cumulative pre-turn gate, mid-stream cutoff,
 * graceful wind-down) — never split with the caller. Every model call
 * must go through `ctx.providers.llm` so the guardrail holds regardless of
 * which engine is driving: an engine that calls a provider SDK directly
 * blinds the pre-flight refuse and mid-stream cutoff, and is not allowed.
 */

import type { ProviderRegistry } from "../index.js";
import type { LlmEffort } from "../llm/types.js";

/** The subset of Agent fields the engine needs — not the Prisma type, to keep this seam Prisma-agnostic. */
export interface EngineAgent {
  systemPrompt: string;
  model: string;
  budgetUsd: number;
  maxTurns: number;
  /** Reasoning effort sent on every model call; absent = provider default. */
  effort?: LlmEffort;
  /**
   * The most output tokens one reply may have (LlmRequest.maxTokens): the agent's maxOutputTokens, else its model's
   * catalog value; absent = the provider's default.
   */
  maxOutputTokens?: number;
  /**
   * Background for this run that nobody vetted (e.g. the title and
   * description of the GitHub issue a mention was made on). Delivered in the
   * first user message inside untrusted_context tags, never in the system
   * prompt. Absent = the first user message is just "Begin.".
   */
  untrustedContext?: string;
}

export interface LoadedTool {
  name: string;
  description: string;
  /** Derived from the tool's Zod schema via zod-to-json-schema at load time. */
  jsonSchema: Record<string, unknown>;
}

/**
 * Durable step boundary. A checkpointing executor (DbosExecutor) supplies
 * one that records each step's result, so a run resumed after a crash
 * replays completed steps from the record instead of re-executing them
 * (and re-spending). When absent, `fn` runs directly.
 *
 * Contract for engines: `fn`'s return value must be plain JSON data, and
 * `name` must be deterministic for a given position in the run — the
 * replay matches steps by order, so control flow between steps must depend
 * only on earlier step results and on `agent` fields fixed at run start.
 */
export type StepRunner = <T>(name: string, fn: () => Promise<T>) => Promise<T>;

/**
 * Part of the StepRunner contract: a step runner may throw this when another
 * execution of the same run recorded the step first, so this attempt no
 * longer owns the run. The attempt must stop without writing the run (the
 * winner does that); engines and the runner rethrow it untouched.
 */
export class RunOwnershipLostError extends Error {
  readonly step: string;
  /**
   * Usage the losing step's body reported before its result was discarded
   * (an LLM turn's token counts and cost), when the step runner saw it. Not
   * recorded on any run: the winner's result replaces it. Logged only.
   */
  readonly discardedUsage?: Readonly<Record<string, number>>;
  constructor(step: string, options?: { cause?: unknown; discardedUsage?: Readonly<Record<string, number>> }) {
    super(
      `run_ownership_lost: another execution recorded step "${step}" first; this attempt stops.`,
      options?.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "RunOwnershipLostError";
    this.step = step;
    if (options?.discardedUsage) this.discardedUsage = options.discardedUsage;
  }
}

/** Why a run ends lost when its replay meets a step its record does not have (StepReplayMismatchError). */
export const STEPS_CHANGED_REASON = "Could not continue across versions: the run's steps changed in the new version.";

/**
 * Part of the StepRunner contract: a durable step runner may throw this when a
 * replayed run reaches a step whose name differs from the one recorded at that
 * position (the run was recorded by a release whose steps differ). The run
 * cannot continue from its record; engines rethrow it untouched and the
 * runner ends the run lost with STEPS_CHANGED_REASON.
 */
export class StepReplayMismatchError extends Error {
  readonly step: string;
  constructor(step: string, options?: { cause?: unknown }) {
    super(
      `step_replay_mismatch: the recorded run has a different step where "${step}" was expected.`,
      options?.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "StepReplayMismatchError";
    this.step = step;
  }
}

/** The no-checkpoint default: run the step body directly. */
export const runStepInline: StepRunner = (_name, fn) => fn();

/**
 * Live progress after a completed model turn: absolute cumulative totals,
 * never deltas, so re-delivering one (a DBOS replay re-runs the loop over
 * recorded steps) rewrites the same values instead of double counting.
 */
export interface EngineProgress {
  turns: number;
  usage: { tokensIn: number; tokensOut: number; costUsd: number };
}

export interface EngineRunContext {
  agent: EngineAgent;
  tools: LoadedTool[];
  providers: Pick<ProviderRegistry, "llm">;
  /** Host bridge: validates params (Zod-in-sandbox) then runs the tool body in the WASM sandbox. Never throws — a tool/validation failure is a JSON error result string, fed back to the model as the tool's result. `callId` is the model's id for this tool call; the same on a replay of the turn. */
  runSandboxTool(name: string, argsJson: string, callId?: string): Promise<string>;
  /**
   * Consecutive tool calls of one model turn for which this returns true run
   * at the same time as each other (a lead's delegate_to_* calls, when the
   * agent opted in to parallelDelegations); every other call, including a
   * lone eligible one, runs alone, in order. Calls are never reordered, and
   * results still go back to the model in call order. Absent: every call runs
   * one after another. Under a checkpointing `step`, an engine must start the
   * concurrent steps in an order fixed by the turn's calls alone (see
   * NativeEngine.runToolCalls).
   */
  runsConcurrently?: (toolName: string) => boolean;
  onText?: (delta: string) => void;
  /** Called after each model turn that completed without error; the engine awaits it. */
  onProgress?: (progress: EngineProgress) => Promise<void>;
  /**
   * Receives each model turn's text and tool calls, then the turn's tool results, as the engine saw
   * them. The runner turns them into the run's steps (src/core/run-steps); the engine never imports
   * that code, so the sandbox worker image does not ship it. Synchronous and not awaited. A replay
   * delivers the same call ids again; the writer drops the repeats.
   */
  onTurn?: (event: EngineTurnEvent) => void;
  /** See StepRunner. Optional; the in-process executor leaves it unset. */
  step?: StepRunner;
  /**
   * Per-attempt state a tool call changes in memory, which a replay would otherwise lose: a tool
   * step that `capture`s a snapshot records it with the tool's result, and a replay of that step
   * (a run resumed on another pod) hands it to `restore` instead of running the tool. `capture`
   * returns undefined for a tool that has no state; its step records the bare result string, as
   * every step recorded before this existed did, and a replay accepts either. A snapshot is plain
   * JSON and `restore` must be safe to repeat (a union with what is already there).
   */
  toolState?: {
    capture(toolName: string): unknown;
    restore(state: unknown): void;
  };
  /**
   * Join: people with execute access send this run messages while it runs (src/core/run-steps/join.ts).
   * Absent: the run cannot be joined and the engine behaves exactly as before.
   */
  join?: EngineJoin;
  /** The run's deadline (epoch ms). The engine stops waiting for joined messages JOIN_DEADLINE_MARGIN_MS before it. */
  deadlineAt?: number;
}

/** One joined message as the engine receives it (text already masked against the agent's secrets). */
export interface EngineJoinMessage {
  seq: number;
  text: string;
  interrupt: boolean;
}

export interface EngineJoinAnswer {
  /** Whether anyone is joined now. */
  joined: boolean;
  /** Messages after the request's `after`, in order; each is marked delivered. */
  messages: EngineJoinMessage[];
  /** The clock when the answer was made (epoch ms): the engine's only clock, recorded with the step. */
  now: number;
}

/**
 * Where joined messages come from: the database in the control plane, the native gateway in a
 * sandbox. `poll` delivers; the engine calls it only inside a named step so a replay sees the same
 * messages. `interruptPending` only looks, never delivers, and may run outside a step.
 */
export interface EngineJoin {
  /** With `wait`, holds while someone is joined until there is news or the poll window ends. */
  poll(request: { after: number; joined: boolean; wait: boolean }): Promise<EngineJoinAnswer>;
  /** Whether an interrupt after `after` waits to be delivered. */
  interruptPending(after: number): Promise<boolean>;
  /** How often to look for an interrupt; tests shorten it. Default: the engine's own intervals. */
  interruptCheckMs?: number;
}

/** What EngineRunContext.onTurn receives: a turn's output, then (if it called tools) their results in call order. */
export type EngineTurnEvent =
  | {
      kind: "turn";
      /** 1-based turn number. */
      turn: number;
      text: string;
      toolCalls: readonly { id: string; name: string; argsJson: string }[];
    }
  | { kind: "results"; turn: number; toolCalls: readonly { id: string }[]; results: readonly string[] };

export type EngineStatus = "succeeded" | "budget_exhausted" | "refused" | "failed";

export interface EngineResult {
  status: EngineStatus;
  finalText: string;
  turns: number;
  usage: {
    tokensIn: number;
    tokensOut: number;
    costUsd: number;
    /** Subset of tokensIn served from a prompt cache. */
    cachedInputTokens?: number;
    /** Tokens billed for writing prompt-cache entries (not part of tokensIn). */
    cacheWriteTokens?: number;
  };
  error?: string;
}

export interface Engine {
  run(ctx: EngineRunContext): Promise<EngineResult>;
}
