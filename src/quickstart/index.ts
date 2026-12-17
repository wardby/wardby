import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { createServer } from "node:net";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import {
  composeProjectName,
  defaultModel,
  ensureWardbyIgnored,
  generatedSecret,
  providerKeyName,
  quickstartPaths,
  readQuickstartEnv,
  readQuickstartState,
  resolveProjectDir,
  writeQuickstartEnv,
  writeQuickstartState,
  type McpClient,
  type QuickstartPaths,
  type QuickstartProvider,
  type QuickstartState,
} from "./config.js";
import { codingStep, quickstartComposeFiles, type CodingDeps, type CodingStepOptions } from "./coding.js";
import { prismaCatalogImages, prismaLocalAgents, prismaSeedCodingAgents } from "./coding-db.js";
import { codingDoctorLines } from "./coding-doctor.js";
import { recordPromptVersion } from "../core/agent-prompt-versions.js";
import { baseImageLine, resolveQuickstartImages } from "./images.js";
import { scenarioMenuLines } from "./scenarios.js";
import { parseStarterChoice } from "./starter-services.js";
import {
  FETCH_NOTICE,
  migrateFailureReason,
  prismaMigrateInvocation,
  REGISTRY_FAILURE_MESSAGE,
  runPrismaMigrateInvocation,
} from "./migrate.js";
import { liveAgentWhere } from "../core/live-agent.js";

const packageRoot = fileURLToPath(new URL("../../", import.meta.url));
const wardbyBin = join(packageRoot, "bin/wardby.js");
const packageJson = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as { version: string };
const DEMO_AGENT = "hello-wardby";
const DEMO_PROMPT =
  "You are the Wardby quickstart agent. Reply with a short greeting, then explain in one sentence that Wardby admitted this run against an explicit maximum budget. Do not call tools.";

interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

function runCommand(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; inherit?: boolean } = {},
): CommandResult {
  const spawnOptions: SpawnSyncOptionsWithStringEncoding = {
    cwd: options.cwd,
    env: options.env,
    encoding: "utf8",
    stdio: options.inherit ? "inherit" : "pipe",
  };
  const result = spawnSync(command, args, spawnOptions);
  if (result.error) {
    return { status: 1, stdout: result.stdout ?? "", stderr: result.error.message };
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function commandFailure(label: string, result: CommandResult): never {
  const detail = (result.stderr || result.stdout).trim();
  throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
}

function runtimeEnv(paths: QuickstartPaths, values = readQuickstartEnv(paths)): NodeJS.ProcessEnv {
  return { ...process.env, ...values, WARDBY_PROJECT_DIR: paths.projectDir };
}

/** The coding proxy's compose file joins once the coding step configured it, so ps/logs/down cover it too. */
function composeArgs(paths: QuickstartPaths, state: QuickstartState, args: string[]): string[] {
  const files = quickstartComposeFiles(packageRoot, readQuickstartEnv(paths)).flatMap((file) => ["--file", file]);
  return ["compose", "--project-name", state.composeProject, "--env-file", paths.envFile, ...files, ...args];
}

function runCompose(
  paths: QuickstartPaths,
  state: QuickstartState,
  args: string[],
  options: { inherit?: boolean } = {},
): CommandResult {
  return runCommand("docker", composeArgs(paths, state, args), {
    cwd: paths.projectDir,
    env: runtimeEnv(paths),
    inherit: options.inherit,
  });
}

function nodeMajor(): number {
  return Number(process.versions.node.split(".")[0]);
}

function assertPrerequisites(): void {
  if (nodeMajor() < 24) throw new Error(`Node.js 24 or newer is required; found ${process.versions.node}.`);
  const docker = runCommand("docker", ["--version"]);
  if (docker.status !== 0) throw new Error("Docker is not installed or is not on PATH.");
  const compose = runCommand("docker", ["compose", "version"]);
  if (compose.status !== 0) throw new Error("Docker Compose v2 is required (`docker compose`).");
  const daemon = runCommand("docker", ["info"]);
  if (daemon.status !== 0) throw new Error("Docker is installed but its daemon is not available.");
}

async function portAvailable(port: number): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const server = createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.listen({ host: "0.0.0.0", port }, () => server.close(() => resolve(true)));
  });
}

