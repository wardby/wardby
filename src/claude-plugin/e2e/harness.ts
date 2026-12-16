import { spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import pg from "pg";
import { serveFakeModel, type FakeModelServer, type Rule } from "./fake-model.js";

export const REPO_ROOT = resolve(import.meta.dirname, "../../..");
export const PLUGIN_DIR = join(REPO_ROOT, "plugins/claude-code");

/** The fake key `claude` is given; the seeded config approves it so no prompt asks about it. */
const FAKE_API_KEY = "sk-ant-api03-plugin-e2e-not-a-real-key-0000000000000000000000";

const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * What the tests need from the environment, set by the project's global setup: the admin connection to Postgres,
 * the migrated template database to clone, and the installed `claude` binaries by version.
 */
export function e2eEnvironment(): { adminUrl: string; template: string; bins: Record<string, string> } | undefined {
  const adminUrl = process.env.WARDBY_E2E_DATABASE_URL;
  const template = process.env.WARDBY_E2E_TEMPLATE_DB;
  const bins = process.env.WARDBY_E2E_BINS;
  if (!adminUrl || !template || !bins) return undefined;
  return { adminUrl, template, bins: JSON.parse(bins) as Record<string, string> };
}

type Terminal = {
  write(text: string): void;
  onData(listener: (chunk: string) => void): void;
  onExit(listener: () => void): void;
  /** Signals the program this terminal started, and what it spawned. */
  kill(signal: "SIGTERM" | "SIGKILL"): void;
};

/** The part of node-pty's API the macOS terminal uses (node-pty is loaded at run time, not a dependency). */
type NodePty = {
  spawn(
    file: string,
    args: string[],
    options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> },
  ): {
    write(data: string): void;
    onData(listener: (data: string) => void): unknown;
    onExit(listener: () => void): unknown;
    kill(signal?: string): void;
  };
};

type TerminalOptions = { file: string; args: string[]; cwd: string; env: Record<string, string> };

/**
 * A program on a pseudo-terminal. Linux uses script(1), which every CI image has and which accepts a pipe as
 * input. macOS's script(1) refuses a pipe ("tcgetattr/ioctl: Operation not supported on socket"), so there the
 * prebuilt node-pty is used. It is not a dependency of this package (on Linux `npm ci` would compile it, which
 * needs a compiler): the global setup installs it into the test cache on macOS and names it in WARDBY_E2E_NODE_PTY.
 */
async function openTerminal(options: TerminalOptions): Promise<Terminal> {
  if (process.platform === "darwin") {
    const dir = process.env.WARDBY_E2E_NODE_PTY;
    if (!dir) throw new Error("WARDBY_E2E_NODE_PTY is not set: the plugin-e2e global setup installs node-pty on macOS");
    const pty = createRequire(join(dir, "package.json"))("node-pty") as NodePty;
    // Some installs leave the prebuilt helper without the execute bit; spawning then fails ("posix_spawnp failed").
    const prebuilds = join(dir, "node_modules", "node-pty", "prebuilds");
    for (const dir of readdirSync(prebuilds)) {
      const helper = join(prebuilds, dir, "spawn-helper");
      if (existsSync(helper)) chmodSync(helper, 0o755);
    }
    const term = pty.spawn(options.file, options.args, {
      name: "xterm-256color",
      cols: 120,
      rows: 40,
      cwd: options.cwd,
      env: options.env,
    });
    return {
      write: (text) => term.write(text),
      onData: (listener) => void term.onData(listener),
      onExit: (listener) => void term.onExit(listener),
      kill: (signal) => {
        try {
          term.kill(signal);
        } catch {
          // already gone
        }
      },
    };
  }
  const inner = `stty cols 120 rows 40; exec ${[options.file, ...options.args].map(quote).join(" ")}`;
  const child = spawn("script", ["-qefc", `sh -c ${quote(inner)}`, "/dev/null"], {
    cwd: options.cwd,
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
    env: options.env,
  });
  return {
    write: (text) => void child.stdin.write(text),
    onData: (listener) => {
      child.stdout.on("data", (chunk: Buffer) => listener(chunk.toString("utf8")));
      child.stderr.on("data", (chunk: Buffer) => listener(chunk.toString("utf8")));
      child.on("error", (error) => listener(`\n[script failed: ${error.message}]`));
    },
    onExit: (listener) => void child.on("close", listener),
    kill: (signal) => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, signal);
      } catch {
        // already gone
      }
    },
  };
}

