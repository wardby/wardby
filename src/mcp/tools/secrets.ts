/**
 * MCP secrets tools — thin wrappers over core/secrets.ts. The write-only /
 * never-returned invariants are enforced there (listSecrets already omits
 * value/ciphertext at the source); this file adds ownership on top.
 */
import { inputRequired, inputResponse } from "@modelcontextprotocol/server";
import { Prisma, type PrismaClient } from "#prisma";
import {
  createSecret,
  listSecrets,
  attachSecret,
  detachSecret,
  deleteSecret,
  hostProvidersUsingSecret,
  setSecretBroker,
  WEBHOOK_SECRET_ATTACHED,
  type SecretMetadata,
} from "../../core/secrets.js";
import { mcpServersUsingSecret } from "../../core/mcp-servers.js";
import {
  finishOAuthSecretConnect,
  OAUTH_SECRET_PURPOSE,
  precheckOAuthSecretConnect,
  SECRET_OAUTH_MANAGED,
  startOAuthSecretConnect,
} from "../../core/oauth-secrets.js";
import { oauthRedirectUri } from "../../core/host-identity-links.js";
import { callbackOrigin } from "./host-accounts.js";
import { brokerConfigHash, parseSecretBrokerConfig, type SecretBrokerConfig } from "../../core/secret-broker-config.js";
import type { WardbyMcpServer } from "../server.js";
import type { McpRequestContext } from "../context.js";
import { McpError } from "../errors.js";
import { readableOwnedWhere, requireSecretAccess } from "../auth/ownership.js";
import { authorize, isOwnerAll } from "../auth/resource-server.js";
import {
  OWNER_ID_PROP,
  requireAgentAccess,
  requireBindable,
  requireBindingOwner,
  resolveCreateOwner,
} from "../auth/access.js";
import {
  clearSecretElicitationOutcome,
  clearUnbrokerOutcome,
  consumeSecretElicitationOutcome,
  getSecretElicitationOutcome,
  newCreateLink,
  type SecretElicitationPayload,
} from "./secret-elicitation.js";
import { allowedSecretNames, brokerCompatibilityWarnings } from "./secret-broker-compat.js";
import { textResult } from "./text-result.js";
import {
  agentsReachedBySecret,
  removeRetainedRounds,
  removeRetainedRoundsForSecret,
  removeRetainedRoundsOf,
} from "./retained-rounds.js";
import { describeOAuthSecretError } from "./oauth-secret-errors.js";
import {
  mintOAuthLoopbackLink,
  OAUTH_LOOPBACK_LINK_TTL_MS,
  OAUTH_LOOPBACK_COMMAND,
  type OAuthLoopbackLinkAudience,
  type OAuthLoopbackLinkPayload,
} from "./oauth-loopback-link.js";

const BROKER_SCHEMA_DOC =
  '{ hosts: exact hostnames, pathPrefixes?: ["/..."], placement: { kind: "header", name, format containing {value} } | { kind: "query", name } | { kind: "body", field } | { kind: "basic", username } (Authorization: Basic base64(username:value); store only the token) | { kind: "aws-sigv4", region, service } }';

/** Validates a caller-supplied broker config; an invalid one is the caller's 400. */
function parseBrokerArg(input: unknown): SecretBrokerConfig {
  try {
    return parseSecretBrokerConfig(input);
  } catch (err) {
    throw new McpError(400, err instanceof Error ? err.message : String(err));
  }
}

/** Maps core/secrets.ts's coded errors to MCP statuses; anything else propagates unchanged. */
function mapSecretError(err: unknown): never {
  const message = err instanceof Error ? err.message : String(err);
  if (message.startsWith("secret_not_found")) throw new McpError(404, message);
  if (message.startsWith("secret_oauth_managed")) throw new McpError(409, message);
  if (
    message.startsWith("secret_broker_config_invalid") ||
    message.startsWith("secret_broker_value_invalid") ||
    message.startsWith("host_provider_webhook_secret_short")
  ) {
    throw new McpError(400, message);
  }
  throw err;
}

