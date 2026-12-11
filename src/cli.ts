#!/usr/bin/env node
/**
 * Minimal CLI.
 *
 *   wardby agent create --name <n> --model <m> --prompt <p> --budget <usd> [--schedule "<cron>"] [--timezone <tz>] [--memory-enabled] [--effort <level>] [--max-output-tokens <n>] [--native-execution-mode control-plane|sandbox]
 *   wardby agent list
 *   wardby agent mode <name> control-plane|sandbox
 *   wardby agent schedule <name> --cron "<expr>" [--timezone <tz>] [--disable]
 *   wardby run <name>
 *   wardby runs [--agent <name>] [--limit N] [--status <s>]
 *   wardby scheduler [--scope default]
 *   wardby native-gateway   (the native sandbox gateway only; NATIVE_GATEWAY_LISTEN)
 *   wardby mcp   (MCP_TRANSPORT=stdio|http selects the transport; authoring/
 *                control is MCP-first from here — this floor keeps working
 *                before/without an MCP client)
 *   wardby serve [--scope default]   (everything: mcp + scheduler + reconciler; the
 *                                    image's default command, and what a
 *                                    single-container deployment should run)
 */

import "./env.js";
import { probeMcpServers, startMcpHealthLoop } from "./core/mcp-server-health.js";
import { probeTools, startToolHealthLoop } from "./core/tool-health.js";
import { readFileSync } from "node:fs";
import { execFile as execFileCallback } from "node:child_process";
import { parseArgs } from "node:util";
import { promisify } from "node:util";
import type { NativeExecutionMode, RunStatus } from "#prisma";
import {
  loadCodingConcurrencyConfig,
  loadContainerExecutorConfig,
  loadKubernetesJobConfig,
  loadMcpConfig,
  loadProviderConfig,
} from "./config/providers.js";
import { drainCodingQueue } from "./core/coding-queue.js";
import {
  CODING_WORKER_IMAGES_REQUIRED,
  configuredCodingImages,
  dockerCodingPreflight,
} from "./coding/docker-preflight.js";
import { ClientNodeKubernetesApi } from "./providers/jobs/kubernetes-client.js";
import {
  describePreflightFailure,
  kubernetesPreflight,
  preflightCanaryImage,
} from "./providers/jobs/kubernetes-preflight.js";
import {
  RoutingLlmProvider,
  isLlmEffort,
  modelSupportedEfforts,
  resolveLlmRegistrations,
} from "./providers/llm/index.js";
import { startModelCatalog, type CatalogStore } from "./providers/llm/catalog-store.js";
import { isMaxOutputTokens, MAX_OUTPUT_TOKENS_LIMIT } from "./providers/llm/catalog-types.js";
import { buildConfiguredExecutor, buildExecutor } from "./providers/executor/index.js";
import { DeferredExecutor, drainDeferredRuns } from "./providers/executor/deferred.js";
import { resolveDeferredCodingRun } from "./core/deferred-coding.js";
import { parseGatewayListen, startGatewayServer } from "./native-worker/http-server.js";
import { PrismaNativeCanaryStore } from "./native-worker/substrate-canary-store.js";
import { NATIVE_GATEWAY_DENY_PORT } from "./native-worker/docker-isolation.js";
import { startDenyPortListener } from "./providers/coding-proxy/deny-port.js";
import { buildSharedSubstrateApi } from "./providers/substrate/composition.js";
import { buildNativeSandboxExecutor } from "./native-worker/composition.js";
import type { Executor } from "./providers/executor/types.js";
import { PostgresDatastore } from "./providers/datastore/index.js";
import { PostgresAgentMemory } from "./providers/memory/index.js";
import { buildSecretCipher } from "./providers/secrets/index.js";
import type { ProviderRegistry } from "./providers/index.js";
import { prisma } from "./core/db.js";
import { guardDatastore, guardAgentMemory } from "./core/secret-guarded-stores.js";
import { createDbSecretWriteGuard } from "./core/secret-guard.js";
import { runAgent, type NativeRunProviders } from "./core/runner.js";
import { cancelRunOnSignal } from "./core/run-heartbeat.js";
import { buildIssueTrackers } from "./providers/issue-tracker/index.js";
import { buildChatProviders } from "./providers/chat/index.js";
import { buildPersonalNotifiers } from "./providers/personal-notify/index.js";
import { buildReviewHosts } from "./providers/review-host/index.js";
import { createRepoAccessGate } from "./core/repo-access.js";
import { validateCronExpression } from "./core/cron.js";
import { scheduleStartFields } from "./core/schedule-start.js";
import { assertAgentModelAvailable } from "./core/run-pricing.js";
import { markRunFailedFromExecutorError } from "./core/dispatch.js";
import { startScheduler } from "./core/scheduler.js";
import { drainNotifierBatches } from "./core/notifier/batches.js";
import { runFollowUpHandlersFor } from "./core/run-follow-up-handlers.js";
import { drainRunFollowUps } from "./core/run-follow-ups.js";
import { RunStepSweeper } from "./core/run-steps/sweep.js";
import { buildRunStepWriter } from "./core/run-steps/writer.js";
import { startReconciler } from "./core/reconciler.js";
import { startNotifications } from "./core/notifications.js";
import { startRunHookDispatcher } from "./core/run-hooks/dispatcher.js";
import { NativeEngine } from "./core/engine-native.js";
import { logger } from "./core/logger.js";
import { buildPower } from "./core/power-composition.js";
import { deriveJsonSchema } from "./sandbox/zod-params.js";
import { toolSubject, zod3ToolWarnings } from "./core/zod3-window.js";
import {
  codingAgentAttachProblem,
  findSameNamedAttachedTool,
  findSameNamedMcpTool,
  reservedToolNameReason,
  resolveToolRef,
  sameNamedMcpToolMessage,
} from "./core/tool-names.js";
import {
  ToolAttachedError,
  deleteToolGuarded,
  formatAttachedAgents,
  formatToolLine,
  hasToolChanges,
  prepareToolUpdate,
  updateToolGuarded,
  type AuthorizeTool,
} from "./core/tool-admin.js";
import {
  grantToolConnection,
  makeToolPublic,
  revokeToolConnection,
  SystemToolError,
} from "./core/system-tools/admin.js";
import { isToolConnectionName, parseChannelScope, TOOL_CONNECTIONS } from "./core/system-tools/connections.js";
import { ToolCapabilitiesPatchSchema } from "./sandbox/tool-capabilities.js";
import { toolTimeoutProblem } from "./sandbox/tool-timeout.js";
import { loadToolMaxTimeoutMs } from "./config/tool-timeout.js";
import { loadMcpServersMode } from "./config/mcp-servers.js";
import { loadMcpMaxCallsPerRun } from "./config/mcp-call-limit.js";
import { startMcp, warmUpExecutor } from "./mcp/index.js";
import { httpOrigin } from "./mcp/tools/documents.js";
import { startServe } from "./serve.js";
import { authCommand } from "./mcp/auth/self-hosted/cli.js";
import { hostAccountCommand } from "./mcp/auth/host-account-cli.js";
import { grantsCommand, resolveCliAgentOwner } from "./mcp/auth/grants-cli.js";
import { everyoneGrantData } from "./core/grants.js";
import { parseImportArgs } from "./import/cli-args.js";
import { runImport } from "./import/index.js";
import { CLI_USAGE } from "./cli-help.js";
import { recordPromptVersion } from "./core/agent-prompt-versions.js";
import { recordToolVersion } from "./core/tool-versions.js";
import { parseCliNativeExecutionMode } from "./cli-native-mode.js";
import { helpCommand } from "./help/cli.js";
import { LIVE_AGENT, liveAgentWhere } from "./core/live-agent.js";

