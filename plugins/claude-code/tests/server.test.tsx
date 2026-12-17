import { expect, mock, test } from "claude-code/testing";

const NOW = Date.parse("2026-12-02T12:00:00Z");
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

type On = Parameters<Parameters<typeof test>[1]>[1];
type Engine = Parameters<Parameters<typeof test>[1]>[0];

const LEAD = {
  id: "d",
  name: "lead",
  kind: "native",
  codingProvider: null,
  model: "claude-sonnet-5-5",
  budgetUsd: 21,
  access: "owner",
  budgetGroup: null,
  promptFirstLine: "",
  entry: [],
  repositories: [],
  notes: [],
};

/** The engine calls the pane makes. */
function engine(on: On, toasts: string[] = [], statuses: unknown[] = []) {
  on("command.register", () => ({ value: { command: "wardby-runs" } }));
  // The plugin's Claude tools (wardby_choose_server): registered under the plugin's name.
  on("tool.register", (_, e) => ({ value: { tool: `mcp__wardby__${String(e.name)}` } }));
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.toast", (_, e) => {
    toasts.push(String(e.text));
    return { value: {} };
  });
  on("ui.status", (_, e) => {
    statuses.push(e.text);
    return { value: {} };
  });
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("session.version", () => ({ value: { version: "2.1.333", base: "2.1.333" } }));
}

const texts = async (ui: { findAll: (q: { type: string }) => Promise<{ text: string }[]> }) =>
  (await ui.findAll({ type: "Text" })).map((el) => el.text).join("\n");

const TOOLS = ["list_runs", "list_agents", "get_run"];
const toolsOf = (...servers: string[]) => servers.flatMap((s) => TOOLS.map((t) => `mcp__${s}__${t}`));

/** The session's tools, as the engine lists them; `names` may change as the test runs. */
function toolList(on: On, names: string[]) {
  on("tool.list", () => ({ value: names.map((name) => ({ name, description: "", mcp: true })) }));
}

/** A request long enough to be cut, so Show full text is drawn. */
const requestOf = (name: string) => `request of ${name} ${"x ".repeat(400)}`;

type Held = { server: string; tool: string; arrived: Promise<void>; release: () => void; fails?: boolean };

/**
 * Two or more fake wardby servers whose runs, agents and texts are named after the server, so anything of
 * one drawn under another shows. `hold` keeps the next call of one tool on one server waiting until release.
 */
function servers(on: On, opts: { status?: Record<string, string>; fail?: Record<string, string> } = {}) {
  const calls: { server: string; tool: string; query?: unknown }[] = [];
  let held: (Held & { gate: Promise<void>; arrive: () => void }) | null = null;
  on("mcp.call", async (_, e) => {
    calls.push({ server: e.server, tool: e.tool, query: e.args.query });
    const name = e.server;
    const reply = (value: unknown) => ({
      value: { content: [{ type: "text", text: JSON.stringify(value) }], isError: false },
    });
    const fail = (text: string) => ({ value: { content: [{ type: "text", text }], isError: true } });
    if (held && held.server === name && held.tool === e.tool) {
      const mine = held;
      held = null;
      mine.arrive();
      await mine.gate;
      if (mine.fails)
        return fail(e.tool === "get_run_text" ? "Claude Code auto mode refused it" : `late failure of ${name}`);
    }
    if (opts.fail?.[name]) return fail(opts.fail[name]);
    if (e.tool === "list_runs") {
      if (e.args.query === "wardby-runs-probe-no-such-run-3f9c1d") return reply([]);
      const id = e.args.query === undefined ? "r1" : "old1";
      return reply([
        {
          id,
          agentId: "d",
          agentName: `agent-of-${name}`,
          agentBudgetUsd: 1,
          status: e.args.query === undefined ? (opts.status?.[name] ?? "succeeded") : "failed",
          trigger: "manual",
          costUsd: "0.10",
          startedAt: new Date(NOW - 60_000).toISOString(),
          finishedAt: null,
          heartbeatAt: null,
          turns: 1,
        },
      ]);
    }
    if (e.tool === "get_run")
      return reply({
        id: "r1",
        status: opts.status?.[name] ?? "succeeded",
        codingResult: {
          outcome: "pull_request_opened",
          repository: "your-org/api",
          pullRequestUrl: "https://github.com/your-org/api/pull/9",
        },
        request: requestOf(name),
        requestMore: { next: requestOf(name).length, total: requestOf(name).length + 5 },
      });
    if (e.tool === "get_run_text")
      return reply({ runId: "r1", field: "request", offset: e.args.offset, text: " more", next: null });
    if (e.tool === "get_run_steps")
      return reply({
        runId: "r1",
        level: "summary",
        steps: [{ seq: 1, at: new Date(NOW).toISOString(), kind: "tool", tool: "Bash", summary: `step of ${name}` }],
        next: null,
        dropped: 0,
      });
    if (e.tool === "list_agent_links") {
      return reply({
        agents: [{ ...LEAD, name: `lead-of-${name}` }],
        edges: [],
        flows: [{ key: "d", name: "flow", agentIds: ["d"], entryAgentIds: ["d"], repositories: [], related: [] }],
        unlinked: [],
        hidden: { agents: 0, edges: 0 },
      });
    }
    if (e.tool === "get_agent") return reply({ id: e.args.id, name: "x", systemPrompt: `prompt of ${name}` });
    if (e.tool === "get_run_transcript")
      return reply({ runId: "r1", status: "stored", download: { url: "https://x.invalid/FAKE" } });
    return reply([]);
  });
  return {
    calls,
    hold(server: string, tool: string, fails = false): Held {
      let release = () => {};
      let arrive = () => {};
      const gate = new Promise<void>((r) => (release = r));
      const arrived = new Promise<void>((r) => (arrive = r));
      held = { server, tool, gate, arrived, release, arrive, fails };
      return held;
    },
  };
}

