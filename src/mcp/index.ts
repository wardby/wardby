/**
 * MCP composition root: assembles the real providers, builds one
 * WardbyMcpServer, registers every tool module, and starts whichever
 * transport MCP_TRANSPORT selects. No business logic lives here — this
 * file only wires together pieces every earlier task already built and
 * tested on their own.
 *
 * stdio vs. HTTP diverge on two things a live smoke test surfaced (see the
 * ledger): stdio needs no `MCP_CANONICAL_URI` (there's no HTTP endpoint or
 * OAuth challenge to identify) and constructs no real `AuthProvider` at all
 * (per the design: "stdio local mode: no token; the operator is trusted") —
 * building one unconditionally would make `wardby mcp` over stdio fail on
 * missing `AUTH_JWKS_URI`/`AUTH_SIGNING_KEY` a deployment running stdio-only
 * never needed to set.
 */
import { loadToolMaxTimeoutMs } from "../config/tool-timeout.js";
import { loadMcpServersMode } from "../config/mcp-servers.js";
import { loadMcpMaxCallsPerRun } from "../config/mcp-call-limit.js";
import { startupTestSimulators } from "../config/test-simulators.js";
import {
  loadProviderConfig,
  loadMcpConfig,
  loadShutdownDrainSeconds,
  loadAuthConfig,
  loadGitHubEventConfig,
  loadJiraConfig,
  loadGitHubVcsConfig,
  loadBlobStoreConfig,
  loadSecretConfig,
  loadWebOidcConfig,
} from "../config/providers.js";
import { createDocumentStreams } from "../web/events.js";
import { createWorkStreams } from "../web/work-events.js";
import { liveAdvertiseAddress } from "../web/live/address.js";
import { loadLiveConfig } from "../web/live/config.js";
import { createLiveServer } from "../web/live/server.js";
import { createOidcLogin } from "../web/oidc-login.js";
import { sendThreadsToAgent } from "../core/documents/agent-loop.js";
import { createDocumentEventBus } from "../core/documents/events.js";
import { createProjectEventBus } from "../core/projects/events.js";
import { startWaitingNotifier } from "../core/projects/waiting.js";
import { projectsOfRun } from "../web/project-follow.js";
import type { WebDeps } from "../web/routes.js";
import { prisma } from "../core/db.js";
import { guardDatastore, guardAgentMemory } from "../core/secret-guarded-stores.js";
import { createDbSecretWriteGuard } from "../core/secret-guard.js";
import { waitForInFlightRuns } from "../core/in-flight-runs.js";
import { NativeEngine } from "../core/engine-native.js";
import { resolveLlmRegistrations, RoutingLlmProvider } from "../providers/llm/index.js";
import { startModelCatalog } from "../providers/llm/catalog-store.js";
import { PostgresDatastore } from "../providers/datastore/index.js";
import { PostgresAgentMemory } from "../providers/memory/index.js";
import { buildConfiguredExecutor, buildExecutor } from "../providers/executor/index.js";
import { buildSharedSubstrateApi } from "../providers/substrate/composition.js";
import { buildNativeSandboxExecutor } from "../native-worker/composition.js";
import { buildSecretCipher } from "../providers/secrets/index.js";
import { buildIssueTrackers } from "../providers/issue-tracker/index.js";
import { buildHostUserAuthorizers, buildReviewHosts } from "../providers/review-host/index.js";
import { buildChatProviders } from "../providers/chat/index.js";
import { buildPersonalNotifiers } from "../providers/personal-notify/index.js";
import { installMentionNotifications } from "../core/personal-notify/mentions.js";
import { createRepoAccessGate } from "../core/repo-access.js";
import { hostIdentityAdapter, oauthRedirectUri } from "../core/host-identity-links.js";
import type { OAuthLinkAdapter } from "../core/oauth-link.js";
import { oauthSecretAdapter } from "../core/oauth-secrets.js";
import type { NativeRunProviders } from "../core/runner.js";
import { buildAuthProvider } from "../providers/auth/index.js";
import { GitHubAppClient } from "../providers/vcs/github.js";
import { loadGitHubAllowedAccounts } from "../config/github-allowed-accounts.js";
import { loadRendererConfig } from "../config/renderer.js";
import { RENDERER_WAKE_TIMEOUT_MS } from "../core/documents/exports.js";
import { createRendererClient } from "../core/documents/renderer-client.js";
import type { SelfHostedAuthProvider } from "../providers/auth/self-hosted.js";
import { buildMcpServer, type WardbyMcpServer } from "./server.js";
import { buildPower } from "../core/power-composition.js";
import type { McpProviders, McpRequestContext } from "./context.js";
import type { Principal, PrismaClient } from "#prisma";
import { countUnattendedSchedules, unattendedSchedulesWarning } from "./unattended-schedules.js";
import { logZod3ToolWarnings } from "../core/zod3-window.js";
import { runStdioServer } from "./transport/stdio.js";
import { startHttpServer } from "./transport/streamable-http.js";
import { resolvePrincipal } from "./auth/principal.js";
import { ROLE_NAMES, SCOPES_SUPPORTED, authenticate } from "./auth/resource-server.js";
import { canonicalUrl } from "./transport/http-limits.js";
import { createViewerApi } from "../viewer/http.js";
import { createViewerEventBus } from "../viewer/event-bus.js";
import { buildInfraInfo } from "../viewer/infra.js";
import { registerAgentTools } from "./tools/agents.js";
import { registerAgentPromptVersionTools } from "./tools/agent-prompt-versions.js";
import { registerServiceTools } from "./tools/services.js";
import { registerBudgetGroupTools } from "./tools/budget-groups.js";
import { registerSolutionGroupTools } from "./tools/solution-groups.js";
import { registerModelCatalogTools } from "./tools/model-catalog.js";
import { registerTeamTools } from "./tools/teams.js";
import { registerPowerTools } from "./tools/power.js";
import { registerVersionTool } from "./tools/version.js";
import { registerWhoamiTool } from "./tools/whoami.js";
import { registerFrictionTools } from "./tools/friction.js";
import { registerHelpTools } from "./tools/help.js";
import { registerTriggerTool } from "./tools/trigger.js";
import { registerRequestWorkTool } from "./tools/request-work.js";
import { registerToolAuthoringTools } from "./tools/tools.js";
import { registerExposedToolTools } from "./tools/exposed-tools.js";
import { registerToolVersionTools } from "./tools/tool-versions.js";
import { registerSchedulingTools } from "./tools/scheduling.js";
import { registerRunTools } from "./tools/runs.js";
import { registerStopRunTool } from "./tools/stop-run.js";
import { registerCostReportTools } from "./tools/cost-report.js";
import { registerDatastoreTools } from "./tools/datastore.js";
import { registerSubAgentTools } from "./tools/subagents.js";
import { registerAgentLinkTools } from "./tools/agent-links.js";
import { registerGrantTools } from "./tools/grants.js";
import { registerHostProviderTools } from "./tools/host-providers.js";
import { registerMcpServerTools } from "./tools/mcp-servers.js";
import { registerSkillTools } from "./tools/skills.js";
import { registerRepositoryTools } from "./tools/repositories.js";
import { registerIssueProjectTools } from "./tools/issue-projects.js";
import { registerNotificationChannelTools } from "./tools/notification-channels.js";
import { registerRunHookTools } from "./tools/run-hooks.js";
import { registerEventSubscriptionTools } from "./tools/event-subscriptions.js";
import { registerNotifierTools } from "./tools/notifiers.js";
import { registerSystemToolTools } from "./tools/system-tools.js";
import { registerHostAccountTools } from "./tools/host-accounts.js";
import { registerMemoryTools } from "./tools/memory.js";
import { registerPackageTools } from "./tools/packages.js";
import { registerSecretsTools, type SecretElicitationUrlBuilder, type SecretsToolsOptions } from "./tools/secrets.js";
import { httpOrigin as publicHttpOrigin, registerDocumentTools } from "./tools/documents.js";
import { registerTransferResourceTool } from "./tools/transfer-resource.js";
import { registerWorkTools } from "./tools/work.js";
import { registerWebhookTools } from "./tools/webhooks.js";
import { STDIO_SECRET_PATH, secretFormRoute } from "./tools/secret-elicitation-server.js";
import { createStdioLinkHost } from "./transport/stdio-link-host.js";
import { oauthLoopbackStdioRoutes } from "./tools/oauth-loopback-routes.js";
import { loadRunStepRetentionDays, loadRunStepsLevel } from "../core/run-steps/config.js";
import { buildRunStepWriter } from "../core/run-steps/writer.js";
import { registerRunStepsTool } from "./tools/run-steps.js";
import { registerJoinRunTools, type JoinRunToolOptions } from "./tools/join-run.js";
import { joinApiStdioRoutes } from "./tools/join-api.js";
import { registerRunTranscriptTool } from "./tools/run-transcript.js";
import { handleRunTranscriptDownload, RUN_TRANSCRIPT_DOWNLOAD_PATH } from "./tools/run-transcript-download.js";
import { createBlobStore } from "../providers/storage/index.js";
import type { BlobStore } from "../providers/storage/types.js";
import { SECRET_ELICITATION_PATH } from "./tools/secret-elicitation-form.js";
import { installWorkflowEventRecorder } from "../core/notifications.js";
import { logger } from "../core/logger.js";

