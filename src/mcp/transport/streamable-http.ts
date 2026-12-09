import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { createMcpHandler, type PerRequestResponseMode } from "@modelcontextprotocol/server";
import { toNodeHandler, hostHeaderValidation } from "@modelcontextprotocol/node";
import type { PrismaClient } from "#prisma";
import type { AuthProvider } from "../../providers/auth/types.js";
import type { SelfHostedAuthProvider } from "../../providers/auth/self-hosted.js";
import type { WardbyMcpServer } from "../server.js";
import type { McpProviders } from "../context.js";
import { authenticate, protectedResourceMetadata } from "../auth/resource-server.js";
import { McpError } from "../errors.js";
import { handleWebhookIngress } from "../webhooks/ingress.js";
import { handleGitHubEventIngress, type GitHubIngressDeps } from "../host-events/github-ingress.js";
import { handleJiraEventIngress, type JiraIngressDeps } from "../host-events/jira-ingress.js";
import { handleOAuthCallback, type OAuthCallbackDeps } from "../host-events/oauth-callback.js";
import { OAUTH_CALLBACK_PATH } from "../../core/oauth-link.js";
import { hostIdentityPurpose, userCallbackPath } from "../../core/host-identity-links.js";
import { canonicalUrl, HTTP_LIMITS, HttpBoundaryError, parseBody, readBody } from "./http-limits.js";
import { browserHandler } from "../auth/self-hosted/browser.js";
import { handleSecretElicitationForm, SECRET_ELICITATION_PATH } from "../tools/secret-elicitation-form.js";
import { handleRunTranscriptDownload, RUN_TRANSCRIPT_DOWNLOAD_PATH } from "../tools/run-transcript-download.js";
import { handleJoinApi, joinApiAction } from "../tools/join-api.js";
import { JOIN_API_BODY_LIMIT } from "../tools/join-link.js";
import type { BlobStore } from "../../providers/storage/types.js";
import { bearerToken, OAUTH_LOOPBACK_COMPLETE_PATH, OAUTH_LOOPBACK_START_PATH } from "../tools/oauth-loopback-link.js";
import {
  handleOAuthLoopbackComplete,
  handleOAuthLoopbackStart,
  OAUTH_LOOPBACK_BODY_LIMIT,
  type OAuthLoopbackRouteDeps,
} from "../tools/oauth-loopback-routes.js";
import { logger } from "../../core/logger.js";
import { VIEWER_API_PREFIX, type ViewerApi } from "../../viewer/http.js";
import type { LiveServer } from "../../web/live/server.js";
import { handleWebRequest, type WebDeps } from "../../web/routes.js";

const httpLog = logger.child({ module: "streamable-http" });

/**
 * close() waits this long for open requests to finish, then cuts them. A
 * connected MCP client's event stream never ends on its own, so without a
 * limit close() would hold shutdown until the pod is killed. On Kubernetes
 * the load balancer has already moved traffic away by then (preStop), and
 * clients reconnect to another instance.
 */
export const CLOSE_GRACE_MS = 10_000;

export interface HttpServerConfig {
  canonicalUri: string;
  httpBind: { host: string; port: number };
  authProviderKind: "delegating" | "self-hosted";
  authorizationServer?: string;
  allowedOrigins?: string[];
  responseMode?: PerRequestResponseMode;
}
export interface StartHttpServerOptions {
  mcp: WardbyMcpServer;
  config: HttpServerConfig;
  auth: { authProvider: AuthProvider; db: PrismaClient; providers: McpProviders };
  selfHosted?: SelfHostedAuthProvider;
  /** Code-review host webhooks; absent = the endpoints answer 404. */
  hostEvents?: { github?: GitHubIngressDeps; jira?: JiraIngressDeps };
  /** The OAuth link browser callback (link_host_account and later purposes); absent = 404. */
  oauthCallback?: OAuthCallbackDeps;
  /**
   * The OAuth secret loopback routes `wardby secret connect` calls (/oauth/loopback/start and
   * /complete); absent = they answer 404. The audience is always "http" here.
   */
  oauthLoopback?: Omit<OAuthLoopbackRouteDeps, "verify" | "audience">;
  /** The admin viewer API (/admin/api/*); absent = those paths answer 404. */
  viewer?: ViewerApi;
  /** The blob store run transcripts are served from (get_run_transcript links); absent = they answer 503. */
  blobs?: BlobStore;
  /** The document pages, share links, browser sign-in and document JSON API; absent = /d/, /s/ and /web/ answer 404. */
  web?: WebDeps;
  /** Live co-editing (WebSocket upgrades on /d/live/<id>); absent = upgrades are refused. */
  live?: LiveServer;
  /** How long close() lets open requests finish before cutting them (default CLOSE_GRACE_MS). */
  closeGraceMs?: number;
}
export interface HttpServerHandle {
  port: number;
  close(): Promise<void>;
}

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res
    .writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers })
    .end(JSON.stringify(body));
}

