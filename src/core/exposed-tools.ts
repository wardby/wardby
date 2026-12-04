/**
 * Tools exposed to people's own MCP clients (#701). A tool's owner exposes it with expose_tool,
 * granting it secrets and hosts once, the way an agent's owner grants them on attach_tool. Anyone
 * with `use` on the tool then lists it with list_exposed_tools and calls it with call_exposed_tool:
 * no agent, no model and no budget is involved, only the tool's own sandboxed call.
 *
 * A call runs the tool's CURRENT code, schema and time limit (there is no run to pin a version to),
 * with the exposure's consented grants. Those grants are honoured only while the exposure's
 * grantedById is the tool's current owner, as AgentTool.capabilitiesGrantedById is. An exposed tool
 * has no private or shared datastore. Secrets resolve by their own name to the owner's secret or an
 * org-wide one (buildOwnerSecretsAccessor).
 *
 * Secret values never leave: runRedactedUserToolCall redacts the result by exact value against every
 * value the exposure may use, and the per-call log line carries ids, the tool's name, a fixed outcome
 * and sizes only (never the arguments or the result).
 */
import { versionOfToolForm } from "./tool-versions.js";
import type { PrismaClient, Tool, ToolExposure } from "#prisma";
import type { Datastore } from "../providers/datastore/types.js";
import type { SecretCipher } from "../providers/secrets/types.js";
import type { safeFetch } from "../sandbox/safe-fetch.js";
import type { SharedDatastoreAccessor } from "./datastores.js";
import type { Logger } from "./logger.js";
import { buildOwnerSecretsAccessor } from "./secrets.js";
import { readRequirements, requirementsWithin } from "./tool-requirements.js";
import { runRedactedUserToolCall } from "./user-tool-call.js";
import { userToolLimitMs, type UserToolGrants } from "./user-tool-host.js";

/** How many exposed-tool calls one caller may have running at once on this server. */
export const EXPOSED_TOOL_MAX_CONCURRENT_PER_CALLER = 4;

export const TOOL_NOT_EXPOSED = "tool_not_exposed";
export const TOOL_CALL_BUSY = "tool_call_busy";

/** The exposure's grants as a call honours them: none unless the tool's current owner granted them. */
export function consentedExposureGrants(
  tool: Pick<Tool, "ownerId">,
  exposure: Pick<ToolExposure, "grantedById" | "allowedSecrets" | "allowedHosts">,
): UserToolGrants {
  const consented = tool.ownerId !== null && exposure.grantedById === tool.ownerId;
  return {
    allowedSecrets: consented ? [...exposure.allowedSecrets] : [],
    allowedHosts: consented ? [...exposure.allowedHosts] : [],
    allowedDatastorePrefixes: [],
    allowedSharedDatastorePrefixes: {},
  };
}

/** No shared datastore for an exposed tool: reads find nothing, writes are refused. */
const NO_SHARED_DATASTORE: SharedDatastoreAccessor = {
  get: () => Promise.resolve(undefined),
  set: () => Promise.reject(new Error("datastore_not_attached")),
  delete: () => Promise.reject(new Error("datastore_not_attached")),
  list: () => Promise.resolve([]),
};

/**
 * consentedExposureGrants plus the tool's declared requirements its CURRENT owner accepted on
 * expose_tool (acceptRequirements): only what the tool still declares AND was accepted, as
 * effectiveToolGrants does for attachments. Secrets and hosts only: an exposed tool has no
 * datastore, so declared datastore prefixes are never granted.
 */
export function effectiveExposureGrants(
  tool: Pick<Tool, "ownerId" | "requires">,
  exposure: Pick<
    ToolExposure,
    "grantedById" | "allowedSecrets" | "allowedHosts" | "acceptedRequirements" | "requirementsAcceptedById"
  >,
): UserToolGrants {
  const explicit = consentedExposureGrants(tool, exposure);
  if (tool.ownerId === null || exposure.requirementsAcceptedById !== tool.ownerId) return explicit;
  const granted = requirementsWithin(readRequirements(tool.requires), readRequirements(exposure.acceptedRequirements));
  return {
    ...explicit,
    allowedSecrets: [...new Set([...explicit.allowedSecrets, ...granted.secrets])],
    allowedHosts: [...new Set([...explicit.allowedHosts, ...granted.hosts])],
  };
}