const CONFIRMATION_CODE_ALONE =
  "Pass confirmationCode on its own with the name; do not combine it with value, broker or oauth.";

const OAUTH_NEEDS_HTTP =
  "Connecting an OAuth secret needs wardby's HTTP transport (the sign-in callback is served at MCP_CANONICAL_URI); " +
  "use an MCP client connected over HTTP.";

const OAUTH_LOOPBACK_MESSAGE =
  "Run this command in a terminal on the computer where you use your browser, and paste the link when it asks: " +
  "it opens the sign-in, then prints a confirmation code. " +
  "Then call create_secret again with the same name and that confirmationCode. " +
  "The link signs in this secret until expiresAt: do not share it.";

/** Maps the OAuth secret flow's errors to MCP statuses (describeOAuthSecretError); anything else propagates unchanged. */
function mapOAuthSecretError(err: unknown): never {
  const described = describeOAuthSecretError(err);
  if (described) throw new McpError(described.status, described.message);
  throw err;
}

interface OAuthArg {
  resource: string;
  scope?: string;
  clientId?: string;
  /** Where the provider sends the browser back: wardby's web callback, or the owner's CLI on 127.0.0.1. */
  callback: "web" | "loopback";
}

/** Validates the caller's `oauth` argument; an invalid one is the caller's 400. */
function parseOAuthArg(input: unknown): OAuthArg {
  const o = input as Record<string, unknown> | null;
  if (typeof o !== "object" || o === null || Array.isArray(o)) throw new McpError(400, "oauth must be an object.");
  for (const key of Object.keys(o)) {
    if (key !== "resource" && key !== "scope" && key !== "clientId" && key !== "callback") {
      throw new McpError(400, `oauth has an unknown field "${key}".`);
    }
  }
  const str = (key: string, required: boolean): string | undefined => {
    const v = o[key];
    if (v === undefined && !required) return undefined;
    if (typeof v !== "string" || v.length === 0) throw new McpError(400, `oauth.${key} must be a non-empty string.`);
    return v;
  };
  const scope = str("scope", false);
  const clientId = str("clientId", false);
  const callback = o.callback ?? "web";
  if (callback !== "web" && callback !== "loopback") {
    throw new McpError(400, 'oauth.callback must be "web" or "loopback".');
  }
  return {
    resource: str("resource", true)!,
    ...(scope ? { scope } : {}),
    ...(clientId ? { clientId } : {}),
    callback,
  };
}

/**
 * Non-blocking warnings: tools that can see this secret (under any alias it is
 * attached as) but still read it with secrets.get(), which a brokered secret refuses.
 */
async function brokerWarningsForSecret(db: PrismaClient, ownerId: string, name: string): Promise<string[]> {
  const bindings = await db.agentSecret.findMany({
    where: { secret: { ownerId, name } },
    select: { agentId: true, boundName: true },
  });
  if (!bindings.length) return [];
  const aliasesByAgent = new Map<string, Set<string>>();
  for (const b of bindings) {
    const aliases = aliasesByAgent.get(b.agentId) ?? new Set<string>();
    aliases.add(b.boundName);
    aliasesByAgent.set(b.agentId, aliases);
  }
  const attachments = await db.agentTool.findMany({
    where: { agentId: { in: [...aliasesByAgent.keys()] } },
    include: { tool: { select: { name: true, code: true } } },
  });
  const warnings = new Set<string>();
  for (const a of attachments) {
    const tools = [{ name: a.tool.name, code: a.tool.code, allowedSecrets: allowedSecretNames(a.allowedSecrets) }];
    for (const w of brokerCompatibilityWarnings(tools, aliasesByAgent.get(a.agentId)!)) warnings.add(w);
  }
  return [...warnings];
}

function withWarnings<T extends object>(body: T, warnings: string[]): T & { warnings?: string[] } {
  return warnings.length ? { ...body, warnings } : body;
}

async function findOwnSecret(ctx: McpRequestContext, name: string, ownerId: string = ctx.principal.id) {
  const secret = await ctx.db.secret.findUnique({ where: { ownerId_name: { ownerId, name } } });
  if (!secret) throw new McpError(404, `secret_not_found: no secret named "${name}"`);
  return secret;
}