async function selectPostgresPort(firstPort = 55432): Promise<number> {
  for (let port = firstPort; port <= 55532; port += 1) {
    if (await portAvailable(port)) return port;
  }
  throw new Error("No available local port was found between 55432 and 55532.");
}

async function startPostgres(
  paths: QuickstartPaths,
  state: QuickstartState,
  config: Record<string, string>,
): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const up = runCompose(paths, state, ["up", "--detach", "--wait", "--wait-timeout", "90", "postgres"]);
    if (up.status === 0) return;

    const output = `${up.stderr}\n${up.stdout}`;
    if (!/port is already allocated|address already in use|bind for .* failed/i.test(output)) {
      commandFailure("PostgreSQL startup", up);
    }

    // Docker Desktop's port forwarder is not always visible to a host socket
    // probe. Clean up the failed container and converge on the next port.
    runCompose(paths, state, ["down"]);
    state.postgresPort = await selectPostgresPort(state.postgresPort + 1);
    config.WARDBY_POSTGRES_PORT = String(state.postgresPort);
    config.DATABASE_URL = databaseUrl(config, state.postgresPort);
    writeQuickstartEnv(paths, config);
    writeQuickstartState(paths, state);
    console.log(`! Port was occupied; retrying PostgreSQL on ${state.postgresPort}`);
  }
  throw new Error("PostgreSQL startup could not find a usable port after 10 attempts.");
}

function databaseUrl(config: Record<string, string>, port: number): string {
  const user = encodeURIComponent(config.WARDBY_POSTGRES_USER);
  const password = encodeURIComponent(config.WARDBY_POSTGRES_PASSWORD);
  const database = encodeURIComponent(config.WARDBY_POSTGRES_DB);
  return `postgresql://${user}:${password}@127.0.0.1:${port}/${database}`;
}

async function promptLine(question: string, fallback?: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await terminal.question(question)).trim();
    return answer || fallback || "";
  } finally {
    terminal.close();
  }
}

async function promptYesNo(question: string, defaultYes: boolean): Promise<boolean> {
  const suffix = defaultYes ? " [Y/n] " : " [y/N] ";
  const answer = (await promptLine(`${question}${suffix}`)).toLowerCase();
  if (!answer) return defaultYes;
  return answer === "y" || answer === "yes";
}

async function promptSecret(question: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stdin.setRawMode) {
    throw new Error("A provider key is required in the environment when stdin is not an interactive terminal.");
  }

  process.stdout.write(question);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding("utf8");
  return await new Promise<string>((resolve, reject) => {
    let value = "";
    const finish = (error?: Error) => {
      process.stdin.off("data", onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const character of chunk) {
        if (character === "\u0003") return finish(new Error("cancelled"));
        if (character === "\r" || character === "\n") return finish();
        if (character === "\u007f" || character === "\b") value = value.slice(0, -1);
        else if (character >= " ") value += character;
      }
    };
    process.stdin.on("data", onData);
  });
}

function parseProvider(value: string | undefined): QuickstartProvider | undefined {
  if (value === undefined) return undefined;
  if (value !== "openai" && value !== "anthropic") {
    throw new Error(`--provider must be openai or anthropic; got "${value}".`);
  }
  return value;
}

function parseCodingProvider(value: string | undefined): CodingStepOptions["provider"] {
  if (value === undefined) return undefined;
  if (value !== "codex" && value !== "claude-code") {
    throw new Error(`--coding-provider must be codex or claude-code; got "${value}".`);
  }
  return value;
}

function codingDeps(paths: QuickstartPaths): CodingDeps {
  return {
    run: runCommand,
    prompts: { line: promptLine, yesNo: promptYesNo, secret: promptSecret },
    log: (line) => console.log(line),
    cwd: process.cwd(),
    env: process.env,
    packageRoot,
    seed: (input) => prismaSeedCodingAgents(paths, input),
    catalogImages: (services) => prismaCatalogImages(paths, services),
  };
}

