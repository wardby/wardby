/**
 * Replies cut off at the model's output limit: a cut-off tool call never runs and is answered with an output_capped
 * error, cut-off text is continued, and a run whose replies keep getting cut off fails instead of succeeding.
 */
import { describe, expect, it, vi } from "vitest";
import type { LlmProvider, LlmRequest, LlmStreamEvent } from "../providers/index.js";
import type { EngineRunContext, EngineTurnEvent } from "../providers/engine/types.js";
import { MAX_CAPPED_REPLIES, NativeEngine } from "./engine-native.js";

const usage = { inputTokens: 100, outputTokens: 16000, cachedInputTokens: 0, cacheWriteTokens: 0, costUsd: 0.01 };

function scripted(turns: LlmStreamEvent[][]): LlmProvider & { calls: LlmRequest[] } {
  let index = 0;
  const calls: LlmRequest[] = [];
  return {
    calls,
    async *stream(req) {
      calls.push(structuredClone(req));
      for (const event of turns[index++] ?? []) yield event;
    },
    async countTokens() {
      return 10;
    },
    priceUsd() {
      return 0.01;
    },
  };
}

/** A reply cut off partway through a doc_create call, as the Claude adapter streams it. */
const cutCall: LlmStreamEvent[] = [
  { type: "text", delta: "Writing the three designs." },
  {
    type: "tool_call",
    id: "c1",
    name: "doc_create",
    argsJson: '{"title":"Concept A","files":{"boards/home.html":"<!doctype',
  },
  { type: "done", stopReason: "max_tokens", usage },
];

function context(llm: LlmProvider, extra: Partial<EngineRunContext> = {}) {
  const events: EngineTurnEvent[] = [];
  const runSandboxTool = vi.fn(async () => '{"id":"doc1"}');
  const ctx: EngineRunContext = {
    agent: { systemPrompt: "sys", model: "m", budgetUsd: 1000, maxTurns: 10, maxOutputTokens: 16000 },
    tools: [],
    providers: { llm },
    runSandboxTool,
    onTurn: (e) => events.push(e),
    ...extra,
  };
  return { ctx, events, runSandboxTool };
}

describe("NativeEngine output limit", () => {
  it("never runs a cut-off call: it answers output_capped, and the run goes on to succeed", async () => {
    const llm = scripted([
      cutCall,
      [
        { type: "tool_call", id: "c2", name: "doc_create", argsJson: '{"title":"Concept A"}' },
        { type: "done", stopReason: "tool_use", usage },
      ],
      [
        { type: "text", delta: "Done." },
        { type: "done", stopReason: "end_turn", usage },
      ],
    ]);
    const { ctx, events, runSandboxTool } = context(llm);
    const result = await new NativeEngine().run(ctx);

    expect(result.status).toBe("succeeded");
    expect(runSandboxTool).toHaveBeenCalledTimes(1);
    expect(runSandboxTool).toHaveBeenCalledWith("doc_create", '{"title":"Concept A"}', "c2");
    // Every request asks for the agent's cap.
    expect(llm.calls.every((c) => c.maxTokens === 16000)).toBe(true);
    // The second request answers the cut-off call (empty arguments) with the error, so the model knows.
    const second = llm.calls[1].messages;
    const assistant = second.find((m) => m.role === "assistant");
    expect(assistant?.toolCalls).toEqual([{ id: "c1", name: "doc_create", argsJson: "{}" }]);
    const answer = second.find((m) => m.role === "tool" && m.toolCallId === "c1");
    expect(answer?.content).toContain("output_capped");
    expect(answer?.content).toContain("16000 output tokens");
    // The run steps show it as a call with an error result.
    const results = events.find((e) => e.kind === "results" && e.turn === 1);
    expect(results?.kind === "results" && results.results[0]).toContain('"error":"output_capped');
  });

  it("continues cut-off text, and the answer is all of it", async () => {
    const llm = scripted([
      [
        { type: "text", delta: "The first half" },
        { type: "done", stopReason: "length", usage },
      ],
      [
        { type: "text", delta: " and the rest." },
        { type: "done", stopReason: "stop", usage },
      ],
    ]);
    const { ctx } = context(llm);
    const result = await new NativeEngine().run(ctx);
    expect(result.status).toBe("succeeded");
    expect(result.finalText).toBe("The first half and the rest.");
    expect(llm.calls[1].messages.at(-1)).toMatchObject({ role: "user" });
    expect(llm.calls[1].messages.at(-1)?.content).toContain("cut off at the model's output limit");
  });

  it("fails with output_capped, never succeeds, when replies keep getting cut off", async () => {
    const llm = scripted(Array.from({ length: MAX_CAPPED_REPLIES }, () => cutCall));
    const { ctx, runSandboxTool } = context(llm);
    const result = await new NativeEngine().run(ctx);
    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/^output_capped: 3 replies in a row/);
    expect(runSandboxTool).not.toHaveBeenCalled();
  });

  it("sends no maxTokens when the agent and its model set none (the provider's default)", async () => {
    const llm = scripted([
      [
        { type: "text", delta: "ok" },
        { type: "done", stopReason: "end_turn", usage },
      ],
    ]);
    const { ctx } = context(llm, { agent: { systemPrompt: "s", model: "m", budgetUsd: 1000, maxTurns: 5 } });
    await new NativeEngine().run(ctx);
    expect(llm.calls[0].maxTokens).toBeUndefined();
  });
});