/**
 * A host provider's secret needs hosts:admin as well as secrets:write: replacing a credential
 * or its broker config changes what the provider does. True when the caller passed that check,
 * and its links say so; checked before any link is minted, and again when one is submitted.
 */
async function requireHostsAdminIfProviderSecret(
  ctx: McpRequestContext,
  name: string,
  ownerId: string = ctx.principal.id,
): Promise<boolean> {
  const secret = await ctx.db.secret.findUnique({
    where: { ownerId_name: { ownerId, name } },
    select: { id: true },
  });
  if (!secret || (await hostProvidersUsingSecret(ctx.db, secret.id)).providers.length === 0) return false;
  authorize(ctx, "hosts:admin");
  return true;
}

/** Builds the browser-form URL for a minted token — stdio's ephemeral loopback server or the HTTP transport's mounted route (see mcp/index.ts and streamable-http.ts). */
export type SecretElicitationUrlBuilder = (token: string) => Promise<string>;

export interface SecretsToolsOptions {
  buildElicitationUrl: SecretElicitationUrlBuilder;
  /**
   * Use the MCP protocol's own URL-mode elicitation (InputRequiredResult)
   * instead of the plain-text "here's a link, call me again" fallback.
   * See McpConfig.secretElicitationProtocol for why this defaults off.
   */
  protocolElicitation: boolean;
  /**
   * Loopback sign-in links (`oauth.callback: "loopback"`): the origin the link names (HTTP: the
   * canonical origin; stdio: the loopback link host) and the host that will accept it.
   */
  oauthLoopback: {
    origin: () => Promise<string>;
    audience: OAuthLoopbackLinkAudience;
    now?: () => Date;
  };
}