async function codingSection(paths: QuickstartPaths): Promise<string[]> {
  return await codingDoctorLines(readQuickstartEnv(paths), {
    run: runCommand,
    listLocalAgents: async () => {
      try {
        return await prismaLocalAgents(paths);
      } catch {
        return [];
      }
    },
  });
}

function parseClient(value: string | undefined): McpClient | undefined {
  if (value === undefined) return undefined;
  if (!(["none", "codex", "claude", "both"] as string[]).includes(value)) {
    throw new Error(`--client must be none, codex, claude, or both; got "${value}".`);
  }
  return value as McpClient;
}

async function chooseProvider(
  requested: QuickstartProvider | undefined,
  previous: QuickstartState | undefined,
  existing: Record<string, string>,
  nonInteractive: boolean,
): Promise<QuickstartProvider> {
  if (requested) return requested;
  if (previous) return previous.provider;
  if (existing.LLM_PROVIDER === "openai" || existing.LLM_PROVIDER === "anthropic") return existing.LLM_PROVIDER;
  if (process.env.OPENAI_API_KEY || existing.OPENAI_API_KEY) return "openai";
  if (process.env.ANTHROPIC_API_KEY || existing.ANTHROPIC_API_KEY) return "anthropic";
  if (nonInteractive) throw new Error("--provider is required in non-interactive mode.");

  const answer = (await promptLine("Model provider: [1] OpenAI, [2] Anthropic [1] ", "1")).toLowerCase();
  if (answer === "1" || answer === "openai") return "openai";
  if (answer === "2" || answer === "anthropic") return "anthropic";
  throw new Error(`Unknown provider selection "${answer}".`);
}

function applyMigrations(paths: QuickstartPaths): void {
  const invocation = prismaMigrateInvocation("deploy", runtimeEnv(paths));
  if (!invocation.local) console.log(FETCH_NOTICE);
  const result = runPrismaMigrateInvocation(invocation, paths.projectDir);
  if (result.registryFailure) {
    const detail = /^npm (?:error|ERR!) code .*$/m.exec(result.stderr)?.[0] ?? result.stderr.trim().split("\n")[0];
    throw new Error(`${REGISTRY_FAILURE_MESSAGE}${detail ? ` (${detail})` : ""}`);
  }
  if (result.status !== 0) commandFailure("Database migration", result);
}

async function seedDemo(paths: QuickstartPaths, state: QuickstartState, budget: number): Promise<void> {
  const { createPrismaClient } = await import("../core/db.js");
  const { resolvePrincipal } = await import("../mcp/auth/principal.js");
  const env = readQuickstartEnv(paths);
  const db = createPrismaClient(env.DATABASE_URL);
  try {
    // The demo agent belongs to the local operator (LOCAL_PRINCIPAL) and is
    // private: agents are never owner-less (resource-sharing grants).
    const owner = await resolvePrincipal(env.LOCAL_PRINCIPAL || "local", db);
    const existing = await db.agent.findUnique({ where: liveAgentWhere({ name: DEMO_AGENT }) });
    if (existing && existing.systemPrompt !== DEMO_PROMPT) {
      throw new Error(
        `An agent named "${DEMO_AGENT}" already exists and was not created by quickstart; rename it or use --skip-demo.`,
      );
    }
    if (existing) {
      await db.agent.update({
        where: { name: DEMO_AGENT },
        data: {
          model: state.model,
          budgetUsd: budget,
          maxTurns: 2,
          ...(existing.ownerId ? {} : { ownerId: owner.id }),
        },
      });
    } else {
      const created = await db.agent.create({
        data: {
          name: DEMO_AGENT,
          model: state.model,
          budgetUsd: budget,
          maxTurns: 2,
          systemPrompt: DEMO_PROMPT,
          ownerId: owner.id,
        },
      });
      await recordPromptVersion(db, { agentId: created.id, systemPrompt: created.systemPrompt, via: "seed" });
    }
  } finally {
    await db.$disconnect();
  }
}