const start = ($: Engine) => $.session.start({ cwd: "/w", surface: "desktop", isInteractive: true });
const cmd = async ($: Engine, args: string) => (await $.command.run({ command: "wardby-runs", args })).text;
/** /wardby-runs server's list of servers, without the line that offers the default command. */
const listed = async ($: Engine) => (await cmd($, "server")).split("\n\n")[0];

async function openRun(
  ui: { press: (t: { key: string; link?: { href: string } }) => Promise<unknown> },
  surface: string,
) {
  return surface === "desktop"
    ? ui.press({ key: "run-r1", link: { href: "https://wardby.invalid/run/r1" } })
    : ui.press({ key: "run-r1" });
}

const SURFACES = ["terminal", "desktop"] as const;

test("server lists the servers that have the pane's tools, configured first, the rest sorted", async ($, on) => {
  mock.clock(on, { now: NOW });
  engine(on);
  servers(on);
  toolList(on, [...toolsOf("wardby-stage", "my__stage", "wardby"), "mcp__other__list_runs", "Bash"]);
  await start($);
  expect(await listed($)).toBe("* wardby (current)\n  my__stage\n  wardby-stage");
});

test(
  "a configured name the tools spell differently is listed once",
  { options: { server: "claude.ai Wardby" } },
  async ($, on) => {
    mock.clock(on, { now: NOW });
    engine(on);
    servers(on);
    toolList(on, toolsOf("claude_ai_Wardby", "wardby"));
    await start($);
    expect(await listed($)).toBe("* claude.ai Wardby (current)\n  wardby");
  },
);

test("hints use the tool-name spelling of the server", { options: { server: "claude.ai Wardby" } }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  engine(on);
  servers(on, { fail: { "claude.ai Wardby": "Claude Code auto mode refused it" } });
  toolList(on, []);
  await start($);
  await cmd($, "");
  await clock.settle();
  const ui = await $.ui.mount({ ...PANE, surface: "terminal" });
  expect(await texts(ui)).toContain("mcp__claude_ai_Wardby__list_runs");
  await ui.unmount();
});

test("tool.list failing leaves the configured server", async ($, on) => {
  mock.clock(on, { now: NOW });
  engine(on);
  servers(on);
  on("tool.list", () => {
    throw new Error("no tools");
  });
  await start($);
  expect(await listed($)).toBe("* wardby (current)");
});

for (const surface of SURFACES) {
  test(`${surface}: server <name> switches, clears the old runs and names the new server in hints`, async ($, on) => {
    const clock = mock.clock(on, { now: NOW });
    engine(on);
    const fail: Record<string, string> = {};
    const s = servers(on, { fail });
    toolList(on, toolsOf("wardby", "wardby-stage"));
    await start($);
    await cmd($, "");
    await clock.settle();
    const ui = await $.ui.mount({ ...PANE, surface });
    expect(JSON.stringify(await ui.find({ key: "run-r1" }))).toContain("agent-of-wardby");
    fail["wardby-stage"] = "Claude Code auto mode refused it";
    const at = s.calls.length;
    expect(await cmd($, "server wardby-stage")).toBe("The wardby runs pane now uses wardby-stage.");
    await clock.settle();
    expect(new Set(s.calls.slice(at).map((c) => c.server))).toEqual(new Set(["wardby-stage"]));
    expect(await ui.find({ key: "run-r1" })).toBeUndefined();
    expect(await texts(ui)).toContain("mcp__wardby-stage__list_runs");
    await ui.unmount();
  });
}

