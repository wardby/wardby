import { PrismaClient } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type { LlmProvider, LlmRequest, LlmStreamEvent } from "../llm/types.js";
import type { Datastore, DatastoreValue } from "../datastore/types.js";
import type { SecretCipher } from "../secrets/types.js";
import type { AgentMemoryStore } from "../memory/types.js";
import type { IssueTracker } from "../issue-tracker/types.js";
import type { Executor } from "./types.js";
import { NativeEngine } from "../../core/engine-native.js";
import { DBOS } from "@dbos-inc/dbos-sdk";
import { DBOS_BACKEND, DbosExecutor, workflowIdOf } from "./dbos.js";
import { STEPS_CHANGED_REASON, versionMismatchReason } from "./dbos-status.js";
import { inFlightRunIds } from "../../core/in-flight-runs.js";
import { setWorkflowEventSink, type WorkflowEventInput } from "../../core/workflow-events.js";
import { outsideRunContext } from "../../core/async-context.js";

/** One scripted event list per stream() call; `gate` lets a test hold a turn open. */
function scriptedLlm(scripts: LlmStreamEvent[][], gate?: { turn: number; open: Promise<void> }) {
  let index = 0;
  const calls: LlmRequest[] = [];
  const llm: LlmProvider & { calls: LlmRequest[] } = {
    calls,
    async *stream(req) {
      const turn = ++index;
      calls.push(req);
      if (gate && gate.turn === turn) await gate.open;
      for (const event of scripts[turn - 1] ?? []) yield event;
    },
    async countTokens() {
      return 10;
    },
    priceUsd(_model, usage) {
      return (usage.inputTokens + usage.outputTokens) / 1000;
    },
  };
  return llm;
}

const finalAnswer = (text: string): LlmStreamEvent[] => [
  { type: "text", delta: text },
  { type: "done", stopReason: "stop", usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.015 } },
];
const toolCall = (name: string): LlmStreamEvent[] => [
  { type: "tool_call", id: "c1", name, argsJson: "{}" },
  { type: "done", stopReason: "tool_calls", usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.012 } },
];

function fakeDatastore(): Datastore {
  const store = new Map<string, DatastoreValue>();
  return {
    async get(agentId, key) {
      return store.get(`${agentId}:${key}`);
    },
    async set(agentId, key, value) {
      store.set(`${agentId}:${key}`, value);
    },
    async delete(agentId, key) {
      store.delete(`${agentId}:${key}`);
    },
    async list() {
      return [];
    },
    async getShared() {
      return undefined;
    },
    async setShared() {},
    async deleteShared() {},
    async listShared() {
      return [];
    },
  };
}
const fakeCipher: SecretCipher = { keyId: () => "t", encrypt: async (s) => s, decrypt: async (s) => s };

/** The SDK's own debug trigger points (dist/src/debugpoint.js), which its tests use to hold a code path open. */
const dbosDebug = (() => {
  const require = createRequire(import.meta.url);
  return require(require.resolve("@dbos-inc/dbos-sdk").replace(/index\.js$/, "debugpoint.js")) as {
    DEBUG_TRIGGER_WORKFLOW_QUEUE_START: string;
    setDebugTrigger: (name: string, action: { callback?: () => void; awaitEvent?: Promise<void> }) => void;
    clearDebugTriggers: () => void;
  };
})();

/**
 * Hold the next queue dispatch in this process after its claim: the workflows it claimed are
 * PENDING under this executor, but none has been invoked yet. `claimed` resolves once a dispatch is
 * held there; `release()` lets it go on and stops holding later ones.
 */
function holdNextQueueDispatch(): { claimed: Promise<void>; release: () => void } {
  let onClaim!: () => void;
  let open!: () => void;
  const claimed = new Promise<void>((resolve) => (onClaim = resolve));
  const gate = new Promise<void>((resolve) => (open = resolve));
  dbosDebug.setDebugTrigger(dbosDebug.DEBUG_TRIGGER_WORKFLOW_QUEUE_START, { callback: onClaim, awaitEvent: gate });
  return {
    claimed,
    release: () => {
      dbosDebug.clearDebugTriggers();
      open();
    },
  };
}

