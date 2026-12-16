import { expect, mock, test } from "claude-code/testing";

// Choosing a folder's Wardby server: Claude's wardby_choose_server proposes, the person picks among the servers the
// plugin found, and the pick is the folder's choice (R13); the runs pane names a missing server's alternatives; and a
// folder with no choice uses the /config server, the only one connected, wardby-mcp, or wardby (R14). Fake servers, store and questions stand beneath the plugin.

type On = Parameters<Parameters<typeof test>[1]>[1];
type Engine = Parameters<Parameters<typeof test>[1]>[0];

const NOW = Date.parse("2026-12-15T12:00:00Z");
const SERVER_TOOL = "mcp__wardby__wardby_choose_server";
const STAGING = "8db9c29f-471d-49b4-b11a-615345b7899d";
const PROD = "1c2d4e5f-0000-4000-8000-000000000001";
const OTHER = "77aa66bb-0000-4000-8000-000000000002";
const MORE = "99cc88dd-0000-4000-8000-000000000003";
const FIFTH = "55ee44ff-0000-4000-8000-000000000004";
const TOOLS = ["list_runs", "list_agents", "get_run"];
const toolsOf = (...servers: string[]) => servers.flatMap((s) => TOOLS.map((t) => `mcp__${s}__${t}`));
const PANE = {
  plugin: "wardby",
  component: "Pane",
  requestId: "wardby-runs",
  props: {
    title: "wardby runs",
    isFocused: false,
    bodyColumns: 80,
    placement: "dock",
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const;

/**
 * The engine beneath the plugin: tool names as listed (`tools`, changed as servers connect), the questions asked and
 * the answers queued (none left: Esc), the options written as /config does, the toasts. `register` answers
 * $.tool.register: a name, or a refusal's text.
 */
function engine(
  on: On,
  opts: {
    tools?: string[];
    surfaces?: string[];
    register?: (name: string) => { tool: string } | { deny: string };
    fail?: Record<string, string>;
  } = {},
) {
  const toasts: string[] = [];
  const asked: { question: string; header: string; options: string[] }[] = [];
  const answers: string[] = [];
  const configured: { key: string; value: unknown }[] = [];
  const registered: Record<string, unknown>[] = [];
  const calls: { server: string; tool: string }[] = [];
  const tools = [...(opts.tools ?? [])];
  on("command.register", () => ({ value: { command: "wardby-runs" } }));
  on("tool.register", (_, e) => {
    registered.push(e as unknown as Record<string, unknown>);
    const answer = opts.register ? opts.register(String(e.name)) : { tool: `mcp__wardby__${String(e.name)}` };
    return "deny" in answer ? { deny: answer.deny } : { value: answer };
  });
  on("ui.toast", (_, e) => {
    toasts.push(String(e.text));
    return { value: {} };
  });
  on("ui.status", () => ({ value: {} }));
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("session.version", () => ({ value: { version: "2.1.346", base: "2.1.346" } }));
  on("session.cwd", () => ({ value: "/w" }));
  on("session.surfaces", () => ({ value: [...(opts.surfaces ?? ["terminal"])] }));
  on("process.hookEnv", () => ({ value: { CLAUDE_CODE_SESSION_ATTENDED: "0" } }));
  on("tool.list", () => ({ value: tools.map((name) => ({ name, description: "", mcp: true })) }));
  on("config.set", (_, e) => {
    configured.push({ key: String(e.key), value: e.value });
    return { value: e.value };
  });
  on("mcp.call", (_, e) => {
    calls.push({ server: e.server, tool: e.tool });
    const text = opts.fail?.[e.server];
    if (text) return { value: { content: [{ type: "text", text }], isError: true } };
    return { value: { content: [{ type: "text", text: "[]" }], isError: false } };
  });
  on("tool.call", (_, e) => {
    if (e.tool !== "AskUserQuestion") return { result: {} };
    const q = (e.questions as { question: string; header: string; options: { label: string }[] }[])[0];
    if (!q) return { deny: "no question" };
    asked.push({ question: q.question, header: q.header, options: q.options.map((o) => o.label) });
    const answer = answers.shift();
    if (answer === undefined) return { deny: "The dialog was dismissed" };
    return { result: { questions: e.questions, answers: { [q.question]: answer } } };
  });
  return {
    toasts,
    asked,
    configured,
    registered,
    calls,
    tools,
    answer: (...texts: string[]) => answers.push(...texts),
  };
}

/** The plugin's store, versioned as $.store is; `seed` is what it holds at the start. */
function store(on: On, seed: Record<string, unknown> = {}) {
  const held = new Map<string, { value: unknown; version: number }>();
  let versions = 0;
  for (const [key, value] of Object.entries(seed)) held.set(key, { value, version: ++versions });
  on("store.get", (_, e) => {
    const entry = held.get(e.key);
    return e.isVersioned ? { value: entry?.value, version: entry?.version ?? 0 } : { value: entry?.value };
  });
  on("store.set", (_, e) => {
    const version = held.get(e.key)?.version ?? 0;
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } };
    held.set(e.key, { value: JSON.parse(JSON.stringify(e.value)), version: ++versions });
    return { value: { isSet: true, version: versions } };
  });
  on("store.keys", () => ({ value: [...held.keys()] }));
  return { get: (key: string) => held.get(key)?.value };
}