const running = new Map<string, number>();

/**
 * Takes one of the caller's concurrent-call slots, or returns null when all are in use. The
 * returned function gives it back; call it exactly once.
 */
export function acquireExposedCallSlot(callerId: string): (() => void) | null {
  const current = running.get(callerId) ?? 0;
  if (current >= EXPOSED_TOOL_MAX_CONCURRENT_PER_CALLER) return null;
  running.set(callerId, current + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (running.get(callerId) ?? 1) - 1;
    if (left <= 0) running.delete(callerId);
    else running.set(callerId, left);
  };
}

export interface ExposedToolCallContext {
  db: PrismaClient;
  secrets: SecretCipher;
  datastore: Datastore;
  /** The principal making the call, for the log line. */
  callerId: string;
  log: Pick<Logger, "info">;
  /** Overrides the sandbox's outbound network call — tests only. */
  sandboxFetch?: typeof safeFetch;
  /** Where the tool's console lines go; the shared sandbox logger when absent — tests only. */
  consoleLogger?: Logger;
}

/** What a call answers when the exposure's secrets can't be read to redact the result. */
export const EXPOSED_TOOL_SECRETS_UNAVAILABLE_MESSAGE =
  "The tool did not run: its secrets could not be read to keep their values out of the result; try again.";

const errorText = (code: string, message: string): string => JSON.stringify({ error: code, message });

/**
 * Never throws. Runs an exposed tool the caller may use (the caller checks access and that the
 * exposure is enabled) and returns the redacted result text or a JSON error. One log line per call.
 */
export async function callExposedTool(
  tool: Tool,
  exposure: ToolExposure,
  argsJson: string,
  ctx: ExposedToolCallContext,
): Promise<string> {
  const startedAt = Date.now();
  // The version that runs (#707), so a bad one can be found from the logs; null if it can't be told.
  const toolVersion = await versionOfToolForm(ctx.db, tool).catch(() => null);
  const done = (text: string, outcome: string): string => {
    // Ids, the tool's name, a fixed outcome and sizes only: never the arguments or the result.
    ctx.log.info(
      {
        callerId: ctx.callerId,
        toolId: tool.id,
        tool: tool.name,
        toolVersion,
        outcome,
        durationMs: Date.now() - startedAt,
        argsChars: argsJson.length,
        resultChars: text.length,
      },
      "exposed tool call",
    );
    return text;
  };
  const fail = (code: string, message: string) => done(errorText(code, message), code);
  try {
    if (tool.ownerId === null) return fail(TOOL_NOT_EXPOSED, "The tool is not exposed to MCP clients.");
    const grants = effectiveExposureGrants(tool, exposure);
    const definition = {
      code: tool.code,
      paramsZod: tool.paramsZod,
      ...grants,
      ...(typeof tool.timeoutMs === "number" ? { timeoutMs: tool.timeoutMs } : {}),
    };
    const result = await runRedactedUserToolCall({
      // Keys nothing: an exposed tool has no private datastore (no prefixes granted).
      agentId: `exposed-tool:${tool.id}`,
      name: tool.name,
      tool: definition,
      limitMs: userToolLimitMs(definition),
      argsJson,
      secrets: buildOwnerSecretsAccessor(tool.ownerId, ctx.secrets, ctx.db),
      datastore: ctx.datastore,
      sharedDatastore: NO_SHARED_DATASTORE,
      signal: new AbortController().signal,
      sandboxFetch: ctx.sandboxFetch,
      consoleLogger: ctx.consoleLogger,
    });
    if (result.kind === "secrets_unavailable") {
      return fail("secret_check_unavailable", EXPOSED_TOOL_SECRETS_UNAVAILABLE_MESSAGE);
    }
    return done(result.text, result.outcome);
  } catch {
    // Nothing of the error leaves: its message could carry anything the call touched.
    return fail("exposed_tool_failed", "The tool call failed.");
  }
}