describe.skipIf(!process.env.DATABASE_URL)("DbosExecutor (database)", () => {
  const db = createPrismaClient();
  const suffix = randomUUID();
  const agentId = `dbos-agent-${suffix}`;
  const executorId = `test-${suffix}`;
  let executor: DbosExecutor | undefined;

  beforeAll(async () => {
    await db.agent.create({
      data: { id: agentId, name: agentId, systemPrompt: "sys", model: "m", budgetUsd: 1, maxTurns: 5 },
    });
  });

  afterAll(async () => {
    await executor?.close();
    await db.run.deleteMany({ where: { agentId } });
    await db.agent.deleteMany({ where: { id: agentId } });
    // DBOS creates and migrates `dbos_test` itself at launch(); drop it so a
    // local database doesn't accumulate this suite's workflow/step rows (and
    // so a later SDK bump starts from a clean schema). Only after close(),
    // which is what releases DBOS's own pool on it.
    await db.$executeRawUnsafe("DROP SCHEMA IF EXISTS dbos_test CASCADE");
    await db.$disconnect();
  });

  /** Poll until `check` is true, failing with a readable message instead of a suite-level timeout. */
  async function waitFor(what: string, check: () => boolean | Promise<boolean>, timeoutMs = 20_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (await check()) return;
      if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs}ms waiting for ${what}.`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  function build(llm: LlmProvider) {
    return buildWith(llm, executorId);
  }

  function buildWith(llm: LlmProvider, id: string, runnerDb: PrismaClient = db, childExecutor?: Executor) {
    return new DbosExecutor(
      {
        llm,
        engine: new NativeEngine(),
        datastore: fakeDatastore(),
        secrets: fakeCipher,
        memory: {} as AgentMemoryStore,
        ...(childExecutor ? { executor: childExecutor } : {}),
      },
      { systemDatabaseUrl: process.env.DATABASE_URL, schemaName: "dbos_test", executorId: id },
      runnerDb,
      /* heartbeatIntervalMs */ 50,
      // close() waits this long for a running workflow; many tests hold one open on purpose, so 5 s a close adds up.
      /* shutdownTimeoutMs */ 500,
    );
  }

  /**
   * A database handle that stops accepting Run writes once `kill()` is
   * called. A process killed mid-run cannot write the Run row afterwards;
   * `executor.close()` alone doesn't model that, because the workflow body
   * keeps running in this test process with a live Prisma client and would
   * land a terminal row that the real, resumed attempt is then (correctly)
   * forbidden to overwrite.
   */
  function killableDb(): { client: PrismaClient; kill: () => void } {
    let alive = true;
    const guard =
      <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
      (...args: A): Promise<R> =>
        alive ? fn(...args) : Promise.reject(new Error("simulated process death: database handle is gone"));
    const run = {
      create: (args: never) => db.run.create(args),
      findUnique: guard((args: never) => db.run.findUnique(args)),
      findUniqueOrThrow: guard((args: never) => db.run.findUniqueOrThrow(args)),
      findMany: guard((args: never) => db.run.findMany(args)),
      update: guard((args: never) => db.run.update(args)),
      updateMany: guard((args: never) => db.run.updateMany(args)),
    };
    const client = {
      agent: db.agent,
      agentTool: db.agentTool,
      agentMcpServer: db.agentMcpServer,
      agentNotifier: db.agentNotifier,
      agentSecret: db.agentSecret,
      budgetGroup: db.budgetGroup,
      agentSubAgent: db.agentSubAgent,
      run,
    } as unknown as PrismaClient;
    return { client, kill: () => (alive = false) };
  }

  /**
   * Like killableDb, but the whole client (every model, `$transaction`, raw queries) dies at
   * `kill()`: a run that dispatches a sub-agent goes through dispatchRun, which needs all of it.
   */
  function killableClient(): { client: PrismaClient; kill: () => void } {
    let alive = true;
    const dead = () => Promise.reject(new Error("simulated process death: database handle is gone"));
    const guardFn =
      (fn: (...args: unknown[]) => unknown, self: unknown) =>
      (...args: unknown[]) =>
        alive ? fn.apply(self, args) : dead();
    const client = new Proxy(db, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop);
        if (typeof value === "function") return guardFn(value as (...args: unknown[]) => unknown, target);
        if (value && typeof value === "object" && typeof prop === "string" && !prop.startsWith("$")) {
          return new Proxy(value, {
            get(model, key) {
              const method: unknown = Reflect.get(model, key);
              return typeof method === "function" ? guardFn(method as (...args: unknown[]) => unknown, model) : method;
            },
          });
        }
        return value;
      },
    });
    return { client, kill: () => (alive = false) };
  }

  it("runs a native run to a terminal state under DBOS and marks the backend on the row", async () => {
    const llm = scriptedLlm([toolCall("nope"), finalAnswer("done")]);
    executor = build(llm);
    await executor.launch();
    expect(executor.executorId).toBe(DBOS.executorID);
    const run = await db.run.create({ data: { agentId, executionManaged: true } });

    await executor.start(run.id);

    const after = await db.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(after.status).toBe("succeeded");
    expect(after.finalText).toBe("done");
    expect(after.executionBackend).toBe(DBOS_BACKEND);
    expect(after.turns).toBe(2);
    expect(llm.calls).toHaveLength(2);
    // The first launch of the file pays DBOS's cold start, which can pass 5s on a loaded CI agent.
  }, 30_000);

  it("is idempotent: a second start for the same run attaches to the existing workflow", async () => {
    const llm = scriptedLlm([finalAnswer("once")]);
    executor = build(llm);
    await executor.launch();
    const run = await db.run.create({ data: { agentId, executionManaged: true } });

    await Promise.all([executor.start(run.id), executor.start(run.id)]);

    const after = await db.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(after.status).toBe("succeeded");
    expect(llm.calls).toHaveLength(1);
  }, 30_000);

  it("stop cancels a running workflow and the run lands cancelled with the operator's reason, rather than hanging", async () => {
    let release!: () => void;
    const open = new Promise<void>((resolve) => (release = resolve));
    const llm = scriptedLlm([toolCall("t"), toolCall("t"), finalAnswer("never")], { turn: 2, open });
    executor = build(llm);
    await executor.launch();
    const run = await db.run.create({ data: { agentId, executionManaged: true } });

    const started = executor.start(run.id);
    // Wait until turn 2 is blocked inside the LLM step.
    await waitFor("turn 2 to block inside the LLM step", () => llm.calls.length === 2);
    await executor.stop(run.id, "operator cancelled");
    release();
    await started.catch(() => undefined);

    const after = await db.run.findUniqueOrThrow({ where: { id: run.id } });
    // Cancellation is its own terminal state, and carries the operator's
    // reason rather than a DBOS-internal message.
    expect(after.status).toBe("cancelled");
    expect(after.error).toContain("operator cancelled");
    expect(after.finishedAt).not.toBeNull();
  });

  // FINDING: close() gives running workflows a 5 s drain, then DBOS ends its system database pool.
  // A step that returns after that (an LLM turn that outlasts the drain) cannot record its output:
  // DBOS.runStep throws "Cannot use a pool after calling end on the pool", and executeRun's backstop
  // (failNativeRun) writes the run failed through the still-open app database. The run should be
  // left running for the next process to adopt, as a run whose process died outright is. Expected
  // to fail until that is fixed; it then passes and it.fails reports it, so drop the .fails.
  it.fails(
    "close(): a run still inside a step when the shutdown drain expires is left for the next process, not failed",
    async () => {
      await executor?.close();
      let release!: () => void;
      const open = new Promise<void>((resolve) => (release = resolve));
      const llm = scriptedLlm([toolCall("t"), finalAnswer("never")], { turn: 1, open });
      executor = buildWith(llm, `${executorId}-drain`);
      await executor.launch();
      const run = await db.run.create({ data: { agentId, executionManaged: true } });

      const started = executor.start(run.id).then(
        () => "resolved",
        (err: unknown) => (err instanceof Error ? err.message : String(err)),
      );
      await waitFor("turn 1 to block inside the LLM step", () => llm.calls.length === 1);
      // SIGTERM: the drain gives the run 5 s, the step is still open, and DBOS closes its database.
      await executor.close();
      expect((await db.run.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("running");
      // The turn returns after the drain; start()'s handle settles once the body has written the run.
      release();
      await started;

      expect((await db.run.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("running");
    },
    30_000,
  );

  it("stop cancels the forked workflow named by executionWorkflowId, and workflowIdOf falls back to the run id", async () => {
    executor = build(scriptedLlm([finalAnswer("x")]));
    await executor.launch();
    const forked = await db.run.create({
      data: { agentId, executionManaged: true, status: "running", executionWorkflowId: "wf-forked" },
    });
    const plain = await db.run.create({ data: { agentId, executionManaged: true } });
    expect(await workflowIdOf(db, forked.id)).toBe("wf-forked");
    expect(await workflowIdOf(db, plain.id)).toBe(plain.id);

    const cancel = vi.spyOn(DBOS, "cancelWorkflow").mockResolvedValue(undefined);
    try {
      await executor.stop(forked.id, "why");
      expect(cancel).toHaveBeenCalledWith("wf-forked");
    } finally {
      cancel.mockRestore();
    }
    const after = await db.run.findUniqueOrThrow({ where: { id: forked.id } });
    expect(after.status).toBe("cancelled");
    expect(after.error).toContain("why");
  });

  it("recover(): reports active for its own live workflow, terminal for a finished one, lost for an unknown id", async () => {
    let release!: () => void;
    const open = new Promise<void>((resolve) => (release = resolve));
    const llm = scriptedLlm([toolCall("t"), finalAnswer("ok")], { turn: 2, open });
    executor = build(llm);
    await executor.launch();
    const run = await db.run.create({ data: { agentId, executionManaged: true } });
    const started = executor.start(run.id);
    await waitFor("turn 2 to block inside the LLM step", () => llm.calls.length === 2);

    const live = await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id });
    expect(live).toEqual({ state: "active" });

    release();
    await started;
    const done = await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id });
    expect(done).toEqual({ state: "terminal" });

    const unknown = await executor.recover({ runId: "nope", backend: DBOS_BACKEND, id: "nope" });
    expect(unknown.state).toBe("lost");
  });

  it("recover(): marks the run failed when the workflow finished but the row never went terminal", async () => {
    const llm = scriptedLlm([finalAnswer("ok")]);
    executor = build(llm);
    await executor.launch();
    const run = await db.run.create({ data: { agentId, executionManaged: true } });
    await executor.start(run.id);
    // Simulate a lost terminal write.
    await db.run.update({ where: { id: run.id }, data: { status: "running", finishedAt: null } });

    const result = await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id });

    expect(result).toEqual({ state: "terminal" });
    const after = await db.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(after.status).toBe("failed");
    expect(after.error).toContain("without persisting a terminal run state");
  });

  it("recover(): files a self-defect only when its mark-failed write made the run failed", async () => {
    const defectAgentId = `dbos-defect-agent-${suffix}`;
    const projectKey = "DBOSDEFECT";
    const createIssue = vi.fn(async () => ({ key: `${projectKey}-${suffix}`, url: "https://jira.example/x" }));
    const tracker = { provider: "jira", createIssue } as unknown as IssueTracker;
    await db.agent.create({
      data: {
        id: defectAgentId,
        name: defectAgentId,
        systemPrompt: "sys",
        model: "m",
        budgetUsd: 1,
        maxTurns: 5,
        defectProjectKey: projectKey,
        defectIssueType: "Bug",
      },
    });
    await db.agentIssueProject.create({
      data: {
        agentId: defectAgentId,
        provider: "jira",
        projectKey,
        access: "write",
        creatableIssueTypes: ["Bug"],
        authorizedById: "test",
      },
    });
    try {
      const llm = scriptedLlm([finalAnswer("ok")]);
      executor = new DbosExecutor(
        {
          llm,
          engine: new NativeEngine(),
          datastore: fakeDatastore(),
          secrets: fakeCipher,
          memory: {} as AgentMemoryStore,
          issueTrackers: { jira: tracker },
        },
        { systemDatabaseUrl: process.env.DATABASE_URL, schemaName: "dbos_test", executorId },
        db,
        50,
      );
      await executor.launch();
      const run = await db.run.create({ data: { agentId: defectAgentId, executionManaged: true } });
      await executor.start(run.id);
      // Simulate a lost terminal write.
      await db.run.update({ where: { id: run.id }, data: { status: "running", finishedAt: null } });

      expect(await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id })).toEqual({
        state: "terminal",
      });
      expect(createIssue).toHaveBeenCalledTimes(1);

      // Already terminal: nothing is written, so nothing more is filed.
      await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id });
      expect(createIssue).toHaveBeenCalledTimes(1);
    } finally {
      await db.issueFingerprint.deleteMany({ where: { projectKey, issueKey: `${projectKey}-${suffix}` } });
      await db.run.deleteMany({ where: { agentId: defectAgentId } });
      await db.agent.deleteMany({ where: { id: defectAgentId } });
    }
  });

  it("an attempt that loses a step's checkpoint to another execution writes nothing and is parked by DBOS", async () => {
    let release!: () => void;
    const open = new Promise<void>((resolve) => (release = resolve));
    const llm = scriptedLlm([finalAnswer("x")], { turn: 1, open });
    executor = build(llm);
    await executor.launch();
    const run = await db.run.create({ data: { agentId, executionManaged: true } });
    const events: WorkflowEventInput[] = [];
    setWorkflowEventSink(async (e) => {
      events.push(e);
    });
    let attempt: Promise<void> | undefined;
    try {
      attempt = executor.start(run.id);
      await waitFor("turn 1 to block inside the LLM step", () => llm.calls.length === 1);
      // The "winner": another execution records the gated step first. Steps run one at a time
      // here, so the gated step's id is the next one after the last recorded step.
      await db.$executeRawUnsafe(
        `INSERT INTO dbos_test.operation_outputs
           (workflow_uuid, function_id, function_name, started_at_epoch_ms, completed_at_epoch_ms)
         VALUES ($1, (SELECT max(function_id) + 1 FROM dbos_test.operation_outputs WHERE workflow_uuid = $1),
                 'turn:1:llm', 1, 1)`,
        run.id,
      );
      release();
      // This attempt's step body finishes, its record conflicts, and the run leaves this process.
      await waitFor("the losing attempt to leave executeRun", () => !inFlightRunIds().includes(run.id));

      const after = await db.run.findUniqueOrThrow({ where: { id: run.id } });
      expect(after.status).toBe("running");
      expect(after.finishedAt).toBeNull();
      expect(after.error).toBeNull();
      expect(events.filter((e) => e.payload.kind === "run_failed")).toEqual([]);
      // Neither SUCCESS (the body returned) nor ERROR (a wardby error escaped it): DBOS parked it.
      expect((await DBOS.getWorkflowStatus(run.id))?.status).toBe("PENDING");
      const pending = Symbol("pending");
      expect(await Promise.race([attempt.then(() => "settled"), Promise.resolve(pending)])).toBe(pending);
    } finally {
      setWorkflowEventSink(null);
      release();
      await executor.stop(run.id, "test cleanup");
      await attempt?.catch(() => undefined);
    }
  });

  it("resumes an interrupted run from its last completed step without re-running earlier turns", async () => {
    let release!: () => void;
    const open = new Promise<void>((resolve) => (release = resolve));
    const llm = scriptedLlm([toolCall("t"), finalAnswer("resumed")], { turn: 2, open });
    const dying = killableDb();
    executor = buildWith(llm, executorId, dying.client);
    await executor.launch();
    const run = await db.run.create({ data: { agentId, executionManaged: true } });

    const firstAttempt = executor.start(run.id).catch(() => undefined);
    await waitFor("turn 2 to block inside the LLM step", () => llm.calls.length === 2);
    // "Crash": tear DBOS down while turn 2 is in flight, and take this
    // attempt's database handle with it — a killed process writes nothing
    // more. Turn 1 and its tool call are already recorded as completed steps.
    await executor.close();
    dying.kill();

    // "Restart": a fresh executor with a DIFFERENT executor id re-drives the
    // orphaned PENDING workflow via recover()'s resume branch (adoption),
    // not launch()'s same-id re-drive. Turn 2's script is now unblocked.
    release();
    await firstAttempt;
    // The resumed workflow replays turn 1 (and its tool call) from the
    // durable record without calling this LLM at all: its own call index
    // starts fresh, and its first (only) call answers the engine's turn 2,
    // so its script has one entry, not a replay of turn 1's script too.
    const resumedLlm = scriptedLlm([finalAnswer("resumed")]);
    executor = buildWith(resumedLlm, `${executorId}-restart`);
    await executor.launch();
    const resumed = await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id });
    expect(["active", "terminal"]).toContain(resumed.state);
    // recover()'s resume branch fires the adopted workflow without awaiting
    // it, so poll for the terminal write. `finalText` (rather than the first
    // non-pending status) is what the assertions below need, and only the
    // successfully-resumed run ever sets it.
    await waitFor("the adopted workflow to persist its result", async () => {
      const row = await db.run.findUnique({ where: { id: run.id } });
      return row?.finalText != null;
    });

    const after = await db.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(after.status).toBe("succeeded");
    expect(after.finalText).toBe("resumed");
    // Turn 1 replayed from the record: the resumed LLM only ever served turn 2.
    expect(resumedLlm.calls).toHaveLength(1);
    expect(resumedLlm.calls[0].messages.some((m) => m.role === "tool")).toBe(true);
  }, 30_000);

  it("runs a lead's delegations of one turn concurrently as steps started in call order", async () => {
    // The previous test leaves DBOS launched under its "-restart" executor
    // id without closing it (it's adopting an orphaned workflow, not this
    // test's own executor); close it here so `build(llm)` below can launch
    // fresh under the suite's base executorId.
    await executor?.close();
    const lead = `dbos-lead-${suffix}`;
    const kids = [`dbos-kid-a-${suffix}`, `dbos-kid-b-${suffix}`];
    await db.agent.create({
      data: {
        id: lead,
        name: lead,
        systemPrompt: "LEAD",
        model: "m",
        budgetUsd: 1,
        maxTurns: 5,
        maxDelegationsPerRun: 2,
        parallelDelegations: true,
      },
    });
    for (const kid of kids) {
      await db.agent.create({
        data: { id: kid, name: kid, systemPrompt: "CHILD", model: "m", budgetUsd: 0.1, maxTurns: 3 },
      });
    }
    await db.agentSubAgent.createMany({
      data: kids.map((kid, i) => ({ parentAgentId: lead, childAgentId: kid, boundName: i === 0 ? "a" : "b" })),
    });

    let inFlight = 0;
    let maxInFlight = 0;
    // Two-party barrier: each child holds its turn open until both have
    // entered stream(), so the overlap doesn't depend on timing.
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => (releaseBarrier = resolve));
    let leadTurn = 0;
    const leadScripts: LlmStreamEvent[][] = [
      [
        { type: "tool_call", id: "c0", name: "delegate_to_a", argsJson: JSON.stringify({ task: "x" }) },
        { type: "tool_call", id: "c1", name: "delegate_to_b", argsJson: JSON.stringify({ task: "y" }) },
        { type: "done", stopReason: "tool_calls", usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.012 } },
      ],
      finalAnswer("lead done"),
    ];
    const llm: LlmProvider & { calls: LlmRequest[] } = {
      calls: [],
      async *stream(req) {
        llm.calls.push(req);
        if (String(req.messages[0].content).startsWith("CHILD")) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          if (inFlight === 2) releaseBarrier();
          await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 10_000))]);
          inFlight -= 1;
          for (const event of finalAnswer("child done")) yield event;
          return;
        }
        for (const event of leadScripts[leadTurn++] ?? []) yield event;
      },
      async countTokens() {
        return 10;
      },
      priceUsd(_model, usage) {
        return (usage.inputTokens + usage.outputTokens) / 1000;
      },
    };
    executor = build(llm);
    await executor.launch();
    const run = await db.run.create({ data: { agentId: lead, executionManaged: true } });

    await executor.start(run.id);

    const after = await db.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(after.status).toBe("succeeded");
    expect(maxInFlight).toBe(2);
    const steps = (await DBOS.listWorkflowSteps(run.id)) ?? [];
    const toolSteps = steps
      .filter((s) => s.name.startsWith("turn:1:tool:"))
      .sort((x, y) => x.functionID - y.functionID);
    expect(toolSteps.map((s) => s.name)).toEqual(["turn:1:tool:0", "turn:1:tool:1"]);
    const children = await db.run.findMany({ where: { parentRunId: run.id } });
    expect(children.map((c) => c.status).sort()).toEqual(["succeeded", "succeeded"]);

    await db.run.deleteMany({ where: { parentRunId: run.id } });
    await db.agentSubAgent.deleteMany({ where: { parentAgentId: lead } });
    await db.run.deleteMany({ where: { agentId: lead } });
    await db.agent.deleteMany({ where: { id: { in: [lead, ...kids] } } });
  }, 30_000);

  it("a resumed lead re-attaches to the sub-agent its interrupted delegate call created", async () => {
    await executor?.close();
    const lead = `dbos-reattach-lead-${suffix}`;
    const kid = `dbos-reattach-kid-${suffix}`;
    await db.agent.create({
      data: { id: lead, name: lead, systemPrompt: "LEAD", model: "m", budgetUsd: 1, maxTurns: 5 },
    });
    // A sandbox-mode child goes through the Executor (here a fake that never runs it), so it stays
    // pending, and durable on its own, while the lead waits on it.
    await db.agent.create({
      data: {
        id: kid,
        name: kid,
        systemPrompt: "CHILD",
        model: "m",
        budgetUsd: 0.1,
        maxTurns: 3,
        nativeExecutionMode: "sandbox",
      },
    });
    await db.agentSubAgent.create({ data: { parentAgentId: lead, childAgentId: kid, boundName: "kid" } });
    const childExecutor = () => {
      const started: string[] = [];
      const stopped: string[] = [];
      const fake: Executor = {
        async start(runId) {
          started.push(runId);
        },
        async stop(runId) {
          stopped.push(runId);
        },
      };
      return { fake, started, stopped };
    };
    const delegate: LlmStreamEvent[] = [
      { type: "tool_call", id: "c1", name: "delegate_to_kid", argsJson: JSON.stringify({ task: "x" }) },
      { type: "done", stopReason: "tool_calls", usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.012 } },
    ];
    try {
      const firstChildren = childExecutor();
      const dying = killableClient();
      executor = buildWith(scriptedLlm([delegate]), executorId, dying.client, firstChildren.fake);
      await executor.launch();
      const run = await db.run.create({ data: { agentId: lead, executionManaged: true } });

      const firstAttempt = executor.start(run.id).catch(() => undefined);
      // The delegate step is waiting on the child it dispatched.
      await waitFor("the lead to dispatch its child", () => firstChildren.started.length === 1);
      // "Crash" inside the delegate step: turn 1's LLM reply is recorded, its tool step is not.
      await executor.close();
      dying.kill();
      await firstAttempt;

      const restartChildren = childExecutor();
      const resumedLlm = scriptedLlm([finalAnswer("lead done")]);
      executor = buildWith(resumedLlm, `${executorId}-restart`, db, restartChildren.fake);
      await executor.launch();
      const resumed = await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id });
      expect(["active", "terminal"]).toContain(resumed.state);

      // The re-executed delegate step adopts the same child rather than refusing it as a duplicate.
      await db.run.updateMany({
        where: { parentRunId: run.id },
        data: { status: "succeeded", finalText: "kid done", finishedAt: new Date() },
      });
      await waitFor(
        "the resumed lead to finish",
        async () => (await db.run.findUnique({ where: { id: run.id } }))?.finalText != null,
      );

      const after = await db.run.findUniqueOrThrow({ where: { id: run.id } });
      expect(after.status).toBe("succeeded");
      expect(after.finalText).toBe("lead done");
      const children = await db.run.findMany({ where: { parentRunId: run.id } });
      expect(children).toHaveLength(1);
      expect(children[0].id).toBe(firstChildren.started[0]);
      expect(children[0].parentCallId).toBe("c1");
      expect(restartChildren.started).toEqual([]);
      // Turn 1 replayed from the record; the child's result reached the lead's turn 2.
      expect(resumedLlm.calls).toHaveLength(1);
      const toolResult = resumedLlm.calls[0].messages.find((m) => m.role === "tool");
      expect(String(toolResult?.content)).toContain('"finalText":"kid done"');
    } finally {
      await db.run.deleteMany({ where: { agent: { id: kid } } });
      await db.agentSubAgent.deleteMany({ where: { parentAgentId: lead } });
      await db.run.deleteMany({ where: { agentId: lead } });
      await db.agent.deleteMany({ where: { id: { in: [lead, kid] } } });
    }
  }, 30_000);

  /** What a deploy does to a recorded workflow: it now belongs to an application version this process does not run. */
  async function recordUnderOtherVersion(workflowId: string): Promise<string> {
    const other = `older-than-${DBOS.applicationVersion}`;
    await db.$executeRawUnsafe(
      "UPDATE dbos_test.workflow_status SET application_version = $1 WHERE workflow_uuid = $2",
      other,
      workflowId,
    );
    return other;
  }

  it("recover(): takes over a lead waiting on a durable child under this application version", async () => {
    await executor?.close();
    const lead = `dbos-takeover-lead-${suffix}`;
    const kid = `dbos-takeover-kid-${suffix}`;
    await db.agent.create({
      data: { id: lead, name: lead, systemPrompt: "LEAD", model: "m", budgetUsd: 1, maxTurns: 5 },
    });
    await db.agent.create({
      data: {
        id: kid,
        name: kid,
        systemPrompt: "CHILD",
        model: "m",
        budgetUsd: 0.1,
        maxTurns: 3,
        nativeExecutionMode: "sandbox",
      },
    });
    await db.agentSubAgent.create({ data: { parentAgentId: lead, childAgentId: kid, boundName: "kid" } });
    const childExecutor = () => {
      const started: string[] = [];
      const fake: Executor = {
        async start(runId) {
          started.push(runId);
        },
        async stop() {},
      };
      return { fake, started };
    };
    const delegate: LlmStreamEvent[] = [
      { type: "tool_call", id: "c1", name: "delegate_to_kid", argsJson: JSON.stringify({ task: "x" }) },
      { type: "done", stopReason: "tool_calls", usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.012 } },
    ];
    try {
      const firstChildren = childExecutor();
      const dying = killableClient();
      executor = buildWith(scriptedLlm([delegate]), executorId, dying.client, firstChildren.fake);
      await executor.launch();
      const run = await db.run.create({ data: { agentId: lead, executionManaged: true } });

      const firstAttempt = executor.start(run.id).catch(() => undefined);
      await waitFor("the lead to dispatch its child", () => firstChildren.started.length === 1);
      // "Deploy": the old process dies inside the delegate step, and its workflow is recorded
      // under an application version the new process does not run.
      await executor.close();
      dying.kill();
      await firstAttempt;
      await recordUnderOtherVersion(run.id);

      const restartChildren = childExecutor();
      const resumedLlm = scriptedLlm([finalAnswer("lead done")]);
      executor = buildWith(resumedLlm, `${executorId}-takeover`, db, restartChildren.fake);
      await executor.launch();
      expect(await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id })).toEqual({
        state: "active",
      });

      const forked = await db.run.findUniqueOrThrow({ where: { id: run.id } });
      expect(forked.executionWorkflowId).toBeTruthy();
      expect(forked.executionWorkflowId).not.toBe(run.id);
      expect((await DBOS.getWorkflowStatus(run.id))?.status).toBe("CANCELLED");
      expect((await DBOS.getWorkflowStatus(forked.executionWorkflowId!))?.applicationVersion).toBe(
        DBOS.applicationVersion,
      );

      await db.run.updateMany({
        where: { parentRunId: run.id },
        data: { status: "succeeded", finalText: "kid done", finishedAt: new Date() },
      });
      await waitFor(
        "the taken-over lead to finish",
        async () => (await db.run.findUnique({ where: { id: run.id } }))?.finalText != null,
      );

      const after = await db.run.findUniqueOrThrow({ where: { id: run.id } });
      expect(after.status).toBe("succeeded");
      expect(after.finalText).toBe("lead done");
      // The same child, re-attached; none started by the new process.
      const children = await db.run.findMany({ where: { parentRunId: run.id } });
      expect(children.map((c) => c.id)).toEqual(firstChildren.started);
      expect(restartChildren.started).toEqual([]);
      // Turn 1's reply replayed from the record: the new model only served turn 2.
      expect(resumedLlm.calls).toHaveLength(1);
      const toolResult = resumedLlm.calls[0].messages.find((m) => m.role === "tool");
      expect(String(toolResult?.content)).toContain('"finalText":"kid done"');
    } finally {
      await db.run.deleteMany({ where: { agent: { id: kid } } });
      await db.agentSubAgent.deleteMany({ where: { parentAgentId: lead } });
      await db.run.deleteMany({ where: { agentId: lead } });
      await db.agent.deleteMany({ where: { id: { in: [lead, kid] } } });
    }
  }, 30_000);

  /** A fake child Executor that records starts and never runs anything, so the child stays pending. */
  function recordingChildExecutor() {
    const started: string[] = [];
    const fake: Executor = {
      async start(runId) {
        started.push(runId);
      },
      async stop() {},
    };
    return { fake, started };
  }

  /**
   * A lead that delegated to a sandbox-mode child (durable on its own) and whose process died inside
   * the delegate step; its workflow is then recorded under another application version (a deploy).
   */
  async function leadWaitingAfterDeploy(label: string) {
    await executor?.close();
    const lead = `dbos-${label}-lead-${suffix}`;
    const kid = `dbos-${label}-kid-${suffix}`;
    await db.agent.create({
      data: { id: lead, name: lead, systemPrompt: "LEAD", model: "m", budgetUsd: 1, maxTurns: 5 },
    });
    await db.agent.create({
      data: {
        id: kid,
        name: kid,
        systemPrompt: "CHILD",
        model: "m",
        budgetUsd: 0.1,
        maxTurns: 3,
        nativeExecutionMode: "sandbox",
      },
    });
    await db.agentSubAgent.create({ data: { parentAgentId: lead, childAgentId: kid, boundName: "kid" } });
    const delegate: LlmStreamEvent[] = [
      { type: "tool_call", id: "c1", name: "delegate_to_kid", argsJson: JSON.stringify({ task: "x" }) },
      { type: "done", stopReason: "tool_calls", usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.012 } },
    ];
    const firstChildren = recordingChildExecutor();
    const dying = killableClient();
    executor = buildWith(scriptedLlm([delegate]), executorId, dying.client, firstChildren.fake);
    await executor.launch();
    const run = await db.run.create({ data: { agentId: lead, executionManaged: true } });
    const firstAttempt = executor.start(run.id).catch(() => undefined);
    await waitFor("the lead to dispatch its child", () => firstChildren.started.length === 1);
    await executor.close();
    dying.kill();
    await firstAttempt;
    await recordUnderOtherVersion(run.id);
    const cleanup = async () => {
      await db.run.deleteMany({ where: { agent: { id: kid } } });
      await db.agentSubAgent.deleteMany({ where: { parentAgentId: lead } });
      await db.run.deleteMany({ where: { agentId: lead } });
      await db.agent.deleteMany({ where: { id: { in: [lead, kid] } } });
    };
    return { run, childId: firstChildren.started[0], cleanup };
  }

  /** Workflows DBOS forked from `workflowId`. */
  async function forksOf(workflowId: string): Promise<string[]> {
    const rows = await db.$queryRawUnsafe<{ workflow_uuid: string }[]>(
      "SELECT workflow_uuid FROM dbos_test.workflow_status WHERE forked_from = $1",
      workflowId,
    );
    return rows.map((r) => r.workflow_uuid);
  }

  /** Mark the lead's child succeeded and wait for the lead to finish with its own final answer. */
  async function finishChildAndLead(runId: string): Promise<void> {
    await db.run.updateMany({
      where: { parentRunId: runId },
      data: { status: "succeeded", finalText: "kid done", finishedAt: new Date() },
    });
    await waitFor(
      "the lead to finish",
      async () => (await db.run.findUnique({ where: { id: runId } }))?.finalText != null,
    );
  }

  it("recover(): a takeover interrupted before it recorded the fork does not fork the run a second time", async () => {
    const { run, childId, cleanup } = await leadWaitingAfterDeploy("idempotent");
    try {
      // The process records the fork's id on the run and fails there (or dies) once.
      let failed = false;
      const flaky = new Proxy(db, {
        get(target, prop) {
          if (prop !== "run") return Reflect.get(target, prop);
          return new Proxy(target.run, {
            get(model, key) {
              if (key !== "update") return Reflect.get(model, key);
              return (args: { data: { executionWorkflowId?: unknown } }) => {
                if (!failed && args.data.executionWorkflowId !== undefined) {
                  failed = true;
                  return Promise.reject(new Error("simulated failure recording the fork"));
                }
                return model.update(args as never);
              };
            },
          });
        },
      });
      const restartChildren = recordingChildExecutor();
      const resumedLlm = scriptedLlm([finalAnswer("lead done")]);
      executor = buildWith(resumedLlm, `${executorId}-idempotent`, flaky, restartChildren.fake);
      await executor.launch();
      const handle = { runId: run.id, backend: DBOS_BACKEND, id: run.id };
      await expect(executor.recover(handle)).rejects.toThrow("simulated failure recording the fork");
      expect((await db.run.findUniqueOrThrow({ where: { id: run.id } })).executionWorkflowId).toBeNull();

      // The reconciler's next pass asks again with the run id: the same fork is recorded, no second.
      expect(await executor.recover(handle)).toEqual({ state: "active" });
      const forkId = `${run.id}@${DBOS.applicationVersion}`;
      expect(await forksOf(run.id)).toEqual([forkId]);
      expect((await db.run.findUniqueOrThrow({ where: { id: run.id } })).executionWorkflowId).toBe(forkId);
      expect((await DBOS.getWorkflowStatus(run.id))?.status).toBe("CANCELLED");

      await finishChildAndLead(run.id);
      expect((await db.run.findUniqueOrThrow({ where: { id: run.id } })).finalText).toBe("lead done");
      expect((await db.run.findMany({ where: { parentRunId: run.id } })).map((c) => c.id)).toEqual([childId]);
      expect(restartChildren.started).toEqual([]);
      expect(resumedLlm.calls).toHaveLength(1);
    } finally {
      await cleanup();
    }
  }, 30_000);

  it("recover(): a second deploy takes the fork over again, and the run follows the newest fork", async () => {
    const { run, childId, cleanup } = await leadWaitingAfterDeploy("refork");
    try {
      // Deploy 1: this version forks the run, then its process dies while the fork waits on the child.
      const dying = killableClient();
      const secondChildren = recordingChildExecutor();
      executor = buildWith(scriptedLlm([]), `${executorId}-refork-1`, dying.client, secondChildren.fake);
      await executor.launch();
      expect(await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id })).toEqual({
        state: "active",
      });
      const firstFork = (await db.run.findUniqueOrThrow({ where: { id: run.id } })).executionWorkflowId!;
      expect(firstFork).toBe(`${run.id}@${DBOS.applicationVersion}`);
      await waitFor(
        "the fork to be running here",
        async () => (await DBOS.getWorkflowStatus(firstFork))?.status === "PENDING",
      );
      await executor.close();
      dying.kill();
      // Deploy 2: the fork itself now belongs to an older version.
      await recordUnderOtherVersion(firstFork);

      const thirdChildren = recordingChildExecutor();
      const resumedLlm = scriptedLlm([finalAnswer("lead done")]);
      executor = buildWith(resumedLlm, `${executorId}-refork-2`, db, thirdChildren.fake);
      await executor.launch();
      expect(await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: firstFork })).toEqual({
        state: "active",
      });
      const secondFork = (await db.run.findUniqueOrThrow({ where: { id: run.id } })).executionWorkflowId!;
      expect(secondFork).toBe(`${firstFork}@${DBOS.applicationVersion}`);
      expect(await forksOf(firstFork)).toEqual([secondFork]);
      // The steps the first release recorded travel with each fork.
      const steps = ((await DBOS.listWorkflowSteps(secondFork)) ?? []).map((s) => s.name);
      expect(steps).toEqual(expect.arrayContaining(["load", "turn:1:llm"]));

      await finishChildAndLead(run.id);
      expect((await db.run.findUniqueOrThrow({ where: { id: run.id } })).finalText).toBe("lead done");
      expect((await db.run.findMany({ where: { parentRunId: run.id } })).map((c) => c.id)).toEqual([childId]);
      expect([...secondChildren.started, ...thirdChildren.started]).toEqual([]);
      expect(resumedLlm.calls).toHaveLength(1);
    } finally {
      await cleanup();
    }
  }, 30_000);

  it("recover(): a second takeover's fork drives the run even before (or without) its id being recorded", async () => {
    const { run, childId, cleanup } = await leadWaitingAfterDeploy("refork-unrecorded");
    try {
      // Deploy 1 forks the run and records the fork; its process then dies while the fork waits.
      const dying = killableClient();
      executor = buildWith(scriptedLlm([]), `${executorId}-refork-u1`, dying.client, recordingChildExecutor().fake);
      await executor.launch();
      expect(await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id })).toEqual({
        state: "active",
      });
      const firstFork = (await db.run.findUniqueOrThrow({ where: { id: run.id } })).executionWorkflowId!;
      await waitFor(
        "the fork to be running here",
        async () => (await DBOS.getWorkflowStatus(firstFork))?.status === "PENDING",
      );
      await executor.close();
      dying.kill();
      await recordUnderOtherVersion(firstFork);

      // Deploy 2 forks the fork, but recording the new id fails: the run still names the first fork.
      const flaky = new Proxy(db, {
        get(target, prop) {
          if (prop !== "run") return Reflect.get(target, prop);
          return new Proxy(target.run, {
            get(model, key) {
              if (key !== "update") return Reflect.get(model, key);
              return (args: { data: { executionWorkflowId?: unknown } }) =>
                args.data.executionWorkflowId !== undefined
                  ? Promise.reject(new Error("simulated failure recording the fork"))
                  : model.update(args as never);
            },
          });
        },
      });
      const resumedLlm = scriptedLlm([finalAnswer("lead done")]);
      executor = buildWith(resumedLlm, `${executorId}-refork-u2`, flaky, recordingChildExecutor().fake);
      await executor.launch();
      await expect(executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: firstFork })).rejects.toThrow(
        "simulated failure recording the fork",
      );
      expect((await db.run.findUniqueOrThrow({ where: { id: run.id } })).executionWorkflowId).toBe(firstFork);

      // The second fork is not fenced out by the older id the run still names: it finishes the run.
      await finishChildAndLead(run.id);
      const after = await db.run.findUniqueOrThrow({ where: { id: run.id } });
      expect({ status: after.status, finalText: after.finalText }).toEqual({
        status: "succeeded",
        finalText: "lead done",
      });
      expect((await db.run.findMany({ where: { parentRunId: run.id } })).map((c) => c.id)).toEqual([childId]);
      expect(resumedLlm.calls).toHaveLength(1);
    } finally {
      await cleanup();
    }
  }, 30_000);

  it("recover(): a fork orphaned under its own version is resumed (same-version adoption) and finishes", async () => {
    const { run, childId, cleanup } = await leadWaitingAfterDeploy("fork-resume");
    try {
      const dying = killableClient();
      const secondChildren = recordingChildExecutor();
      executor = buildWith(scriptedLlm([]), `${executorId}-fork-resume-1`, dying.client, secondChildren.fake);
      await executor.launch();
      expect(await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id })).toEqual({
        state: "active",
      });
      const fork = (await db.run.findUniqueOrThrow({ where: { id: run.id } })).executionWorkflowId!;
      await waitFor(
        "the fork to be running here",
        async () => (await DBOS.getWorkflowStatus(fork))?.status === "PENDING",
      );
      // The process that took the run over dies too, with no deploy: same version, another executor.
      await executor.close();
      dying.kill();

      const thirdChildren = recordingChildExecutor();
      const resumedLlm = scriptedLlm([finalAnswer("lead done")]);
      executor = buildWith(resumedLlm, `${executorId}-fork-resume-2`, db, thirdChildren.fake);
      await executor.launch();
      expect(await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: fork })).toEqual({
        state: "active",
      });
      // Resumed, not forked again.
      expect(await forksOf(fork)).toEqual([]);
      expect((await db.run.findUniqueOrThrow({ where: { id: run.id } })).executionWorkflowId).toBe(fork);

      await finishChildAndLead(run.id);
      const after = await db.run.findUniqueOrThrow({ where: { id: run.id } });
      expect(after.status).toBe("succeeded");
      expect(after.finalText).toBe("lead done");
      expect((await db.run.findMany({ where: { parentRunId: run.id } })).map((c) => c.id)).toEqual([childId]);
      expect([...secondChildren.started, ...thirdChildren.started]).toEqual([]);
      expect(resumedLlm.calls).toHaveLength(1);
    } finally {
      await cleanup();
    }
  }, 30_000);

  it("close(): a fork the queue claimed just before shutdown still runs here, and the next process takes it over", async () => {
    const { run, childId, cleanup } = await leadWaitingAfterDeploy("close-claimed");
    const hold = holdNextQueueDispatch();
    try {
      // The process that takes the run over records the heartbeats its workflow bodies write.
      const dying = killableClient();
      const beats: string[] = [];
      const recording = new Proxy(dying.client, {
        get(target, prop) {
          if (prop !== "run") return Reflect.get(target, prop);
          const model = target.run;
          return new Proxy(model, {
            get(m, key) {
              if (key !== "update") return Reflect.get(m, key);
              return (args: { data: { heartbeatAt?: unknown } }) => {
                if (args.data.heartbeatAt !== undefined) beats.push(DBOS.workflowID ?? "?");
                return m.update(args as never);
              };
            },
          });
        },
      });
      executor = buildWith(scriptedLlm([]), `${executorId}-close-1`, recording, recordingChildExecutor().fake);
      await executor.launch();
      expect(await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id })).toEqual({
        state: "active",
      });
      const fork = (await db.run.findUniqueOrThrow({ where: { id: run.id } })).executionWorkflowId!;

      // The queue has claimed the fork (PENDING, owned here) and has not invoked it yet: SIGTERM now.
      await hold.claimed;
      expect((await DBOS.getWorkflowStatus(fork))?.status).toBe("PENDING");
      const closing = executor.close();
      hold.release();
      await closing;
      dying.kill();

      // The claimed fork's body ran with its executor (its first act is a heartbeat), so it did not
      // end the workflow with an error that would fail the run.
      expect(beats).toContain(fork);
      const [recorded] = await db.$queryRawUnsafe<{ status: string }[]>(
        "SELECT status FROM dbos_test.workflow_status WHERE workflow_uuid = $1",
        fork,
      );
      expect(recorded.status).toBe("PENDING");
      expect((await db.run.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("running");

      // The next process adopts the orphaned fork and finishes the run.
      const resumedLlm = scriptedLlm([finalAnswer("lead done")]);
      executor = buildWith(resumedLlm, `${executorId}-close-2`, db, recordingChildExecutor().fake);
      await executor.launch();
      expect(await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: fork })).toEqual({ state: "active" });
      await finishChildAndLead(run.id);
      const after = await db.run.findUniqueOrThrow({ where: { id: run.id } });
      expect({ status: after.status, finalText: after.finalText }).toEqual({
        status: "succeeded",
        finalText: "lead done",
      });
      expect((await db.run.findMany({ where: { parentRunId: run.id } })).map((c) => c.id)).toEqual([childId]);
    } finally {
      hold.release();
      await cleanup();
    }
  }, 30_000);

  it("a fork that stop() missed (the takeover had not recorded it yet) stops at its next step", async () => {
    const { run, cleanup } = await leadWaitingAfterDeploy("missed-fork");
    try {
      // The takeover forks, then fails to record the fork on the run: stop() can only name the original.
      const flaky = new Proxy(db, {
        get(target, prop) {
          if (prop !== "run") return Reflect.get(target, prop);
          return new Proxy(target.run, {
            get(model, key) {
              if (key !== "update") return Reflect.get(model, key);
              return (args: { data: { executionWorkflowId?: unknown } }) =>
                args.data.executionWorkflowId !== undefined
                  ? Promise.reject(new Error("simulated failure recording the fork"))
                  : model.update(args as never);
            },
          });
        },
      });
      const resumedLlm = scriptedLlm([finalAnswer("never paid for")]);
      executor = buildWith(resumedLlm, `${executorId}-missed-fork`, flaky, recordingChildExecutor().fake);
      await executor.launch();
      // A marker the fork's first beat moves past. Recent, not old: database test files share one database, and
      // another file's reconciler pass would mark a run with an old heartbeat lost.
      const marker = new Date(Date.now() - 1_000);
      await db.run.update({ where: { id: run.id }, data: { heartbeatAt: marker } });
      await expect(executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id })).rejects.toThrow(
        "simulated failure recording the fork",
      );
      const forkId = `${run.id}@${DBOS.applicationVersion}`;
      // The fork's body is running (it beats), past executeRun's check of a terminal row.
      await waitFor(
        "the fork's body to start",
        async () =>
          (await db.run.findUniqueOrThrow({ where: { id: run.id } })).heartbeatAt!.getTime() > marker.getTime(),
      );
      await new Promise((resolve) => setTimeout(resolve, 300));

      await executor.stop(run.id, "operator stop");
      await db.run.updateMany({
        where: { parentRunId: run.id },
        data: { status: "succeeded", finalText: "kid done", finishedAt: new Date() },
      });
      await waitFor("the fork to end", async () =>
        ["SUCCESS", "ERROR", "CANCELLED"].includes((await DBOS.getWorkflowStatus(forkId))?.status ?? ""),
      );

      const after = await db.run.findUniqueOrThrow({ where: { id: run.id } });
      expect({ status: after.status, error: after.error }).toEqual({
        status: "cancelled",
        error: "operator stop",
      });
      // The fork never started another turn for a run that was already cancelled.
      expect(resumedLlm.calls).toHaveLength(0);
    } finally {
      await cleanup();
    }
  }, 30_000);

  // The takeover's cancel of the original is tolerated when it fails: the run already names the
  // fork, so the original stops at its next step either way.
  it.each([
    ["sees the takeover's cancel", false],
    ["was never cancelled (the takeover's cancel failed)", true],
  ])(
    "recover(): a stalled-but-alive original that %s stops without writing the run",
    async (_label, cancelFails) => {
      await executor?.close();
      const lead = `dbos-alive-lead-${suffix}`;
      const kid = `dbos-alive-kid-${suffix}`;
      await db.agent.create({
        data: { id: lead, name: lead, systemPrompt: "LEAD", model: "m", budgetUsd: 1, maxTurns: 5 },
      });
      await db.agent.create({
        data: {
          id: kid,
          name: kid,
          systemPrompt: "CHILD",
          model: "m",
          budgetUsd: 0.1,
          maxTurns: 3,
          nativeExecutionMode: "sandbox",
        },
      });
      await db.agentSubAgent.create({ data: { parentAgentId: lead, childAgentId: kid, boundName: "kid" } });
      const delegate: LlmStreamEvent[] = [
        { type: "tool_call", id: "c1", name: "delegate_to_kid", argsJson: JSON.stringify({ task: "x" }) },
        { type: "done", stopReason: "tool_calls", usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.012 } },
      ];
      try {
        const children = recordingChildExecutor();
        // One process plays both sides: the original keeps running here (its owner stalled but did not
        // die), and the same process then takes the run over as if it were the new release.
        // Turn 2 is held open, so the run stays running while the original reaches its next step:
        // only the workflow-id check, not the terminal-row check, can stop it there.
        let release!: () => void;
        const open = new Promise<void>((resolve) => (release = resolve));
        const llm = scriptedLlm([delegate, finalAnswer("lead done"), finalAnswer("never paid for")], { turn: 2, open });
        // Observes the original exactly: its pre-step row reads (completed) and the steps it hands DBOS.
        let runIdOfTest = "";
        let originalReads = 0;
        const originalSteps: string[] = [];
        const observed = new Proxy(db, {
          get(target, prop) {
            if (prop !== "run") return Reflect.get(target, prop);
            return new Proxy(target.run, {
              get(model, key) {
                if (key !== "findUnique") return Reflect.get(model, key);
                return async (args: { select?: { executionWorkflowId?: boolean } }) => {
                  const own = DBOS.workflowID;
                  const row = await model.findUnique(args as never);
                  if (args.select?.executionWorkflowId && own === runIdOfTest) originalReads += 1;
                  return row;
                };
              },
            });
          },
        });
        const realRunStep = DBOS.runStep.bind(DBOS);
        const runStep = vi.spyOn(DBOS, "runStep").mockImplementation(((fn: never, config?: { name?: string }) => {
          if (DBOS.workflowID === runIdOfTest) originalSteps.push(config?.name ?? "?");
          return realRunStep(fn, config);
        }) as typeof DBOS.runStep);
        executor = buildWith(llm, `${executorId}-alive`, observed, children.fake);
        await executor.launch();
        const run = await db.run.create({ data: { agentId: lead, executionManaged: true } });
        runIdOfTest = run.id;
        const original = executor.start(run.id).then(
          () => "resolved",
          (err: unknown) => err,
        );
        await waitFor("the lead to dispatch its child", () => children.started.length === 1);
        await recordUnderOtherVersion(run.id);
        // As the new release sees it: a live workflow owned by another executor, under an older version.
        await db.$executeRawUnsafe(
          "UPDATE dbos_test.workflow_status SET executor_id = 'stalled-owner' WHERE workflow_uuid = $1",
          run.id,
        );
        const cancel = vi.spyOn(DBOS, "cancelWorkflow");
        if (cancelFails) cancel.mockRejectedValueOnce(new Error("simulated failure cancelling the original"));
        try {
          expect(await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id })).toEqual({
            state: "active",
          });
        } finally {
          cancel.mockRestore();
        }
        const forkId = `${run.id}@${DBOS.applicationVersion}`;
        expect((await db.run.findUniqueOrThrow({ where: { id: run.id } })).executionWorkflowId).toBe(forkId);
        expect((await DBOS.getWorkflowStatus(run.id))?.status).toBe(cancelFails ? "PENDING" : "CANCELLED");

        // The child finishes: both the original's and the fork's delegate steps return.
        const readsWhileWaiting = originalReads;
        expect(originalSteps.at(-1)).toBe("turn:1:tool:0");
        await db.run.updateMany({
          where: { parentRunId: run.id },
          data: { status: "succeeded", finalText: "kid done", finishedAt: new Date() },
        });
        // The original recorded its delegate step, then stopped at the next one: only the fork asked
        // for turn 2 (held open), and the original recorded nothing after its delegate step.
        await waitFor("the original's delegate step to return", async () =>
          ((await DBOS.listWorkflowSteps(run.id)) ?? []).some((s) => s.name === "turn:1:tool:0"),
        );
        await waitFor("the original's next pre-step read", () => originalReads > readsWhileWaiting);
        // Handing a step to DBOS follows the read within microtasks; a macrotask later, it has or never will.
        await new Promise((resolve) => setImmediate(resolve));
        expect(originalSteps.at(-1)).toBe("turn:1:tool:0");
        runStep.mockRestore();
        await waitFor("the fork to ask for turn 2", () => llm.calls.length >= 2);
        expect(llm.calls).toHaveLength(2);
        expect((await db.run.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("running");
        release();
        await waitFor("the fork to finish the lead", async () => {
          const row = await db.run.findUniqueOrThrow({ where: { id: run.id } });
          return row.status !== "running" && row.status !== "pending";
        });
        // An original that was never cancelled is parked by DBOS until its outcome is recorded; the
        // reconciler would not revisit it (the run is terminal), so the test cancels it here.
        if (cancelFails) await DBOS.cancelWorkflow(run.id);
        // start() does not fail the run.
        const originalOutcome = await original;

        const after = await db.run.findUniqueOrThrow({ where: { id: run.id } });
        expect({ status: after.status, error: after.error, finalText: after.finalText }).toEqual({
          status: "succeeded",
          error: null,
          finalText: "lead done",
        });
        expect(originalOutcome).toBe("resolved");
        // Only the fork paid for turn 2.
        expect(llm.calls).toHaveLength(2);
      } finally {
        await db.run.deleteMany({ where: { agent: { id: kid } } });
        await db.agentSubAgent.deleteMany({ where: { parentAgentId: lead } });
        await db.run.deleteMany({ where: { agentId: lead } });
        await db.agent.deleteMany({ where: { id: { in: [lead, kid] } } });
      }
    },
    30_000,
  );

  it("recover(): answers lost with the version mismatch for a lead that was mid-turn", async () => {
    await executor?.close();
    let release!: () => void;
    const open = new Promise<void>((resolve) => (release = resolve));
    const llm = scriptedLlm([finalAnswer("never")], { turn: 1, open });
    const dying = killableDb();
    executor = buildWith(llm, executorId, dying.client);
    await executor.launch();
    const run = await db.run.create({ data: { agentId, executionManaged: true } });

    const firstAttempt = executor.start(run.id).catch(() => undefined);
    await waitFor("turn 1 to block inside the LLM step", () => llm.calls.length === 1);
    await executor.close();
    dying.kill();
    release();
    await firstAttempt;
    const other = await recordUnderOtherVersion(run.id);

    executor = buildWith(scriptedLlm([]), `${executorId}-midturn`);
    await executor.launch();
    expect(await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id })).toEqual({
      state: "lost",
      reason: versionMismatchReason(other, DBOS.applicationVersion),
    });
    expect((await db.run.findUniqueOrThrow({ where: { id: run.id } })).executionWorkflowId).toBeNull();
  }, 30_000);

  // "turn:1:estimate" is settled by executeRun's backstop; "load" runs ahead of it, in runInsideWorkflow.
  it.each(["turn:1:estimate", "load"])(
    "a replay that meets a renamed %s step ends the run lost with the steps-changed reason, and notifies",
    async (renamed) => {
      await executor?.close();
      let release!: () => void;
      const open = new Promise<void>((resolve) => (release = resolve));
      const llm = scriptedLlm([finalAnswer("never")], { turn: 1, open });
      const dying = killableDb();
      executor = buildWith(llm, executorId, dying.client);
      await executor.launch();
      const run = await db.run.create({ data: { agentId, executionManaged: true } });

      const firstAttempt = executor.start(run.id).catch(() => undefined);
      await waitFor("turn 1 to block inside the LLM step", () => llm.calls.length === 1);
      await executor.close();
      dying.kill();
      release();
      await firstAttempt;
      // A release whose steps differ recorded this run: one of its steps has another name.
      await db.$executeRawUnsafe(
        "UPDATE dbos_test.operation_outputs SET function_name = 'renamed:step' WHERE workflow_uuid = $1 AND function_name = $2",
        run.id,
        renamed,
      );

      const events: WorkflowEventInput[] = [];
      setWorkflowEventSink(async (e) => {
        events.push(e);
      });
      try {
        const replayLlm = scriptedLlm([finalAnswer("never")]);
        executor = buildWith(replayLlm, `${executorId}-replay-${renamed}`);
        await executor.launch();
        await executor.recover({ runId: run.id, backend: DBOS_BACKEND, id: run.id });
        await waitFor("the replay to notify the run's end", () =>
          events.some((e) => e.runId === run.id && e.payload.kind === "run_failed"),
        );

        const after = await db.run.findUniqueOrThrow({ where: { id: run.id } });
        expect(after.status).toBe("lost");
        expect(after.error).toBe(STEPS_CHANGED_REASON);
        expect(after.finishedAt).not.toBeNull();
        expect(replayLlm.calls).toHaveLength(0);
        expect(events.filter((e) => e.runId === run.id && e.payload.kind === "run_failed")).toHaveLength(1);
      } finally {
        setWorkflowEventSink(null);
      }
    },
    30_000,
  );

  it("starts a run asked for from inside another run's step as its own workflow", async () => {
    // An agent's tool call runs inside its turn's step; a review action it takes there starts the
    // document's router (#700), and a coding child's terminal hook starts a held review from inside
    // its lead's delegation step. The start keeps the step's async context, from which DBOS refuses
    // to start a workflow, so start() leaves that context: the run is its own top-level workflow,
    // started in the background or awaited, and wrapped by the caller or not.
    await executor?.close();
    const awaited = await db.run.create({ data: { agentId, executionManaged: true } });
    const background = await db.run.create({ data: { agentId, executionManaged: true } });
    const wrapped = await db.run.create({ data: { agentId, executionManaged: true } });
    let started: Promise<unknown[]> | undefined;
    let leadTurns = 0;
    const llm: LlmProvider = {
      async *stream() {
        if (leadTurns++ === 0) {
          // The first call is the lead's, inside its turn:1:llm step.
          expect(DBOS.isInStep()).toBe(true);
          const settle = (p: Promise<void>) =>
            p.then(
              () => "started",
              (err: unknown) => err,
            );
          const inStep = await settle(executor!.start(awaited.id));
          started = Promise.all([
            inStep,
            settle(Promise.resolve().then(() => executor!.start(background.id))),
            settle(outsideRunContext(() => executor!.start(wrapped.id))),
          ]);
        }
        for (const event of finalAnswer("done")) yield event;
      },
      async countTokens() {
        return 10;
      },
      priceUsd(_model, usage) {
        return (usage.inputTokens + usage.outputTokens) / 1000;
      },
    };
    executor = build(llm);
    await executor.launch();
    const lead = await db.run.create({ data: { agentId, executionManaged: true } });

    await executor.start(lead.id);
    expect(await started!).toEqual(["started", "started", "started"]);
    for (const run of [lead, awaited, background, wrapped]) {
      expect((await db.run.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("succeeded");
    }
    // Each is its own workflow, not a child recorded in the lead's steps.
    const children = await db.$queryRawUnsafe<{ n: bigint }[]>(
      "SELECT count(*) AS n FROM dbos_test.operation_outputs WHERE workflow_uuid = $1 AND child_workflow_id IS NOT NULL",
      lead.id,
    );
    expect(Number(children[0].n)).toBe(0);
  }, 30_000);

  it("refuses to launch a second executor with a different id in a process where DBOS is already launched", async () => {
    // DBOS is a process singleton: launch() would silently skip setConfig and
    // leave this executor's recovery decisions made against someone else's id.
    const second = buildWith(scriptedLlm([]), `${executorId}-conflict`);
    await expect(second.launch()).rejects.toThrow(/already launched with executor id/);
    expect(DBOS.executorID).not.toBe(`${executorId}-conflict`);
  });
});