const mcpLog = logger.child({ module: "mcp-index" });
const SELF_HOSTED_CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // hourly

/** Says out loud at startup when enabled schedules exist that nothing in this process will fire (see ./unattended-schedules.ts). */
async function warnIfNothingWillFireSchedules(): Promise<void> {
  try {
    const message = unattendedSchedulesWarning(await countUnattendedSchedules(prisma));
    if (message) mcpLog.warn(message);
  } catch (err) {
    // Advisory only - never let it stop the server coming up.
    mcpLog.debug({ err }, "could not check for unattended schedules");
  }
}

/** Placeholder identifier for stdio, which has no HTTP endpoint to name. Never surfaced: stdio's fixed context always holds every scope, so no scope challenge is ever built against it. */
const STDIO_PLACEHOLDER_URI = "urn:wardby:local-stdio";

/**
 * stdio's one fixed identity: the local operator (LOCAL_PRINCIPAL), trusted
 * with every supported scope and every role — whoever can start the
 * process already holds the database and its keys.
 */
export function localOperatorContext(
  principal: Principal,
  providers: McpProviders,
  db: PrismaClient,
  publicOrigin?: string,
): McpRequestContext {
  return {
    ...(publicOrigin ? { publicOrigin } : {}),
    principal,
    scopes: new Set(SCOPES_SUPPORTED),
    roles: [...ROLE_NAMES],
    // Full access to every resource (resource-sharing grants spec §3.9),
    // but never past the binding rules.
    operator: true,
    canonicalUri: STDIO_PLACEHOLDER_URI,
    providers,
    db,
    clientSupportsTasks: false,
    // Placeholder — server.ts's resolveCtx overwrites this with the
    // current call's real mcpReq on every dispatch.
    mcpReq: { requestState: () => undefined },
  };
}

