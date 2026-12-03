/**
 * One call of a user tool outside a native run, with its result redacted: shared by a Claude Code
 * run's native tool calls on the gateway (coding-native-tools.ts) and a person's call of an exposed
 * tool from their own MCP client (exposed-tools.ts, #701), so both run a tool the same way.
 *
 * Secret values never leave: every value the tool may use is read before it runs (no complete list,
 * no call), and the result (and any error) is redacted by exact value, in every encoded and
 * JSON-escaped form, before it is returned. Console lines go to the operator log through the
 * privileged host, redacted against the same values.
 */
import type { Datastore } from "../providers/datastore/types.js";
import type { safeFetch } from "../sandbox/safe-fetch.js";
import { encodedForms } from "../sandbox/secret-broker.js";
import { runUserToolCall } from "../sandbox/user-tool.js";
import type { SharedDatastoreAccessor } from "./datastores.js";
import type { Logger } from "./logger.js";
import { readRedactionValues } from "./runner.js";
import { scopeSecretsAccessor, type SecretsAccessor } from "./secrets.js";
import { redactExactSecretValues, withEscapedForms } from "./secret-spans.js";
import { userToolHost, type UserToolGrants } from "./user-tool-host.js";

export interface RedactedUserToolCall {
  /** Scopes the tool's private datastore; nothing else is keyed on it here. */
  agentId: string;
  /** The tool's name, prefixed onto its console lines. */
  name: string;
  tool: UserToolGrants & { code: string; paramsZod: string; timeoutMs?: number };
  /** The limit this call runs under (already capped by the caller). */
  limitMs: number;
  argsJson: string;
  /** Unscoped: scoped here to tool.allowedSecrets. */
  secrets: SecretsAccessor;
  datastore: Datastore;
  sharedDatastore: SharedDatastoreAccessor;
  signal: AbortSignal;
  /** Overrides the sandbox's outbound network call — tests only. */
  sandboxFetch?: typeof safeFetch;
  /** Where the tool's console lines go; the shared sandbox logger when absent — tests only. */
  consoleLogger?: Logger;
}

export type RedactedUserToolResult =
  | { kind: "ran"; text: string; outcome: "ok" | "tool_error" }
  /** The secrets could not be read to redact the result, so the tool did not run. */
  | { kind: "secrets_unavailable" };

/** True for runUserToolCall's error shape (`{ error, message }`), as coding-mcp's isMcpErrorText reads it. */
export function isUserToolErrorText(text: string): boolean {
  if (!text.startsWith('{"error":')) return false;
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    return Object.keys(value).length === 2 && typeof value.error === "string" && typeof value.message === "string";
  } catch {
    return false;
  }
}

/** Runs the tool once and returns its redacted text. May throw; callers turn that into a fixed error. */
export async function runRedactedUserToolCall(call: RedactedUserToolCall): Promise<RedactedUserToolResult> {
  const { tool } = call;
  let values: string[];
  try {
    const base = await readRedactionValues(
      scopeSecretsAccessor(call.secrets, tool.allowedSecrets),
      tool.allowedSecrets,
    );
    values = withEscapedForms([...new Set([...base, ...base.flatMap(encodedForms)])]);
  } catch {
    return { kind: "secrets_unavailable" };
  }
  const raw = await runUserToolCall(
    { code: tool.code, paramsZod: tool.paramsZod, timeoutMs: call.limitMs },
    call.argsJson,
    (signal) =>
      userToolHost({
        agentId: call.agentId,
        name: call.name,
        tool,
        limitMs: call.limitMs,
        signal,
        redactSecretValues: values,
        datastore: call.datastore,
        sharedDatastore: call.sharedDatastore,
        secrets: call.secrets,
        fetchImpl: call.sandboxFetch,
        logger: call.consoleLogger,
      }),
    { signal: call.signal },
  );
  const text = redactExactSecretValues(raw, values);
  return { kind: "ran", text, outcome: isUserToolErrorText(text) ? "tool_error" : "ok" };
}