test("an unknown name changes nothing; the current name clears nothing", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  engine(on);
  const s = servers(on);
  toolList(on, toolsOf("wardby", "wardby-stage"));
  await start($);
  await cmd($, "");
  await clock.settle();
  const at = s.calls.length;
  expect(await cmd($, "server nope")).toBe("No wardby server named nope. Available: wardby, wardby-stage.");
  expect(await cmd($, "server wardby")).toBe("The wardby runs pane already uses wardby.");
  await clock.settle();
  expect(s.calls.length).toBe(at);
  const ui = await $.ui.mount({ ...PANE, surface: "terminal" });
  expect(await ui.find({ key: "run-r1" })).toBeDefined();
  await ui.unmount();
});

/** What each held call needs on screen first, and what it leaves there when its late reply is not dropped. */
const LATE: {
  tool: string;
  act: (ui: any, surface: string, clock: any) => Promise<unknown>;
  before?: (ui: any, surface: string, clock: any) => Promise<unknown>;
  /** Opens the same id on the new server, before the late reply comes. */
  after?: (ui: any, surface: string) => Promise<unknown>;
}[] = [
  { tool: "list_runs", act: (ui) => ui.press({ key: "refresh" }) },
  { tool: "get_run", act: (ui, surface) => openRun(ui, surface), after: openRun },
  { tool: "get_run_steps", act: (ui, surface) => openRun(ui, surface), after: openRun },
  {
    tool: "get_run_text",
    before: (ui, surface) => openRun(ui, surface),
    act: (ui) => ui.press({ key: "expand" }),
    after: openRun,
  },
  {
    tool: "list_runs",
    act: async (ui, _s, clock) => {
      const typed = ui.input({ key: "filter-text", text: "old", kind: "change" });
      await clock.advance(700);
      return typed;
    },
  },
  { tool: "list_agent_links", act: (ui) => ui.press({ key: "tab-agents" }) },
  {
    tool: "get_agent",
    before: (ui) => ui.press({ key: "tab-agents" }),
    act: (ui) => ui.press({ key: "agent-d" }),
    after: (ui) => ui.press({ key: "agent-d" }),
  },
];

for (const surface of SURFACES) {
  for (const fails of [false, true]) {
    for (const [i, late] of LATE.entries()) {
      test(`${surface}: a late ${fails ? "failure" : "reply"} of the old server's ${late.tool} (${i}) is dropped`, async ($, on) => {
        const clock = mock.clock(on, { now: NOW });
        const toasts: string[] = [];
        engine(on, toasts);
        const s = servers(on);
        toolList(on, toolsOf("wardby", "wardby-stage"));
        await start($);
        await cmd($, "");
        await clock.settle();
        const ui = await $.ui.mount({ ...PANE, surface });
        await late.before?.(ui, surface, clock);
        await clock.settle();
        const held = s.hold("wardby", late.tool, fails);
        const acting = Promise.resolve(late.act(ui, surface, clock)).catch(() => {});
        await held.arrived;
        expect(await cmd($, "server wardby-stage")).toBe("The wardby runs pane now uses wardby-stage.");
        // The new server's own replies first, so a late one that is not dropped would be what stays.
        await clock.settle();
        await late.after?.(ui, surface);
        await clock.settle();
        held.release();
        await acting;
        await clock.settle();
        await clock.advance(1000);
        const shown =
          JSON.stringify(await ui.findAll({ type: "Text" })) + JSON.stringify(await ui.findAll({ type: "Markdown" }));
        expect(shown).not.toMatch(/of-?\s?wardby(?!-stage)/);
        expect(shown).not.toContain("late failure");
        expect(toasts).toEqual([]);
        await ui.unmount();
      });
    }
  }
}

test("A to B to A quickly: the first A's late reply is dropped", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  engine(on);
  const s = servers(on);
  toolList(on, toolsOf("wardby", "wardby-stage"));
  await start($);
  await cmd($, "");
  await clock.settle();
  const ui = await $.ui.mount({ ...PANE, surface: "terminal" });
  const held = s.hold("wardby", "list_runs", true);
  const pressed = ui.press({ key: "refresh" }).catch(() => {});
  await held.arrived;
  await cmd($, "server wardby-stage");
  await cmd($, "server wardby");
  held.release();
  await pressed;
  await clock.settle();
  expect(await texts(ui)).not.toContain("late failure");
  expect(JSON.stringify(await ui.find({ key: "run-r1" }))).toContain("agent-of-wardby");
  await ui.unmount();
});

