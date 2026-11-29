import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  AnthropicStreamSteps,
  GeminiStreamSteps,
  geminiStepPosition,
  MAX_RESULTS_PER_REQUEST,
  OpenAiStreamSteps,
  openAiItemStep,
  resultsFromRequest,
  statusFromOutput,
  stepsFromJson,
  streamStepExtractor,
  type StreamStepExtractor,
} from "./extract.js";
import { geminiMcpToolName } from "../../coding/gemini-mcp-names.js";
import { geminiMcpStepToolNames } from "./summarize.js";
import { recordedGemini } from "../../providers/coding-proxy/gemini.test-support.js";
import { MAX_RESULT_OUTPUT_CHARS, MAX_STEP_TEXT_CHARS } from "./types.js";

const fixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const frame = (type: string, body: Record<string, unknown>) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...body })}`;
function feed(extractor: StreamStepExtractor, sse: string) {
  for (const part of sse.split("\n\n")) if (part) extractor.consume(part);
  return extractor.take();
}

describe("AnthropicStreamSteps", () => {
  it("emits a Claude Code reply's text and its command as a Bash step, and skips thinking", async () => {
    const extractor = new AnthropicStreamSteps();
    expect(feed(extractor, await fixture("anthropic-run-command-stream.txt"))).toEqual([
      { kind: "said", callId: "said:msg_steps_1:1", text: "I'll run the test suite.", truncated: false },
      { kind: "tool", callId: "toolu_steps_1", tool: "Bash", text: "npm test", truncated: false },
    ]);
    expect(extractor.take()).toEqual([]);
  });

  it("buffers at most 16 KiB of a block's input and still finds the command", () => {
    const extractor = new AnthropicStreamSteps();
    const input = `{"command": "echo ${"x".repeat(40_000)}"}`;
    extractor.consume(
      frame("content_block_start", {
        index: 0,
        content_block: { type: "tool_use", id: "t1", name: "mcp__wardby_tools__run_command", input: {} },
      }),
    );
    for (let at = 0; at < input.length; at += 1000) {
      extractor.consume(
        frame("content_block_delta", {
          index: 0,
          delta: { type: "input_json_delta", partial_json: input.slice(at, at + 1000) },
        }),
      );
    }
    extractor.consume(frame("content_block_stop", { index: 0 }));
    const [step] = extractor.take();
    expect(step).toMatchObject({ kind: "tool", callId: "t1", tool: "Bash", truncated: true });
    expect(step.text.startsWith("echo xxx")).toBe(true);
    expect(step.text.length).toBeLessThanOrEqual(MAX_STEP_TEXT_CHARS);
  });

  it.each([
    "",
    "data: {not json",
    'data: {"type":"content_block_delta","index":9,"delta":{}}',
    'data: {"type":"content_block_start","index":"x"}',
    "data: [DONE]",
    "event: x\ndata: []",
    ": a comment",
  ])("ignores %j without throwing", (input) => {
    const extractor = new AnthropicStreamSteps();
    expect(() => extractor.consume(input)).not.toThrow();
    expect(extractor.take()).toEqual([]);
  });
});

describe("OpenAiStreamSteps", () => {
  it("emits Codex's message, its shell calls as Bash (cmd as a string and as argv) and code-mode exec", async () => {
    expect(feed(new OpenAiStreamSteps(), await fixture("codex-responses-stream.txt"))).toEqual([
      { kind: "said", callId: "said:msg_steps_1", text: "Running the tests now.", truncated: false },
      { kind: "tool", callId: "call_steps_1", tool: "Bash", text: "npm test", truncated: false },
      { kind: "tool", callId: "call_steps_2", tool: "Bash", text: "npm run lint", truncated: false },
      { kind: "tool", callId: "call_steps_3", tool: "exec", text: "git status --short", truncated: false },
    ]);
  });

  it("names a worker MCP call by its tool, and ignores frames it can't read", () => {
    const extractor = new OpenAiStreamSteps();
    extractor.consume(
      frame("response.output_item.done", {
        item: {
          type: "function_call",
          call_id: "m1",
          name: "echo",
          namespace: "mcp__wardby_mcp",
          arguments: '{"text":"hi"}',
        },
      }),
    );
    extractor.consume("event: response.output_item.done\ndata: {broken");
    expect(extractor.take()).toEqual([{ kind: "tool", callId: "m1", tool: "mcp:echo", text: "hi", truncated: false }]);
  });

  it("marks a code-mode input cut where later lines are dropped", () => {
    const extractor = new OpenAiStreamSteps();
    extractor.consume(
      frame("response.output_item.done", {
        item: { type: "custom_tool_call", call_id: "c1", name: "exec", input: "const a = 1;\nconst b = 2;" },
      }),
    );
    expect(extractor.take()).toEqual([
      { kind: "tool", callId: "c1", tool: "exec", text: "const a = 1;", truncated: true },
    ]);
  });

  it("keeps at most 64 blocks open and names a message without an id uniquely", () => {
    const extractor = new AnthropicStreamSteps();
    for (let index = 0; index < 70; index++) {
      extractor.consume(frame("content_block_start", { index, content_block: { type: "text", text: "hi" } }));
      extractor.consume(frame("content_block_stop", { index }));
    }
    for (let index = 0; index < 70; index++) {
      extractor.consume(
        frame("content_block_start", { index: 100 + index, content_block: { type: "text", text: "hi" } }),
      );
    }
    for (let index = 0; index < 70; index++) extractor.consume(frame("content_block_stop", { index: 100 + index }));
    expect(extractor.take()).toHaveLength(70 + 64);
    const first = new AnthropicStreamSteps();
    const second = new AnthropicStreamSteps();
    for (const e of [first, second]) {
      e.consume(frame("content_block_start", { index: 0, content_block: { type: "text", text: "hi" } }));
      e.consume(frame("content_block_stop", { index: 0 }));
    }
    expect(first.take()[0].callId).not.toBe(second.take()[0].callId);
  });

  it("marks the reply's last text cut when the stream stops at max_tokens or ends without message_stop", async () => {
    const stream = await fixture("anthropic-run-command-stream.txt");
    const whole = new AnthropicStreamSteps();
    for (const part of stream.split("\n\n")) if (part) whole.consume(part);
    expect(whole.finish().map((s) => s.truncated)).toEqual([false, false]);

    const capped = new AnthropicStreamSteps();
    capped.consume(frame("message_start", { message: { id: "m1" } }));
    capped.consume(frame("content_block_start", { index: 0, content_block: { type: "text", text: "First." } }));
    capped.consume(frame("content_block_stop", { index: 0 }));
    capped.consume(frame("content_block_start", { index: 1, content_block: { type: "text", text: "Half a sen" } }));
    capped.consume(frame("content_block_stop", { index: 1 }));
    capped.consume(frame("message_delta", { delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 9 } }));
    capped.consume(frame("message_stop", {}));
    expect(capped.finish()).toEqual([
      { kind: "said", callId: "said:m1:0", text: "First.", truncated: false },
      { kind: "said", callId: "said:m1:1", text: "Half a sen", truncated: true },
    ]);

    const cut = new AnthropicStreamSteps();
    cut.consume(frame("message_start", { message: { id: "m2" } }));
    cut.consume(frame("content_block_start", { index: 0, content_block: { type: "text", text: "" } }));
    cut.consume(frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Still writ" } }));
    cut.consume(
      frame("content_block_start", {
        index: 1,
        content_block: { type: "tool_use", id: "t1", name: "Bash", input: {} },
      }),
    );
    // The open text is kept as cut; the open tool call never ran, so it is no step.
    expect(cut.take()).toEqual([]);
    expect(cut.finish()).toEqual([{ kind: "said", callId: "said:m2:0", text: "Still writ", truncated: true }]);
    expect(cut.finish()).toEqual([]);

    // Text that names a terminal event is still text.
    const named = new AnthropicStreamSteps();
    named.consume(frame("message_start", { message: { id: "m3" } }));
    named.consume(frame("content_block_start", { index: 0, content_block: { type: "text", text: "" } }));
    named.consume(frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: "a message_stop" } }));
    named.consume(frame("content_block_stop", { index: 0 }));
    expect(named.finish()).toEqual([{ kind: "said", callId: "said:m3:0", text: "a message_stop", truncated: true }]);
  });

  it("marks Codex's last message cut when the response is incomplete or never completes", async () => {
    const stream = await fixture("codex-responses-stream.txt");
    const whole = new OpenAiStreamSteps();
    for (const part of stream.split("\n\n")) if (part) whole.consume(part);
    expect(whole.finish().every((s) => !s.truncated)).toBe(true);

    const message = (id: string, text: string, status = "completed") =>
      frame("response.output_item.done", {
        item: { id, type: "message", role: "assistant", status, content: [{ type: "output_text", text }] },
      });
    const incomplete = new OpenAiStreamSteps();
    incomplete.consume(message("m1", "Half a sen", "incomplete"));
    incomplete.consume(
      frame("response.incomplete", {
        response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } },
      }),
    );
    expect(incomplete.finish()).toEqual([{ kind: "said", callId: "said:m1", text: "Half a sen", truncated: true }]);

    const cut = new OpenAiStreamSteps();
    cut.consume(message("m2", "Done. response.completed"));
    expect(cut.finish()).toEqual([
      { kind: "said", callId: "said:m2", text: "Done. response.completed", truncated: true },
    ]);
  });

  it("is what streamStepExtractor builds for each protocol", () => {
    expect(streamStepExtractor("openai-responses")).toBeInstanceOf(OpenAiStreamSteps);
    expect(streamStepExtractor("anthropic-messages")).toBeInstanceOf(AnthropicStreamSteps);
  });
});

describe("stepsFromJson", () => {
  it("reads whole replies of both protocols", async () => {
    expect(
      stepsFromJson("anthropic-messages", JSON.parse(await fixture("anthropic-run-command-response.json"))),
    ).toEqual([
      { kind: "said", callId: "said:msg_steps_2:0", text: "Checking the build.", truncated: false },
      { kind: "tool", callId: "toolu_steps_2", tool: "Bash", text: "npm run build", truncated: false },
    ]);
    expect(
      stepsFromJson("openai-responses", {
        output: [
          { type: "reasoning", summary: [] },
          { type: "function_call", call_id: "c9", name: "exec_command", arguments: '{"cmd":"make"}' },
        ],
      }),
    ).toEqual([{ kind: "tool", callId: "c9", tool: "Bash", text: "make", truncated: false }]);
    expect(stepsFromJson("openai-responses", "not an object")).toEqual([]);
    expect(
      stepsFromJson("anthropic-messages", {
        id: "m",
        content: [{ type: "tool_use", id: "t", name: "apply_patch", input: { input: "line1\nline2" } }],
      }),
    ).toEqual([{ kind: "tool", callId: "t", tool: "apply_patch", text: "line1", truncated: true }]);
  });
});

describe("stepsFromJson cut replies", () => {
  it("marks the last text cut at max_tokens or an incomplete response", () => {
    expect(
      stepsFromJson("anthropic-messages", {
        id: "m",
        stop_reason: "max_tokens",
        content: [
          { type: "text", text: "One." },
          { type: "text", text: "Two" },
        ],
      }).map((s) => s.truncated),
    ).toEqual([false, true]);
    expect(
      stepsFromJson("openai-responses", {
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [{ id: "m", type: "message", role: "assistant", content: [{ type: "output_text", text: "Half" }] }],
      }),
    ).toEqual([{ kind: "said", callId: "said:m", text: "Half", truncated: true }]);
    expect(
      stepsFromJson("anthropic-messages", {
        id: "m",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "Ok." }],
      }),
    ).toEqual([{ kind: "said", callId: "said:m:0", text: "Ok.", truncated: false }]);
  });
});

describe("statusFromOutput", () => {
  it.each<[string, boolean, string]>([
    ["exit_code=0\nsrc\n", false, "ok"],
    ["exit_code=2\nlint failed\n", true, "exit 2"],
    ["Chunk ID: 1\nWall time: 0.1 seconds\nProcess exited with code 1\nOutput:\n", false, "exit 1"],
    ["Exit code: 127\n", false, "exit 127"],
    ["Error: boom", true, "error"],
    ["Script completed\nWall time 0.0 seconds\n", false, "ok"],
    ["exit_code=4000\n", false, "error"],
    [`${"\n".repeat(9)}exit_code=3`, false, "ok"],
    ["Output:\nScript error in my log\n", false, "ok"],
    ["Script failed\nWall time 0.1 seconds\n", false, "error"],
    ["Script terminated\nWall time 9.0 seconds\n", false, "error"],
    ["Script error: ReferenceError: x is not defined\n", false, "error"],
  ])("%j (is_error %s) -> %s", (head, isError, status) => {
    expect(statusFromOutput(head, isError)).toBe(status);
  });
});

describe("resultsFromRequest", () => {
  it("reads only the newest Anthropic user message's results", async () => {
    const body = JSON.parse(await fixture("anthropic-tool-result-request.json"));
    const expected = [
      { callId: "toolu_a", status: "ok" },
      { callId: "toolu_b", status: "exit 2" },
    ];
    expect(resultsFromRequest("anthropic-messages", body)).toEqual(expected);
    // An effort-only system message after it changes nothing.
    body.messages.push({ role: "system", content: [], output_config: { effort: "high" } });
    expect(resultsFromRequest("anthropic-messages", body)).toEqual(expected);
    body.messages.push({ role: "assistant", content: [{ type: "text", text: "x" }] });
    expect(resultsFromRequest("anthropic-messages", body)).toEqual([]);
  });

  it("reads Codex's outputs of the newest turn only", async () => {
    const { body } = JSON.parse(await fixture("codex-tool-output-request.json"));
    expect(resultsFromRequest("openai-responses", body)).toEqual([
      { callId: "call_steps_1", status: "exit 1" },
      { callId: "call_steps_2", status: "ok" },
      { callId: "call_steps_3", status: "ok" },
    ]);
  });

  it("reads results after the last assistant message too, and none from before it", () => {
    const results = resultsFromRequest("openai-responses", {
      input: [
        { type: "function_call_output", call_id: "old", output: "Process exited with code 1" },
        { type: "message", role: "assistant", content: [] },
        { type: "custom_tool_call_output", call_id: "new", output: "Script failed\n" },
        { type: "message", role: "user", content: [] },
      ],
    });
    expect(results).toEqual([{ callId: "new", status: "error" }]);
  });

  it("reads every result of an interleaved Codex turn (calls and outputs alternate)", () => {
    const call = (id: string) => ({ type: "function_call", call_id: id, name: "exec_command", arguments: "{}" });
    const out = (id: string, output: string) => ({ type: "function_call_output", call_id: id, output });
    const user = { type: "message", role: "user", content: [] };
    const interleaved = [
      { type: "message", role: "developer", content: [] },
      user,
      out("older", "Process exited with code 9"),
      { type: "reasoning", summary: [] },
      call("c1"),
      out("c1", "Process exited with code 3"),
      call("c2"),
      out("c2", "Process exited with code 0"),
    ];
    const expected = [
      { callId: "c1", status: "exit 3" },
      { callId: "c2", status: "ok" },
    ];
    expect(resultsFromRequest("openai-responses", { input: interleaved })).toEqual(expected);
    expect(resultsFromRequest("openai-responses", { input: [...interleaved, user, user] })).toEqual(expected);
  });

  it("reads Anthropic results from every user message after the last assistant message", () => {
    const user = (content: unknown[]) => ({ role: "user", content });
    const result = (id: string, content: string) => ({ type: "tool_result", tool_use_id: id, content });
    const body = {
      messages: [
        user([result("old", "exit_code=1")]),
        { role: "assistant", content: [] },
        user([result("a", "exit_code=1")]),
        { role: "system", content: [] },
        user([{ type: "text", text: "go" }, result("b", "exit_code=0")]),
        user([{ type: "text", text: "go" }]),
      ],
    };
    expect(resultsFromRequest("anthropic-messages", body)).toEqual([
      { callId: "a", status: "exit 1" },
      { callId: "b", status: "ok" },
    ]);
  });

  it("reads at most the newest 64 results, and nothing from a body it can't read", () => {
    const input = Array.from({ length: 100 }, (_, n) => ({
      type: "function_call_output",
      call_id: `c${n}`,
      output: "ok",
    }));
    const results = resultsFromRequest("openai-responses", { input });
    expect(results).toHaveLength(MAX_RESULTS_PER_REQUEST);
    expect(results[results.length - 1].callId).toBe("c99");
    expect(resultsFromRequest("openai-responses", { input: "hello" })).toEqual([]);
    expect(resultsFromRequest("anthropic-messages", null)).toEqual([]);
  });
});

describe("resultsFromRequest over real Codex 0.160.1 request recordings", () => {
  const dir = new URL("../../providers/coding-proxy/fixtures/", import.meta.url);
  const load = async (name: string): Promise<{ scenario: string; body: unknown }[]> => {
    const raw = JSON.parse(await readFile(new URL(name, dir), "utf8"));
    return Array.isArray(raw) ? raw : (raw.responses ?? []);
  };

  it.each(["codex-0.160.1-responses-requests.json", "codex-0.160.1-mcp-requests.json"])(
    "yields results only for outputs present in every scenario of %s",
    async (name) => {
      const scenarios = await load(name);
      expect(scenarios.length).toBeGreaterThan(0);
      for (const { body } of scenarios) {
        const results = resultsFromRequest("openai-responses", body);
        const input = ((body as { input?: unknown[] }).input ?? []) as {
          type?: string;
          call_id?: string;
        }[];
        const outputIds = new Set(
          input.filter((i) => typeof i.type === "string" && i.type.endsWith("_call_output")).map((i) => i.call_id),
        );
        for (const r of results) {
          expect(outputIds.has(r.callId)).toBe(true);
          expect(typeof r.status).toBe("string");
        }
        if (outputIds.size === 0) expect(results).toEqual([]);
      }
    },
  );
});

describe("a coding run's final answer", () => {
  const answer = (summary: string) =>
    JSON.stringify({ schemaVersion: 1, runId: "r1", outcome: "changes_ready", summary, tag: null, tests: [] });
  const streamTool = (extractor: AnthropicStreamSteps, name: string, input: string) => {
    extractor.consume(
      frame("content_block_start", { index: 0, content_block: { type: "tool_use", id: "toolu_r", name, input: {} } }),
    );
    for (let at = 0; at < input.length; at += 1000) {
      extractor.consume(
        frame("content_block_delta", {
          index: 0,
          delta: { type: "input_json_delta", partial_json: input.slice(at, at + 1000) },
        }),
      );
    }
    extractor.consume(frame("content_block_stop", { index: 0 }));
    return extractor.take();
  };

  it("Claude Code's StructuredOutput call is one said step with the answer's summary", () => {
    expect(streamTool(new AnthropicStreamSteps(), "StructuredOutput", answer("Added the jokes page."))).toEqual([
      { kind: "said", callId: "toolu_r", text: "Added the jokes page.", truncated: false },
    ]);
  });

  it("a StructuredOutput call past 16 KiB keeps the summary's start, marked cut", () => {
    const [step] = streamTool(new AnthropicStreamSteps(), "StructuredOutput", answer("x".repeat(40_000)));
    expect(step).toMatchObject({ kind: "said", callId: "toolu_r", truncated: true });
    expect(step.text.startsWith("xxx")).toBe(true);
    expect(step.text.length).toBeLessThanOrEqual(MAX_STEP_TEXT_CHARS);
  });

  it("a StructuredOutput call that isn't an answer is still one Finished line, never its arguments", () => {
    expect(streamTool(new AnthropicStreamSteps(), "StructuredOutput", '{"note":"x"}')).toEqual([
      { kind: "said", callId: "toolu_r", text: "Finished", truncated: false },
    ]);
  });

  it("the same from a whole (non-stream) Anthropic reply", () => {
    const body = {
      id: "msg_1",
      content: [{ type: "tool_use", id: "toolu_j", name: "StructuredOutput", input: JSON.parse(answer("Done.")) }],
    };
    expect(stepsFromJson("anthropic-messages", body)).toEqual([
      { kind: "said", callId: "toolu_j", text: "Done.", truncated: false },
    ]);
  });

  it("Codex's final JSON message is one said step with the answer's summary", () => {
    const item = {
      type: "message",
      id: "msg_final",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: answer("Renamed the route.") }],
    };
    expect(openAiItemStep(item)).toEqual({
      kind: "said",
      callId: "said:msg_final",
      text: "Renamed the route.",
      truncated: false,
    });
    // Any other message is said as written.
    const plain = { ...item, content: [{ type: "output_text", text: '{"a":1}' }] };
    expect(openAiItemStep(plain)).toMatchObject({ kind: "said", text: '{"a":1}' });
  });
});

describe("detail capture", () => {
  const toolReply = (id: string, input: Record<string, unknown>, name = "mcp__wardby_tools__run_command") => ({
    id: "msg_d",
    content: [{ type: "tool_use", id, name, input }],
  });
  const resultRequest = (id: string, content: unknown) => ({
    messages: [
      { role: "assistant", content: [{ type: "tool_use", id, name: "x", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] },
    ],
  });
  const toolFrames = (id: string, json: string) => [
    frame("content_block_start", {
      index: 0,
      content_block: { type: "tool_use", id, name: "mcp__wardby_tools__run_command", input: {} },
    }),
    frame("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: json } }),
    frame("content_block_stop", { index: 0 }),
  ];

  it("without detail, no input or output is kept (unchanged shapes)", () => {
    const steps = stepsFromJson("anthropic-messages", toolReply("c1", { command: "npm test" }));
    expect(steps[0]).not.toHaveProperty("input");
    const results = resultsFromRequest("anthropic-messages", resultRequest("c1", "out\nExit code: 1"));
    expect(results[0]).toEqual({ callId: "c1", status: "exit 1" });
    const x = streamStepExtractor("anthropic-messages");
    for (const f of toolFrames("c1", '{"command":"npm test"}')) x.consume(f);
    expect(x.finish()[0]).not.toHaveProperty("input");
  });

  it("Anthropic: the raw input of a streamed or whole tool call, and the end of a tool_result", () => {
    const x = streamStepExtractor("anthropic-messages", { detail: true });
    for (const f of toolFrames("c1", '{"command":"npm test"}')) x.consume(f);
    expect(x.finish()[0]).toMatchObject({ input: '{"command":"npm test"}', inputTruncated: false });
    expect(
      stepsFromJson("anthropic-messages", toolReply("c1", { command: "npm test" }), { detail: true })[0],
    ).toMatchObject({ input: '{"command":"npm test"}', inputTruncated: false });
    const big = `${"y".repeat(9000)}TAIL`;
    const [result] = resultsFromRequest("anthropic-messages", resultRequest("c1", [{ type: "text", text: big }]), {
      detail: true,
    });
    expect(result.output!.endsWith("TAIL")).toBe(true);
    expect(result.output!.length).toBe(MAX_RESULT_OUTPUT_CHARS);
    expect(result.outputCut).toBe(true);
  });

  it("flags an over-long input as truncated", () => {
    const [step] = stepsFromJson("anthropic-messages", toolReply("c1", { command: "x".repeat(20_000) }), {
      detail: true,
    });
    expect(step.kind === "tool" && step.input!.length).toBe(MAX_STEP_TEXT_CHARS);
    expect(step.kind === "tool" && step.inputTruncated).toBe(true);
  });

  it("Responses: function_call arguments, custom_tool_call input, and function_call_output", () => {
    expect(
      openAiItemStep(
        { type: "function_call", call_id: "c1", name: "exec_command", arguments: '{"cmd":"ls"}' },
        { detail: true },
      ),
    ).toMatchObject({ tool: "Bash", input: '{"cmd":"ls"}', inputTruncated: false });
    expect(
      openAiItemStep(
        { type: "custom_tool_call", call_id: "c2", name: "apply_patch", input: "*** Begin Patch" },
        { detail: true },
      ),
    ).toMatchObject({ input: "*** Begin Patch", inputTruncated: false });
    expect(
      openAiItemStep({ type: "function_call", call_id: "c1", name: "exec_command", arguments: "{}" }),
    ).not.toHaveProperty("input");
    const [result] = resultsFromRequest(
      "openai-responses",
      {
        input: [
          { type: "function_call", call_id: "c1" },
          { type: "function_call_output", call_id: "c1", output: "Exit code: 0\nok" },
        ],
      },
      { detail: true },
    );
    expect(result).toEqual({ callId: "c1", status: "ok", output: "Exit code: 0\nok", outputCut: false });
  });

  it("an image-only result has no output; a StructuredOutput answer step carries no input", () => {
    const [result] = resultsFromRequest("anthropic-messages", resultRequest("c1", [{ type: "image", source: {} }]), {
      detail: true,
    });
    expect(result).not.toHaveProperty("output");
    const x = streamStepExtractor("anthropic-messages", { detail: true });
    for (const f of [
      frame("content_block_start", {
        index: 0,
        content_block: { type: "tool_use", id: "s1", name: "StructuredOutput", input: {} },
      }),
      frame("content_block_delta", {
        index: 0,
        delta: { type: "input_json_delta", partial_json: '{"summary":"done"}' },
      }),
      frame("content_block_stop", { index: 0 }),
    ])
      x.consume(f);
    expect(x.finish()[0]).not.toHaveProperty("input");
  });
});

describe("Gemini steps", () => {
  const declared = { tools: [{ functionDeclarations: [{ name: "run_shell_command" }] }] };
  const request = (contents: unknown[]) => ({ ...declared, contents });
  const first = { role: "user", parts: [{ text: "task" }] };
  const gframe = (parts: unknown[], finishReason?: string) =>
    `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts }, ...(finishReason ? { finishReason } : {}) }] })}`;

  it("gives no position, so no steps, to a request that declares no functions (a helper call)", () => {
    expect(geminiStepPosition({ contents: [first] })).toBeUndefined();
    expect(geminiStepPosition(request([first]))).toMatchObject({ turn: 1 });
    const helper = streamStepExtractor("gemini-generate-content");
    helper.consume(gframe([{ text: "x" }], "STOP"));
    expect(helper.finish()).toEqual([]);
  });

  it("joins streamed text into one said step and emits each functionCall as a tool step with a positional id", () => {
    const position = geminiStepPosition(request([first]))!;
    const steps = new GeminiStreamSteps(position);
    steps.consume(gframe([{ text: "Let me " }]));
    steps.consume(
      gframe([
        { text: "check.", thought: false },
        { text: "secret thinking", thought: true },
      ]),
    );
    steps.consume(
      gframe(
        [{ functionCall: { name: "run_shell_command", args: { command: "npm test" } }, thoughtSignature: "sig" }],
        "STOP",
      ),
    );
    const out = steps.finish();
    expect(out).toEqual([
      { kind: "said", callId: `said:gemini:${position.thread}:1:0`, text: "Let me check.", truncated: false },
      expect.objectContaining({
        kind: "tool",
        callId: `gemini:${position.thread}:1:0`,
        tool: "Bash",
        text: "npm test",
      }),
    ]);
    expect(JSON.stringify(out)).not.toContain("secret thinking");
    expect(JSON.stringify(out)).not.toContain("sig");
  });

  it("reads the next request's functionResponses as results with the same ids", () => {
    const position = geminiStepPosition(request([first]))!;
    const next = request([
      first,
      {
        role: "model",
        parts: [
          { functionCall: { name: "run_shell_command", args: {} } },
          { functionCall: { name: "read_file", args: {} } },
        ],
      },
      {
        role: "user",
        parts: [
          {
            functionResponse: {
              name: "run_shell_command",
              response: {
                output: "<untrusted_context>\nOutput: fail\nExit Code: 1\nProcess Group PGID: 7\n</untrusted_context>",
              },
            },
          },
          { functionResponse: { name: "read_file", response: { error: "no such file" } } },
        ],
      },
    ]);
    expect(resultsFromRequest("gemini-generate-content", next)).toEqual([
      { callId: `gemini:${position.thread}:1:0`, status: "exit 1" },
      { callId: `gemini:${position.thread}:1:1`, status: "error" },
    ]);
    expect(resultsFromRequest("gemini-generate-content", { contents: next.contents })).toEqual([]);
  });

  it("names a Gemini MCP call by the run's tool map, a shortened name included", () => {
    const long = `github__${"x".repeat(60)}`;
    const cli = geminiMcpToolName("wardby_mcp", long);
    const steps = stepsFromJson(
      "gemini-generate-content",
      {
        candidates: [
          {
            content: { role: "model", parts: [{ functionCall: { name: cli, args: { q: "a" } } }] },
            finishReason: "STOP",
          },
        ],
      },
      { toolNames: geminiMcpStepToolNames([long]) },
      { thread: "t", turn: 1 },
    );
    expect(steps[0]).toMatchObject({ kind: "tool", tool: `mcp:${long}` });
  });

  it("marks a reply cut at the output limit or without a finish reason", () => {
    const position = geminiStepPosition(request([first]))!;
    const cut = new GeminiStreamSteps(position);
    cut.consume(gframe([{ text: "half" }], "MAX_TOKENS"));
    expect(cut.finish()).toEqual([expect.objectContaining({ kind: "said", truncated: true })]);
  });

  it("reads a non-stream reply the same way", () => {
    const position = geminiStepPosition(request([first]))!;
    const value = { candidates: [{ content: { parts: [{ text: "done" }] }, finishReason: "STOP" }] };
    expect(stepsFromJson("gemini-generate-content", value, undefined, position)).toEqual([
      { kind: "said", callId: `said:gemini:${position.thread}:1:0`, text: "done", truncated: false },
    ]);
    expect(stepsFromJson("gemini-generate-content", value)).toEqual([]);
  });

  it("reads a failed real CLI shell result whose status line follows long output", () => {
    const position = geminiStepPosition(request([first]))!;
    const wrap = (output: string) =>
      request([
        first,
        { role: "model", parts: [{ functionCall: { name: "run_shell_command", args: {} } }] },
        { role: "user", parts: [{ functionResponse: { name: "run_shell_command", response: { output } } }] },
      ]);
    const long = Array.from({ length: 40 }, (_, n) => `line ${n} ${"x".repeat(40)}`).join("\n");
    const failed = `<untrusted_context>\nOutput: ${long}\nExit Code: 2\nBackground PIDs: 9\nProcess Group PGID: 7\n</untrusted_context>`;
    const ok = `<untrusted_context>\nOutput: ${long}\nProcess Group PGID: 7\n</untrusted_context>`;
    const signalled = `<untrusted_context>\nOutput: ${long}\nSignal: SIGKILL\nProcess Group PGID: 7\n</untrusted_context>`;
    const id = `gemini:${position.thread}:1:0`;
    expect(resultsFromRequest("gemini-generate-content", wrap(failed))).toEqual([{ callId: id, status: "exit 2" }]);
    expect(resultsFromRequest("gemini-generate-content", wrap(ok))).toEqual([{ callId: id, status: "ok" }]);
    expect(resultsFromRequest("gemini-generate-content", wrap(signalled))).toEqual([{ callId: id, status: "error" }]);
    // An "Exit Code:" line inside the output is not the status.
    const inside = `<untrusted_context>\nOutput: a\nExit Code: 3\nb\nProcess Group PGID: 7\n</untrusted_context>`;
    expect(resultsFromRequest("gemini-generate-content", wrap(inside))).toEqual([{ callId: id, status: "ok" }]);
  });

  it("lines steps and results up across the recorded real CLI turns", async () => {
    const recorded = await recordedGemini();
    for (const surface of ["ai-studio", "vertex-express"]) {
      const turns = recorded.filter((r) => r.surface === surface && r.scenario.includes("agent turn"));
      expect(turns.length).toBeGreaterThanOrEqual(4);
      const positions = turns.map((t) => geminiStepPosition(t.body));
      positions.forEach((p) => expect(p).toBeDefined());
      // Every turn after the first carries the results of the one before, with the id the reply's steps get.
      for (let n = 1; n < turns.length; n++) {
        const results = resultsFromRequest("gemini-generate-content", turns[n].body);
        const prev = positions[n - 1]!;
        expect(results.length).toBeGreaterThan(0);
        results.forEach((r, k) => expect(r.callId).toBe(`gemini:${prev.thread}:${prev.turn}:${k}`));
        expect(results.every((r) => r.status === "ok")).toBe(true);
      }
      // The first reply's recorded run_shell_command call is a Bash step with that id.
      const call = (turns[1].body.contents as { parts: { functionCall?: unknown }[] }[])[1].parts[0].functionCall as {
        name: string;
        args: unknown;
      };
      const steps = new GeminiStreamSteps(positions[0]!);
      steps.consume(
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: call }] }, finishReason: "STOP" }] })}`,
      );
      expect(steps.finish()).toEqual([
        expect.objectContaining({
          kind: "tool",
          tool: "Bash",
          callId: `gemini:${positions[0]!.thread}:1:0`,
          text: "echo recorded",
        }),
      ]);
    }
  });

  it("numbers the calls of a multi-call turn by position", () => {
    const position = geminiStepPosition(request([first]))!;
    const steps = new GeminiStreamSteps(position);
    steps.consume(
      gframe(
        [
          { functionCall: { name: "run_shell_command", args: { command: "a" } } },
          { functionCall: { name: "read_file", args: { file_path: "b" } } },
        ],
        "STOP",
      ),
    );
    expect(steps.finish().map((s) => s.callId)).toEqual([
      `gemini:${position.thread}:1:0`,
      `gemini:${position.thread}:1:1`,
    ]);
  });
});