const cliLog = logger.child({ module: "cli" });

const RUN_STATUSES: RunStatus[] = [
  "pending",
  "running",
  "succeeded",
  "failed",
  "refused",
  "lost",
  "budget_exhausted",
  "cancelled",
];
const execFile = promisify(execFileCallback);

function fail(message: string): never {
  console.error(`error: ${message}`);
  process.exit(1);
}

function buildLlmProvider(): ProviderRegistry["llm"] {
  const result = resolveLlmRegistrations();
  if (result.kind === "no-credentials") {
    fail(
      "No LLM credentials present. Set OPENAI_API_KEY, ANTHROPIC_API_KEY, BEDROCK_REGION (or AWS_REGION), GEMINI_API_KEY, and/or VERTEX_PROJECT (or GOOGLE_CLOUD_PROJECT).",
    );
  }
  return new RoutingLlmProvider(result.registrations);
}

function buildEngine(): ProviderRegistry["engine"] {
  const config = loadProviderConfig();
  if (config.engine !== "native") {
    fail(`ENGINE "${config.engine}" has no adapter yet (only "native").`);
  }
  return new NativeEngine();
}

function buildDatastore(cipher: ProviderRegistry["secrets"]): ProviderRegistry["datastore"] {
  const config = loadProviderConfig();
  if (config.datastore !== "postgres") {
    fail(`DATASTORE "${String(config.datastore)}" has no adapter yet (only "postgres").`);
  }
  return guardDatastore(new PostgresDatastore(prisma, cipher), createDbSecretWriteGuard(prisma, cipher));
}

function buildMemory(cipher: ProviderRegistry["secrets"]): ProviderRegistry["memory"] {
  return guardAgentMemory(new PostgresAgentMemory(prisma), createDbSecretWriteGuard(prisma, cipher));
}

/** The run-steps writers this process built; each is flushed before the database disconnects. */
const runStepWriters: ReturnType<typeof buildRunStepWriter>[] = [];