export function registerSecretsTools(mcp: WardbyMcpServer, opts: SecretsToolsOptions): void {
  mcp.registerTool({
    name: "create_secret",
    permission: "secrets:write",
    description:
      'Creates a secret. Omit "value" to enter it securely via a one-time browser link instead of passing it as a plaintext argument. Pass "broker" ({ hosts, pathPrefixes?, placement }) to make it brokered: tools can then only send it to those hosts with fetch(url, { secrets: [name] }) and can never read it. A secret a host provider uses also needs hosts:admin. Pass `oauth: { resource }` to connect an OAuth-only service (for example a hosted MCP server) instead: it returns a sign-in link, then call again with `confirmationCode`. With `oauth.callback: "loopback"` (for providers that only accept a 127.0.0.1 redirect) it returns a command for the user to run in a terminal on their own computer, and a link to paste when the command asks; the command prints the confirmationCode. See the help article "brokered-secrets".',
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        value: { type: "string" },
        broker: { type: "object", description: `Optional broker config: ${BROKER_SCHEMA_DOC}` },
        oauth: {
          type: "object",
          description:
            'Connect an OAuth-only service: resource is its URL; scope and clientId are optional (clientId is needed only when the provider has no dynamic client registration). callback is "web" (default: sign in through wardby\'s callback page) or "loopback" (sign in through the Wardby CLI on the user\'s computer, for providers that only accept a 127.0.0.1 redirect).',
          properties: {
            resource: { type: "string" },
            scope: { type: "string" },
            clientId: { type: "string" },
            callback: { type: "string", enum: ["web", "loopback"] },
          },
          required: ["resource"],
          additionalProperties: false,
        },
        confirmationCode: { type: "string", minLength: 1, maxLength: 32 },
        ownerId: {
          ...OWNER_ID_PROP,
          description: `${OWNER_ID_PROP.description} Pass the same ownerId on the second call; a different one is a different secret. OAuth connects are for yourself only.`,
        },
      },
      required: ["name"],
    },
    handler: async (
      args: {
        name: string;
        value?: string;
        broker?: unknown;
        oauth?: unknown;
        confirmationCode?: string;
        ownerId?: string;
      },
      ctx,
    ) => {
      const ownerId = await resolveCreateOwner(ctx, args.ownerId);
      const isOAuth = args.oauth !== undefined || args.confirmationCode !== undefined;
      if (isOAuth && ownerId !== ctx.principal.id) {
        throw new McpError(400, "oauth_owner_self_only: an OAuth secret can only be created for yourself.");
      }
      const hostManager = await requireHostsAdminIfProviderSecret(ctx, args.name, ownerId);
      if (args.confirmationCode !== undefined) {
        if (args.value !== undefined || args.broker !== undefined || args.oauth !== undefined) {
          throw new McpError(400, CONFIRMATION_CODE_ALONE);
        }
        let finished;
        try {
          finished = await finishOAuthSecretConnect({
            db: ctx.db,
            cipher: ctx.providers.secrets,
            ownerId,
            name: args.name,
            confirmationCode: args.confirmationCode,
          });
        } catch (err) {
          mapOAuthSecretError(err);
        }
        // Warm rounds: a kept round's session may hold the previous tokens (see retained-rounds.ts).
        await removeRetainedRoundsForSecret(ctx, ownerId, args.name);
        return textResult(finished);
      }
      if (args.oauth !== undefined) {
        if (args.value !== undefined) throw new McpError(400, "Pass either value or oauth, not both.");
        if (args.broker !== undefined) {
          throw new McpError(400, "An OAuth secret's broker is set by wardby; do not pass broker with oauth.");
        }
        const oauth = parseOAuthArg(args.oauth);
        if (oauth.callback === "loopback") {
          const loopback = opts.oauthLoopback;
          // No discovery yet (that runs when the CLI starts the sign-in); only the checks that need no provider.
          let resource: string;
          try {
            ({ resource } = await precheckOAuthSecretConnect({
              db: ctx.db,
              ownerId,
              name: args.name,
              resource: oauth.resource,
              ...(oauth.scope ? { scope: oauth.scope } : {}),
              ...(oauth.clientId ? { clientId: oauth.clientId } : {}),
              options: ctx.providers.sandboxFetchOptions,
            }));
          } catch (err) {
            mapOAuthSecretError(err);
          }
          const exp = (loopback.now ?? (() => new Date()))().getTime() + OAUTH_LOOPBACK_LINK_TTL_MS;
          const payload: OAuthLoopbackLinkPayload = {
            kind: "oauth-loopback",
            principalId: ctx.principal.id,
            name: args.name,
            resource,
            ...(oauth.scope ? { scope: oauth.scope } : {}),
            ...(oauth.clientId ? { clientId: oauth.clientId } : {}),
            aud: loopback.audience,
            ...(ctx.operator && loopback.audience === "stdio" ? { operator: true } : {}),
            exp,
          };
          const link = await mintOAuthLoopbackLink((p) => mcp.mintRequestState(p), await loopback.origin(), payload);
          return textResult({
            status: "pending",
            // The link is pasted when the command asks (stdin), never put on its command line.
            command: OAUTH_LOOPBACK_COMMAND,
            link,
            expiresAt: new Date(exp).toISOString(),
            message: OAUTH_LOOPBACK_MESSAGE,
          });
        }
        const origin = callbackOrigin(ctx.canonicalUri);
        if (!origin) throw new McpError(400, OAUTH_NEEDS_HTTP);
        let started;
        try {
          started = await startOAuthSecretConnect({
            db: ctx.db,
            cipher: ctx.providers.secrets,
            ownerId,
            name: args.name,
            resource: oauth.resource,
            ...(oauth.scope ? { scope: oauth.scope } : {}),
            ...(oauth.clientId ? { clientId: oauth.clientId } : {}),
            redirectUri: oauthRedirectUri(origin, OAUTH_SECRET_PURPOSE),
            options: ctx.providers.sandboxFetchOptions,
            fetchImpl: ctx.providers.sandboxFetch,
          });
        } catch (err) {
          mapOAuthSecretError(err);
        }
        return textResult({
          status: "pending",
          url: started.authorizeUrl,
          message:
            "Open this link in your browser and sign in, then call create_secret again with the same name and the confirmationCode the page shows.",
        });
      }
      const broker = args.broker === undefined ? undefined : parseBrokerArg(args.broker);
      if (args.value === undefined) {
        const named = await ctx.db.secret.findUnique({
          where: { ownerId_name: { ownerId, name: args.name } },
          select: { oauth: true },
        });
        if (named?.oauth != null) throw new McpError(409, SECRET_OAUTH_MANAGED);
      }
      if (args.value !== undefined) {
        let secret;
        try {
          secret = await createSecret(args.name, args.value, ownerId, ctx.providers.secrets, ctx.db, {
            broker,
            via: "mcp",
          });
        } catch (err) {
          mapSecretError(err);
        }
        // Warm rounds: a kept round's session may hold the previous value (see retained-rounds.ts).
        await removeRetainedRoundsForSecret(ctx, ownerId, args.name);
        // A fresh broker config supersedes any earlier, browser-confirmed removal still on record.
        if (broker) await clearUnbrokerOutcome(ownerId, args.name, ctx.db);
        return textResult({
          id: secret.id,
          name: secret.name,
          keyId: secret.keyId,
          createdAt: secret.createdAt,
          broker: secret.broker == null ? null : parseSecretBrokerConfig(secret.broker),
        });
      }

      if (opts.protocolElicitation) {
        const state = ctx.mcpReq.requestState<SecretElicitationPayload>();
        if (state) {
          const view = inputResponse(ctx.mcpReq.inputResponses, "secretValue");
          if (view.kind === "elicit" && view.action !== "accept") {
            throw new McpError(400, `Secret entry was ${view.action}d.`);
          }
          // Not yet submitted in the browser falls through to the shared
          // outcome check below, then re-mints so the client's retry/cancel
          // controls apply to the fresh elicitation.
        }
      }

      // Read once: the next call with this name mints a fresh link, so a wrong value can be re-entered.
      const existingOutcome = await consumeSecretElicitationOutcome(ownerId, args.name, ctx.db);
      if (existingOutcome) {
        if (!existingOutcome.ok) throw new McpError(400, existingOutcome.error);
        // The value was entered in the browser: kept rounds go as for a value passed here.
        await removeRetainedRoundsForSecret(ctx, ownerId, args.name);
        return textResult(existingOutcome.secret);
      }

      const payload: SecretElicitationPayload = {
        ownerId,
        secretName: args.name,
        kind: "create",
        ...(await newCreateLink(ownerId, args.name, ctx.db)),
        ...(broker ? { broker } : {}),
        ...(hostManager ? { hostManager } : {}),
      };
      const token = await mcp.mintRequestState(payload);
      const url = await opts.buildElicitationUrl(token);

      if (opts.protocolElicitation) {
        return inputRequired({
          requestState: token,
          inputRequests: {
            secretValue: inputRequired.elicitUrl({
              url,
              message: `Enter the value for secret "${args.name}" in your browser.`,
            }),
          },
        });
      }

      // Polling fallback: no MCP protocol feature required, so it works
      // regardless of what the connecting client declares support for.
      return textResult({
        status: "pending",
        message: `Open this link in your browser to enter the value for secret "${args.name}", then call create_secret again with the same name to finish.`,
        url,
      });
    },
  });

  mcp.registerTool({
    name: "set_secret_broker",
    permission: "secrets:write",
    description:
      'Sets or changes a secret\'s broker config ({ hosts, pathPrefixes?, placement }), so tools can only send it to those hosts with fetch(url, { secrets: [name] }) and never read it. broker: null removes brokering, which must be confirmed by a person in the browser link this returns. Every change is audited. A secret a host provider uses also needs hosts:admin. See the help article "brokered-secrets".',
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        broker: {
          type: ["object", "null"],
          description: `The broker config ${BROKER_SCHEMA_DOC}, or null to remove brokering (browser-confirmed).`,
        },
      },
      required: ["name", "broker"],
    },
    handler: async (args: { name: string; broker: unknown }, ctx) => {
      const ownerId = ctx.principal.id;
      const hostManager = await requireHostsAdminIfProviderSecret(ctx, args.name);
      if (args.broker !== null) {
        const broker = parseBrokerArg(args.broker);
        await findOwnSecret(ctx, args.name);
        let change;
        try {
          change = await setSecretBroker(ctx.db, ctx.providers.secrets, {
            ownerId,
            name: args.name,
            broker,
            actorId: ownerId,
            via: "mcp",
          });
        } catch (err) {
          mapSecretError(err);
        }
        if (JSON.stringify(change.before) !== JSON.stringify(change.after)) {
          await removeRetainedRoundsForSecret(ctx, ownerId, args.name);
        }
        await clearUnbrokerOutcome(ownerId, args.name, ctx.db);
        const warnings = await brokerWarningsForSecret(ctx.db, ownerId, args.name);
        return textResult(withWarnings({ name: args.name, before: change.before, broker: change.after }, warnings));
      }

      // broker: null — never removed here. Only a person submitting the
      // browser form (fulfillUnbrokerElicitation) removes it; this call hands
      // out the link and, once that has happened, reports it.
      if (opts.protocolElicitation) {
        const state = ctx.mcpReq.requestState<SecretElicitationPayload>();
        if (state) {
          const view = inputResponse(ctx.mcpReq.inputResponses, "confirmUnbroker");
          if (view.kind === "elicit" && view.action !== "accept") {
            throw new McpError(400, `Removing brokering was ${view.action}d.`);
          }
        }
      }

      const existingOutcome = await getSecretElicitationOutcome(ownerId, args.name, ctx.db, "unbroker");
      if (existingOutcome) {
        if (!existingOutcome.ok) mapSecretError(new Error(existingOutcome.error));
        await removeRetainedRoundsForSecret(ctx, ownerId, args.name);
        return textResult({ unbrokered: true, secret: existingOutcome.secret });
      }

      const secret = await findOwnSecret(ctx, args.name);
      if (secret.broker == null) {
        // Nothing to remove, so nothing for a person to confirm.
        const metadata = (await listSecrets(ownerId, ctx.db)).find((s) => s.id === secret.id);
        return textResult({ unbrokered: true, secret: metadata });
      }

      // The hash pins the link to the config being confirmed: if it changes before
      // the person submits, fulfillUnbrokerElicitation refuses (secret_broker_changed).
      const payload: SecretElicitationPayload = {
        ownerId,
        secretName: args.name,
        kind: "unbroker",
        brokerHash: brokerConfigHash(parseSecretBrokerConfig(secret.broker)),
        ...(hostManager ? { hostManager } : {}),
      };
      const token = await mcp.mintRequestState(payload);
      const url = await opts.buildElicitationUrl(token);

      if (opts.protocolElicitation) {
        return inputRequired({
          requestState: token,
          inputRequests: {
            confirmUnbroker: inputRequired.elicitUrl({
              url,
              message: `Confirm removing brokering for secret "${args.name}" in your browser.`,
            }),
          },
        });
      }

      return textResult({
        status: "pending",
        message: `Open this link in your browser to confirm removing brokering for secret "${args.name}", then call set_secret_broker again with broker: null to finish.`,
        url,
      });
    },
  });

  mcp.registerTool({
    name: "list_secrets",
    permission: "secrets:write",
    inputSchema: { type: "object", properties: {} },
    handler: async (_args: Record<string, never>, ctx) => {
      const secrets: (SecretMetadata | { name: string; orgWide: true })[] = await listSecrets(
        ctx.principal.id,
        ctx.db,
        { where: await readableOwnedWhere(ctx, "secret") },
      );
      if (ctx.operator !== true && !isOwnerAll(ctx)) {
        // Org secrets the caller can't otherwise see: the name only, nothing else about them.
        const listed = new Set(secrets.map((s) => ("id" in s ? s.id : "")));
        const org = await ctx.db.secret.findMany({
          where: { orgWideAt: { not: null } },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        });
        for (const o of org) if (!listed.has(o.id)) secrets.push({ name: o.name, orgWide: true });
      }
      return textResult(secrets);
    },
  });

  mcp.registerTool({
    name: "attach_secret",
    permission: "secrets:write",
    inputSchema: {
      type: "object",
      properties: {
        agentId: { type: "string" },
        name: { type: "string" },
        alias: { type: "string" },
      },
      required: ["agentId", "name"],
    },
    handler: async (args: { agentId: string; name: string; alias?: string }, ctx) => {
      // The agent owner's own secret, or an org-wide secret, on the owner's
      // own agent (A2/S2-2): a binding hands the value to every tool the owner
      // lets read it. Not even the stdio operator crosses owners otherwise.
      const { agent } = await requireAgentAccess(ctx, args.agentId, "read");
      await requireBindable(ctx, agent);
      const ownerId = agent.ownerId!;
      try {
        // Resolved among the agent owner's secrets (== the caller here), then org-wide ones.
        await attachSecret(args.agentId, args.name, ownerId, ctx.db, args.alias ?? args.name);
      } catch (err) {
        if (err instanceof Error && err.message === WEBHOOK_SECRET_ATTACHED) throw new McpError(409, err.message);
        throw new McpError(404, err instanceof Error ? err.message : String(err));
      }
      // Warm rounds: the next round gets a different set of secrets (and redacts against it).
      await removeRetainedRounds(ctx, args.agentId);
      return textResult({ attached: true });
    },
  });

  mcp.registerTool({
    name: "detach_secret",
    permission: "secrets:write",
    description:
      "Detaches a secret from an agent. `name` is the alias it was attached under; the secret's own name also works when no attachment has that alias.",
    inputSchema: {
      type: "object",
      properties: { agentId: { type: "string" }, name: { type: "string" } },
      required: ["agentId", "name"],
    },
    handler: async (args: { agentId: string; name: string }, ctx) => {
      const { agent } = await requireAgentAccess(ctx, args.agentId, "read");
      requireBindingOwner(ctx, agent);
      const count = await detachSecret(args.agentId, args.name, ctx.db);
      if (count === 0) {
        throw new McpError(404, `No secret is attached to agent "${args.agentId}" as "${args.name}".`);
      }
      // Warm rounds: a kept round's session may hold the detached value, which the next round's
      // transcript would no longer be redacted against.
      await removeRetainedRounds(ctx, args.agentId);
      return textResult({ detached: true, count });
    },
  });

  mcp.registerTool({
    name: "delete_secret",
    permission: "secrets:write",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    handler: async (args: { id: string }, ctx) => {
      await requireSecretAccess(ctx, args.id, "owner");
      const orgWide = await ctx.db.secret.findUnique({
        where: { id: args.id },
        select: { name: true, orgWideAt: true },
      });
      if (orgWide?.orgWideAt != null) {
        throw new McpError(
          409,
          `secret_org_wide: secret "${orgWide.name}" is org-wide; a wardby owner must make it private (set_secret_org_wide) before it can be deleted. See help article errors/secret-org-wide.`,
        );
      }
      const { providers } = await hostProvidersUsingSecret(ctx.db, args.id);
      if (providers.length > 0) {
        throw new McpError(
          409,
          `This secret is used by host provider ${providers.map((p) => `"${p}"`).join(", ")}; re-register it or delete_host_provider first.`,
        );
      }
      const secret = await ctx.db.secret.findUnique({ where: { id: args.id }, select: { name: true, ownerId: true } });
      // The secret's own owner (an owner-all caller may delete another owner's secret).
      const secretOwnerId = secret?.ownerId ?? ctx.principal.id;
      const servers = secret ? await mcpServersUsingSecret(ctx.db, secretOwnerId, secret.name) : [];
      if (servers.length > 0) {
        throw new McpError(
          409,
          `Secret "${secret!.name}" is used by MCP server(s) ${servers.join(", ")}; update or delete them first.`,
        );
      }
      // Warm rounds: found before the delete, removed after it (a kept session holds the value).
      const reached = secret ? await agentsReachedBySecret(ctx, secretOwnerId, secret.name) : [];
      await deleteSecret(args.id, ctx.db, {
        cipher: ctx.providers.secrets,
        options: ctx.providers.sandboxFetchOptions,
        fetchImpl: ctx.providers.sandboxFetch,
        actorId: ctx.principal.id,
      });
      // A browser link still open for this name can't bring it back, and a new create_secret mints a fresh one.
      if (secret) await clearSecretElicitationOutcome(secretOwnerId, secret.name, ctx.db);
      await removeRetainedRoundsOf(ctx, reached);
      return textResult({ deleted: args.id });
    },
  });

  mcp.registerTool({
    name: "set_secret_org_wide",
    permission: "owner:all",
    description:
      "Wardby owners only (owner:all, the wardby_owner role; admins are refused): makes a secret org-wide (orgWide: true) so any owner's agents can attach it by name and MCP servers can name it, or private again (orgWide: false), which detaches it from other owners' agents. Nobody sees its value; only its owner changes or deletes it. An owner's own secret of the same name wins over the org one. See the help article \"org-secrets\".",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { id: { type: "string" }, orgWide: { type: "boolean" } },
      required: ["id", "orgWide"],
    },
    handler: async (args: { id: string; orgWide: boolean }, ctx) => {
      const secret = await ctx.db.secret.findUnique({ where: { id: args.id } });
      if (!secret) throw new McpError(404, `Secret "${args.id}" not found.`);
      if (args.orgWide) return textResult(await openOrgSecret(ctx, secret.id));
      // Close: warm rounds found before the change, removed after it (a kept session holds the value).
      const reached = secret.ownerId ? await agentsReachedBySecret(ctx, secret.ownerId, secret.name) : [];
      const detached = await ctx.db.$transaction(async (tx) => {
        // Bindings on agents not owned by the secret's owner, owner-less agents included.
        const { count } = await tx.agentSecret.deleteMany({
          where: {
            secretId: secret.id,
            OR: [
              { agent: { ownerId: null } },
              ...(secret.ownerId ? [{ agent: { ownerId: { not: secret.ownerId } } }] : []),
            ],
          },
        });
        await tx.secret.update({ where: { id: secret.id }, data: { orgWideAt: null, orgWideById: null } });
        return count;
      });
      await removeRetainedRoundsOf(ctx, reached);
      return textResult({ id: secret.id, name: secret.name, orgWide: false, detachedBindings: detached });
    },
  });
}

