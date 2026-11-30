import { describe, expect, it } from "vitest";
import {
  handleRunBadgeTool,
  parseRunBadgeFilter,
  RUN_BADGE_MAX_PER_RUN,
  type RunBadgeToolContext,
} from "./run-badge-tool.js";
import { createSecretWriteGuard } from "./secret-guard.js";

type Row = { runId: string; key: string; value: string };

// In-memory stand-in for the three runBadge calls the handler makes.
function fakeDb(rows: Row[] = []) {
  const db = {
    runBadge: {
      findUnique: async ({ where }: { where: { runId_key: { runId: string; key: string } } }) =>
        rows.find((r) => r.runId === where.runId_key.runId && r.key === where.runId_key.key) ?? null,
      count: async ({ where }: { where: { runId: string } }) => rows.filter((r) => r.runId === where.runId).length,
      upsert: async ({ create, update }: { create: Row; update: { value: string } }) => {
        const found = rows.find((r) => r.runId === create.runId && r.key === create.key);
        if (found) found.value = update.value;
        else rows.push({ ...create });
        return found ?? create;
      },
    },
  };
  return { rows, db: db as unknown as RunBadgeToolContext["db"] };
}

const FAKE_SECRET = "fake-secret-value-123";
const guard = createSecretWriteGuard({ load: async () => [{ name: "API_KEY", values: [FAKE_SECRET] }] });

function ctx(db: RunBadgeToolContext["db"], g = guard): RunBadgeToolContext {
  return { db, runId: "run-1", agentId: "agent-1", guard: g };
}

const call = (db: RunBadgeToolContext["db"], args: unknown, g = guard) =>
  handleRunBadgeTool(JSON.stringify(args), ctx(db, g)).then((s) => JSON.parse(s) as Record<string, unknown>);

describe("handleRunBadgeTool", () => {
  it("stores a badge, then overwrites it by key", async () => {
    const { db, rows } = fakeDb();
    expect(await call(db, { key: "repository", value: "your-org/your-repo" })).toEqual({ ok: true });
    expect(await call(db, { key: "repository", value: "your-org/other" })).toEqual({ ok: true });
    expect(rows).toEqual([{ runId: "run-1", key: "repository", value: "your-org/other" }]);
  });

  it.each([
    [{ key: "Repo", value: "x" }],
    [{ key: "-repo", value: "x" }],
    [{ key: "k".repeat(41), value: "x" }],
    [{ key: "repo", value: "" }],
    [{ key: "repo", value: "x".repeat(201) }],
    [{ key: "repo", value: "line one\nline two" }],
    [{ key: "repo" }],
    [{ key: "repo", value: "x", extra: 1 }],
  ])("refuses invalid arguments %j", async (args) => {
    const { db, rows } = fakeDb();
    expect((await call(db, args)).error).toBe("validation_failed");
    expect(rows).toEqual([]);
  });

  it("refuses unparseable JSON", async () => {
    const { db } = fakeDb();
    const reply = JSON.parse(await handleRunBadgeTool("{", ctx(db))) as { error: string };
    expect(reply.error).toBe("invalid_arguments_json");
  });

  it("refuses an 11th badge but still overwrites an existing key at the limit", async () => {
    const rows = Array.from({ length: RUN_BADGE_MAX_PER_RUN }, (_, i) => ({
      runId: "run-1",
      key: `k${i}`,
      value: "v",
    }));
    const { db } = fakeDb(rows);
    expect((await call(db, { key: "new", value: "v" })).error).toBe("run_badge_limit");
    expect(await call(db, { key: "k0", value: "changed" })).toEqual({ ok: true });
    expect(rows).toHaveLength(RUN_BADGE_MAX_PER_RUN);
    expect(rows[0]?.value).toBe("changed");
  });

  it("refuses a value holding an attached secret's value, naming the secret, never the value", async () => {
    const { db, rows } = fakeDb();
    const raw = await handleRunBadgeTool(JSON.stringify({ key: "token", value: `x ${FAKE_SECRET} y` }), ctx(db));
    expect(raw).not.toContain(FAKE_SECRET);
    expect(JSON.parse(raw)).toMatchObject({ error: "secret_in_value", secretNames: ["API_KEY"] });
    expect(rows).toEqual([]);
  });

  it("fails closed when the secrets cannot be read", async () => {
    const { db, rows } = fakeDb();
    const broken = createSecretWriteGuard({
      load: () => Promise.reject(new Error("boom")),
    });
    expect((await call(db, { key: "repository", value: "x" }, broken)).error).toBe("secret_check_unavailable");
    expect(rows).toEqual([]);
  });
});

describe("parseRunBadgeFilter", () => {
  it("reads a key, or a key and value split at the first = or :", () => {
    expect(parseRunBadgeFilter("repository")).toEqual({ key: "repository" });
    expect(parseRunBadgeFilter(" Repository = your-org/your-repo ")).toEqual({
      key: "repository",
      value: "your-org/your-repo",
    });
    expect(parseRunBadgeFilter("jira:PROJ-1")).toEqual({ key: "jira", value: "PROJ-1" });
    expect(parseRunBadgeFilter("url=a:b")).toEqual({ key: "url", value: "a:b" });
  });

  it("returns null for a malformed filter", () => {
    for (const text of ["bad key", "=x", "key=", "key=  ", `key=${"v".repeat(201)}`]) {
      expect(parseRunBadgeFilter(text)).toBeNull();
    }
  });
});