/** The process's run-steps writer; an invalid WARDBY_RUN_STEPS or RUN_STEP_RETENTION_DAYS stops the command with the loader's message. */
function buildRunSteps(cipher: ProviderRegistry["secrets"]): ReturnType<typeof buildRunStepWriter> {
  try {
    const writer = buildRunStepWriter(prisma, cipher);
    runStepWriters.push(writer);
    return writer;
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
}

function buildSecrets(): ProviderRegistry["secrets"] {
  const config = loadProviderConfig();
  try {
    return buildSecretCipher(config);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
}

async function agentCreate(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      name: { type: "string" },
      model: { type: "string" },
      prompt: { type: "string" },
      budget: { type: "string" },
      schedule: { type: "string" },
      timezone: { type: "string" },
      "max-turns": { type: "string" },
      "memory-enabled": { type: "boolean" },
      effort: { type: "string" },
      "max-output-tokens": { type: "string" },
      owner: { type: "string" },
      public: { type: "boolean" },
      "native-execution-mode": { type: "string" },
    },
  });

  if (!values.name || !values.model || !values.prompt || !values.budget) {
    fail("agent create requires --name, --model, --prompt, and --budget.");
  }

  const budgetUsd = Number(values.budget);
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) {
    fail(`--budget must be a positive number, got "${values.budget}".`);
  }

  const maxTurns = values["max-turns"] ? Number(values["max-turns"]) : 10;
  if (!Number.isInteger(maxTurns) || maxTurns <= 0) {
    fail(`--max-turns must be a positive integer, got "${values["max-turns"]}".`);
  }

  let nativeExecutionMode: NativeExecutionMode | undefined;
  if (values["native-execution-mode"] !== undefined) {
    try {
      nativeExecutionMode = parseCliNativeExecutionMode(values["native-execution-mode"]);
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  }

  const timezone = values.timezone ?? "UTC";
  if (values.schedule) {
    try {
      validateCronExpression(values.schedule, timezone);
    } catch (err) {
      fail(`invalid --schedule/--timezone: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Started before validating the model so an admin override recorded in
  // ModelCatalogEntry (a disabled model, a narrowed effort list) is
  // respected here too, not just at run time.
  let modelCatalog: CatalogStore;
  try {
    modelCatalog = await startModelCatalog(prisma);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }

  try {
    assertAgentModelAvailable(values.model);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }

  if (values.effort !== undefined) {
    const accepted = modelSupportedEfforts(values.model);
    if (!isLlmEffort(values.effort) || !accepted.includes(values.effort)) {
      fail(
        `model "${values.model}" does not accept --effort "${values.effort}"` +
          (accepted.length > 0 ? ` (accepted: ${accepted.join(", ")}).` : " (it accepts no effort setting)."),
      );
    }
  }
  modelCatalog.close();
  const maxOutputTokens = values["max-output-tokens"] === undefined ? undefined : Number(values["max-output-tokens"]);
  if (maxOutputTokens !== undefined && !isMaxOutputTokens(maxOutputTokens)) {
    fail(`--max-output-tokens must be a whole number from 1 to ${MAX_OUTPUT_TOKENS_LIMIT}.`);
  }

  // Owned by --owner or the local operator; never owner-less (resource-
  // sharing grants spec §3.8). --public shares it with everyone at execute.
  let ownerId: string;
  try {
    ownerId = await resolveCliAgentOwner(prisma, values.owner, loadMcpConfig().localPrincipal);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  const agent = await prisma.$transaction(async (tx) => {
    const created = await tx.agent.create({
      data: {
        name: values.name!,
        model: values.model!,
        systemPrompt: values.prompt!,
        budgetUsd,
        schedule: values.schedule ?? null,
        timezone,
        maxTurns,
        memoryEnabled: values["memory-enabled"] ?? false,
        effort: values.effort ?? null,
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        ...(nativeExecutionMode ? { nativeExecutionMode } : {}),
        ownerId: ownerId!,
      },
    });
    await recordPromptVersion(tx, { agentId: created.id, systemPrompt: created.systemPrompt, via: "cli" });
    if (values.public) {
      await tx.resourceGrant.create({ data: everyoneGrantData("agent", created.id, "execute", "operator") });
    }
    return created;
  });
  console.log(agent.id);
}

/**
 * `--timeout-ms <ms>`: the tool's own time limit, up to WARDBY_TOOL_MAX_TIMEOUT_MS. On update,
 * `--timeout-ms default` clears it (back to the default limit).
 */
function cliToolTimeout(raw: string | undefined, allowClear: boolean): number | null | undefined {
  if (raw === undefined) return undefined;
  if (allowClear && raw === "default") return null;
  const value = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  const problem = toolTimeoutProblem(value, loadToolMaxTimeoutMs());
  if (problem) fail(`invalid --timeout-ms: ${problem}`);
  return value;
}

async function toolCreate(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      name: { type: "string" },
      description: { type: "string" },
      params: { type: "string" },
      code: { type: "string" },
      "timeout-ms": { type: "string" },
    },
  });

  if (!values.name || !values.description || !values.params || !values.code) {
    fail("tool create requires --name, --description, --params <file>, and --code <file>.");
  }
  const reserved = reservedToolNameReason(values.name);
  if (reserved) fail(reserved);
  const timeoutMs = cliToolTimeout(values["timeout-ms"], false);

  let paramsZod: string;
  let code: string;
  try {
    paramsZod = readFileSync(values.params, "utf8");
  } catch (err) {
    fail(`could not read --params file "${values.params}": ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    code = readFileSync(values.code, "utf8");
  } catch (err) {
    fail(`could not read --code file "${values.code}": ${err instanceof Error ? err.message : String(err)}`);
  }

  // Fails at registration, not at call time: a malformed schema never gets
  // persisted. The derived schema is cached on the row rather than
  // re-derived per run; MCP update_tool re-derives it whenever paramsZod
  // changes, so it never goes stale.
  const schemaResult = await deriveJsonSchema(paramsZod!);
  if (!schemaResult.ok) {
    fail(`invalid --params schema: ${schemaResult.errorMessage}`);
  }

  // CLI tools are public (no owner), and the (ownerId, name) unique index
  // treats NULL owners as distinct, so it can't stop a second public tool
  // with this name -- check here instead.
  if (await prisma.tool.findFirst({ where: { ownerId: null, name: values.name } })) {
    fail(`a public tool named "${values.name}" already exists.`);
  }

  const { name, description } = values as { name: string; description: string };
  const tool = await prisma.$transaction(async (tx) => {
    const created = await tx.tool.create({
      data: {
        name,
        description,
        paramsZod: paramsZod!,
        jsonSchema: schemaResult.value as object,
        code: code!,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      },
    });
    await recordToolVersion(tx, { toolId: created.id, via: "cli" });
    return created;
  });
  for (const warning of await zod3ToolWarnings(toolSubject(tool.name), paramsZod!))
    console.error(`warning: ${warning}`);
  console.log(tool.id);
}

async function toolAttach(args: string[], detach: boolean): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "allow-secret": { type: "string", multiple: true },
      "allow-datastore-prefix": { type: "string", multiple: true },
      "allow-host": { type: "string", multiple: true },
      // "<boundName>:<prefix>" — repeatable, one prefix per flag; grouped
      // below into { [boundName]: prefix[] }, mirroring how
      // allow-datastore-prefix maps to the agent's own private store.
      "allow-shared-datastore-prefix": { type: "string", multiple: true },
    },
  });
  const [toolName, agentName] = positionals;
  if (!toolName || !agentName) {
    fail(`tool ${detach ? "detach" : "attach"} requires <tool-name|tool-id> <agent-name>.`);
  }

  // Tool names are unique per owner, not globally: an ambiguous name fails
  // with the candidate ids, and an id is accepted in its place.
  const resolved = await resolveToolRef(prisma, toolName);
  if (!resolved.ok) fail(resolved.error);
  const tool = resolved.tool;
  const agent = await prisma.agent.findUnique({ where: liveAgentWhere({ name: agentName }) });
  if (!agent) fail(`unknown agent "${agentName}".`);

  if (detach) {
    await prisma.agentTool.deleteMany({ where: { agentId: agent.id, toolId: tool.id } });
    console.log(`detached "${toolName}" from "${agentName}".`);
    return;
  }

  let allowedSharedDatastorePrefixes: Record<string, string[]> | undefined;
  if (values["allow-shared-datastore-prefix"]) {
    allowedSharedDatastorePrefixes = {};
    for (const entry of values["allow-shared-datastore-prefix"]) {
      const sep = entry.indexOf(":");
      if (sep < 0) {
        fail(`invalid --allow-shared-datastore-prefix "${entry}" — expected "<boundName>:<prefix>".`);
      }
      const boundName = entry.slice(0, sep);
      const prefix = entry.slice(sep + 1);
      (allowedSharedDatastorePrefixes[boundName] ??= []).push(prefix);
    }
  }

  // Same guard as MCP attach_tool: one agent never holds two tools with the
  // same name, since the runtime dispatches by name. Operator-only, so unlike
  // attach_tool this check-then-upsert is not one Serializable transaction
  // (the runner's load-time duplicate check still catches a race).
  const clash = await findSameNamedAttachedTool(prisma, agent.id, tool);
  if (clash) {
    fail(
      `agent "${agentName}" already has a different tool named "${tool.name}" attached (${clash.id}); detach it first.`,
    );
  }
  const mcpClash = await findSameNamedMcpTool(prisma, agent.id, tool.name);
  if (mcpClash) fail(sameNamedMcpToolMessage(agentName, tool.name, mcpClash.serverName));
  // Same rule as MCP attach_tool: a coding agent takes native tools only when it runs Claude Code,
  // and only a tool its runs can be offered.
  const codingProblem = await codingAgentAttachProblem(prisma, agent.id, tool);
  if (codingProblem) fail(codingProblem);

  const patch = ToolCapabilitiesPatchSchema.safeParse({
    allowedSecrets: values["allow-secret"],
    allowedDatastorePrefixes: values["allow-datastore-prefix"],
    allowedHosts: values["allow-host"],
    allowedSharedDatastorePrefixes,
  });
  if (!patch.success) {
    fail(`invalid tool capabilities: ${patch.error.issues.map((i) => i.message).join("; ")}`);
  }

  // The operator is trusted with the database, so it grants these
  // capabilities in the agent owner's name: the runner honours them only
  // with the owner's consent stamp (resource-sharing grants spec §3.4.2).
  // An owner-less agent has no owner to stamp: its capabilities stay inert.
  await prisma.agentTool.upsert({
    where: { agentId_toolId: { agentId: agent.id, toolId: tool.id } },
    create: {
      agentId: agent.id,
      toolId: tool.id,
      allowedSecrets: patch.data.allowedSecrets ?? [],
      allowedDatastorePrefixes: patch.data.allowedDatastorePrefixes ?? [],
      allowedHosts: patch.data.allowedHosts ?? [],
      allowedSharedDatastorePrefixes: patch.data.allowedSharedDatastorePrefixes ?? {},
      capabilitiesGrantedById: agent.ownerId,
    },
    update: {
      capabilitiesGrantedById: agent.ownerId,
      ...(patch.data.allowedSecrets !== undefined ? { allowedSecrets: patch.data.allowedSecrets } : {}),
      ...(patch.data.allowedDatastorePrefixes !== undefined
        ? { allowedDatastorePrefixes: patch.data.allowedDatastorePrefixes }
        : {}),
      ...(patch.data.allowedHosts !== undefined ? { allowedHosts: patch.data.allowedHosts } : {}),
      ...(patch.data.allowedSharedDatastorePrefixes !== undefined
        ? { allowedSharedDatastorePrefixes: patch.data.allowedSharedDatastorePrefixes }
        : {}),
    },
  });
  console.log(`attached "${toolName}" to "${agentName}".`);
}