/** Registers the full Phase 4 tool surface — every module, in one place. */
export function registerAllTools(
  mcp: WardbyMcpServer,
  opts: {
    secretElicitationUrl: SecretElicitationUrlBuilder;
    secretElicitationProtocol: boolean;
    /** Builds a get_run_transcript download URL for a minted token; absent = transcripts are not served. */
    runTranscriptUrl?: (token: string) => Promise<string>;
    /** Whether a blob store is configured to serve run transcripts from. */
    blobStoreConfigured?: boolean;
    /** Which host serves those links (default http). */
    runTranscriptAudience?: "stdio" | "http";
    /** Rebuilds the process's installed model CatalogStore after set_model/disable_model/reset_model. */
    refreshModelCatalog?: () => Promise<void>;
    /** Where create_secret's loopback sign-in links point, and which host accepts them; absent = not offered. */
    oauthLoopback: SecretsToolsOptions["oauthLoopback"];
    /** Where join_run's terminal links (`wardby join -`) point, and which host accepts them; absent = not offered. */
    joinLink?: JoinRunToolOptions["link"];
  },
): void {
  registerAgentTools(mcp);
  registerAgentPromptVersionTools(mcp);
  registerServiceTools(mcp);
  registerBudgetGroupTools(mcp);
  registerSolutionGroupTools(mcp);
  registerModelCatalogTools(mcp, { refresh: opts.refreshModelCatalog });
  registerPowerTools(mcp);
  registerTeamTools(mcp);
  registerHelpTools(mcp);
  registerVersionTool(mcp);
  registerWhoamiTool(mcp);
  registerFrictionTools(mcp);
  registerTriggerTool(mcp);
  registerRequestWorkTool(mcp);
  registerToolAuthoringTools(mcp);
  registerExposedToolTools(mcp);
  registerToolVersionTools(mcp);
  registerSchedulingTools(mcp);
  registerRunTools(mcp);
  const runTranscriptUrl = opts.runTranscriptUrl;
  registerRunTranscriptTool(mcp, {
    downloadUrl: runTranscriptUrl ?? (() => Promise.reject(new Error("run transcripts are not served here"))),
    blobStoreConfigured: runTranscriptUrl !== undefined && opts.blobStoreConfigured === true,
    audience: opts.runTranscriptAudience ?? "http",
  });
  registerRunStepsTool(mcp, { level: loadRunStepsLevel(), retentionDays: loadRunStepRetentionDays() });
  registerStopRunTool(mcp);
  registerJoinRunTools(mcp, opts.joinLink ? { link: opts.joinLink } : {});
  registerCostReportTools(mcp);
  registerDatastoreTools(mcp);
  registerSubAgentTools(mcp);
  registerAgentLinkTools(mcp);
  registerGrantTools(mcp);
  registerRepositoryTools(mcp);
  registerHostProviderTools(mcp);
  registerMcpServerTools(mcp);
  registerSkillTools(mcp);
  registerIssueProjectTools(mcp);
  registerNotificationChannelTools(mcp);
  registerRunHookTools(mcp);
  registerEventSubscriptionTools(mcp);
  registerNotifierTools(mcp);
  registerSystemToolTools(mcp);
  registerHostAccountTools(mcp);
  registerMemoryTools(mcp);
  registerPackageTools(mcp);
  registerSecretsTools(mcp, {
    buildElicitationUrl: opts.secretElicitationUrl,
    protocolElicitation: opts.secretElicitationProtocol,
    oauthLoopback: opts.oauthLoopback,
  });
  registerWebhookTools(mcp);
  registerDocumentTools(mcp);
  registerTransferResourceTool(mcp);
  registerWorkTools(mcp);
}