test("the same run id finished on the other server raises no toast", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  const toasts: string[] = [];
  engine(on, toasts);
  servers(on, { status: { wardby: "running", "wardby-stage": "succeeded" } });
  toolList(on, toolsOf("wardby", "wardby-stage"));
  await start($);
  await cmd($, "");
  await clock.settle();
  await cmd($, "server wardby-stage");
  await clock.settle();
  expect(toasts).toEqual([]);
});

test("a switch while a refresh reads which run is open asks the new server for nothing of it", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  // The status line is set right before that read; nothing is drawn then, so the next read of `selected` is it.
  let isPolling = false;
  let isArmed = false;
  const statuses = { push: () => (isArmed = isPolling) } as unknown as unknown[];
  engine(on, [], statuses);
  let arrive = () => {};
  let release = () => {};
  const arrived = new Promise<void>((r) => (arrive = r));
  const gate = new Promise<void>((r) => (release = r));
  on("state.get", async (_, e, next) => {
    const value = await next(e);
    if (isArmed && e.key === "selected") {
      isPolling = isArmed = false;
      arrive();
      await gate;
    }
    return value;
  });
  const s = servers(on, { status: { wardby: "running", "wardby-stage": "running" } });
  toolList(on, toolsOf("wardby", "wardby-stage"));
  await start($);
  await cmd($, "");
  await clock.settle();
  const ui = await $.ui.mount({ ...PANE, surface: "terminal" });
  await openRun(ui, "terminal");
  await clock.settle();
  await ui.unmount();
  isPolling = true;
  const polling = clock.advance(15_000);
  await arrived;
  await cmd($, "server wardby-stage");
  release();
  await polling;
  await clock.settle();
  expect(s.calls.some((c) => c.server === "wardby-stage" && c.tool === "list_runs")).toBe(true);
  expect(s.calls.filter((c) => c.server === "wardby-stage" && c.tool === "get_run")).toEqual([]);
});

test("switching with the pane closed calls no server until it opens", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  engine(on);
  const s = servers(on);
  toolList(on, toolsOf("wardby", "wardby-stage"));
  await start($);
  await cmd($, "server wardby-stage");
  await clock.advance(120_000);
  expect(s.calls).toEqual([]);
  await cmd($, "");
  await clock.settle();
  expect(new Set(s.calls.map((c) => c.server))).toEqual(new Set(["wardby-stage"]));
});

for (const phase of ["running", "cloning"] as const) {
  test(`switching is refused while Continue locally is ${phase}`, async ($, on) => {
    const clock = mock.clock(on, { now: NOW });
    engine(on);
    const s = servers(on);
    toolList(on, toolsOf("wardby", "wardby-stage"));
    on("session.cwd", () => ({ value: "/home/me/code/wardby" }));
    on("fs.stat", () =>
      phase === "running" ? { value: { kind: "dir", size: 0, mtimeMs: 0, isLink: false } } : { deny: "no such folder" },
    );
    on("fs.list", () => ({ value: [] }));
    let finish = () => {};
    const gate = new Promise<void>((r) => (finish = r));
    let begun = () => {};
    const started = new Promise<void>((r) => (begun = r));
    on("process.run", async () => {
      begun();
      await gate;
      return { value: { exitCode: 1, stdout: "", stderr: "stopped" } };
    });
    await start($);
    await cmd($, "");
    await clock.settle();
    const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
    await openRun(ui, "desktop");
    await clock.settle();
    let pressed: Promise<unknown> = ui.press({ key: "continue-locally" }).catch(() => {});
    if (phase === "cloning") {
      await pressed;
      await clock.settle();
      pressed = ui.press({ key: "clone-repo" }).catch(() => {});
    }
    await started;
    expect(await cmd($, "server wardby-stage")).toBe("Finish or wait for Continue locally before switching servers.");
    expect(await listed($)).toBe("* wardby (current)\n  wardby-stage");
    finish();
    await pressed;
    await clock.settle();
    expect(s.calls.every((c) => c.server === "wardby")).toBe(true);
    await ui.unmount();
  });
}