async function toolList(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { agent: { type: "string" } } });

  if (values.agent) {
    const agent = await prisma.agent.findUnique({ where: liveAgentWhere({ name: values.agent }) });
    if (!agent) fail(`unknown agent "${values.agent}".`);
    const attached = await prisma.agentTool.findMany({ where: { agentId: agent.id }, include: { tool: true } });
    if (attached.length === 0) {
      console.log(`no tools attached to "${values.agent}".`);
      return;
    }
    for (const a of attached) console.log(formatToolLine(a.tool));
    return;
  }

  const tools = await prisma.tool.findMany({ orderBy: [{ name: "asc" }, { id: "asc" }] });
  if (tools.length === 0) {
    console.log("no tools registered.");
    return;
  }
  for (const t of tools) console.log(formatToolLine(t));
}

/**
 * The operator may change any tool, public ones included; only a row that
 * vanished since it was resolved is refused. Thrown rather than fail()ed:
 * it runs inside the transaction, which must roll back, not exit mid-way.
 */
function operatorAuthorize(ref: string): AuthorizeTool {
  return (tool) => {
    if (!tool) throw new Error(`unknown tool "${ref}".`);
  };
}

/**
 * `wardby tool update <tool-name|tool-id>` -- the operator's counterpart of
 * MCP update_tool, and the only way to change a public tool. Same
 * validation (jsonSchema re-derived from --params) and the same attachment
 * rule, judged against the tool's owner (core/tool-admin.ts).
 */