export interface McpProviderComposition {
  providers: McpProviders;
}

/** Builds the real provider set (LLM/engine/datastore/secrets/executor) — shared by both transports. */
export function buildMcpProviders(): McpProviderComposition {
  const providerConfig = loadProviderConfig();

  const llmResult = resolveLlmRegistrations();
  if (llmResult.kind !== "registrations") {
    throw new Error(
      "No LLM credentials present. Set OPENAI_API_KEY, ANTHROPIC_API_KEY, BEDROCK_REGION (or AWS_REGION), GEMINI_API_KEY, and/or VERTEX_PROJECT (or GOOGLE_CLOUD_PROJECT).",
    );
  }
  const llm = new RoutingLlmProvider(llmResult.registrations);
  const engine = new NativeEngine();
  const secrets = buildSecretCipher(providerConfig);
  const secretGuard = createDbSecretWriteGuard(prisma, secrets);
  const datastore = guardDatastore(new PostgresDatastore(prisma, secrets), secretGuard);
  const memory = guardAgentMemory(new PostgresAgentMemory(prisma), secretGuard);
  // The one run-steps writer of this process (WARDBY_RUN_STEPS, RUN_STEP_RETENTION_DAYS; invalid stops start-up).
  const runSteps = buildRunStepWriter(prisma, secrets);
  const reviewHosts = buildReviewHosts(process.env, prisma);
  const issueTrackers = buildIssueTrackers();
  const hostUserAuthorizers = buildHostUserAuthorizers();
  // Installed here (not just serve/scheduler) so `wardby mcp`, which handles
  // webhooks, records events too; only serve and the scheduler command start
  // the dispatcher.
  const chat = buildChatProviders();
  // Slack DMs (mentions, event subscriptions): only when an admin has set up both the bot and Sign in with Slack.
  const personal = buildPersonalNotifiers(chat);
  installWorkflowEventRecorder(prisma, chat, personal);
  installMentionNotifications(personal);
  // One gate (and one cache) for the whole process: set-time checks in the
  // MCP tools, repo_* calls in native runs, coding runs, and host events.
  const repoAccess = createRepoAccessGate({ db: prisma, hosts: reviewHosts });
  // `nativeProviders` is passed by reference into buildExecutor, and native
  // runs it drives read `this.providers.executor` at call time (not at
  // construction time) — so patching `.executor` on afterward, once the
  // full RoutingExecutor exists, is enough for a native run's own
  // delegate_to_<boundName> dispatch to reach a coding-kind sub-agent
  // through the same composed executor everything else uses. There's no
  // way to hand the native executor a reference to its own wrapping
  // RoutingExecutor before that wrapper is constructed.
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
    publicOrigin: publicHttpOrigin(process.env.MCP_CANONICAL_URI),
  };
  // Read again at each tool call; checked here so a bad value stops start-up, not every run.
  loadToolMaxTimeoutMs();
  loadMcpServersMode();
  loadMcpMaxCallsPerRun();
  const nativeExecutor = buildExecutor(providerConfig, nativeProviders, prisma);
  // One Power for the process, shared by both executors (wake) and the scheduler leader (sleep).
  const power = buildPower({ env: process.env, db: prisma });
  // One Substrate client for the process, shared by the job launcher and the native sandbox.
  const substrateApi = buildSharedSubstrateApi(process.env);
  const executor = buildConfiguredExecutor({
    substrateApi,
    native: nativeExecutor,
    db: prisma,
    providerConfig,
    repoAccess,
    power,
    secretCipher: secrets,
    runSteps,
    // Sandbox-mode native runs (docs/native-sandbox.md); undefined when NATIVE_SANDBOX_LAUNCHER is unset.
    nativeSandbox: buildNativeSandboxExecutor({ db: prisma, providers: nativeProviders, power, substrateApi }),
  });
  nativeProviders.executor = executor;

  return {
    providers: {
      llm,
      engine,
      datastore,
      secrets,
      executor,
      memory,
      reviewHosts,
      issueTrackers,
      hostUserAuthorizers,
      repoAccess,
      chat,
      personal,
      power,
      runSteps,
    },
  };
}

/** Handle returned by `startMcp()` — closes the running transport, then the executor. */
export interface McpServerHandle {
  close(): Promise<void>;
}

export interface StartMcpOptions {
  /**
   * A pre-built provider set. `wardby serve` builds one and shares it, because
   * DbosExecutor is a per-process singleton and two executors cannot coexist
   * (dbos.ts launch()). Built internally when omitted.
   */
  providers?: McpProviders;
  /**
   * Set by a composition root that also runs the scheduler, so startup does
   * not warn that enabled schedules will never fire.
   */
  schedulerAttached?: boolean;
}