for (const surface of SURFACES) {
  test(`${surface}: one server draws no switcher`, async ($, on) => {
    const clock = mock.clock(on, { now: NOW });
    engine(on);
    servers(on);
    toolList(on, toolsOf("wardby"));
    await start($);
    await cmd($, "");
    await clock.settle();
    const ui = await $.ui.mount({ ...PANE, surface });
    expect(await ui.find({ key: "server-wardby" })).toBeUndefined();
    expect(await ui.find({ key: "server-next" })).toBeUndefined();
    expect(await texts(ui)).not.toContain("Server:");
    await ui.unmount();
  });

  test(`${surface}: Refresh finds a server that appeared after the pane opened`, async ($, on) => {
    const clock = mock.clock(on, { now: NOW });
    engine(on);
    servers(on);
    const names = toolsOf("wardby");
    toolList(on, names);
    await start($);
    await cmd($, "");
    await clock.settle();
    const ui = await $.ui.mount({ ...PANE, surface });
    const key = surface === "desktop" ? "server-wardby-stage" : "server-next";
    expect(await ui.find({ key })).toBeUndefined();
    names.push(...toolsOf("wardby-stage"));
    await ui.press({ key: "refresh" });
    await clock.settle();
    expect(await ui.find({ key })).toBeDefined();
    await ui.unmount();
  });

  for (const open of ["run", "agent"] as const) {
    test(`${surface}: switching with a ${open} open draws the list, with no old detail`, async ($, on) => {
      const clock = mock.clock(on, { now: NOW });
      engine(on);
      servers(on);
      toolList(on, toolsOf("wardby", "wardby-stage"));
      await start($);
      await cmd($, "");
      await clock.settle();
      const ui = await $.ui.mount({ ...PANE, surface });
      if (open === "run") await openRun(ui, surface);
      else {
        await ui.press({ key: "tab-agents" });
        await clock.settle();
        await ui.press({ key: "agent-d" });
      }
      await clock.settle();
      const old = open === "run" ? "request of wardby" : "prompt of wardby";
      const drawn = async () =>
        JSON.stringify(await ui.findAll({ type: "Text" })) + JSON.stringify(await ui.findAll({ type: "Markdown" }));
      expect(await drawn()).toContain(old);
      await ui.press({ key: surface === "desktop" ? "server-wardby-stage" : "server-next" });
      await clock.settle();
      expect(await drawn()).not.toContain(old);
      expect(await ui.find({ key: open === "run" ? "run-r1" : "agent-d" })).toBeDefined();
      await ui.unmount();
    });
  }

  test(`${surface}: a switch refused during an import raises a toast`, async ($, on) => {
    const clock = mock.clock(on, { now: NOW });
    const toasts: string[] = [];
    engine(on, toasts);
    servers(on);
    toolList(on, toolsOf("wardby", "wardby-stage"));
    on("session.cwd", () => ({ value: "/home/me/code/wardby" }));
    on("fs.stat", () => ({ value: { kind: "dir", size: 0, mtimeMs: 0, isLink: false } }));
    let finish = () => {};
    const gate = new Promise<void>((r) => (finish = r));
    let begun = () => {};
    const started = new Promise<void>((r) => (begun = r));
    on("process.run", async () => {
      begun();
      await gate;
      return { value: { exitCode: 1, stdout: "", stderr: "stopped" } };
    });
    await start($);
    await cmd($, "");
    await clock.settle();
    const ui = await $.ui.mount({ ...PANE, surface });
    await openRun(ui, surface);
    await clock.settle();
    const pressed = ui.press({ key: "continue-locally" }).catch(() => {});
    await started;
    await ui.press({ key: surface === "desktop" ? "server-wardby-stage" : "server-next" });
    expect(toasts).toEqual(["Finish or wait for Continue locally before switching servers."]);
    finish();
    await pressed;
    await clock.settle();
    await ui.unmount();
  });
}

test("desktop: a button per server, the current one primary; pressing one switches", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  engine(on);
  servers(on);
  toolList(on, toolsOf("wardby", "wardby-stage"));
  await start($);
  await cmd($, "");
  await clock.settle();
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect((await ui.find({ key: "server-wardby" }))?.props.variant).toBe("primary");
  expect((await ui.find({ key: "server-wardby-stage" }))?.props.variant).toBe("secondary");
  await ui.press({ key: "server-wardby-stage" });
  await clock.settle();
  expect((await ui.find({ key: "server-wardby" }))?.props.variant).toBe("secondary");
  expect((await ui.find({ key: "server-wardby-stage" }))?.props.variant).toBe("primary");
  expect(JSON.stringify(await ui.find({ key: "run-r1" }))).toContain("agent-of-wardby-stage");
  await ui.unmount();
});