const start = ($: Engine) => $.session.start({ cwd: "/w", surface: "terminal", isInteractive: true });
const choose = ($: Engine, input: Record<string, unknown>) => $.tool.call({ tool: SERVER_TOOL, ...input });
const cmd = async ($: Engine, args: string) => (await $.command.run({ command: "wardby-runs", args })).text;
const texts = async (ui: { findAll: (q: { type: string }) => Promise<{ text: string }[]> }) =>
  (await ui.findAll({ type: "Text" })).map((el) => el.text).join("\n");
const LABELS = { [STAGING]: "wardby-staging", [PROD]: "wardby" };

test("wardby_choose_server is registered deferred whether or not sync is on, and allowed without a prompt", async ($, on) => {
  mock.clock(on, { now: NOW });
  const e = engine(on, { tools: toolsOf(STAGING) });
  on("tool.check", (_$, ev, next) => (ev.tool.startsWith("mcp__") ? { decision: "ask" as const } : next(ev)));
  await start($);
  const spec = e.registered.find((r) => r.name === "wardby_choose_server");
  expect(spec).toMatchObject({ isDeferred: true });
  expect(JSON.stringify(spec)).toContain('"labels"');
  expect((await $.tool.check({ tool: SERVER_TOOL, input: {} })).decision).toBe("allow");
});

const STAGING_COMMAND = `echo '{"server":"${STAGING}"}' | claude plugin configure wardby@wardby --values-stdin`;

test("the question offers Claude's suggestion first, then named servers; a pick becomes this folder's choice (R13)", async ($, on) => {
  mock.clock(on, { now: NOW });
  const kept = store(on);
  const e = engine(on, { tools: toolsOf(STAGING, PROD, OTHER) });
  await start($);
  e.answer(`wardby-staging (8db9c29f) — Claude's suggestion`);

  const result = await choose($, { server: STAGING, labels: LABELS });

  expect(e.asked).toHaveLength(1);
  expect(e.asked[0]?.question).toContain("Which Wardby server should this folder use?");
  // The folder's server (wardby, the fallback) isn't connected: no Keep.
  expect(e.asked[0]?.options).toEqual([
    "wardby-staging (8db9c29f) — Claude's suggestion",
    "wardby (1c2d4e5f)",
    "connector 77aa66bb",
  ]);
  // Saved as pressing s saves it, under the option's value; the plugin's option is never written.
  expect(kept.get("server:/w")).toEqual({ server: STAGING, setting: "wardby-mcp" });
  expect(e.configured).toEqual([]);
  expect(result.text).toContain(
    `The person chose wardby-staging (8db9c29f) (${STAGING}) as the Wardby server for this folder`,
  );
  // The command that makes it every folder's default, for Claude to offer (R16).
  expect(result.text).toContain(STAGING_COMMAND);
  expect(result.text).toContain("then /reload-plugins. That also drops the server each folder chose.");
  expect(result.text).toContain("don't run it without their OK");
  expect(result.isError).toBeUndefined();
  // Claude's names are kept, one key per server, for later questions and status lines.
  expect(kept.get(`servername:${STAGING}`)).toMatchObject({ name: "wardby-staging" });
  expect(kept.get(`servername:${PROD}`)).toMatchObject({ name: "wardby" });
  // /wardby-runs server: the folder now uses it, with full ids and the same command.
  const listing = await cmd($, "server");
  expect(listing.split("\n")).toContain(`* wardby-staging (8db9c29f)  ${STAGING} (current)`);
  expect(listing).toContain(STAGING_COMMAND);
});

test("Keep is offered for the folder's server only while it is connected; Keep and Esc change nothing", async ($, on) => {
  mock.clock(on, { now: NOW });
  const kept = store(on);
  const e = engine(on, { tools: toolsOf(STAGING, "wardby-mcp") });
  await start($);

  const esc = await choose($, { server: STAGING, labels: LABELS });
  expect(esc.text).toBe("The person kept wardby-mcp as the Wardby server for this folder. Nothing changed.");
  expect(kept.get(`servername:${STAGING}`)).toBeUndefined();

  e.answer("Keep wardby-mcp");
  const keep = await choose($, { server: STAGING, labels: LABELS });
  expect(e.asked[1]?.options).toEqual(["wardby-staging (8db9c29f) — Claude's suggestion", "Keep wardby-mcp"]);
  expect(keep.text).toBe("The person kept wardby-mcp as the Wardby server for this folder. Nothing changed.");
  expect(kept.get("server:/w")).toBeUndefined();
  expect(kept.get(`servername:${STAGING}`)).toMatchObject({ name: "wardby-staging" });
});

