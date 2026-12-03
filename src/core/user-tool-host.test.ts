import { describe, expect, it, vi } from "vitest";
import type { Datastore } from "../providers/datastore/types.js";
import type { SharedDatastoreAccessor } from "./datastores.js";
import type { SecretsAccessor } from "./secrets.js";
import { fetchTimeoutFor } from "../sandbox/tool-timeout.js";
import { effectiveToolGrants, userToolHost } from "./user-tool-host.js";

const grants = {
  allowedSecrets: [],
  allowedDatastorePrefixes: [],
  allowedHosts: ["api.example.com"],
  allowedSharedDatastorePrefixes: {},
};

function fetchTimeoutOf(limitMs?: number): Promise<unknown> {
  const fetchImpl = vi.fn(async (_url: string, _init: unknown, policy: { timeoutMs?: number }) => ({
    status: 200,
    timeoutMs: policy.timeoutMs,
  }));
  const host = userToolHost({
    agentId: "agent-1",
    name: "t",
    tool: { ...grants, timeoutMs: 60_000 },
    ...(limitMs !== undefined ? { limitMs } : {}),
    signal: new AbortController().signal,
    datastore: {} as Datastore,
    sharedDatastore: {} as SharedDatastoreAccessor,
    secrets: {} as SecretsAccessor,
    fetchImpl: fetchImpl as never,
  });
  return host.__bridge_fetch(JSON.stringify(["https://api.example.com/x"]));
}

describe("userToolHost", () => {
  it("times each fetch out just after the tool's own limit", async () => {
    await expect(fetchTimeoutOf()).resolves.toMatchObject({ timeoutMs: fetchTimeoutFor(60_000) });
  });

  it("times each fetch out just after the call's capped limit when the caller caps it (a session deadline)", async () => {
    await expect(fetchTimeoutOf(5_000)).resolves.toMatchObject({ timeoutMs: fetchTimeoutFor(5_000) });
  });
});

describe("effectiveToolGrants", () => {
  const declared = { secrets: ["K"], hosts: ["h.example.com"], datastorePrefixes: ["p/"] };
  const attachment = (over: Record<string, unknown> = {}, requires: unknown = declared) => ({
    capabilitiesGrantedById: null,
    allowedSecrets: [],
    allowedDatastorePrefixes: [],
    allowedHosts: [],
    allowedSharedDatastorePrefixes: {},
    requirementsAcceptedById: "owner",
    acceptedRequirements: declared,
    tool: { requires },
    ...over,
  });

  it("grants nothing until the owner accepted", () => {
    const row = attachment({ requirementsAcceptedById: null, acceptedRequirements: null });
    expect(effectiveToolGrants("owner", row)).toMatchObject({ allowedSecrets: [], allowedHosts: [] });
  });

  it("grants the accepted declaration, on top of explicit grants without duplicates", () => {
    const row = attachment({
      capabilitiesGrantedById: "owner",
      allowedSecrets: ["K", "X"],
      allowedHosts: ["a.example.com"],
    });
    expect(effectiveToolGrants("owner", row)).toEqual({
      allowedSecrets: ["K", "X"],
      allowedHosts: ["a.example.com", "h.example.com"],
      allowedDatastorePrefixes: ["p/"],
      allowedSharedDatastorePrefixes: {},
    });
  });

  it("grants nothing after the agent changed owner, or when the agent has none", () => {
    expect(effectiveToolGrants("someone-else", attachment())).toMatchObject({ allowedSecrets: [] });
    expect(effectiveToolGrants(null, attachment())).toMatchObject({ allowedSecrets: [] });
  });

  it("a widened declaration grants only what was accepted; a narrowed one drops the rest", () => {
    const widened = { ...declared, secrets: ["K", "NEW"], hosts: [...declared.hosts, "new.example.com"] };
    expect(effectiveToolGrants("owner", attachment({}, widened))).toMatchObject({
      allowedSecrets: ["K"],
      allowedHosts: ["h.example.com"],
    });
    expect(
      effectiveToolGrants("owner", attachment({}, { secrets: [], hosts: [], datastorePrefixes: [] })),
    ).toMatchObject({
      allowedSecrets: [],
      allowedHosts: [],
    });
  });

  it("a tool that no longer declares anything grants nothing, whatever was accepted", () => {
    expect(effectiveToolGrants("owner", attachment({}, null))).toMatchObject({ allowedSecrets: [], allowedHosts: [] });
  });
});