test("terminal: s goes to the next server and wraps round", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  engine(on);
  servers(on);
  toolList(on, toolsOf("wardby", "wardby-stage"));
  await start($);
  await cmd($, "");
  await clock.settle();
  const ui = await $.ui.mount({ ...PANE, surface: "terminal" });
  expect((await ui.find({ key: "server-next" }))?.props.hotkey).toBe("s");
  expect(await texts(ui)).toContain("Server:");
  expect(await texts(ui)).toContain("[wardby]");
  await ui.press({ key: "server-next" });
  await clock.settle();
  expect(await texts(ui)).toContain("[wardby-stage]");
  expect(JSON.stringify(await ui.find({ key: "run-r1" }))).toContain("agent-of-wardby-stage");
  await ui.press({ key: "server-next" });
  await clock.settle();
  expect(await texts(ui)).toContain("[wardby]");
  await ui.unmount();
});

/** Which server a newly opened pane calls, with `stored` in the plugin's store and the session in `cwd`. */
async function opened($: Engine, on: On, stored: Record<string, unknown>, cwd = "/w") {
  const clock = mock.clock(on, { now: NOW });
  engine(on);
  const s = servers(on);
  toolList(on, toolsOf("wardby", "wardby-stage"));
  mock.store(on, stored);
  on("session.cwd", () => ({ value: cwd }));
  await start($);
  await cmd($, "");
  await clock.settle();
  return [...new Set(s.calls.map((c) => c.server))];
}

test("the choice saved for this folder is used", async ($, on) => {
  expect(await opened($, on, { "server:/w": { server: "wardby-stage", setting: "wardby" } })).toEqual(["wardby-stage"]);
});

test("another folder's choice is not used", async ($, on) => {
  expect(await opened($, on, { "server:/other": { server: "wardby-stage", setting: "wardby" } })).toEqual(["wardby"]);
});

test("a choice made under another setting is ignored", async ($, on) => {
  expect(await opened($, on, { "server:/w": { server: "wardby-stage", setting: "wardby-old" } })).toEqual(["wardby"]);
});

for (const bad of ["wardby-stage", { server: 3, setting: "wardby" }, { server: "", setting: "wardby" }, null]) {
  test(`a malformed saved choice counts as none: ${JSON.stringify(bad)}`, async ($, on) => {
    expect(await opened($, on, { "server:/w": bad })).toEqual(["wardby"]);
  });
}

test("a switch saves the folder, the server and the setting, nothing else", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  engine(on);
  servers(on);
  toolList(on, toolsOf("wardby", "wardby-stage"));
  on("session.cwd", () => ({ value: "/w" }));
  const saved: unknown[] = [];
  on("store.get", () => ({ value: undefined }));
  on("store.set", (_, e) => {
    saved.push([e.key, e.value]);
    return { value: {} } as never;
  });
  await start($);
  await cmd($, "server wardby-stage");
  await clock.settle();
  expect(saved).toEqual([["server:/w", { server: "wardby-stage", setting: "wardby-mcp" }]]);
});

test("a saved server that fails stays current with its error, and no other server is called", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  engine(on);
  const s = servers(on, { fail: { "wardby-stage": "Server not connected" } });
  toolList(on, toolsOf("wardby"));
  mock.store(on, { "server:/w": { server: "wardby-stage", setting: "wardby" } });
  on("session.cwd", () => ({ value: "/w" }));
  await start($);
  await cmd($, "");
  await clock.settle();
  const ui = await $.ui.mount({ ...PANE, surface: "terminal" });
  expect(await texts(ui)).toContain("Server not connected");
  expect(await texts(ui)).toContain("[wardby-stage]");
  expect(new Set(s.calls.map((c) => c.server))).toEqual(new Set(["wardby-stage"]));
  await ui.unmount();
});

test("the store failing leaves the configured server, and a switch still happens", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  engine(on);
  servers(on);
  toolList(on, toolsOf("wardby", "wardby-stage"));
  on("session.cwd", () => ({ value: "/w" }));
  on("store.get", () => ({ deny: "no store" }));
  on("store.set", () => ({ deny: "no store" }));
  await start($);
  expect(await listed($)).toBe("* wardby (current)\n  wardby-stage");
  expect(await cmd($, "server wardby-stage")).toBe("The wardby runs pane now uses wardby-stage.");
  await clock.settle();
  expect(await listed($)).toBe("  wardby\n* wardby-stage (current)");
});

/** Everything the pane draws, as text. */
const drawnIn = async (ui: { findAll: (q: { type: string }) => Promise<unknown[]> }) =>
  JSON.stringify(await Promise.all(["Text", "Markdown", "Button"].map((type) => ui.findAll({ type }))));
const OF_WARDBY = /of-?\s?wardby(?!-stage)/;