function runDemo(paths: QuickstartPaths): void {
  const result = runCommand(process.execPath, [wardbyBin, "run", DEMO_AGENT], {
    cwd: paths.projectDir,
    env: runtimeEnv(paths),
    inherit: true,
  });
  if (result.status !== 0) throw new Error("The sample agent run failed; run `wardby doctor` for diagnostics.");
}

function clientInstalled(command: "codex" | "claude"): boolean {
  return runCommand(command, ["--version"]).status === 0;
}

/**
 * The MCP server name each client gets. Claude Code's is not `wardby`: Claude Code refuses the wardby plugin's own
 * tools while an MCP server has the plugin's name. Keep in step with MCP_SERVER in src/claude-plugin/command.ts.
 */
export const mcpServerName = (client: "codex" | "claude"): string => (client === "claude" ? "wardby-mcp" : "wardby");

/**
 * Arguments for `<client> mcp add`. The server name comes right after `add`:
 * Claude Code's `-e/--env <env...>` is variadic and would otherwise read the
 * name as another KEY=value ("Invalid environment variable format: wardby").
 */
export function mcpAddArgs(client: "codex" | "claude", projectDir: string, packageSpec: string): string[] {
  const env = `WARDBY_PROJECT_DIR=${projectDir}`;
  const options = client === "codex" ? ["--env", env] : ["--scope", "local", "-e", env];
  return ["mcp", "add", mcpServerName(client), ...options, "--", "npx", "--yes", packageSpec, "mcp"];
}

function configureOneMcpClient(client: "codex" | "claude", paths: QuickstartPaths): boolean {
  if (!clientInstalled(client)) {
    console.warn(`! ${client} is not installed; skipped its MCP configuration.`);
    return false;
  }

  const name = mcpServerName(client);
  const existing = runCommand(client, ["mcp", "get", name], { cwd: paths.projectDir });
  if (existing.status === 0) {
    console.log(`✓ ${client} already has an MCP server named ${name}.`);
    return true;
  }
  // Claude Code configured by an earlier quickstart: the server keeps working under its old name.
  if (name !== "wardby" && runCommand(client, ["mcp", "get", "wardby"], { cwd: paths.projectDir }).status === 0) {
    console.log(
      `✓ ${client} already has an MCP server named wardby. Rename it to ${name} (claude mcp remove wardby -s local, ` +
        "then run quickstart again) so Claude can use the wardby plugin's own tools.",
    );
    return true;
  }

  const args = mcpAddArgs(client, paths.projectDir, `@wardby/cli@${packageJson.version}`);
  const result = runCommand(client, args, { cwd: paths.projectDir });
  if (result.status !== 0) commandFailure(`${client} MCP configuration`, result);
  console.log(`✓ Configured Wardby MCP for ${client}.`);
  return true;
}

/** True when at least one requested client ended up with the wardby MCP server. */
function configureMcpClients(client: McpClient, paths: QuickstartPaths): boolean {
  const results: boolean[] = [];
  if (client === "codex" || client === "both") results.push(configureOneMcpClient("codex", paths));
  if (client === "claude" || client === "both") results.push(configureOneMcpClient("claude", paths));
  return results.some(Boolean);
}

async function chooseClient(nonInteractive: boolean): Promise<McpClient> {
  if (nonInteractive) return "none";
  const answer = (await promptLine("Configure MCP: [n]one, [c]odex, c[l]aude, [b]oth [n] ", "n")).toLowerCase();
  if (answer === "" || answer === "n" || answer === "none") return "none";
  if (answer === "c" || answer === "codex") return "codex";
  if (answer === "l" || answer === "claude") return "claude";
  if (answer === "b" || answer === "both") return "both";
  throw new Error(`Unknown MCP client selection "${answer}".`);
}