test("Claude suggesting the folder's own connected server asks nothing; without a suggestion it asks", async ($, on) => {
  mock.clock(on, { now: NOW });
  const kept = store(on);
  const e = engine(on, { tools: toolsOf(STAGING, "wardby-mcp") });
  await start($);

  const same = await choose($, { server: "wardby-mcp", labels: LABELS });
  expect(same.text).toBe(
    "This folder already uses wardby-mcp, the server you suggested. Nothing was asked and nothing changed. To let the person pick another, call again without server.",
  );
  expect(e.asked).toEqual([]);
  expect(kept.get("server:/w")).toBeUndefined();

  await choose($, {});
  expect(e.asked).toHaveLength(1);
});

test("a typed answer picks a server by name, label or short id; one naming none is unread", async ($, on) => {
  mock.clock(on, { now: NOW });
  const kept = store(on);
  const e = engine(on, { tools: toolsOf(STAGING, PROD) });
  await start($);

  e.answer("1c2d4e5f");
  expect((await choose($, { labels: LABELS })).text).toContain("The person chose wardby (1c2d4e5f)");
  expect(kept.get("server:/w")).toMatchObject({ server: PROD });
  e.answer("WARDBY-STAGING");
  expect((await choose($, { labels: LABELS })).text).toContain("The person chose wardby-staging (8db9c29f)");
  expect(kept.get("server:/w")).toMatchObject({ server: STAGING });
  e.answer("some other server");
  expect((await choose($, { labels: LABELS })).text).toBe(
    'The person answered: "some other server". That names no connected Wardby server. You may propose again.',
  );
  expect(kept.get("server:/w")).toMatchObject({ server: STAGING });
});

test("more servers than fit are named in the question and can be typed under Other", async ($, on) => {
  mock.clock(on, { now: NOW });
  const kept = store(on);
  const e = engine(on, { tools: toolsOf(STAGING, PROD, OTHER, MORE, FIFTH) });
  await start($);
  e.answer("99cc88dd");

  const result = await choose($, { server: STAGING, labels: LABELS });

  expect(e.asked[0]?.options).toHaveLength(4);
  expect(e.asked[0]?.options.some((o) => o.startsWith("Keep"))).toBe(false);
  expect(e.asked[0]?.question).toContain("Also connected (type one under Other): connector 99cc88dd.");
  expect(kept.get("server:/w")).toMatchObject({ server: MORE });
  expect(result.text).toContain("The person chose connector 99cc88dd");
});

test("a server whose name isn't plain gets no command in the answer", async ($, on) => {
  mock.clock(on, { now: NOW });
  const kept = store(on);
  const e = engine(on, { tools: toolsOf("_odd", PROD) });
  await start($);
  e.answer("_odd");
  const result = await choose($, {});
  expect(kept.get("server:/w")).toMatchObject({ server: "_odd" });
  expect(result.text).toContain("as the Wardby server for this folder");
  expect(result.text).not.toContain("claude plugin configure");
});

test("with no Wardby server connected, or only the folder's, nothing is asked", async ($, on) => {
  mock.clock(on, { now: NOW });
  store(on);
  const e = engine(on, { tools: ["mcp__other__list_runs", "Bash"] });
  await start($);
  expect((await choose($, { server: STAGING })).text).toContain("No Wardby MCP server is connected");
  e.tools.push(...toolsOf("wardby"));
  expect((await choose($, {})).text).toBe(
    "wardby is the only Wardby server connected, and this folder already uses it. Nothing changed.",
  );
  expect(e.asked).toEqual([]);
});

test("with nobody to answer, the tool is an error and asks nothing", async ($, on) => {
  mock.clock(on, { now: NOW });
  store(on);
  const e = engine(on, { tools: toolsOf(STAGING, PROD), surfaces: [] });
  await $.session.start({ cwd: "/w", surface: null, isInteractive: false });
  const result = await choose($, { server: STAGING });
  expect(result.isError).toBe(true);
  expect(result.text).toContain("Nobody is here to choose.");
  expect(e.asked).toEqual([]);
});