/** Awaits `promise` (if any), logging and swallowing a rejection instead of propagating it. */
async function closeQuietly(promise: Promise<void> | undefined, what: string): Promise<void> {
  try {
    await promise;
  } catch (err) {
    mcpLog.warn({ err }, `${what} failed during MCP shutdown`);
  }
}

/**
 * Fire-and-forget: starts the executor's start-up warm-up (e.g. KubernetesJobLauncher's memoized
 * cluster preflight, via RoutingExecutor -> ContainerExecutor -> the job launcher's own `warmUp`)
 * right when a long-running server process starts, so its first coding run doesn't pay for it.
 * Never awaited by its caller and never throws: `warmUp()` on every implementation already swallows
 * its own failure (logging it instead), but this still guards the call site against a surprise
 * rejection, since nothing here may block or fail server start-up. Called from `startMcp` below —
 * i.e. from `wardby mcp` (stdio and HTTP) and from `wardby serve`, which shares this same start-up
 * path — and, separately, from `cli.ts`'s `scheduler()` (`wardby scheduler`), which dispatches
 * scheduled coding runs through its own Kubernetes executor but never starts an MCP server. Never
 * called from a one-shot CLI command (`wardby run`, `coding preflight`, migrations, imports).
 */
export function warmUpExecutor(executor: Pick<McpProviders["executor"], "warmUp">): void {
  void executor.warmUp?.()?.catch((err: unknown) => {
    mcpLog.warn({ err }, "executor warm-up failed unexpectedly");
  });
}