export async function quickstartCommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    allowNegative: true,
    options: {
      coding: { type: "boolean" },
      trust: { type: "string", multiple: true },
      "coding-provider": { type: "string" },
      "starter-services": { type: "string" },
      "allow-repo-packages": { type: "boolean" },
      provider: { type: "string" },
      model: { type: "string" },
      budget: { type: "string" },
      client: { type: "string" },
      "non-interactive": { type: "boolean" },
      "skip-demo": { type: "boolean" },
      "claude-plugin": { type: "boolean" },
      yes: { type: "boolean", short: "y" },
    },
  });
  const nonInteractive = values["non-interactive"] ?? false;
  const codingOptions: CodingStepOptions = {
    nonInteractive,
    coding: values.coding,
    trust: values.trust ?? [],
    provider: parseCodingProvider(values["coding-provider"]),
    starterServices:
      values["starter-services"] === undefined ? undefined : parseStarterChoice(values["starter-services"]),
    allowRepoPackages: values["allow-repo-packages"],
  };
  const skipDemo = values["skip-demo"] ?? false;
  const budget = values.budget === undefined ? 1 : Number(values.budget);
  if (!Number.isFinite(budget) || budget <= 0) throw new Error(`--budget must be positive; got "${values.budget}".`);
  if (nonInteractive && !skipDemo && !values.yes) {
    throw new Error("Non-interactive demo execution requires --yes because it may incur provider charges.");
  }

  console.log("Wardby quickstart\n");
  assertPrerequisites();
  console.log(`✓ Node.js ${process.versions.node}`);
  console.log("✓ Docker and Docker Compose are available");

  const projectDir = resolveProjectDir();
  const paths = quickstartPaths(projectDir);
  const previous = readQuickstartState(paths);
  const existing = readQuickstartEnv(paths);
  const provider = await chooseProvider(parseProvider(values.provider), previous, existing, nonInteractive);
  const model = values.model ?? (previous?.provider === provider ? previous.model : defaultModel(provider));
  const keyName = providerKeyName(provider);
  let providerKey = process.env[keyName] || existing[keyName];
  if (!providerKey && !skipDemo) {
    if (nonInteractive) throw new Error(`${keyName} is required in non-interactive mode unless --skip-demo is used.`);
    providerKey = await promptSecret(`${keyName}: `);
    if (!providerKey) throw new Error(`${keyName} cannot be empty.`);
  }

  const postgresPort = previous?.postgresPort ?? (await selectPostgresPort());
  const postgresUser = existing.WARDBY_POSTGRES_USER || "wardby";
  const postgresDatabase = existing.WARDBY_POSTGRES_DB || "wardby";
  const postgresPassword = existing.WARDBY_POSTGRES_PASSWORD || generatedSecret();
  const config: Record<string, string> = {
    ...existing,
    LLM_PROVIDER: provider,
    LOCAL_PRINCIPAL: existing.LOCAL_PRINCIPAL || "local",
    MCP_TRANSPORT: "stdio",
    SECRET_APP_KEY: existing.SECRET_APP_KEY || generatedSecret(),
    WARDBY_POSTGRES_DB: postgresDatabase,
    WARDBY_POSTGRES_PASSWORD: postgresPassword,
    WARDBY_POSTGRES_PORT: String(postgresPort),
    WARDBY_POSTGRES_USER: postgresUser,
  };
  config.DATABASE_URL = databaseUrl(config, postgresPort);
  if (providerKey) config[keyName] = providerKey;

  ensureWardbyIgnored(projectDir);
  writeQuickstartEnv(paths, config);
  const state: QuickstartState = {
    version: 1,
    projectDir,
    composeProject: previous?.composeProject ?? composeProjectName(projectDir),
    postgresPort,
    provider,
    model,
    packageVersion: packageJson.version,
    createdAt: previous?.createdAt ?? new Date().toISOString(),
  };
  writeQuickstartState(paths, state);
  console.log(`✓ Configuration ready in ${paths.wardbyDir}`);

  await startPostgres(paths, state, config);
  console.log(`✓ PostgreSQL is healthy on 127.0.0.1:${state.postgresPort}`);

  applyMigrations(paths);
  console.log("✓ Database migrations applied");

  if (!skipDemo) {
    await seedDemo(paths, state, budget);
    console.log(`✓ Sample agent "${DEMO_AGENT}" is ready`);
    const approved =
      values.yes || (await promptYesNo(`Run it now with a maximum budget of $${budget.toFixed(2)}?`, true));
    if (approved) runDemo(paths);
    else console.log(`Skipped the billed run. Start it later with: npx @wardby/cli@latest run ${DEMO_AGENT}`);
  }

  const coding = await codingStep(paths, state, codingOptions, codingDeps(paths));
  const codingRan =
    coding?.seed !== undefined && coding.seed.builder.status !== "skipped" && coding.seed.reviewer.status !== "skipped";

  const client = parseClient(values.client) ?? (await chooseClient(nonInteractive));
  const mcpConfigured = client !== "none" && configureMcpClients(client, paths);

  // With Claude Code connected, offer the runs pane (the wardby plugin): off unless asked for.
  {
    const { claudePluginDeps, installPlugin, quickstartPaneStep } = await import("../claude-plugin/command.js");
    await quickstartPaneStep(
      { client, mcpConfigured, flag: values["claude-plugin"], nonInteractive, yes: values.yes ?? false },
      {
        ask: (question) => promptYesNo(question, false),
        install: (options) => installPlugin(options, claudePluginDeps()),
        warn: (line) => console.warn(line),
      },
    );
  }

  console.log("\nWardby is ready.");
  console.log("  npx @wardby/cli@latest status");
  console.log("  npx @wardby/cli@latest doctor");
  console.log("  npx @wardby/cli@latest down");
  for (const line of scenarioMenuLines({ codingRan, mcpConfigured })) console.log(line);
}