async function toolUpdate(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      description: { type: "string" },
      params: { type: "string" },
      code: { type: "string" },
      "timeout-ms": { type: "string" },
    },
  });
  const [ref] = positionals;
  if (!ref) fail("tool update requires <tool-name|tool-id>.");

  const readFile = (flag: string, path: string | undefined): string | undefined => {
    if (path === undefined) return undefined;
    try {
      return readFileSync(path, "utf8");
    } catch (err) {
      fail(`could not read ${flag} file "${path}": ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const changes = {
    description: values.description,
    paramsZod: readFile("--params", values.params),
    code: readFile("--code", values.code),
    timeoutMs: cliToolTimeout(values["timeout-ms"], true),
  };
  if (!hasToolChanges(changes)) {
    fail("tool update requires at least one of --description, --params <file>, --code <file>, --timeout-ms.");
  }

  const resolved = await resolveToolRef(prisma, ref);
  if (!resolved.ok) fail(resolved.error);
  const prepared = await prepareToolUpdate(changes);
  if (!prepared.ok) fail(`invalid --params schema: ${prepared.errorMessage}`);

  let consentCleared: { attachments: number; hooks: number } | undefined;
  try {
    ({ consentCleared } = await updateToolGuarded(prisma, resolved.tool.id, prepared.data, operatorAuthorize(ref), {
      version: { via: "cli" },
    }));
  } catch (err) {
    if (err instanceof ToolAttachedError) {
      fail(
        `tool "${ref}" is attached to agents with a different owner: ${formatAttachedAgents(err.agents)}. Detach it from those agents first, or create a new tool.`,
      );
    }
    throw err;
  }
  console.log(`updated tool ${resolved.tool.id}.`);
  if (consentCleared && consentCleared.attachments + consentCleared.hooks > 0) {
    console.log(
      `cleared capability grants on ${consentCleared.attachments} attachment(s) and ${consentCleared.hooks} run hook(s) owned by others; their owners grant them again with attach_tool / update_run_hook.`,
    );
  }
}

/** `wardby tool make-public <tool-name|tool-id>` -- MCP make_tool_public's rules, as the operator. */
async function toolMakePublic(args: string[]): Promise<void> {
  const [ref] = args;
  if (!ref) fail("tool make-public requires <tool-name|tool-id>.");
  const resolved = await resolveToolRef(prisma, ref);
  if (!resolved.ok) fail(resolved.error);
  try {
    await makeToolPublic(prisma, resolved.tool.id, null);
  } catch (err) {
    if (err instanceof SystemToolError) {
      fail(err.message);
    }
    throw err;
  }
  console.log(`tool ${resolved.tool.id} is now public.`);
}

/**
 * `wardby tool grant-connection <tool> slack --channels <C1,C2|linked|*>` and
 * `wardby tool revoke-connection <tool> slack` -- MCP grant_tool_connection /
 * revoke_tool_connection, as the operator.
 */
async function toolConnection(args: string[], revoke: boolean): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { channels: { type: "string" } },
  });
  const verb = revoke ? "revoke-connection" : "grant-connection";
  const [ref, connection] = positionals;
  if (!ref || !connection) fail(`tool ${verb} requires <tool-name|tool-id> <${TOOL_CONNECTIONS.join("|")}>.`);
  if (!isToolConnectionName(connection)) fail(`connection must be one of: ${TOOL_CONNECTIONS.join(", ")}.`);
  const resolved = await resolveToolRef(prisma, ref);
  if (!resolved.ok) fail(resolved.error);
  try {
    if (revoke) {
      const removed = await revokeToolConnection(prisma, resolved.tool.id, connection);
      console.log(
        removed
          ? `revoked ${connection} from tool ${resolved.tool.id}.`
          : `tool ${resolved.tool.id} had no ${connection} grant.`,
      );
      return;
    }
    if (!values.channels) fail("tool grant-connection requires --channels <C1,C2|linked|*>.");
    const scope = parseChannelScope(
      values.channels
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean),
    );
    if (!scope.ok) fail(scope.error);
    await grantToolConnection(prisma, resolved.tool.id, connection, scope.channels, null);
    console.log(`granted ${connection} to tool ${resolved.tool.id}: ${scope.channels.join(", ")}.`);
  } catch (err) {
    if (err instanceof SystemToolError) fail(err.message);
    throw err;
  }
}

/** `wardby tool delete <tool-name|tool-id> [--detach]` -- MCP delete_tool's rules, public tools included. */
async function toolDelete(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { detach: { type: "boolean" } },
  });
  const [ref] = positionals;
  if (!ref) fail("tool delete requires <tool-name|tool-id>.");
  const resolved = await resolveToolRef(prisma, ref);
  if (!resolved.ok) fail(resolved.error);

  let detachedFrom: string[];
  try {
    detachedFrom = await deleteToolGuarded(prisma, resolved.tool.id, {
      detach: values.detach ?? false,
      authorize: operatorAuthorize(ref),
    });
  } catch (err) {
    if (!(err instanceof ToolAttachedError)) throw err;
    if (err.reason === "other_owners") {
      fail(
        `tool "${ref}" is attached to agents with a different owner: ${formatAttachedAgents(err.agents)}. Detach it from those agents first (wardby tool detach).`,
      );
    }
    if (err.reason === "needs_detach") {
      fail(
        `tool "${ref}" is still attached to ${formatAttachedAgents(err.agents)}. Pass --detach to detach it and delete it.`,
      );
    }
    fail(`tool "${ref}" is still attached to an agent; nothing was deleted.`);
  }
  console.log(
    detachedFrom.length > 0
      ? `deleted tool ${resolved.tool.id} (detached from ${detachedFrom.join(", ")}).`
      : `deleted tool ${resolved.tool.id}.`,
  );
}

async function agentSchedule(args: string[]): Promise<void> {
  const [name, ...rest] = args;
  if (!name) {
    fail('agent schedule requires an agent name: wardby agent schedule <name> --cron "<expr>"');
  }

  const { values } = parseArgs({
    args: rest,
    options: {
      cron: { type: "string" },
      timezone: { type: "string" },
      disable: { type: "boolean" },
    },
  });

  const agent = await prisma.agent.findUnique({ where: liveAgentWhere({ name: name }) });
  if (!agent) {
    fail(`unknown agent "${name}".`);
  }

  if (values.disable) {
    await prisma.agent.update({ where: { name: name }, data: { scheduleEnabled: false } });
    console.log(`schedule disabled for "${name}".`);
    return;
  }

  const timezone = values.timezone ?? agent.timezone;
  const schedule = values.cron ?? agent.schedule;
  if (!schedule) {
    fail("no --cron given and the agent has no existing schedule to re-enable.");
  }

  try {
    validateCronExpression(schedule, timezone);
  } catch (err) {
    fail(`invalid --cron/--timezone: ${err instanceof Error ? err.message : String(err)}`);
  }

  const next = { schedule, timezone, scheduleEnabled: true };
  await prisma.agent.update({
    where: { name: name },
    data: { ...next, ...(await scheduleStartFields(prisma, agent, next)) },
  });
  console.log(`schedule set for "${name}": "${schedule}" (${timezone}).`);
}

/** Where a native agent's later runs execute; runs already created keep their mode. */
async function agentMode(args: string[]): Promise<void> {
  const [name, value, ...extra] = args;
  if (!name || !value || extra.length > 0) {
    fail("agent mode requires an agent name and a mode: wardby agent mode <name> control-plane|sandbox");
  }
  let nativeExecutionMode: NativeExecutionMode;
  try {
    nativeExecutionMode = parseCliNativeExecutionMode(value);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  const agent = await prisma.agent.findUnique({ where: liveAgentWhere({ name }) });
  if (!agent) {
    fail(`unknown agent "${name}".`);
  }
  if (agent.kind !== "native") {
    fail(`"${name}" is a coding agent; the native execution mode only applies to native agents.`);
  }
  await prisma.agent.update({ where: { id: agent.id }, data: { nativeExecutionMode } });
  console.log(`native execution mode for "${name}": ${value}.`);
}

async function agentList(): Promise<void> {
  const agents = await prisma.agent.findMany({ where: LIVE_AGENT, orderBy: { name: "asc" } });
  if (agents.length === 0) {
    console.log("no agents registered.");
    return;
  }

  for (const agent of agents) {
    const schedule = agent.schedule
      ? `${agent.scheduleEnabled ? "enabled" : "disabled"}: ${agent.schedule} (${agent.timezone})`
      : "manual";
    console.log(
      `${agent.name}  ${agent.kind.padEnd(6)}  ${agent.model}  ` +
        `$${Number(agent.budgetUsd).toFixed(4)}  ${agent.maxTurns} turns  memory ${agent.memoryEnabled ? "on" : "off"}  ${schedule}` +
        (agent.kind === "native" && agent.nativeExecutionMode === "sandbox" ? "  sandbox" : ""),
    );
  }
}

async function run(name: string | undefined): Promise<void> {
  if (!name) {
    fail("run requires an agent name: wardby run <name>");
  }

  const agent = await prisma.agent.findUnique({ where: liveAgentWhere({ name }) });
  if (!agent) fail(`unknown agent "${name}".`);
  if (agent.kind === "coding") {
    fail("Coding agents are MCP-first: use trigger_agent so task input and ownership are recorded safely.");
  }

  let modelCatalog: CatalogStore;
  try {
    modelCatalog = await startModelCatalog(prisma);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }

  const llm = buildLlmProvider();
  const engine = buildEngine();
  const secrets = buildSecrets();
  const datastore = buildDatastore(secrets);
  const memory = buildMemory(secrets);
  const runSteps = buildRunSteps(secrets);

  let run;
  // Ctrl-C (or a SIGTERM) records the run as cancelled rather than leaving a
  // `running` row behind.
  let removeSignalHandlers: (() => void) | undefined;
  try {
    run = await runAgent(
      name,
      {
        llm,
        engine,
        datastore,
        secrets,
        memory,
        reviewHosts: buildReviewHosts(process.env, prisma),
        issueTrackers: buildIssueTrackers(),
        runSteps,
        publicOrigin: httpOrigin(process.env.MCP_CANONICAL_URI),
      },
      prisma,
      (delta) => {
        process.stdout.write(delta);
      },
      (created) => {
        removeSignalHandlers = cancelRunOnSignal(prisma, created.id);
      },
    );
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  } finally {
    removeSignalHandlers?.();
    modelCatalog.close();
  }
  process.stdout.write("\n");

  const completedAgent = await prisma.agent.findUnique({ where: liveAgentWhere({ id: run.agentId }) });
  const budgetUsd = completedAgent ? Number(completedAgent.budgetUsd) : NaN;

  if (run.status === "succeeded" || run.status === "budget_exhausted") {
    const marker = run.status === "succeeded" ? "✓" : "◐";
    console.log(
      `${marker} run ${run.id} (${run.status}) — ${run.tokensIn} in / ${run.tokensOut} out — ` +
        `$${Number(run.costUsd).toFixed(6)} (budget $${budgetUsd.toFixed(4)})`,
    );
    if (run.status === "budget_exhausted") process.exitCode = 1;
  } else {
    console.error(`✗ run ${run.id} — ${run.status}: ${run.error ?? "unknown error"}`);
    process.exitCode = 1;
  }
}

function noopExecutor(): Executor {
  return { async start() {}, async stop() {} };
}

async function codingOps(args: string[]): Promise<void> {
  const [operation, ...rest] = args;
  const config = loadProviderConfig();
  if (config.jobs !== "docker" && config.jobs !== "kubernetes") {
    fail("coding operations require JOB_LAUNCHER=docker or kubernetes.");
  }
  const container = loadContainerExecutorConfig();
  // Either provider's images are enough: CODING_WORKER_IMAGE (Codex) or the Claude Code pair.
  const canaryImage = preflightCanaryImage(container);
  if (!container.workerImage && !(container.claudeWorkerImage && container.claudeToolRunnerImage)) {
    fail(`${CODING_WORKER_IMAGES_REQUIRED} when JOB_LAUNCHER=${config.jobs}.`);
  }
  if (config.jobs === "docker" && !container.proxyContainer) {
    fail("CODING_PROXY_CONTAINER is required when JOB_LAUNCHER=docker.");
  }

  if (operation === "preflight" && config.jobs === "kubernetes") {
    const kubernetes = loadKubernetesJobConfig();
    let checks: string[];
    try {
      const api = new ClientNodeKubernetesApi({ context: kubernetes.context });
      checks = await kubernetesPreflight({
        api,
        config: kubernetes,
        workerImage: canaryImage as string,
        maxDiskMb: container.maxDiskMb,
        timeoutMs: kubernetes.preflightTimeoutMs,
      });
    } catch (error) {
      fail(`coding preflight failed: ${describePreflightFailure(error)}`);
    }
    console.log(`coding preflight passed (${checks.join(", ")}) for ${canaryImage}`);
    return;
  }

  if (operation === "preflight") {
    const failure = await dockerCodingPreflight(container, async (image) => {
      try {
        await execFile("docker", ["image", "inspect", image], { maxBuffer: 1024 * 1024 });
        return true;
      } catch {
        return false;
      }
    });
    if (failure) fail(failure);
    console.log(
      `coding preflight passed for ${configuredCodingImages(container)
        .map(([, image]) => image)
        .join(", ")}`,
    );
    return;
  }

  if (operation === "cleanup") {
    const { values } = parseArgs({ args: rest, options: { "run-id": { type: "string" } } });
    if (!values["run-id"]) fail("coding cleanup requires --run-id <id>.");
    const executor = buildConfiguredExecutor({ native: noopExecutor(), db: prisma });
    await executor.stop(values["run-id"], "operator cleanup");
    console.log(`coding cleanup requested for run ${values["run-id"]}`);
    return;
  }

  fail("coding requires preflight or cleanup --run-id <id>.");
}

async function listRuns(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      agent: { type: "string" },
      limit: { type: "string" },
      status: { type: "string" },
    },
  });

  const limit = values.limit ? Number(values.limit) : 20;
  if (!Number.isInteger(limit) || limit <= 0) {
    fail(`--limit must be a positive integer, got "${values.limit}".`);
  }

  if (values.status && !RUN_STATUSES.includes(values.status as RunStatus)) {
    fail(`--status must be one of ${RUN_STATUSES.join(", ")}, got "${values.status}".`);
  }

  let agentId: string | undefined;
  if (values.agent) {
    const agent = await prisma.agent.findUnique({ where: liveAgentWhere({ name: values.agent }) });
    if (!agent) {
      fail(`unknown agent "${values.agent}".`);
    }
    agentId = agent.id;
  }

  const runs = await prisma.run.findMany({
    where: {
      ...(agentId ? { agentId } : {}),
      ...(values.status ? { status: values.status as RunStatus } : {}),
      agent: LIVE_AGENT,
    },
    include: { agent: true },
    orderBy: { startedAt: "desc" },
    take: limit,
  });

  if (runs.length === 0) {
    console.log("no runs found.");
    return;
  }

  for (const r of runs) {
    const finished = r.finishedAt ? r.finishedAt.toISOString() : "-";
    console.log(
      `${r.id}  ${r.agent.name.padEnd(20)}  ${r.trigger.padEnd(9)}  ${r.status.padEnd(9)}  ` +
        `${String(r.tokensIn).padStart(6)} in / ${String(r.tokensOut).padStart(6)} out  ` +
        `$${Number(r.costUsd).toFixed(6)}  started ${r.startedAt.toISOString()}  finished ${finished}`,
    );
  }
}

async function scheduler(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { scope: { type: "string" } } });
  const scope = values.scope ?? "default";
  // Parsed before anything starts, so a malformed CODING_MAX_CONCURRENT or
  // CODING_QUEUE_TIMEOUT_SEC fails fast.
  const concurrency = loadCodingConcurrencyConfig();

  let modelCatalog: CatalogStore;
  try {
    modelCatalog = await startModelCatalog(prisma);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }

  const config = loadProviderConfig();
  const llm = buildLlmProvider();
  const engine = buildEngine();
  const secrets = buildSecrets();
  const datastore = buildDatastore(secrets);
  const memory = buildMemory(secrets);
  const runSteps = buildRunSteps(secrets);
  const reviewHosts = buildReviewHosts(process.env, prisma);
  const issueTrackers = buildIssueTrackers();
  const chat = buildChatProviders();
  // One repository-access gate (and cache) for native repo_* calls and coding runs.
  const repoAccess = createRepoAccessGate({ db: prisma, hosts: reviewHosts });
  // Patched with the composed executor below, as startMcp does: native runs read
  // `providers.executor` at call time, so their delegate_to_* calls can dispatch coding and
  // sandbox-mode sub-agents through the same RoutingExecutor.
  const nativeProviders: NativeRunProviders = {
    llm,
    engine,
    datastore,
    secrets,
    memory,
    reviewHosts,
    issueTrackers,
    repoAccess,
    runSteps,
    publicOrigin: httpOrigin(process.env.MCP_CANONICAL_URI),
  };
  const nativeExecutor = buildExecutor(config, nativeProviders, prisma);
  const power = buildPower({ env: process.env, db: prisma });
  if (power.enabled) {
    void power.checkAccess().then(
      (missing) => {
        if (missing.length) cliLog.warn(`low_power_scale_forbidden: missing ${missing.join(", ")}`);
      },
      (err) => cliLog.warn({ err }, "low_power_access_check_failed"),
    );
  }
  // Read again at each tool call; checked here so a bad value stops start-up, not every run.
  loadToolMaxTimeoutMs();
  loadMcpServersMode();
  loadMcpMaxCallsPerRun();
  // One Substrate client for the process, shared by the job launcher and the native sandbox.
  const substrateApi = buildSharedSubstrateApi(process.env);
  const executor = buildConfiguredExecutor({
    substrateApi,
    native: nativeExecutor,
    db: prisma,
    providerConfig: config,
    repoAccess,
    power,
    secretCipher: nativeProviders.secrets,
    runSteps,
    // Sandbox-mode native runs (docs/native-sandbox.md); undefined when NATIVE_SANDBOX_LAUNCHER is unset.
    nativeSandbox: buildNativeSandboxExecutor({ db: prisma, providers: nativeProviders, power, substrateApi }),
  });
  nativeProviders.executor = executor;
  await executor.launch?.();
  warmUpExecutor(executor);
  const reconciler = startReconciler({
    db: prisma,
    executor,
    reviewHosts,
    issueTrackers,
    deferredReviews: {
      db: prisma,
      executor,
      hosts: reviewHosts,
      repoAccess,
      issueTrackers,
      secretCipher: nativeProviders.secrets,
    },
    // Comment threads sent to runs that ended unanswered (lost, failed to start, missed hook).
    documentRuns: {
      db: prisma,
      cipher: secrets,
      executor,
      // A reconcile run started from the sweep files its start failure as a send's is.
      selfDefects: { db: prisma, issueTrackers },
    },
  });
  const notifications = await startNotifications({
    db: prisma,
    chat,
    personal: buildPersonalNotifiers(chat),
    origin: httpOrigin(process.env.MCP_CANONICAL_URI),
  });
  // Run hooks deliver with or without a chat provider (every replica; a lease elects one sender).
  const runHooks = startRunHookDispatcher({
    db: prisma,
    secrets: nativeProviders.secrets,
    datastore: nativeProviders.datastore,
    chat,
  });
  const selfDefects = { db: prisma, issueTrackers };
  const runStepSweeper = new RunStepSweeper(prisma);
  const sched = startScheduler({
    executor,
    db: prisma,
    scope,
    selfDefects,
    secretCipher: nativeProviders.secrets,
    onLeaderTick: async () => {
      await drainCodingQueue({ db: prisma, executor, ...concurrency, selfDefects });
      // Runs the native sandbox gateway dispatched (or asked to stop): it holds no executor of its own.
      await drainDeferredRuns({
        db: prisma,
        executor,
        beforeStart: (runId) => resolveDeferredCodingRun({ db: prisma, executor, runId }),
        onStartFailed: (runId, err) => markRunFailedFromExecutorError(prisma, runId, err, selfDefects),
      });
      await drainRunFollowUps({
        db: prisma,
        handlers: runFollowUpHandlersFor({ db: prisma, executor, issueTrackers }),
      });
      // Notifier agents' due batches: one run per agent with waiting events (core/notifier/batches.ts).
      await drainNotifierBatches({ db: prisma, executor, selfDefects });
      await power.sleepIfIdle().catch((err) => cliLog.warn({ err }, "power_sleep_failed"));
      await runStepSweeper.maybeSweep();
    },
  });

  // Remote MCP server health (docs/mcp-servers.md, "Health checks"), from the leader only.
  const mcpHealth = startMcpHealthLoop({
    isLeader: () => sched.isLeader(),
    probe: () =>
      probeMcpServers({ db: prisma, cipher: nativeProviders.secrets, fetchImpl: nativeProviders.sandboxFetch }),
  });
  // Custom tool health (docs/security-deployment.md, "Custom tool health"), from the leader only.
  const toolHealth = startToolHealthLoop({
    isLeader: () => sched.isLeader(),
    probe: () => probeTools({ db: prisma, cipher: nativeProviders.secrets, fetchImpl: nativeProviders.sandboxFetch }),
  });

  console.log(`wardby scheduler started (scope "${scope}"). Press Ctrl+C to stop.`);

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      console.log("\nwardby scheduler shutting down...");
      // Wait for a pass already in flight before the executor closes under it.
      runHooks.stop();
      void Promise.all([sched.stop(), reconciler.stop(), notifications.stop(), mcpHealth.stop(), toolHealth.stop()])
        .then(() => executor.close?.())
        .catch((err: unknown) => cliLog.warn({ err }, "executor close failed during scheduler shutdown"))
        .finally(() => {
          modelCatalog.close();
          resolve();
        });
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

/**
 * The native sandbox gateway on its own (docs/native-sandbox.md): only the internal listener
 * sandbox workers call, on NATIVE_GATEWAY_LISTEN (default 0.0.0.0:8790). It never starts or
 * stops a run itself — workers can reach it, so it holds no Docker socket or cluster
 * credential: a delegation it makes is started by the scheduler leader (DeferredExecutor).
 * It needs the server's database and LLM/integration settings, nothing more.
 */
async function nativeGateway(): Promise<void> {
  const listen = parseGatewayListen(process.env.NATIVE_GATEWAY_LISTEN) ?? { host: "0.0.0.0", port: 8790 };
  try {
    loadToolMaxTimeoutMs();
    loadMcpServersMode();
    loadMcpMaxCallsPerRun();
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  let modelCatalog: CatalogStore;
  try {
    modelCatalog = await startModelCatalog(prisma);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  const secrets = buildSecrets();
  const reviewHosts = buildReviewHosts(process.env, prisma);
  const providers: NativeRunProviders = {
    llm: buildLlmProvider(),
    engine: buildEngine(),
    datastore: buildDatastore(secrets),
    secrets,
    memory: buildMemory(secrets),
    reviewHosts,
    issueTrackers: buildIssueTrackers(),
    repoAccess: createRepoAccessGate({ db: prisma, hosts: reviewHosts }),
    executor: new DeferredExecutor(prisma),
    runSteps: buildRunSteps(secrets),
    publicOrigin: httpOrigin(process.env.MCP_CANONICAL_URI),
  };
  const server = await startGatewayServer(listen, {
    db: prisma,
    providers,
    // Coding runs' MCP calls, forwarded by the coding proxy's /mcp route (its own token auth).
    // A Claude Code run's native tools run here too, with the same datastore and secrets a native run uses.
    codingMcp: {
      db: prisma,
      cipher: secrets,
      datastore: providers.datastore,
      log: logger.child({ module: "coding-mcp" }),
    },
    // Substrate startup canaries' verdicts (NATIVE_SANDBOX_LAUNCHER=substrate), each with its own capability.
    canaries: new PrismaNativeCanaryStore(prisma),
  });
  // The deny port (NATIVE_GATEWAY_DENY_PORT, default 8791) serves nothing: a worker that can reach the
  // gateway port but not this one proves its NetworkPolicy is programmed and port-scoped.
  const denyPort = Number(process.env.NATIVE_GATEWAY_DENY_PORT ?? NATIVE_GATEWAY_DENY_PORT);
  const deny = await startDenyPortListener(listen.host, denyPort);
  console.error(`wardby native-gateway listening on ${listen.host}:${listen.port}. Press Ctrl+C to stop.`);
  await new Promise<void>((resolve) => {
    const shutdown = () => {
      server.close(() => {
        modelCatalog.close();
        void deny.close().finally(resolve);
      });
      server.closeIdleConnections();
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

async function mcp(): Promise<void> {
  const handle = await startMcp();
  // startMcp() resolves once the transport is up (bound/listening), not
  // when it stops — block here the same way `scheduler` does, so main()'s
  // `finally { prisma.$disconnect() }` doesn't tear the connection down
  // out from under a server that's still supposed to be running.
  //
  // stderr, not stdout: in stdio mode stdout IS the JSON-RPC protocol
  // stream (unlike `scheduler`, which owns no such stream), so a stray
  // console.log here would corrupt every stdio-connected client.
  console.error("wardby mcp started. Press Ctrl+C to stop.");
  await new Promise<void>((resolve) => {
    const shutdown = () => {
      console.error("\nwardby mcp shutting down...");
      void Promise.resolve(handle.close())
        .catch((err: unknown) => cliLog.warn({ err }, "mcp handle close failed during shutdown"))
        .finally(resolve);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

async function serve(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { scope: { type: "string" } } });
  const handle = await startServe({ scope: values.scope });
  // stderr, like `mcp`: stdout must stay clean in case a future transport
  // multiplexes it, and this keeps the two commands' output consistent.
  console.error(`wardby serve started (scope "${values.scope ?? "default"}"). Press Ctrl+C to stop.`);
  await new Promise<void>((resolve) => {
    const shutdown = () => {
      console.error("\nwardby serve shutting down...");
      void handle
        .close()
        .catch((err: unknown) => cliLog.warn({ err }, "serve close failed during shutdown"))
        .finally(resolve);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

async function importCommand(rest: string[]): Promise<void> {
  const opts = parseImportArgs(rest);

  // runImport builds an LLM provider and classifies each agent's model as
  // routable/unroutable from currentModelCatalog() — without a store
  // started here first, that falls back to the shipped catalog, so an
  // admin-disabled model would be (wrongly) imported as routable and a
  // DB-only custom model would be (wrongly) imported as disabled.
  let modelCatalog: CatalogStore;
  try {
    modelCatalog = await startModelCatalog(prisma);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }

  try {
    const { report, result } = await runImport({ ...opts, db: prisma, env: process.env });
    console.log(report);
    if (result) {
      for (const w of result.webhookSecrets) console.log(`webhook secret (${w.agentName}): ${w.secret}`);
    }
  } finally {
    modelCatalog.close();
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);

  try {
    if (command === "auth" && rest[0] === "host-account") {
      // Both auth modes: keyed on Principal, not the self-hosted AuthUser.
      await hostAccountCommand(rest.slice(1), prisma);
    } else if (command === "grants") {
      await grantsCommand(rest, prisma);
    } else if (command === "auth") {
      await authCommand(rest, prisma, process.env.AUTH_CREDENTIAL_HASH_KEY ?? "");
    } else if (command === "help") {
      await helpCommand(rest);
    } else if (command === "agent" && rest[0] === "create") {
      await agentCreate(rest.slice(1));
    } else if (command === "agent" && rest[0] === "list") {
      await agentList();
    } else if (command === "agent" && rest[0] === "schedule") {
      await agentSchedule(rest.slice(1));
    } else if (command === "agent" && rest[0] === "mode") {
      await agentMode(rest.slice(1));
    } else if (command === "tool" && rest[0] === "create") {
      await toolCreate(rest.slice(1));
    } else if (command === "tool" && rest[0] === "attach") {
      await toolAttach(rest.slice(1), false);
    } else if (command === "tool" && rest[0] === "detach") {
      await toolAttach(rest.slice(1), true);
    } else if (command === "tool" && rest[0] === "update") {
      await toolUpdate(rest.slice(1));
    } else if (command === "tool" && rest[0] === "delete") {
      await toolDelete(rest.slice(1));
    } else if (command === "tool" && rest[0] === "make-public") {
      await toolMakePublic(rest.slice(1));
    } else if (command === "tool" && rest[0] === "grant-connection") {
      await toolConnection(rest.slice(1), false);
    } else if (command === "tool" && rest[0] === "revoke-connection") {
      await toolConnection(rest.slice(1), true);
    } else if (command === "tool" && rest[0] === "list") {
      await toolList(rest.slice(1));
    } else if (command === "run") {
      await run(rest[0]);
    } else if (command === "runs") {
      await listRuns(rest);
    } else if (command === "coding") {
      await codingOps(rest);
    } else if (command === "scheduler") {
      await scheduler(rest);
    } else if (command === "native-gateway") {
      await nativeGateway();
    } else if (command === "mcp") {
      await mcp();
    } else if (command === "serve") {
      await serve(rest);
    } else if (command === "import") {
      await importCommand(rest);
    } else {
      fail(CLI_USAGE);
    }
  } finally {
    // A run's last steps are written before the connection goes (bounded: flush never rejects).
    await Promise.all(runStepWriters.map((writer) => writer.flush()));
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
