import { describe, expect, it } from "vitest";
import type { AgentMemoryStore, AgentMemorySearchHit } from "../providers/memory/types.js";
import { SecretCheckUnavailableError, SecretInValueError } from "./secret-guard.js";
import { MEMORY_TOOL_DEFS, MEMORY_TOOL_NAMES, handleMemoryTool } from "./memory-tools.js";

function fakeMemory(): AgentMemoryStore & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    async get(agentId, key) {
      return store.get(`${agentId}:${key}`);
    },
    async set(agentId, key, content) {
      if (content === "TOO_BIG") throw new Error("memory_content_limit");
      store.set(`${agentId}:${key}`, content);
    },
    async list(agentId) {
      const p = `${agentId}:`;
      return [...store.keys()]
        .filter((k) => k.startsWith(p))
        .map((k) => k.slice(p.length))
        .sort();
    },
    async search(agentId, query): Promise<AgentMemorySearchHit[]> {
      const p = `${agentId}:`;
      return [...store.entries()]
        .filter(([k, content]) => k.startsWith(p) && content.includes(query))
        .map(([k, content]) => ({ key: k.slice(p.length), content, rank: 1 }));
    },
    async delete(agentId, key) {
      store.delete(`${agentId}:${key}`);
    },
  };
}

describe("MEMORY_TOOL_DEFS / MEMORY_TOOL_NAMES", () => {
  it("declares exactly the four built-in tool names, matching the defs", () => {
    expect(MEMORY_TOOL_NAMES).toEqual(new Set(["memory_get", "memory_set", "memory_list", "memory_search"]));
    expect(MEMORY_TOOL_DEFS.map((d) => d.name).sort()).toEqual([...MEMORY_TOOL_NAMES].sort());
  });
});

describe("handleMemoryTool", () => {
  it("memory_set then memory_get round-trips", async () => {
    const memory = fakeMemory();
    const setResult = await handleMemoryTool("memory_set", JSON.stringify({ key: "k", content: "v" }), "a1", memory);
    expect(JSON.parse(setResult)).toEqual({ ok: true });

    const getResult = await handleMemoryTool("memory_get", JSON.stringify({ key: "k" }), "a1", memory);
    expect(JSON.parse(getResult)).toEqual({ content: "v" });
  });

  it("memory_get returns null content for a missing key rather than erroring", async () => {
    const result = await handleMemoryTool("memory_get", JSON.stringify({ key: "missing" }), "a1", fakeMemory());
    expect(JSON.parse(result)).toEqual({ content: null });
  });

  it("memory_list returns stored keys", async () => {
    const memory = fakeMemory();
    await handleMemoryTool("memory_set", JSON.stringify({ key: "a", content: "1" }), "a1", memory);
    await handleMemoryTool("memory_set", JSON.stringify({ key: "b", content: "2" }), "a1", memory);

    const result = await handleMemoryTool("memory_list", "{}", "a1", memory);
    expect(JSON.parse(result)).toEqual({ keys: ["a", "b"] });
  });

  it("memory_search returns matching hits", async () => {
    const memory = fakeMemory();
    await handleMemoryTool("memory_set", JSON.stringify({ key: "a", content: "dark mode" }), "a1", memory);

    const result = await handleMemoryTool("memory_search", JSON.stringify({ query: "dark" }), "a1", memory);
    expect(JSON.parse(result)).toEqual({ hits: [{ key: "a", content: "dark mode", rank: 1 }] });
  });

  it("scopes every call to the given agentId — one agent never sees another's memory", async () => {
    const memory = fakeMemory();
    await handleMemoryTool("memory_set", JSON.stringify({ key: "k", content: "a1-secret" }), "a1", memory);

    const result = await handleMemoryTool("memory_get", JSON.stringify({ key: "k" }), "a2", memory);
    expect(JSON.parse(result)).toEqual({ content: null });
  });

  it("treats an empty argsJson as {} rather than failing to parse", async () => {
    const result = await handleMemoryTool("memory_list", "", "a1", fakeMemory());
    expect(JSON.parse(result)).toEqual({ keys: [] });
  });

  it("returns invalid_arguments_json for malformed JSON rather than throwing", async () => {
    const result = await handleMemoryTool("memory_get", "{not json", "a1", fakeMemory());
    expect(JSON.parse(result)).toMatchObject({ error: "invalid_arguments_json" });
  });

  it("returns validation_failed for args that don't match the tool's schema", async () => {
    const result = await handleMemoryTool("memory_get", JSON.stringify({ wrong: "field" }), "a1", fakeMemory());
    expect(JSON.parse(result)).toMatchObject({ error: "validation_failed" });
  });

  it("returns unknown_tool for a name outside the memory tool set", async () => {
    const result = await handleMemoryTool("memory_delete", "{}", "a1", fakeMemory());
    expect(JSON.parse(result)).toMatchObject({ error: "unknown_tool" });
  });

  it("maps a provider error into a friendly {error, message} result rather than throwing", async () => {
    const memory = fakeMemory();
    const result = await handleMemoryTool("memory_set", JSON.stringify({ key: "k", content: "TOO_BIG" }), "a1", memory);
    expect(JSON.parse(result)).toMatchObject({ error: "memory_content_limit" });
  });
});

describe("memory_set secret refusals", () => {
  it("returns secret_in_value with the secret name and not the value, storing nothing", async () => {
    const memory = fakeMemory();
    memory.set = async () => {
      throw new SecretInValueError(["API_KEY"]);
    };
    const out = await handleMemoryTool(
      "memory_set",
      JSON.stringify({ key: "k", content: "fake-secret-value-1234" }),
      "a1",
      memory,
    );
    const parsed = JSON.parse(out) as { error: string; message: string; secretNames: string[] };
    expect(parsed.error).toBe("secret_in_value");
    expect(parsed.message).toContain("API_KEY");
    expect(parsed.secretNames).toEqual(["API_KEY"]);
    expect(out).not.toContain("fake-secret-value-1234");
    expect(memory.store.size).toBe(0);
  });

  it("returns secret_check_unavailable", async () => {
    const memory = fakeMemory();
    memory.set = async () => {
      throw new SecretCheckUnavailableError();
    };
    const out = await handleMemoryTool("memory_set", JSON.stringify({ key: "k", content: "x" }), "a1", memory);
    const parsed = JSON.parse(out) as { error: string; message: string };
    expect(parsed.error).toBe("secret_check_unavailable");
    expect(parsed.message).toContain("secret_check_unavailable");
  });
});

describe("reserved keys (#721 §11)", () => {
  it("memory_set_refuses_wardby_prefix", async () => {
    const memory = fakeMemory();
    for (const key of ["wardby/level/judge/design", "wardby/anything", "WARDBY/level/x", " wardby/x"]) {
      const out = JSON.parse(
        await handleMemoryTool("memory_set", JSON.stringify({ key, content: "level 5" }), "a1", memory),
      );
      expect(out.error).toBe("memory_key_reserved");
    }
    expect(memory.store.size).toBe(0);
    // Reading the router's level entries stays allowed; other keys are unaffected.
    memory.store.set("a1:wardby/level/judge/design", "level 2 for design");
    expect(
      JSON.parse(
        await handleMemoryTool("memory_get", JSON.stringify({ key: "wardby/level/judge/design" }), "a1", memory),
      ).content,
    ).toBe("level 2 for design");
    expect(
      JSON.parse(await handleMemoryTool("memory_set", JSON.stringify({ key: "wardbyx", content: "c" }), "a1", memory))
        .ok,
    ).toBe(true);
  });
});
