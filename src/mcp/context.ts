/**
 * Per-request context every MCP tool handler receives: who's calling
 * (principal + granted scopes) and what they can call into. Narrowed to
 * the seams Phase 4's tool modules actually touch (llm/engine/datastore/
 * secrets/executor/memory) — same `Pick<ProviderRegistry, ...>` narrowing
 * this codebase already uses for `executeRun`/`RunnerDb`, since the full
 * registry also carries jobs/email/auth/storage seams no Phase 4 tool
 * needs and this plan never builds real adapters for.
 */
import type { Principal, PrismaClient } from "#prisma";
import type { RequestStateAccessor } from "@modelcontextprotocol/server";
import type { ProviderRegistry } from "../providers/index.js";
import type { RepoAccessGate } from "../core/repo-access.js";
import type { RunStepSink } from "../core/run-steps/types.js";
import type { IssueTrackerRegistry } from "../providers/issue-tracker/types.js";
import type { HostUserAuthorizerRegistry, ReviewHostRegistry } from "../providers/review-host/types.js";
import type { ExportDeps } from "../core/documents/exports.js";
import type { Power } from "../core/power.js";
import type { ChatProviderRegistry } from "../providers/chat/types.js";
import type { PersonalNotifierRegistry } from "../core/personal-notify/types.js";
import type { safeFetch, SafeFetchOptions } from "../sandbox/safe-fetch.js";

export type McpProviders = Pick<
  ProviderRegistry,
  "llm" | "engine" | "datastore" | "secrets" | "executor" | "memory"
> & {
  reviewHosts?: ReviewHostRegistry;
  /** Issue trackers (Jira); empty or absent = no issue-tracker integration. */
  issueTrackers?: IssueTrackerRegistry;
  /** Chat providers for workflow notifications (Slack); empty or absent = notifications off. */
  chat?: ChatProviderRegistry;
  /** Personal notifications (a Slack DM when mentioned); empty or absent = not set up: nothing offered or sent. */
  personal?: PersonalNotifierRegistry;
  /** Identity linking (link_host_account); empty or absent = linking disabled. */
  hostUserAuthorizers?: HostUserAuthorizerRegistry;
  /**
   * Repository authorization (link_repository, coding profiles, host events).
   * Absent = nothing can be authorized through host access (fail closed);
   * only admin approvals still work.
   */
  repoAccess?: RepoAccessGate;
  /** PNG/PDF design exports (export_document); absent = those formats answer export_renderer_unavailable. */
  exports?: ExportDeps;
  /** Low-power mode (scale idle proxy/gateway to zero); absent = DISABLED_POWER. */
  power?: Power;
  /** Overrides the outbound call to remote MCP servers (register/update/refresh_mcp_server) — tests only. */
  sandboxFetch?: typeof safeFetch;
  /** The fetch policy for OAuth secret sign-in (create_secret with oauth); absent in production, tests allow-list their fake. */
  sandboxFetchOptions?: SafeFetchOptions;
  /** Records runs' steps; also what the run-steps listener writes through. */
  runSteps?: RunStepSink;
};

export interface McpRequestContext {
  principal: Principal;
  scopes: Set<string>;
  /**
   * The bearer token's identity claims (providers/auth/types.ts IDENTITY_CLAIMS), for `whoami`.
   * Absent for the stdio operator and for test contexts. Never the token.
   */
  tokenIdentity?: Readonly<Record<string, string>>;
  /**
   * The caller's wardby roles (resource-server.ts ROLE_PERMISSIONS), resolved
   * per request, never cached: a privileged scope is honoured only when one
   * of these grants it (see authorize). Absent/empty = member.
   */
  roles?: readonly string[];
  /**
   * The principal ids the caller acts for: its own, then each team's backing
   * principal (a Personal team's is the caller's own, so it is listed once).
   * An owner check is `ownerId in actsFor`. Resolved per request with `roles`
   * (core/teams/standing.ts). Absent = just `principal.id`.
   */
  actsFor?: readonly string[];
  /** Ids of the teams the caller belongs to, Personal team included. Absent = none known. */
  teamIds?: readonly string[];
  /**
   * The stdio local operator (set only by index.ts localOperatorContext):
   * owner of every resource for access checks, unfiltered listings. Depends
   * on the transport, never on the principal, so an HTTP caller whose
   * subject equals LOCAL_PRINCIPAL never gets it (A10). It never bypasses
   * the binding rules (auth/access.ts requireBindingOwner), unlike an
   * owner-all caller.
   */
  operator?: boolean;
  /**
   * The server's resource identifier, for tool handlers that need a
   * field-level scope step-up beyond the tool's own declared scope (e.g.
   * requiring agents:admin only when a mutation touches workerImageRef).
   * Passed to authorize the same way WardbyMcpServer does centrally.
   */
  canonicalUri: string;
  /**
   * stdio only: the http(s) origin of MCP_CANONICAL_URI when the operator set
   * one, for links to Wardby's pages (documents, share links). Over HTTP the
   * canonical URI's own origin is used. Absent = links are given as paths.
   */
  publicOrigin?: string;
  providers: McpProviders;
  db: PrismaClient;
  /**
   * The current call's multi-round-trip data (protocol revision 2026-07-28)
   * — present on every call so a tool can tell an initial call from a
   * retried one. `inputResponses` is only populated on a retry;
   * `requestState()` returns the verified payload minted by
   * `WardbyMcpServer.mintRequestState` on a prior round, or `undefined` on
   * an initial call. See src/mcp/tools/secrets.ts for the one current user.
   */
  mcpReq: { inputResponses?: Record<string, unknown>; requestState: RequestStateAccessor };
  /**
   * Whether THIS call's client declared the Tasks extension
   * (io.modelcontextprotocol/tasks) — read from the modern-era per-request
   * `_meta` envelope (`ctx.mcpReq.envelope.clientCapabilities`). A legacy
   * (2025-era) client carries no envelope at all and is therefore always
   * `false` here — Tasks is a 2026-07-28-only concept.
   */
  clientSupportsTasks: boolean;
  /**
   * The calling client declared MCP Apps (io.modelcontextprotocol/ui with text/html;profile=mcp-app), so tools may
   * return card data in the result's _meta for the ui:// view. Unset or false: results are exactly as before.
   */
  clientSupportsApps?: boolean;
}