async function databaseHealthy(paths: QuickstartPaths): Promise<boolean> {
  const env = readQuickstartEnv(paths);
  if (!env.DATABASE_URL) return false;
  const { createPrismaClient } = await import("../core/db.js");
  const db = createPrismaClient(env.DATABASE_URL);
  try {
    await db.$queryRawUnsafe("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await db.$disconnect();
  }
}

/**
 * Doctor's Claude Code pane section. The pane is optional, so its lines are information: a "✗"
 * from them would be read as a failure, so none reaches the output.
 */
export function claudePaneDoctorLines<D>(lines: (deps: D) => string[], deps: D): string[] {
  return lines(deps).map((line) => (line.startsWith("✗") ? `!${line.slice(1)}` : line));
}

export async function doctorCommand(args: string[]): Promise<void> {
  parseArgs({ args, options: {} });
  const paths = quickstartPaths(resolveProjectDir());
  const checks: Array<[string, boolean, string?]> = [];
  checks.push(["Node.js 24 or newer", nodeMajor() >= 24, process.versions.node]);
  checks.push(["Docker CLI", runCommand("docker", ["--version"]).status === 0]);
  checks.push(["Docker Compose v2", runCommand("docker", ["compose", "version"]).status === 0]);
  checks.push(["Docker daemon", runCommand("docker", ["info"]).status === 0]);

  let state: QuickstartState | undefined;
  try {
    state = readQuickstartState(paths);
    checks.push(["Quickstart state", state !== undefined, paths.stateFile]);
  } catch (error) {
    checks.push(["Quickstart state", false, error instanceof Error ? error.message : String(error)]);
  }
  const env = readQuickstartEnv(paths);
  const key = state ? providerKeyName(state.provider) : undefined;
  checks.push(["Private configuration", Object.keys(env).length > 0, paths.envFile]);
  if (Object.keys(env).length > 0) {
    const mode = statSync(paths.envFile).mode & 0o777;
    checks.push(["Configuration permissions", (mode & 0o077) === 0, mode.toString(8)]);
    checks.push(["Secret encryption key", /^[a-f0-9]{64}$/i.test(env.SECRET_APP_KEY ?? "")]);
    if (key) checks.push([`${key} configured`, Boolean(env[key] || process.env[key])]);
  }
  if (state) {
    const ps = runCompose(paths, state, ["ps", "--status", "running", "--quiet"]);
    checks.push(["PostgreSQL container", ps.status === 0 && ps.stdout.trim().length > 0]);
    checks.push(["Database connection", await databaseHealthy(paths)]);
    const invocation = prismaMigrateInvocation("status", runtimeEnv(paths));
    if (!invocation.local) console.log(FETCH_NOTICE);
    const migrations = runPrismaMigrateInvocation(invocation, paths.projectDir);
    checks.push([
      "Database migrations",
      migrations.status === 0,
      migrations.status === 0 ? undefined : migrateFailureReason(migrations),
    ]);
  }

  let failed = false;
  for (const [name, ok, detail] of checks) {
    failed ||= !ok;
    console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` (${detail})` : ""}`);
  }
  for (const line of await codingSection(paths)) {
    failed ||= line.startsWith("✗");
    console.log(line);
  }
  // The Claude Code runs pane is optional: its lines never fail doctor.
  const { claudePluginDeps, claudePluginDoctorLines } = await import("../claude-plugin/command.js");
  for (const line of claudePaneDoctorLines(claudePluginDoctorLines, claudePluginDeps())) console.log(line);
  const base = baseImageLine(resolveQuickstartImages({ env: runtimeEnv(paths), packageRoot }));
  if (base) console.log(base);
  if (failed) process.exitCode = 1;
}

export async function statusCommand(args: string[]): Promise<void> {
  parseArgs({ args, options: {} });
  const paths = quickstartPaths(resolveProjectDir());
  const state = readQuickstartState(paths);
  if (!state) throw new Error(`Wardby is not initialized in ${paths.projectDir}; run \`wardby quickstart\`.`);
  console.log(`project: ${state.projectDir}`);
  console.log(`version: ${state.packageVersion}`);
  console.log(`provider/model: ${state.provider} / ${state.model}`);
  console.log(`postgres: 127.0.0.1:${state.postgresPort}`);
  const ps = runCompose(paths, state, ["ps"]);
  if (ps.status !== 0) commandFailure("Docker Compose status", ps);
  process.stdout.write(ps.stdout);
  const healthy = await databaseHealthy(paths);
  console.log(`database: ${healthy ? "healthy" : "unavailable"}`);
  const coding = healthy ? await codingSection(paths) : [];
  if (coding.length > 0) console.log(["coding:", ...coding.map((line) => `  ${line}`)].join("\n"));
  if (!healthy) process.exitCode = 1;
}