/** The request path as it may be logged: share-link tokens (a credential) are masked. */
export function loggablePath(rawUrl: string | undefined): string {
  return (rawUrl ?? "").split("?")[0].replace(/^\/s\/[^/]+/, "/s/[token]");
}

export async function startHttpServer(opts: StartHttpServerOptions): Promise<HttpServerHandle> {
  const canonical = canonicalUrl(opts.config.canonicalUri);
  if (opts.config.authProviderKind === "self-hosted" && !opts.selfHosted)
    throw new Error("Missing self-hosted provider.");
  const oauth = opts.config.authProviderKind === "self-hosted" ? browserHandler(opts.selfHosted!) : undefined;
  const origins = new Set([
    canonical.origin,
    ...(opts.config.allowedOrigins ?? []).map((value) => {
      const url = canonicalUrl(value);
      if (url.origin !== value) throw new Error("Allowed origins must be exact origins without paths.");
      return value;
    }),
  ]);
  const validateHost = hostHeaderValidation([canonical.hostname]);
  const nodeHandler = toNodeHandler(createMcpHandler(opts.mcp.factory, { responseMode: opts.config.responseMode }));
  // Requests still being answered, so a close that has to cut them can say which they were.
  const open = new Map<ServerResponse, { method: string; path: string; startedAt: number }>();
  const server = createServer({ maxHeaderSize: 16 * 1024, requireHostHeader: false }, (req, res) => {
    open.set(res, { method: req.method ?? "", path: loggablePath(req.url), startedAt: Date.now() });
    res.once("close", () => open.delete(res));
    void route(req, res).catch((err: unknown) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (err instanceof McpError) {
        sendJson(
          res,
          err.httpStatus,
          { error: "invalid_token" },
          err.wwwAuthenticate ? { "www-authenticate": err.wwwAuthenticate } : {},
        );
      } else if (err instanceof HttpBoundaryError) {
        res.shouldKeepAlive = false;
        // Drain without buffering while the error response flushes, then bound socket cleanup.
        req.resume();
        const timer = setTimeout(() => req.destroy(), 1000);
        timer.unref();
        req.socket.once("close", () => clearTimeout(timer));
        sendJson(res, err.status, { error: err.message }, { connection: "close" });
      } else {
        const id = randomUUID();
        httpLog.error({ err, requestId: id }, "HTTP request failed");
        sendJson(res, 500, { error: "internal_error", id });
      }
    });
  });
  // WebSocket upgrades (live co-editing), with the same host and origin checks as any request.
  server.on("upgrade", (req, socket, head) => {
    const hostCount = req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i].toLowerCase() === "host").length;
    const hostOk = hostCount === 1 && req.headers.host?.toLowerCase() === canonical.host;
    const originOk = !req.headers.origin || origins.has(req.headers.origin);
    if (!hostOk || !originOk || !opts.live?.handleUpgrade(req, socket, head)) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    }
  });
  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const hostCount = req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i].toLowerCase() === "host").length;
    if (hostCount !== 1 || req.headers.host?.toLowerCase() !== canonical.host || !validateHost(req, res)) {
      if (!res.headersSent) sendJson(res, 403, { error: "invalid_host" }, { connection: "close" });
      return;
    }
    if (req.headers.origin && !origins.has(req.headers.origin)) {
      sendJson(res, 403, { error: "invalid_origin" }, { connection: "close" });
      return;
    }
    if (!req.url?.startsWith("/") || req.url.startsWith("//")) throw new HttpBoundaryError(400, "invalid_target");
    const url = new URL(req.url, canonical.origin);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HTTP_LIMITS.requestMs);
    let body: unknown;
    let rawBody: string | undefined;
    try {
      const hasBody =
        req.method === "POST" ||
        req.method === "PUT" ||
        req.method === "PATCH" ||
        req.headers["content-length"] ||
        req.headers["transfer-encoding"];
      if (hasBody) {
        const limit = url.pathname.startsWith("/d/api/")
          ? HTTP_LIMITS.documentJson
          : url.pathname === "/mcp" || url.pathname.startsWith("/webhooks/") || url.pathname.startsWith("/hosts/")
            ? HTTP_LIMITS.json
            : url.pathname === OAUTH_LOOPBACK_START_PATH || url.pathname === OAUTH_LOOPBACK_COMPLETE_PATH
              ? OAUTH_LOOPBACK_BODY_LIMIT
              : joinApiAction(url.pathname)
                ? JOIN_API_BODY_LIMIT
                : HTTP_LIMITS.auth;
        const raw = await readBody(req, limit, controller.signal);
        rawBody = raw;
        body = parseBody(raw, req.headers["content-type"]);
      }
    } finally {
      clearTimeout(timer);
    }

    if (
      req.method === "GET" &&
      (url.pathname === "/.well-known/oauth-protected-resource" ||
        url.pathname ===
          "/.well-known/oauth-protected-resource" + (canonical.pathname === "/" ? "" : canonical.pathname))
    ) {
      // The readiness probe reads this: with Redis configured for live editing but not connected, the replica
      // is not ready (never a silent switch to serving documents another way).
      if (opts.live && !opts.live.ready()) {
        sendJson(res, 503, { error: "live_unavailable" });
        return;
      }
      const authorizationServers =
        opts.config.authProviderKind === "self-hosted"
          ? [canonical.href]
          : [opts.config.authorizationServer].filter((s): s is string => !!s);
      sendJson(res, 200, protectedResourceMetadata({ canonicalUri: canonical.href, authorizationServers }));
      return;
    }
    if (url.pathname === SECRET_ELICITATION_PATH && (req.method === "GET" || req.method === "POST")) {
      await handleSecretElicitationForm(
        req.method,
        url.searchParams.get("t"),
        () => Promise.resolve(body instanceof URLSearchParams ? body : new URLSearchParams()),
        res,
        {
          verify: (token) => opts.mcp.verifyRequestState(token),
          secrets: opts.auth.providers.secrets,
          db: opts.auth.db,
        },
      );
      return;
    }
    if (url.pathname === RUN_TRANSCRIPT_DOWNLOAD_PATH) {
      // The signed link is the credential (no Authorization header); the
      // token is never logged (open-request tracking keeps the path only).
      await handleRunTranscriptDownload(req.method, url.searchParams.get("t"), res, {
        verify: (token) => opts.mcp.verifyRequestState(token),
        audience: "http",
        db: opts.auth.db,
        blobs: opts.blobs,
      });
      return;
    }
    if (url.pathname === OAUTH_LOOPBACK_START_PATH || url.pathname === OAUTH_LOOPBACK_COMPLETE_PATH) {
      // The loopback link is the credential, as `Authorization: Bearer` only (never the query, never
      // logged: open-request tracking keeps the path only); the canonical-Host check has run.
      if (!opts.oauthLoopback) {
        sendJson(res, 404, { error: "not_found" });
        return;
      }
      const handle =
        url.pathname === OAUTH_LOOPBACK_START_PATH ? handleOAuthLoopbackStart : handleOAuthLoopbackComplete;
      await handle({ method: req.method, token: bearerToken(req.headers.authorization), body }, res, {
        ...opts.oauthLoopback,
        verify: (token) => opts.mcp.verifyRequestState(token),
        audience: "http",
      });
      return;
    }
    const joinAction = joinApiAction(url.pathname);
    if (joinAction) {
      // `wardby join -` (join_run's terminal link): the link's token is the credential, as
      // `Authorization: Bearer` only (never the query, never logged: open-request tracking keeps the
      // path only); the canonical-Host check has run.
      const writer = opts.auth.providers.runSteps;
      await handleJoinApi(
        { method: req.method, action: joinAction, token: bearerToken(req.headers.authorization), body },
        res,
        {
          verify: (token) => opts.mcp.verifyRequestState(token),
          mint: (payload) => opts.mcp.mintRequestState(payload),
          audience: "http",
          db: opts.auth.db,
          ...(writer?.recordJoin ? { recordJoin: writer.recordJoin.bind(writer) } : {}),
          executor: opts.auth.providers.executor,
        },
      );
      return;
    }
    if (oauth && (await oauth(req, res, url, body))) return;
    const webhook = /^\/webhooks\/([^/]+)$/.exec(url.pathname);
    if (webhook && req.method === "POST") {
      if (!body || Array.isArray(body) || body instanceof URLSearchParams)
        throw new HttpBoundaryError(415, "expected_json_object");
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
      const result = await handleWebhookIngress(
        webhook[1],
        { headers, body: body as Record<string, unknown> },
        opts.auth.db,
        opts.auth.providers.executor,
        opts.auth.providers.issueTrackers,
        opts.auth.providers.secrets,
      );
      sendJson(res, result.status, result.body);
      return;
    }
    if (url.pathname === "/hosts/github/events" && req.method === "POST") {
      if (!opts.hostEvents?.github) {
        sendJson(res, 404, { error: "not_found" });
        return;
      }
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
      const result = await handleGitHubEventIngress({ headers, rawBody: rawBody ?? "" }, opts.hostEvents.github);
      sendJson(res, result.status, result.body);
      if (result.afterResponse) {
        void result.afterResponse().catch((err: unknown) => httpLog.warn({ err }, "host event follow-up failed"));
      }
      return;
    }
    if (url.pathname === "/hosts/jira/events" && req.method === "POST") {
      if (!opts.hostEvents?.jira) {
        sendJson(res, 404, { error: "not_found" });
        return;
      }
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
      const result = await handleJiraEventIngress({ headers, rawBody: rawBody ?? "" }, opts.hostEvents.jira);
      sendJson(res, result.status, result.body);
      if (result.afterResponse) {
        void result.afterResponse().catch((err: unknown) => httpLog.warn({ err }, "host event follow-up failed"));
      }
      return;
    }
    if (url.pathname === userCallbackPath("github") && req.method === "GET") {
      // Unauthenticated by design (a browser redirect from GitHub): the
      // single-use, hashed OAuth state is what binds it to a link request,
      // and the canonical-Host check above has already run. The GitHub App's
      // registered Callback URL, so it stays an alias of OAUTH_CALLBACK_PATH.
      if (!opts.oauthCallback?.adapters.has(hostIdentityPurpose("github"))) {
        sendJson(res, 404, { error: "not_found" });
        return;
      }
      await handleOAuthCallback(url, res, opts.oauthCallback, {
        target: "GitHub",
        tool: "link_host_account",
        purposePrefix: "host-identity:",
      });
      return;
    }
    if (url.pathname === OAUTH_CALLBACK_PATH && req.method === "GET") {
      // Unauthenticated for the same reason as the GitHub callback above.
      if (!opts.oauthCallback?.adapters.size) {
        sendJson(res, 404, { error: "not_found" });
        return;
      }
      await handleOAuthCallback(url, res, opts.oauthCallback);
      return;
    }
    if (url.pathname.startsWith(VIEWER_API_PREFIX) || url.pathname === "/admin" || url.pathname === "/admin/") {
      if (opts.viewer && (await opts.viewer.handle(req, res, url))) return;
      sendJson(res, 404, { error: "not_found" });
      return;
    }
    if (url.pathname === "/mcp") {
      if (req.method === "POST" && (!body || body instanceof URLSearchParams))
        throw new HttpBoundaryError(415, "expected_json");
      const ctx = await authenticate(
        { authorization: req.headers.authorization },
        { ...opts.auth, canonicalUri: canonical.href },
      );
      (req as IncomingMessage & { auth?: unknown }).auth = {
        token: "",
        clientId: ctx.principal.subject,
        scopes: [...ctx.scopes],
        extra: {
          principal: ctx.principal,
          tokenIdentity: ctx.tokenIdentity,
          roles: ctx.roles,
          actsFor: ctx.actsFor,
          teamIds: ctx.teamIds,
        },
      };
      await nodeHandler(req, res, body);
      return;
    }
    if (opts.web && (await handleWebRequest(req, res, url, body, opts.web))) return;
    sendJson(res, 404, { error: "not_found" });
  }
  server.requestTimeout = HTTP_LIMITS.requestMs;
  server.headersTimeout = HTTP_LIMITS.headersMs;
  server.keepAliveTimeout = 5_000;
  server.maxRequestsPerSocket = 100;
  const cleanupTimer =
    opts.config.authProviderKind === "self-hosted"
      ? setInterval(() => {
          void opts.selfHosted!.cleanup().catch((err) => httpLog.error({ err }, "OAuth cleanup failed"));
        }, 15 * 60_000)
      : undefined;
  cleanupTimer?.unref();
  server.once("close", () => clearInterval(cleanupTimer));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.config.httpBind.port, opts.config.httpBind.host, resolve);
  });
  const address = server.address();
  return {
    port: typeof address === "object" && address ? address.port : opts.config.httpBind.port,
    close: () =>
      new Promise((resolve, reject) => {
        opts.viewer?.closeStreams();
        opts.web?.events?.closeStreams();
        // Live documents' last saves and lease releases finish before close resolves (and the database goes).
        const liveClosed = opts.live?.close().catch(() => undefined);
        const cut = setTimeout(() => {
          const now = Date.now();
          const requests = [...open.values()].map((r) => ({
            method: r.method,
            path: r.path,
            openSeconds: Math.round((now - r.startedAt) / 1000),
          }));
          httpLog.info({ requests }, "HTTP connections still open after the close grace; closing them");
          server.closeAllConnections();
        }, opts.closeGraceMs ?? CLOSE_GRACE_MS);
        server.close((err) => {
          clearTimeout(cut);
          if (err) reject(err);
          else void Promise.resolve(liveClosed).then(() => resolve());
        });
        server.closeIdleConnections();
      }),
  };
}
