import { describe, expect, it, vi } from "vitest";
import type { SecretCipher } from "../providers/secrets/types.js";
import { probeToolCall, type ProbeDeps, type ProbeTool } from "./tool-probe.js";

const FAKE_VALUE = "fake-secret-value-9f2c";
const cipher = {
  decrypt: async (text: string) => text,
  encrypt: async (text: string) => text,
} as unknown as SecretCipher;

function deps(over: { found?: boolean; shared?: boolean; fetchImpl?: ProbeDeps["fetchImpl"] } = {}) {
  const row = { id: "s1", name: "KEY", ciphertext: FAKE_VALUE, broker: null, oauth: null };
  const secret = {
    findFirst: vi.fn(async () => (over.found === false ? null : row)),
    findUnique: vi.fn(async () => (over.found === false ? null : row)),
  };
  return {
    secret,
    deps: {
      db: { secret } as unknown as ProbeDeps["db"],
      cipher,
      shared: over.shared ?? false,
      ...(over.fetchImpl ? { fetchImpl: over.fetchImpl } : {}),
    } satisfies ProbeDeps,
  };
}

const tool = (over: Partial<ProbeTool> = {}): ProbeTool => ({
  id: "t1",
  name: "probe-me",
  ownerId: "owner",
  paramsZod: 'z.object({ action: z.enum(["version"]) })',
  code: "return { version: '1.0' };",
  timeoutMs: 5_000,
  requires: { secrets: ["KEY"], hosts: ["api.example.com"], datastorePrefixes: [] },
  probe: { args: { action: "version" } },
  ...over,
});

describe("probeToolCall", () => {
  it("passes when the call returns a value", async () => {
    expect(await probeToolCall(tool(), deps().deps)).toBeNull();
  });

  it("fails on an object result with an error key, or ok: false", async () => {
    for (const code of ["return { error: 'nope' };", "return { ok: false };"]) {
      expect(await probeToolCall(tool({ code }), deps().deps)).toBe("tool_probe_failed");
    }
  });

  it("fails when the code throws, and fails with the timeout code on a timeout", async () => {
    expect(await probeToolCall(tool({ code: "throw new Error('boom');" }), deps().deps)).toBe("tool_probe_failed");
    expect(await probeToolCall(tool({ code: "while (true) {}", timeoutMs: 1_000 }), deps().deps)).toBe(
      "tool_probe_timeout",
    );
  });

  it("names a declared secret that does not resolve", async () => {
    expect(await probeToolCall(tool(), deps({ found: false }).deps)).toBe("tool_requirement_secret_missing");
  });

  it("looks only for an org-wide secret for a shared or public tool, the owner's resolution for a private one", async () => {
    const shared = deps({ shared: true });
    await probeToolCall(tool(), shared.deps);
    expect(shared.secret.findFirst).toHaveBeenCalledWith({ where: { name: "KEY", orgWideAt: { not: null } } });
    expect(shared.secret.findUnique).not.toHaveBeenCalled();
    const priv = deps();
    await probeToolCall(tool(), priv.deps);
    expect(priv.secret.findUnique).toHaveBeenCalled();
    const publicTool = deps();
    await probeToolCall(tool({ ownerId: null }), publicTool.deps);
    expect(publicTool.secret.findUnique).not.toHaveBeenCalled();
  });

  it("refuses a wildcard host and probe args that fail paramsZod", async () => {
    const wild = { secrets: [], hosts: ["*"], datastorePrefixes: [] };
    expect(await probeToolCall(tool({ requires: wild }), deps().deps)).toBe("tool_requirement_host_invalid");
    expect(await probeToolCall(tool({ probe: { args: { action: "nope" } } }), deps().deps)).toBe(
      "tool_probe_args_invalid",
    );
    expect(await probeToolCall(tool({ probe: { nope: 1 } }), deps().deps)).toBe("tool_probe_args_invalid");
  });

  it("runs with the declared secret and host, and never lets the value into the code it returns", async () => {
    const fetchImpl = vi.fn(async () => ({ status: 200, body: "{}" })) as unknown as ProbeDeps["fetchImpl"];
    const code =
      "const r = await fetch('https://api.example.com/v', { headers: { 'x-key': await secrets.get('KEY') } }); return { status: r.status };";
    const { deps: d } = deps({ fetchImpl });
    const result = await probeToolCall(tool({ code }), d);
    expect(result).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(result)).not.toContain(FAKE_VALUE);
  });

  it("does not log a secret value a tool prints", async () => {
    const logs: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      logs.push(String(chunk));
      return true;
    });
    try {
      await probeToolCall(tool({ code: "console.log(await secrets.get('KEY')); return 1;" }), deps().deps);
    } finally {
      spy.mockRestore();
    }
    expect(logs.join("")).not.toContain(FAKE_VALUE);
  });

  it("never throws when the secret cannot be decrypted", async () => {
    const broken = deps();
    const failing = {
      ...broken.deps,
      cipher: { decrypt: async () => Promise.reject(new Error(FAKE_VALUE)) } as unknown as SecretCipher,
    };
    expect(await probeToolCall(tool(), failing)).toBe("tool_probe_failed");
  });
});
