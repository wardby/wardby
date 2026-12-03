/**
 * A tool's real health check (docs/security-deployment.md, "Custom tool health"): runs the tool's own
 * code once with the probe's args and the tool's DECLARED requirements, the way a consumer who has no
 * secret of their own would get them. Nothing the call returns, logs or throws is kept: the result is
 * a fixed code or null. Secret values never leave this function: the sandbox's console lines are
 * redacted by exact value, and no error text is read.
 */
import type { PrismaClient, Secret } from "#prisma";
import type { Datastore, DatastoreValue } from "../providers/datastore/types.js";
import type { SecretCipher } from "../providers/secrets/types.js";
import type { safeFetch } from "../sandbox/safe-fetch.js";
import { runUserToolCall } from "../sandbox/user-tool.js";
import type { SharedDatastoreAccessor } from "./datastores.js";
import {
  BROKERED_GET_MESSAGE,
  decryptEntry,
  findSecretForOwner,
  storedEntry,
  type SecretsAccessor,
  type StoredSecretRow,
} from "./secrets.js";
import type { ToolHealthCode } from "./tool-health.js";
import { ToolProbeSchema, ToolRequirementsSchema, validateProbeArgs } from "./tool-requirements.js";
import { userToolHost, userToolLimitMs } from "./user-tool-host.js";

export interface ProbeTool {
  id: string;
  name: string;
  ownerId: string | null;
  paramsZod: string;
  code: string;
  timeoutMs: number | null;
  requires: unknown;
  probe: unknown;
}

export interface ProbeDeps {
  db: Pick<PrismaClient, "secret" | "$transaction">;
  cipher: SecretCipher;
  /** True when the tool is public or shared: its consumers only ever get org-wide secrets. */
  shared: boolean;
  /** Overrides the sandbox's outbound network call: tests only. */
  fetchImpl?: typeof safeFetch;
}

/** A throwaway private store: a probe never touches an agent's data. */
function memoryDatastore(): Datastore {
  const items = new Map<string, DatastoreValue>();
  const refuse = async (): Promise<never> => {
    throw new Error("shared datastores are not available to a probe");
  };
  return {
    get: async (_agent, key) => items.get(key),
    set: async (_agent, key, value) => void items.set(key, value),
    delete: async (_agent, key) => void items.delete(key),
    list: async (_agent, prefix = "") => [...items.keys()].filter((k) => k.startsWith(prefix)),
    getShared: refuse,
    setShared: refuse,
    deleteShared: refuse,
    listShared: refuse,
  };
}

const noSharedDatastores: SharedDatastoreAccessor = {
  get: async () => undefined,
  set: async () => {},
  delete: async () => {},
  list: async () => [],
};

const storedRow = (s: Secret): StoredSecretRow => ({
  id: s.id,
  name: s.name,
  ciphertext: s.ciphertext,
  broker: s.broker ?? null,
  oauth: s.oauth ?? null,
});

/** A secrets accessor over the resolved rows (there is no agent to bind them to); brokered stays brokered. */
function accessorOver(rows: Map<string, StoredSecretRow>, deps: ProbeDeps): SecretsAccessor {
  const entry = async (name: string) => {
    const row = rows.get(name);
    return row ? decryptEntry(deps.db, deps.cipher, row) : undefined;
  };
  return {
    resolve: entry,
    async get(name) {
      const row = rows.get(name);
      if (!row) return undefined;
      if (row.oauth != null) throw new Error(BROKERED_GET_MESSAGE);
      const found = await entry(name);
      if (found?.broker) throw new Error(BROKERED_GET_MESSAGE);
      return found?.value;
    },
    async storedEntry(name) {
      const row = rows.get(name);
      return row ? storedEntry(deps.cipher, row) : undefined;
    },
  };
}

/** The probe contract: the call ended without an error, an object with an `error` key, or ok: false. */
function probePassed(resultJson: string): ToolHealthCode | null {
  let result: unknown;
  try {
    result = JSON.parse(resultJson);
  } catch {
    return "tool_probe_failed";
  }
  if (result !== null && typeof result === "object" && !Array.isArray(result)) {
    const object = result as Record<string, unknown>;
    if (object.error === "timeout" || object.error === "cpu") return "tool_probe_timeout";
    if ("error" in object || object.ok === false) return "tool_probe_failed";
  }
  return null;
}

/** The fixed code the tool's probe ends in, or null when it passes. Never throws. */
export async function probeToolCall(tool: ProbeTool, deps: ProbeDeps): Promise<ToolHealthCode | null> {
  try {
    const declared = ToolRequirementsSchema.safeParse(tool.requires ?? {});
    if (!declared.success) return "tool_requirement_host_invalid";
    const probe = ToolProbeSchema.safeParse(tool.probe);
    if (!probe.success || !(await validateProbeArgs(tool.paramsZod, probe.data.args)).ok) {
      return "tool_probe_args_invalid";
    }
    const rows = new Map<string, StoredSecretRow>();
    for (const name of declared.data.secrets) {
      // A shared or public tool's consumers get only org-wide secrets; a private tool's owner may have their own.
      const found =
        tool.ownerId !== null && !deps.shared
          ? await findSecretForOwner(deps.db, tool.ownerId, name)
          : await deps.db.secret.findFirst({ where: { name, orgWideAt: { not: null } } });
      if (!found) return "tool_requirement_secret_missing";
      rows.set(name, storedRow(found));
    }
    const secrets = accessorOver(rows, deps);
    const redact = (
      await Promise.all(declared.data.secrets.map(async (name) => (await secrets.storedEntry!(name))!))
    ).flatMap((e) => e.oauth?.redact ?? [e.value]);
    const limit = userToolLimitMs({ timeoutMs: tool.timeoutMs ?? undefined });
    const grants = {
      allowedSecrets: declared.data.secrets,
      allowedHosts: declared.data.hosts,
      allowedDatastorePrefixes: declared.data.datastorePrefixes,
      allowedSharedDatastorePrefixes: {},
    };
    const datastore = memoryDatastore();
    const signal = AbortSignal.timeout(limit + 5_000);
    const result = await runUserToolCall(
      { code: tool.code, paramsZod: tool.paramsZod, timeoutMs: limit },
      JSON.stringify(probe.data.args),
      (s) =>
        userToolHost({
          agentId: `probe:${tool.id}`,
          name: tool.name,
          tool: { ...grants, timeoutMs: limit },
          signal: s,
          redactSecretValues: redact,
          datastore,
          sharedDatastore: noSharedDatastores,
          secrets,
          ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        }),
      { signal },
    );
    // The result is judged and dropped: nothing the tool returned is stored or logged.
    return probePassed(result);
  } catch {
    return "tool_probe_failed";
  }
}