export function withDatabase(url: string, name: string): string {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.toString();
}

let databaseCounter = 0;
let sessionCounter = 0;

export type Session = {
  /** The folder `claude` opened. */
  workspace: string;
  version: string;
  model: FakeModelServer;
  /** A client on the database the session's server uses (a clone of the migrated template). */
  db: pg.Client;
  databaseUrl: string;
  /** Everything the terminal printed so far, escape codes removed. */
  output(): string;
  /** The terminal output with all whitespace removed: the screen drops spaces, so match on this. */
  compact(): string;
  /** How many turns Claude has finished (its Stop hook ran): a prompt sent before the last turn ends is queued. */
  turnsEnded(): number;
  /** Waits for the Wardby server to list its tools, then types /wardby-sync on and waits for the plugin to say so. */
  syncOn(): Promise<void>;
  /** Waits until the Wardby server has listed its tools to `claude`. */
  serverReady(): Promise<void>;
  /** Types into the terminal; add "\r" to press Return. */
  send(text: string): void;
  /** Calls a Wardby tool as someone else would, through a second `wardby mcp` on the same database. */
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  /** Polls `read` until it returns a value; fails with the terminal output so far. */
  waitFor<T>(
    what: string,
    read: () => Promise<T | undefined | false> | T | undefined | false,
    timeoutMs?: number,
  ): Promise<T>;
  /** Types /exit and waits for `claude` to end, as a person closing the session would. */
  exit(): Promise<void>;
  /** Stops `claude` (what this session started) and everything it spawned; the first session also removes the files. */
  stop(): Promise<void>;
};

export type SessionOptions = {
  version: string;
  bin: string;
  rules: Rule[];
  /** A session already running: this one opens the same folder, Claude Code settings and database. */
  join?: Session;
  /** "wardby" (default): the real `wardby mcp`. "stub": an MCP server that is not Wardby and offers one tool. */
  server?: "wardby" | "stub";
};