for (const tool of ["get_run", "get_run_steps", "list_agent_links", "get_agent", "list_runs"]) {
  test(`nothing of the old server is drawn while the new server's ${tool} is awaited`, async ($, on) => {
    const clock = mock.clock(on, { now: NOW });
    engine(on);
    const s = servers(on);
    toolList(on, toolsOf("wardby", "wardby-stage"));
    await start($);
    await cmd($, "");
    await clock.settle();
    const ui = await $.ui.mount({ ...PANE, surface: "terminal" });
    const isAgents = tool === "list_agent_links" || tool === "get_agent";
    if (tool === "list_runs") await ui.input({ key: "filter-text", text: "old", kind: "change" });
    else if (isAgents) await ui.press({ key: "tab-agents" });
    else await openRun(ui, "terminal");
    await clock.advance(1000);
    if (tool === "get_agent") await ui.press({ key: "agent-d" });
    await clock.settle();
    expect(await drawnIn(ui)).toMatch(OF_WARDBY);
    const held = s.hold("wardby-stage", tool);
    await cmd($, "server wardby-stage");
    await clock.settle();
    let acting: Promise<unknown> = Promise.resolve();
    if (tool === "get_agent") acting = ui.press({ key: "agent-d" }).catch(() => {});
    else if (!isAgents && tool !== "list_runs") acting = openRun(ui, "terminal").catch(() => {});
    await held.arrived;
    expect(await drawnIn(ui)).not.toMatch(OF_WARDBY);
    held.release();
    await acting;
    await clock.settle();
    expect(await drawnIn(ui)).not.toMatch(OF_WARDBY);
    await ui.unmount();
  });
}

test("the old server's error and status line go with it", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  const statuses: unknown[] = [];
  engine(on, [], statuses);
  const fail: Record<string, string> = {};
  const s = servers(on, { status: { wardby: "running" }, fail });
  toolList(on, toolsOf("wardby", "wardby-stage"));
  await start($);
  await cmd($, "");
  await clock.settle();
  expect(statuses.at(-1)).toBe("wardby: 1 running");
  const ui = await $.ui.mount({ ...PANE, surface: "terminal" });
  fail.wardby = "broken wardby";
  await ui.press({ key: "refresh" });
  await clock.settle();
  expect(await texts(ui)).toContain("broken wardby");
  const held = s.hold("wardby-stage", "list_runs");
  await cmd($, "server wardby-stage");
  await held.arrived;
  expect(await texts(ui)).not.toContain("broken wardby");
  expect(statuses.at(-1)).toBeUndefined();
  held.release();
  await clock.settle();
  await ui.unmount();
});

test("a failed import's outcome is not drawn on the same run of the new server", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  engine(on);
  servers(on);
  toolList(on, toolsOf("wardby", "wardby-stage"));
  on("session.cwd", () => ({ value: "/home/me/code/wardby" }));
  on("fs.stat", () => ({ value: { kind: "dir", size: 0, mtimeMs: 0, isLink: false } }));
  on("process.run", () => ({ value: { exitCode: 1, stdout: "", stderr: "import broke" } }));
  await start($);
  await cmd($, "");
  await clock.settle();
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  await openRun(ui, "desktop");
  await clock.settle();
  await ui.press({ key: "continue-locally" });
  await clock.settle();
  expect(await drawnIn(ui)).toContain("import broke");
  await cmd($, "server wardby-stage");
  await clock.settle();
  await openRun(ui, "desktop");
  await clock.settle();
  expect(await drawnIn(ui)).not.toContain("import broke");
  await ui.unmount();
});

for (const closed of [false, true]) {
  test(`a kept filter searches the new server ${closed ? "when a closed pane opens" : "at once"}`, async ($, on) => {
    const clock = mock.clock(on, { now: NOW });
    engine(on);
    on("ui.close", () => ({ value: {} }) as never);
    const s = servers(on);
    toolList(on, toolsOf("wardby", "wardby-stage"));
    await start($);
    await cmd($, "");
    await clock.settle();
    const ui = await $.ui.mount({ ...PANE, surface: "terminal" });
    const typed = ui.input({ key: "filter-text", text: "old", kind: "change" });
    await clock.advance(1000);
    await typed;
    if (closed) {
      await ui.unmount();
      await cmd($, "close");
    }
    await cmd($, "server wardby-stage");
    if (closed) {
      await clock.advance(1000);
      expect(s.calls.filter((c) => c.server === "wardby-stage")).toEqual([]);
      await cmd($, "");
    }
    await clock.advance(1000);
    expect(s.calls.some((c) => c.server === "wardby-stage" && c.query === "old")).toBe(true);
    if (!closed) await ui.unmount();
  });
}

