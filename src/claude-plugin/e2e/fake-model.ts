import { createServer, type Server } from "node:http";

/**
 * A scripted stand-in for the Anthropic Messages API, for driving a real `claude` in the plugin e2e tests.
 *
 * `claude` also sends background requests (titles, command-prefix checks) whose number and order differ between
 * versions, so a fixed sequence of answers would break without any plugin change. Each answer is a rule that
 * matches what the request says; anything no rule matches gets a plain "ok". Every request is recorded, and
 * `unfired()` names the rules that never matched, so a test fails when the scenario did not happen.
 */

export type ToolResultView = { toolUseId: string; text: string };

/** What a rule sees of one request. */
export type RequestView = {
  /** What the person last typed, "" when there is nothing (text injected by Claude Code or a plugin does not count). */
  lastUserText: string;
  /** The tool results sent since Claude last answered. */
  toolResults: ToolResultView[];
  /** Names of the tools offered in this request. */
  toolNames: string[];
  body: Record<string, unknown>;
};

export type Reply = { text: string } | { tool: string; input: Record<string, unknown> };

export type Rule = {
  name: string;
  /** Matches the request this rule answers. The first matching rule that has not run out answers. */
  when: (request: RequestView) => boolean;
  reply: Reply | ((request: RequestView) => Reply);
  /** Answers at most this many requests (default: no limit). */
  times?: number;
  /** A rule that may never match (a fallback for some versions) is not reported by `unfired()`. */
  optional?: boolean;
};

type Block = { type?: string; text?: string; tool_use_id?: string; content?: unknown };

function blockText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Block[])
    .map((block) => (typeof block.text === "string" ? block.text : ""))
    .filter(Boolean)
    .join("\n");
}

/** Text Claude Code or a plugin adds to a user turn is wrapped in this tag; it is not what the person typed. */
const INJECTED = "<system-reminder>";

export function viewRequest(body: Record<string, unknown>): RequestView {
  const messages = Array.isArray(body.messages) ? (body.messages as { role?: string; content?: unknown }[]) : [];
  const userText = (content: unknown): string => {
    if (typeof content === "string") return content.startsWith(INJECTED) ? "" : content;
    if (!Array.isArray(content)) return "";
    return (content as Block[])
      .filter((block) => block.type === "text" && !(block.text ?? "").startsWith(INJECTED))
      .map((block) => block.text ?? "")
      .join("\n");
  };
  // Tool results since Claude's last answer: other messages (a plugin's hook context) can follow them.
  let lastAnswer = -1;
  messages.forEach((message, index) => {
    if (message.role === "assistant") lastAnswer = index;
  });
  const toolResults: ToolResultView[] = [];
  for (const message of messages.slice(lastAnswer + 1)) {
    if (message.role !== "user" || !Array.isArray(message.content)) continue;
    for (const block of message.content as Block[]) {
      if (block.type === "tool_result") {
        toolResults.push({ toolUseId: block.tool_use_id ?? "", text: blockText(block.content) });
      }
    }
  }
  let lastUserText = "";
  for (let i = messages.length - 1; i >= 0 && !lastUserText; i--) {
    if (messages[i].role === "user") lastUserText = userText(messages[i].content);
  }
  const tools = Array.isArray(body.tools) ? (body.tools as { name?: string }[]) : [];
  return { lastUserText, toolResults, toolNames: tools.flatMap((t) => (t.name ? [t.name] : [])), body };
}

const MODEL_FALLBACK = "claude-fake";

function frames(model: string, id: string, block: Reply): object[] {
  const head = {
    type: "message_start",
    message: {
      id,
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 12, output_tokens: 0 },
    },
  };
  if ("text" in block) {
    return [
      head,
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: block.text } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 7 } },
      { type: "message_stop" },
    ];
  }
  return [
    head,
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: `toolu_${id}`, name: block.tool, input: {} },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
    },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 7 } },
    { type: "message_stop" },
  ];
}

/** The server-sent-event stream the Messages API sends for one answer. */
export function sseBody(model: string, id: string, reply: Reply): string {
  return frames(model, id, reply)
    .map((frame) => `event: ${(frame as { type: string }).type}\ndata: ${JSON.stringify(frame)}\n\n`)
    .join("");
}

/** The JSON the Messages API sends for one answer when the request does not ask for a stream. */
export function jsonBody(model: string, id: string, reply: Reply): object {
  const content =
    "text" in reply
      ? [{ type: "text", text: reply.text }]
      : [{ type: "tool_use", id: `toolu_${id}`, name: reply.tool, input: reply.input }];
  return {
    id,
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: "text" in reply ? "end_turn" : "tool_use",
    stop_sequence: null,
    usage: { input_tokens: 12, output_tokens: 7 },
  };
}

export type FakeModel = {
  /** Decides the answer to one request body (what the HTTP server does, without a socket). */
  answer(body: Record<string, unknown>): { id: string; reply: Reply; rule: string | undefined };
  requests: RequestView[];
  /** Rules that never matched and are not optional. */
  unfired(): string[];
  /** How many requests each rule answered. */
  fired(): Record<string, number>;
};

export function createFakeModel(rules: Rule[]): FakeModel {
  const counts = new Map<string, number>(rules.map((rule) => [rule.name, 0]));
  const requests: RequestView[] = [];
  let sequence = 0;
  return {
    requests,
    answer(body) {
      const request = viewRequest(body);
      requests.push(request);
      const id = `msg_fake_${++sequence}`;
      for (const rule of rules) {
        const used = counts.get(rule.name) ?? 0;
        if (rule.times !== undefined && used >= rule.times) continue;
        if (!rule.when(request)) continue;
        counts.set(rule.name, used + 1);
        return { id, reply: typeof rule.reply === "function" ? rule.reply(request) : rule.reply, rule: rule.name };
      }
      return { id, reply: { text: "ok" }, rule: undefined };
    },
    unfired: () => rules.filter((rule) => !rule.optional && (counts.get(rule.name) ?? 0) === 0).map((r) => r.name),
    fired: () => Object.fromEntries(counts),
  };
}

export type FakeModelServer = { url: string; model: FakeModel; close: () => Promise<void> };

/** Serves a fake model on an ephemeral loopback port. */
export async function serveFakeModel(rules: Rule[]): Promise<FakeModelServer> {
  const model = createFakeModel(rules);
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const path = (req.url ?? "").split("?")[0];
      if (req.method === "POST" && path === "/v1/messages") {
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        } catch {
          res.writeHead(400).end();
          return;
        }
        const { id, reply } = model.answer(body);
        const name = typeof body.model === "string" ? body.model : MODEL_FALLBACK;
        if (body.stream === true) {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
          res.end(sseBody(name, id, reply));
        } else {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(jsonBody(name, id, reply)));
        }
        return;
      }
      if (path === "/v1/messages/count_tokens") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ input_tokens: 100 }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end("{}");
    });
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fake model did not bind a port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    model,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