const READABLE_ORG_SECRET_WARNING =
  "This secret is readable: any owner's tool code that binds it can read it. Broker it (set_secret_broker) to limit it to chosen hosts.";

/** Opens a secret org-wide. Never returns its ciphertext, key id or value. */
async function openOrgSecret(ctx: McpRequestContext, id: string) {
  return ctx.db.$transaction(
    async (tx) => {
      const secret = await tx.secret.findUnique({ where: { id } });
      if (!secret) throw new McpError(404, `Secret "${id}" not found.`);
      // An owner-less secret is already owner-level to every caller (ownedAccess): it must be owned to be shared safely.
      if (secret.ownerId === null)
        throw new McpError(409, `Secret "${secret.name}" has no owner; only an owned secret can be made org-wide.`);
      const { providers } = await hostProvidersUsingSecret(tx, id);
      if (providers.length > 0) {
        throw new McpError(
          409,
          `Secret "${secret.name}" is used by host provider ${providers.map((p) => `"${p}"`).join(", ")}; a host provider's secret stays private.`,
        );
      }
      let row = secret;
      if (row.orgWideAt === null) {
        const taken = await tx.secret.findFirst({
          where: { name: secret.name, orgWideAt: { not: null }, id: { not: id } },
          select: { id: true },
        });
        if (taken) {
          throw new McpError(
            409,
            `org_secret_name_taken: an org-wide secret named "${secret.name}" already exists; see help article errors/org-secret-name-taken.`,
          );
        }
        row = await tx.secret.update({ where: { id }, data: { orgWideAt: new Date(), orgWideById: ctx.principal.id } });
      }
      const readable = row.broker === null && row.oauth === null;
      return {
        id: row.id,
        name: row.name,
        orgWide: true,
        orgWideAt: row.orgWideAt,
        orgWideById: row.orgWideById,
        ...(readable ? { warnings: [READABLE_ORG_SECRET_WARNING] } : {}),
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}