test("two switches at once end on the second, with its data", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  engine(on);
  servers(on);
  toolList(on, toolsOf("wardby", "wardby-stage", "wardby-two"));
  await start($);
  await cmd($, "");
  await clock.settle();
  const [one, two] = await Promise.all([cmd($, "server wardby-stage"), cmd($, "server wardby-two")]);
  expect([one, two]).toEqual([
    "The wardby runs pane now uses wardby-stage.",
    "The wardby runs pane now uses wardby-two.",
  ]);
  await clock.settle();
  const ui = await $.ui.mount({ ...PANE, surface: "terminal" });
  expect(await texts(ui)).toContain("[wardby-two]");
  expect(JSON.stringify(await ui.find({ key: "run-r1" }))).toContain("agent-of-wardby-two");
  await ui.unmount();
});

test("the command takes the tool-name spelling too", { options: { server: "claude.ai Wardby" } }, async ($, on) => {
  mock.clock(on, { now: NOW });
  engine(on);
  servers(on);
  toolList(on, toolsOf("wardby"));
  await start($);
  expect(await cmd($, "server claude_ai_Wardby")).toBe("The wardby runs pane already uses claude.ai Wardby.");
});

test("another session's saved choice never moves a pane that is in use, when session.start runs again", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  const toasts: string[] = [];
  engine(on, toasts);
  const s = servers(on, { status: { wardby: "running", "wardby-stage": "succeeded" } });
  toolList(on, toolsOf("wardby", "wardby-stage"));
  on("session.cwd", () => ({ value: "/w" }));
  let saved: unknown;
  on("store.get", () => ({ value: saved }) as never);
  await start($);
  await cmd($, "");
  await clock.settle();
  saved = { server: "wardby-stage", setting: "wardby" };
  await start($);
  await clock.advance(70_000);
  expect(new Set(s.calls.map((c) => c.server))).toEqual(new Set(["wardby"]));
  expect(toasts).toEqual([]);
  expect(await listed($)).toBe("* wardby (current)\n  wardby-stage");
});

test("the session's choice stays when session.start runs again and nothing is saved", async ($, on) => {
  const clock = mock.clock(on, { now: NOW });
  engine(on);
  servers(on);
  toolList(on, toolsOf("wardby", "wardby-stage"));
  on("store.get", () => ({ value: undefined }) as never);
  await start($);
  await cmd($, "server wardby-stage");
  await start($);
  await clock.settle();
  expect(await listed($)).toBe("  wardby\n* wardby-stage (current)");
});

/** A reload: the state the session holds names another server in use than the one this start resolves. */
async function reloaded($: Engine, on: On, held: { server: string; setting: string }) {
  const clock = mock.clock(on, { now: NOW });
  engine(on);
  const fail: Record<string, string> = {};
  const s = servers(on, { fail });
  toolList(on, toolsOf("wardby", "wardby-stage"));
  // Answered once each: the start reads what the session holds, and then writes for real.
  const seeded = new Map<string, string>();
  const once = (key: string) => {
    const value = seeded.get(key);
    seeded.delete(key);
    return value;
  };
  on("state.get", { plugin: "wardby", key: "server" }, (_, e, next) => {
    const value = once("server");
    return value === undefined ? next(e) : ({ value: { value, version: 1 } } as never);
  });
  on("state.get", { plugin: "wardby", key: "serverSetting" }, (_, e, next) => {
    const value = once("serverSetting");
    return value === undefined ? next(e) : ({ value: { value, version: 1 } } as never);
  });
  await start($);
  await cmd($, "");
  await clock.settle();
  seeded.set("server", held.server);
  seeded.set("serverSetting", held.setting);
  fail.wardby = "down";
  fail["wardby-stage"] = "down";
  const at = s.calls.length;
  await start($);
  await clock.advance(120_000);
  const ui = await $.ui.mount({ ...PANE, surface: "terminal" });
  const row = await ui.find({ key: "run-r1" });
  await ui.unmount();
  return { row, called: [...new Set(s.calls.slice(at).map((c) => c.server))] };
}

test("a reload under a changed setting starts on the setting, with the old server's data cleared", async ($, on) => {
  const { row, called } = await reloaded($, on, { server: "wardby-stage", setting: "wardby-stage" });
  expect(row).toBeUndefined();
  expect(called).toEqual(["wardby"]);
});

test("a reload under the same setting stays on the server in use, keeping its data", async ($, on) => {
  const { row, called } = await reloaded($, on, { server: "wardby-stage", setting: "wardby" });
  expect(row).toBeDefined();
  expect(called).toEqual(["wardby-stage"]);
});