/** The real CLI entry point: `wardby mcp`. Reads config from the environment, starts stdio or HTTP per MCP_TRANSPORT. */
export async function startMcp(options: StartMcpOptions = {}): Promise<McpServerHandle> {
  const mcpConfig = loadMcpConfig();
  // WARDBY_TEST_SIMULATORS (test only): refuses to start beside production configuration.
  startupTestSimulators("server");
  // Parsed up front so a malformed value fails at startup, not at shutdown.
  const drainSeconds = loadShutdownDrainSeconds();
  // Parsed now so a malformed list stops startup instead of failing every event.
  const allowedAccounts = loadGitHubAllowedAccounts();
  mcpLog.info(
    { additionalAccounts: [...allowedAccounts] },
    "GitHub App serves its owner plus WARDBY_GITHUB_ALLOWED_ACCOUNTS",
  );
  // Loads the model catalog before anything else: running on the shipped
  // catalog alone (the fallback currentModelCatalog() uses before a store
  // is installed) would quietly re-enable models an admin turned off.
  // `modelCatalog` is handed to registerAllTools as `refreshModelCatalog`,
  // which the model catalog tools (set_model, disable_model, reset_model)
  // call via `modelCatalog.refreshNow()` after each write — there is no
  // separate refresh tool.
  const modelCatalog = await startModelCatalog(prisma);
  const baseProviders = options.providers ?? buildMcpProviders().providers;
  // PNG/PDF exports, built once and shared by the web routes (canRender) and export_document. Without
  // WARDBY_RENDERER_URL those requests are refused as export_renderer_unavailable. Parsed now so a
  // malformed URL stops startup; only whether one is set is logged, never the URL.
  const rendererConfig = loadRendererConfig();
  mcpLog.info({ configured: rendererConfig.url !== null }, "PNG/PDF export renderer");
  const rendererPower = baseProviders.power;
  const providers: McpProviders = baseProviders.exports
    ? baseProviders
    : {
        ...baseProviders,
        exports: {
          db: prisma,
          renderer: rendererConfig.url ? createRendererClient(rendererConfig.url) : null,
          // Low-power mode keeps the renderer at zero until an export needs it.
          wake:
            rendererPower?.enabled && rendererConfig.url
              ? (id) => rendererPower.ensureAwake("renderer", { timeoutMs: RENDERER_WAKE_TIMEOUT_MS, runId: id })
              : undefined,
        },
      };
  await providers.executor.launch?.();
  warmUpExecutor(providers.executor);
  if (!options.schedulerAttached) await warnIfNothingWillFireSchedules();
  // Zod 3 compatibility window: one warning per custom tool the next release breaks. In the background.
  void logZod3ToolWarnings(prisma, mcpLog);

  // Run transcripts (get_run_transcript) are served from the blob store they were stored in.
  const blobStoreConfig = loadBlobStoreConfig();
  const blobs: BlobStore | undefined = blobStoreConfig ? createBlobStore(blobStoreConfig) : undefined;

  if (mcpConfig.transport === "stdio") {
    const mcp = buildMcpServer({ providers, db: prisma, config: { canonicalUri: STDIO_PLACEHOLDER_URI } });
    // One loopback server for every signed link a stdio tool hands out.
    const linkHost = createStdioLinkHost({
      [STDIO_SECRET_PATH]: secretFormRoute({
        verify: (token) => mcp.verifyRequestState(token),
        secrets: providers.secrets,
        db: prisma,
      }),
      [RUN_TRANSCRIPT_DOWNLOAD_PATH]: (req, res, token) =>
        handleRunTranscriptDownload(req.method, token, res, {
          verify: (t) => mcp.verifyRequestState(t),
          audience: "stdio",
          db: prisma,
          blobs,
        }),
      // `wardby join` (join_run's terminal links): Bearer routes on this same host.
      ...joinApiStdioRoutes({
        verify: (t) => mcp.verifyRequestState(t),
        mint: (payload) => mcp.mintRequestState(payload),
        audience: "stdio",
        db: prisma,
        ...(providers.runSteps?.recordJoin
          ? { recordJoin: providers.runSteps.recordJoin.bind(providers.runSteps) }
          : {}),
        executor: providers.executor,
      }),
      // `wardby secret connect` (create_secret's loopback links): Bearer routes on this same host.
      ...oauthLoopbackStdioRoutes({
        verify: (t) => mcp.verifyRequestState(t),
        audience: "stdio",
        db: prisma,
        cipher: providers.secrets,
        options: providers.sandboxFetchOptions,
        fetchImpl: providers.sandboxFetch,
      }),
    });
    registerAllTools(mcp, {
      secretElicitationUrl: (token) => linkHost.urlFor(STDIO_SECRET_PATH, token),
      runTranscriptUrl: (token) => linkHost.urlFor(RUN_TRANSCRIPT_DOWNLOAD_PATH, token),
      runTranscriptAudience: "stdio",
      // Loopback sign-in links name this process's loopback link host, as transcript links do.
      oauthLoopback: { origin: () => linkHost.origin(), audience: "stdio" },
      joinLink: { origin: () => linkHost.origin(), audience: "stdio" },
      blobStoreConfigured: blobs !== undefined,
      secretElicitationProtocol: mcpConfig.secretElicitationProtocol,
      refreshModelCatalog: () => modelCatalog.refreshNow(),
    });

    // stdio never carries per-call AuthInfo — one fixed, fully-trusted
    // local identity for the whole connection, per the design's own
    // "stdio local mode: no token; the operator is trusted."
    const principal = await resolvePrincipal(mcpConfig.localPrincipal, prisma);
    // Links to the document pages use MCP_CANONICAL_URI's origin when the operator set one.
    mcp.setFixedContext(
      localOperatorContext(principal, providers, prisma, publicHttpOrigin(mcpConfig.canonicalUri) ?? undefined),
    );
    const stdio = runStdioServer(mcp);
    return {
      close: async () => {
        await closeQuietly(stdio.close(), "stdio transport close");
        await closeQuietly(providers.executor.close?.(), "executor close");
        await providers.runSteps?.flush?.();
        modelCatalog.close();
      },
    };
  }

  if (!mcpConfig.canonicalUri) {
    throw new Error("MCP_CANONICAL_URI is required when MCP_TRANSPORT=http.");
  }
  if (!mcpConfig.httpBind) {
    throw new Error("MCP_HTTP_BIND is required when MCP_TRANSPORT=http.");
  }

  const providerConfig = loadProviderConfig();
  const authConfig = loadAuthConfig();
  if (!authConfig.audience || canonicalUrl(mcpConfig.canonicalUri).href !== canonicalUrl(authConfig.audience).href) {
    throw new Error("MCP_CANONICAL_URI and AUTH_AUDIENCE must be identical normalized URLs.");
  }
  const authProviderKind = providerConfig.auth === "self-hosted" ? "self-hosted" : "delegating";
  const authProvider = buildAuthProvider(providerConfig.auth, authConfig, prisma);
  const selfHosted = authProviderKind === "self-hosted" ? (authProvider as SelfHostedAuthProvider) : undefined;

  const mcp = buildMcpServer({
    providers,
    db: prisma,
    config: { canonicalUri: mcpConfig.canonicalUri },
    deriveRequestStateKey: true,
  });
  const httpOrigin = canonicalUrl(mcpConfig.canonicalUri).origin;
  registerAllTools(mcp, {
    secretElicitationUrl: (token) =>
      Promise.resolve(`${httpOrigin}${SECRET_ELICITATION_PATH}?t=${encodeURIComponent(token)}`),
    runTranscriptUrl: (token) =>
      Promise.resolve(`${httpOrigin}${RUN_TRANSCRIPT_DOWNLOAD_PATH}?t=${encodeURIComponent(token)}`),
    oauthLoopback: { origin: () => Promise.resolve(httpOrigin), audience: "http" },
    joinLink: { origin: () => Promise.resolve(httpOrigin), audience: "http" },
    blobStoreConfigured: blobs !== undefined,
    secretElicitationProtocol: mcpConfig.secretElicitationProtocol,
    refreshModelCatalog: () => modelCatalog.refreshNow(),
  });

  const eventConfig = loadGitHubEventConfig();
  const githubConfig = loadGitHubVcsConfig();
  const reviewHosts = providers.reviewHosts;
  const githubApp =
    githubConfig.appId && githubConfig.privateKey
      ? new GitHubAppClient({
          appId: githubConfig.appId,
          privateKey: githubConfig.privateKey,
          apiVersion: githubConfig.apiVersion,
        })
      : undefined;
  const githubEvents =
    eventConfig.webhookSecret && reviewHosts?.github && githubApp
      ? {
          github: {
            db: prisma,
            executor: providers.executor,
            hosts: reviewHosts,
            repoAccess: providers.repoAccess ?? createRepoAccessGate({ db: prisma, hosts: reviewHosts }),
            ...(providers.issueTrackers ? { issueTrackers: providers.issueTrackers } : {}),
            secretCipher: providers.secrets,
            webhookSecret: eventConfig.webhookSecret,
            appIdentity: (opts?: { fresh?: boolean }) => githubApp.appIdentity(opts),
            allowedAccounts: () => allowedAccounts,
            mentionExplanations: eventConfig.mentionExplanations,
            uninstallInstallation: (id: number) => githubApp.deleteInstallation(id),
          },
        }
      : undefined;
  mcpLog.info({ enabled: Boolean(githubEvents) }, "GitHub host events ingress");
  const jiraConfig = loadJiraConfig();
  const jiraEvents =
    jiraConfig && providers.issueTrackers?.jira
      ? {
          db: prisma,
          executor: providers.executor,
          trackers: providers.issueTrackers,
          secretCipher: providers.secrets,
          webhookSecret: jiraConfig.webhookSecret,
        }
      : undefined;
  mcpLog.info({ enabled: Boolean(jiraEvents) }, "Jira host events ingress");
  if (jiraEvents) {
    // Best effort: show which Jira account wardby acts as; never blocks startup.
    void providers.issueTrackers?.jira?.identity().then(
      ({ accountId, displayName, accountType }) =>
        accountType === "atlassian"
          ? mcpLog.error(
              { accountId, displayName, accountType },
              "Jira token belongs to a person's account; wardby refuses to act and the Jira ingress answers 503 until a service account token is configured",
            )
          : mcpLog.info({ accountId, displayName, accountType }, "Jira acting as"),
      (err: unknown) =>
        mcpLog.warn(
          { err: err instanceof Error ? err.message : String(err) },
          "could not read the Jira account identity",
        ),
    );
  }
  if (jiraConfig?.tokenExpiresAt && jiraConfig.tokenExpiresAt.getTime() - Date.now() < 14 * 24 * 60 * 60 * 1000) {
    mcpLog.warn(
      { expiresAt: jiraConfig.tokenExpiresAt.toISOString() },
      "the Jira API token expires within 14 days; rotate WARDBY_JIRA_API_TOKEN",
    );
  }
  const hostEvents =
    githubEvents || jiraEvents
      ? { ...(githubEvents ? githubEvents : {}), ...(jiraEvents ? { jira: jiraEvents } : {}) }
      : undefined;
  const githubAuthorizer = providers.hostUserAuthorizers?.github;
  const oauthAdapters = new Map<string, OAuthLinkAdapter<unknown, unknown>>();
  if (githubAuthorizer) {
    const adapter = hostIdentityAdapter(githubAuthorizer);
    oauthAdapters.set(adapter.purpose, adapter);
  }
  // OAuth secrets (create_secret with oauth) share the callback, whether or not GitHub linking is configured.
  const secretAdapter = oauthSecretAdapter(
    providers.secrets,
    providers.sandboxFetchOptions,
    providers.sandboxFetch,
  ) as OAuthLinkAdapter<unknown, unknown>;
  oauthAdapters.set(secretAdapter.purpose, secretAdapter);
  const oauthCallback = {
    db: prisma,
    cipher: providers.secrets,
    adapters: oauthAdapters,
    redirectUri: (purpose: string) => oauthRedirectUri(httpOrigin, purpose),
  };
  mcpLog.info({ enabled: Boolean(githubAuthorizer) }, "GitHub account linking");

  const canonicalHref = canonicalUrl(mcpConfig.canonicalUri).href;
  const viewerBus = process.env.DATABASE_URL
    ? createViewerEventBus({ connectionString: process.env.DATABASE_URL })
    : undefined;
  // Live document events (GET /d/api/<id>/events), fed by pg_notify from the document services.
  const documentsBus = process.env.DATABASE_URL
    ? createDocumentEventBus({ connectionString: process.env.DATABASE_URL })
    : undefined;
  // Live project events (the project page and a stage document's side bar), fed by pg_notify from the project code.
  const projectsBus = process.env.DATABASE_URL
    ? createProjectEventBus({ connectionString: process.env.DATABASE_URL })
    : undefined;
  // Telling who has it (waiting_for_me): checked after a project changes or one of its runs ends, and for parked
  // projects whose date passed. Records nothing until notifications are set up (core/projects/waiting.ts).
  const stopWaiting = projectsBus
    ? startWaitingNotifier({
        db: prisma,
        projects: projectsBus,
        ...(viewerBus ? { runs: viewerBus, projectsOfRun: (runId: string) => projectsOfRun(prisma, runId) } : {}),
      })
    : undefined;
  const viewer = viewerBus
    ? createViewerApi({
        db: prisma,
        bus: viewerBus,
        authenticate: (authorization) =>
          authenticate({ authorization }, { authProvider, db: prisma, providers, canonicalUri: canonicalHref }),
        canonicalUri: canonicalHref,
        infra: buildInfraInfo(),
        issueSites: jiraConfig ? { jira: jiraConfig.siteUrl } : {},
      })
    : undefined;
  // The document pages (/d/, /s/, /web/). Delegating mode signs browsers in
  // with OIDC against AUTH_ISSUER; self-hosted mode bridges its own login.
  const webOidc = loadWebOidcConfig();
  // The work index's stream shares the document streams' bus, per-session count and shutdown; both hear runs on the
  // Viewer bus and projects on the projects bus.
  const documentStreams = documentsBus
    ? createDocumentStreams({
        bus: documentsBus,
        ...(projectsBus ? { projects: projectsBus } : {}),
        ...(viewerBus ? { runs: viewerBus } : {}),
      })
    : undefined;
  const web: WebDeps = {
    db: prisma,
    cipher: providers.secrets,
    canonicalUri: canonicalHref,
    authMode: authProviderKind,
    ...(selfHosted ? { selfHosted } : {}),
    ...(documentStreams
      ? {
          events: documentStreams,
          workEvents: createWorkStreams({ documents: documentStreams }),
        }
      : {}),
    ...(providers.issueTrackers ? { trackers: providers.issueTrackers } : {}),
    // The same account boundary link_repository checks (ctx.providers.repoAccess).
    ...(providers.repoAccess ? { repoAccess: providers.repoAccess } : {}),
    ...(providers.exports ? { exports: providers.exports } : {}),
    ...(providers.personal ? { personal: providers.personal } : {}),
    // The callers have required write on the document; sendThreadsToAgent checks it again.
    sendThreads: (input) =>
      sendThreadsToAgent(
        prisma,
        {
          executor: providers.executor,
          cipher: providers.secrets,
          selfDefects: { db: prisma, issueTrackers: providers.issueTrackers },
        },
        input,
      ),
    ...(authProviderKind === "delegating"
      ? {
          oidc: createOidcLogin({
            issuer: authConfig.issuer,
            jwksUri: authConfig.jwksUri,
            clientId: webOidc.clientId,
            clientSecret: webOidc.clientSecret,
            scopes: webOidc.scopes,
            subjectClaim: webOidc.subjectClaim,
            canonicalUri: canonicalHref,
            appKey: loadSecretConfig().appKey,
            fetchOptions: providers.sandboxFetchOptions,
            fetchImpl: providers.sandboxFetch,
          }),
        }
      : {}),
  };
  // Live co-editing on the same port; it needs the documents bus (review events) and so a database.
  const live = documentsBus
    ? createLiveServer({
        ...web,
        bus: documentsBus,
        replica: liveAdvertiseAddress(mcpConfig.httpBind),
        ...loadLiveConfig(),
      })
    : undefined;
  const http = await startHttpServer({
    mcp,
    config: {
      canonicalUri: canonicalHref,
      httpBind: mcpConfig.httpBind,
      authProviderKind,
      authorizationServer: authConfig.issuer,
      allowedOrigins: mcpConfig.allowedOrigins,
    },
    auth: { authProvider, db: prisma, providers },
    selfHosted,
    hostEvents,
    oauthCallback,
    oauthLoopback: {
      db: prisma,
      cipher: providers.secrets,
      options: providers.sandboxFetchOptions,
      fetchImpl: providers.sandboxFetch,
    },
    viewer,
    blobs,
    web,
    live,
  });
  const cleanupTimer = selfHosted
    ? setInterval(() => {
        selfHosted.cleanup().catch((err: unknown) => mcpLog.warn({ err }, "self-hosted auth cleanup failed"));
      }, SELF_HOSTED_CLEANUP_INTERVAL_MS)
    : undefined;
  return {
    close: async () => {
      if (cleanupTimer) clearInterval(cleanupTimer);
      stopWaiting?.();
      await closeQuietly(http.close(), "HTTP transport close");
      await closeQuietly(viewerBus?.close(), "viewer event bus close");
      await closeQuietly(documentsBus?.close(), "documents event bus close");
      await closeQuietly(projectsBus?.close(), "projects event bus close");
      // Let the runs this instance is executing finish before the executor
      // closes under them; a run abandoned here is lost, never resumed.
      await waitForInFlightRuns(drainSeconds * 1000);
      await closeQuietly(providers.executor.close?.(), "executor close");
      await providers.runSteps?.flush?.();
      modelCatalog.close();
    },
  };
}