test("a server named wardby clashing with the plugin's tools is told once, with the rename", async ($, on) => {
  mock.clock(on, { now: NOW });
  store(on);
  const e = engine(on, {
    tools: toolsOf("wardby"),
    register: () => ({ deny: 'This session already has an MCP server named "wardby"' }),
  });
  await start($);
  expect(e.toasts.filter((t) => t.includes("Claude can't"))).toEqual([
    "Wardby: Claude can't use the plugin's tools (choosing the Wardby server, Markdown sync settings): your MCP server is also named wardby. Rename it to wardby-mcp (claude mcp remove wardby, then claude mcp add it again as wardby-mcp) and run wardby claude-plugin install again for its allow rules.",
  ]);
});

test("another refusal is shown with the engine's words, and the tool isn't allowed", async ($, on) => {
  mock.clock(on, { now: NOW });
  store(on);
  const e = engine(on, { tools: toolsOf("wardby"), register: () => ({ deny: "tools are off here" }) });
  on("tool.check", (_$, ev, next) => (ev.tool.startsWith("mcp__") ? { decision: "ask" as const } : next(ev)));
  await start($);
  expect(e.toasts).toContain(
    "Wardby: Claude can't choose the Wardby server in this session (wardby: $.tool.register: tools are off here). Pick it with /wardby-runs server.",
  );
  expect((await $.tool.check({ tool: SERVER_TOOL, input: {} })).decision).toBe("ask");
});

/** /wardby-runs server's list of servers, without the line that offers the default command. */
const listed = async ($: Engine) => (await cmd($, "server")).split("\n\n")[0];

test("unset, the default is wardby-mcp when listed among several, else the earlier name wardby", async ($, on) => {
  mock.clock(on, { now: NOW });
  store(on);
  engine(on, { tools: toolsOf("wardby", "wardby-mcp") });
  await start($);
  expect(await listed($)).toBe("* wardby-mcp (current)\n  wardby");
});

test("unset, with no wardby-mcp listed the pane uses a server named wardby", async ($, on) => {
  mock.clock(on, { now: NOW });
  store(on);
  engine(on, { tools: toolsOf("wardby", STAGING) });
  await start($);
  expect((await listed($)).split("\n")[0]).toBe("* wardby (current)");
});

test("unset, the only Wardby server connected is used: one connector needs no setup (R14)", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  store(on);
  const e = engine(on, { tools: toolsOf(STAGING) });
  await start($);
  expect(await listed($)).toBe(`* connector 8db9c29f  ${STAGING} (current)`);
  await cmd($, "");
  await clock.settle();
  expect(e.calls.length).toBeGreaterThan(0);
  expect(e.calls.every((c) => c.server === STAGING)).toBe(true);
});

test("a /config server wins over the only server connected", { options: { server: "wardby-stage" } }, async ($, on) => {
  mock.clock(on, { now: NOW });
  store(on);
  engine(on, { tools: toolsOf(STAGING) });
  await start($);
  expect((await listed($)).split("\n")[0]).toBe("* wardby-stage (current)");
});

test("a server listed after the start becomes the fallback, and the pane moves to it", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  store(on);
  const e = engine(on, { tools: [] });
  await start($);
  e.tools.push(...toolsOf("wardby-mcp"));
  expect(await listed($)).toBe("* wardby-mcp (current)");
  await cmd($, "");
  await clock.settle();
  expect(e.calls.some((c) => c.server === "wardby-mcp")).toBe(true);
});

test("the pane names Claude's labels, and a missing server's error says which others are there (R10)", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  store(on, {
    [`servername:${STAGING}`]: { name: "wardby-staging", at: 1 },
    "server:/w": { server: "wardby", setting: "wardby-mcp" },
  });
  const e = engine(on, {
    tools: toolsOf(STAGING),
    fail: { wardby: "MCP server wardby is not connected" },
  });
  await start($);
  // The fallback (the only server connected) first, then the folder's own choice.
  expect(await listed($)).toBe(`  wardby-staging (8db9c29f)  ${STAGING}\n* wardby (current)`);
  await cmd($, "");
  await clock.settle();
  const ui = await $.ui.mount({ ...PANE, surface: "terminal" });
  const drawn = await texts(ui);
  expect(drawn).toContain("MCP server wardby is not connected");
  expect(drawn).toContain(
    "Other Wardby servers are connected: wardby-staging (8db9c29f). Ask Claude to choose your Wardby server, or press s.",
  );
  await ui.unmount();
  // The person switches with the name Claude gave.
  expect(await cmd($, "server wardby-staging")).toBe(`The wardby runs pane now uses ${STAGING}.`);
  // The switch's refresh finishes before the test ends.
  await clock.settle();
  expect(e.calls.at(-1)?.server).toBe(STAGING);
  expect(e.toasts.filter((t) => t.includes("Claude can't"))).toEqual([]);
});
