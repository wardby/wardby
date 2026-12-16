import { describe, expect, it } from "vitest";
import { createFakeModel, jsonBody, sseBody, viewRequest, type Rule } from "./fake-model.js";

const user = (text: string) => ({ messages: [{ role: "user", content: text }] });
const toolResult = (id: string, text: string) => ({
  messages: [
    { role: "user", content: "create plan" },
    { role: "assistant", content: [{ type: "tool_use", id, name: "Write", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }] },
  ],
});

const rules: Rule[] = [
  {
    name: "write",
    when: (r) => r.lastUserText === "create plan" && r.toolResults.length === 0,
    reply: { tool: "Write", input: { file_path: "a.md" } },
  },
  { name: "done", when: (r) => r.toolResults.length > 0, reply: { text: "done" } },
  { name: "never", when: () => false, reply: { text: "x" } },
  { name: "later", when: () => false, reply: { text: "x" }, optional: true },
];

describe("fake model", () => {
  it("answers by what the request says, and anything else with ok", () => {
    const model = createFakeModel(rules);
    expect(model.answer(user("create plan")).reply).toEqual({ tool: "Write", input: { file_path: "a.md" } });
    expect(model.answer(toolResult("toolu_1", "File created")).reply).toEqual({ text: "done" });
    expect(model.answer(user("write a title for this chat")).reply).toEqual({ text: "ok" });
    expect(model.requests).toHaveLength(3);
  });

  it("names the rules that never matched, except optional ones", () => {
    const model = createFakeModel(rules);
    model.answer(user("create plan"));
    expect(model.unfired()).toEqual(["done", "never"]);
    expect(model.fired()).toMatchObject({ write: 1, done: 0 });
  });

  it("limits a rule to its count", () => {
    const model = createFakeModel([{ name: "once", when: () => true, reply: { text: "first" }, times: 1 }]);
    expect(model.answer(user("a")).reply).toEqual({ text: "first" });
    expect(model.answer(user("a")).reply).toEqual({ text: "ok" });
  });

  it("reads the tool result text and the user text from the request", () => {
    const view = viewRequest(toolResult("toolu_9", "File created"));
    expect(view.toolResults).toEqual([{ toolUseId: "toolu_9", text: "File created" }]);
    expect(view.lastUserText).toBe("create plan");
  });

  it("ignores injected reminders and finds tool results before a trailing hook message", () => {
    const view = viewRequest({
      messages: [
        { role: "user", content: [{ type: "text", text: "<system-reminder>\nbe brief" }] },
        { role: "user", content: "create plan" },
        { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Write", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "File created" }] },
        { role: "system", content: [{ type: "text", text: "hook context" }] },
      ],
    });
    expect(view.lastUserText).toBe("create plan");
    expect(view.toolResults).toEqual([{ toolUseId: "t1", text: "File created" }]);
  });

  it("writes a stream and a JSON body the Messages API clients read", () => {
    const stream = sseBody("m", "msg_1", { tool: "Write", input: { a: 1 } });
    expect(stream).toContain("event: content_block_start");
    expect(stream).toContain('"stop_reason":"tool_use"');
    expect(stream).toContain(JSON.stringify(JSON.stringify({ a: 1 })).slice(1, -1));
    expect(jsonBody("m", "msg_1", { text: "hi" })).toMatchObject({
      stop_reason: "end_turn",
      content: [{ text: "hi" }],
    });
  });
});