export async function logsCommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      follow: { type: "boolean", short: "f" },
      tail: { type: "string" },
    },
  });
  const paths = quickstartPaths(resolveProjectDir());
  const state = readQuickstartState(paths);
  if (!state) throw new Error(`Wardby is not initialized in ${paths.projectDir}; run \`wardby quickstart\`.`);
  const composeLogArgs = ["logs", "--tail", values.tail ?? "100"];
  if (values.follow) composeLogArgs.push("--follow");
  const result = runCompose(paths, state, composeLogArgs, { inherit: true });
  if (result.status !== 0) throw new Error("Docker Compose logs failed.");
}

export async function downCommand(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { volumes: { type: "boolean" } } });
  const paths = quickstartPaths(resolveProjectDir());
  const state = readQuickstartState(paths);
  if (!state) throw new Error(`Wardby is not initialized in ${paths.projectDir}; nothing to stop.`);
  const composeDownArgs = ["down"];
  if (values.volumes) composeDownArgs.push("--volumes");
  const result = runCompose(paths, state, composeDownArgs, { inherit: true });
  if (result.status !== 0) throw new Error("Docker Compose shutdown failed.");
  console.log(
    values.volumes ? "Wardby stopped and its local database volume was removed." : "Wardby stopped; data retained.",
  );
}