// "Move the cursor right": the screen draws a space this way, so it is replaced by one before the rest go.
// eslint-disable-next-line no-control-regex
const CURSOR_RIGHT = /\u001b\[\d*C/g;
// Terminal escape sequences, which are control characters by definition.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)|\u001b[()][A-Z0-9]|\r/g;

type Shared = { root: string; workspace: string; config: string; databaseName: string; databaseUrl: string };
const shared = new WeakMap<Session, Shared>();

function mcpCommand(relay: string, server: "wardby" | "stub", stub: string): { command: string; args: string[] } {
  const program =
    server === "stub"
      ? [process.execPath, stub]
      : [
          join(REPO_ROOT, "node_modules/.bin/tsx"),
          "--conditions=wardby-source",
          join(REPO_ROOT, "src/wardby-bin.ts"),
          "mcp",
        ];
  return { command: process.execPath, args: [relay, ...program] };
}

/** An MCP server that is not Wardby: it answers initialize and tools/list, with one tool named "echo". */
const STUB_SERVER = `import { createInterface } from "node:readline";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1" } } });
  } else if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "echo", description: "Echoes", inputSchema: { type: "object", properties: {} } }] } });
  } else if (message.id !== undefined) {
    send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not found" } });
  }
});
`;

const serverEnv = (root: string, databaseUrl: string): Record<string, string> => ({
  MCP_TRANSPORT: "stdio",
  DATABASE_URL: databaseUrl,
  SECRET_APP_KEY: "a".repeat(64),
  // The server refuses to start with no model credentials; it never calls a model here.
  ANTHROPIC_API_KEY: FAKE_API_KEY,
  WARDBY_PROJECT_DIR: join(root, "wardby-project"),
  LOG_LEVEL: "warn",
});

/**
 * Starts one real `claude` in a pseudo-terminal, as a person would: with the plugin loaded from this checkout,
 * a real `wardby mcp` (stdio) on a database of its own, and a fake model. The pty makes the session attended, so
 * it can lead the sync. Nothing here touches the developer's Claude Code settings.
 */
export async function startSession(options: SessionOptions): Promise<Session> {
  const env = e2eEnvironment();
  if (!env) throw new Error("plugin-e2e environment is not set: run through the plugin-e2e project");
  const parent = options.join ? shared.get(options.join) : undefined;
  if (options.join && !parent) throw new Error("join: that session was not started by startSession");
  const id = ++sessionCounter;

  let root: string;
  let workspace: string;
  let config: string;
  let databaseName: string;
  let databaseUrl: string;
  if (parent) {
    ({ root, workspace, config, databaseName, databaseUrl } = parent);
  } else {
    // The real path: claude keys its trust and project settings by it, and macOS temp folders are symlinks.
    root = realpathSync(mkdtempSync(join(tmpdir(), "wardby-plugin-e2e-")));
    workspace = join(root, "workspace");
    config = join(root, "claude-config");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(config, { recursive: true });
    // A database of its own, cloned from the migrated template.
    databaseName = `${new URL(env.adminUrl).pathname.slice(1)}_pe2e_${process.pid}_${++databaseCounter}`;
    const admin = new pg.Client({ connectionString: env.adminUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE "${databaseName}" TEMPLATE "${env.template}"`);
    } finally {
      await admin.end();
    }
    databaseUrl = withDatabase(env.adminUrl, databaseName);
  }
  const home = join(root, `home-${id}`);
  mkdirSync(home, { recursive: true });
  const db = new pg.Client({ connectionString: databaseUrl });
  // A client of a database the first session drops while stopping must not crash the run.
  db.on("error", () => {});
  await db.connect();
  const model = await serveFakeModel(options.rules);

  // The relay between `claude` and `wardby mcp` passes the protocol through unchanged and drops a marker file
  // once the server has answered tools/list: that is how the test knows `claude`, and so the plugin, can see the
  // server's tools. The marker's path comes from the session's environment.
  const marker = join(root, `mcp-ready-${id}`);
  const stops = join(root, `turns-ended-${id}`);
  const relay = join(root, "mcp-relay.mjs");
  const stub = join(root, "stub-server.mjs");
  if (!parent) {
    writeFileSync(stub, STUB_SERVER);
    writeFileSync(
      relay,
      `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const child = spawn(process.argv[2], process.argv.slice(3), { stdio: ["pipe", "pipe", "inherit"] });
process.stdin.pipe(child.stdin);
let buffer = "";
child.stdout.on("data", (chunk) => {
  process.stdout.write(chunk);
  buffer += chunk.toString("utf8");
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) if (line.includes('"tools":[')) writeFileSync(process.env.WARDBY_E2E_MARKER, "ready");
});
child.on("exit", (code) => process.exit(code ?? 0));
`,
    );
    writeFileSync(
      join(workspace, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          "wardby-mcp": {
            ...mcpCommand(relay, options.server ?? "wardby", stub),
            env: { ...serverEnv(root, databaseUrl), WARDBY_E2E_MARKER: "${WARDBY_E2E_MARKER}" },
          },
        },
      }),
    );
    mkdirSync(join(workspace, ".claude"), { recursive: true });
    writeFileSync(
      join(workspace, ".claude/settings.local.json"),
      JSON.stringify({
        enableAllProjectMcpServers: true,
        // Each finished turn adds a line to the session's own file (its path is in the session's environment).
        hooks: { Stop: [{ hooks: [{ type: "command", command: 'echo stop >> "$WARDBY_E2E_STOPS"' }] }] },
        // Not auto mode: that asks a model whether each tool call is safe, and the fake model is not one.
        permissions: { defaultMode: "default", allow: ["Write", "Edit", "Read", "Bash", "mcp__wardby-mcp"] },
      }),
    );
    // No first-run prompt: onboarding done, the fake key approved, the folder trusted.
    writeFileSync(
      join(config, ".claude.json"),
      JSON.stringify({
        hasCompletedOnboarding: true,
        customApiKeyResponses: { approved: [FAKE_API_KEY.slice(-20)], rejected: [] },
        projects: {
          [workspace]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true, allowedTools: [] },
        },
      }),
    );
  }

  // Claude Code writes generated types and a tsconfig into a plugin folder it loads, so each session loads a copy.
  const plugin = join(root, `plugin-${id}`);
  cpSync(PLUGIN_DIR, plugin, {
    recursive: true,
    filter: (source) => !["tests", "tsconfig.json", ".claude-plugin/types"].includes(relative(PLUGIN_DIR, source)),
  });
  const terminal = await openTerminal({
    file: options.bin,
    args: ["--plugin-dir", plugin],
    cwd: workspace,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      TERM: "xterm-256color",
      LANG: "C.UTF-8",
      TMPDIR: process.env.TMPDIR ?? tmpdir(),
      CLAUDE_CONFIG_DIR: config,
      ANTHROPIC_BASE_URL: model.url,
      ANTHROPIC_API_KEY: FAKE_API_KEY,
      DISABLE_AUTOUPDATER: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      WARDBY_E2E_MARKER: marker,
      WARDBY_E2E_STOPS: stops,
    },
  });
  let raw = "";
  terminal.onData((chunk) => (raw += chunk));
  let exited = false;
  terminal.onExit(() => (exited = true));

  const output = () => raw.replace(CURSOR_RIGHT, " ").replace(ANSI, "");
  let client:
    | {
        callTool(request: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
        close(): Promise<void>;
      }
    | undefined;
  const session: Session = {
    workspace,
    version: options.version,
    model,
    db,
    databaseUrl,
    output,
    compact: () => output().replace(/\s+/g, ""),
    turnsEnded: () => (existsSync(stops) ? readFileSync(stops, "utf8").split("\n").filter(Boolean).length : 0),
    serverReady: async () => {
      await session.waitFor("the Wardby server to list its tools", () => existsSync(marker), 90_000);
    },
    async syncOn() {
      // The server connects some seconds after the screen is up; /wardby-sync on before that names another server.
      await session.serverReady();
      await new Promise((done) => setTimeout(done, 1000));
      const seen = session.compact().length;
      session.send("/wardby-sync on\r");
      await session.waitFor("sync to turn on", () => session.compact().slice(seen).includes("Markdownsyncison"));
      if (!session.compact().slice(seen).includes("Wardbyserverwardby-mcp")) {
        throw new Error(`sync went to another server than wardby-mcp:\n${session.output().slice(-1500)}`);
      }
    },
    send: (text) => terminal.write(text),
    async callTool(name, args) {
      if (!client) {
        const { Client } = await import("@modelcontextprotocol/client");
        const { StdioClientTransport } = await import("@modelcontextprotocol/client/stdio");
        const second = new Client({ name: "plugin-e2e", version: "1" });
        await second.connect(
          new StdioClientTransport({
            command: join(REPO_ROOT, "node_modules/.bin/tsx"),
            args: ["--conditions=wardby-source", join(REPO_ROOT, "src/wardby-bin.ts"), "mcp"],
            env: { PATH: process.env.PATH ?? "", HOME: home, ...serverEnv(root, databaseUrl) },
          }),
        );
        client = {
          callTool: (request) => second.callTool(request),
          close: () => second.close(),
        };
      }
      const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content?: unknown };
      if (result.isError) throw new Error(`${name} failed: ${JSON.stringify(result.content)}`);
      return result;
    },
    async waitFor(what, read, timeoutMs = 60_000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const found = await read();
        if (found) return found;
        if (Date.now() > deadline || exited) {
          throw new Error(
            `claude ${options.version}: gave up waiting for ${what}${exited ? " (claude exited)" : ""}.\n` +
              `Model rules fired: ${JSON.stringify(model.model.fired())}\nTerminal output:\n${output().slice(-4000)}`,
          );
        }
        await new Promise((done) => setTimeout(done, 200));
      }
    },
    async exit() {
      terminal.write("/exit\r");
      await session.waitFor("claude to exit", () => exited, 30_000);
    },
    async stop() {
      if (!exited) {
        terminal.kill("SIGTERM");
        await new Promise((done) => setTimeout(done, 500));
        if (!exited) terminal.kill("SIGKILL");
      }
      await client?.close().catch(() => {});
      await db.end().catch(() => {});
      await model.close();
      if (parent) return;
      const dropper = new pg.Client({ connectionString: env.adminUrl });
      await dropper.connect();
      try {
        await dropper.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      } finally {
        await dropper.end();
      }
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    },
  };
  shared.set(session, { root, workspace, config, databaseName, databaseUrl });
  return session;
}
