import { describe, expect, it } from "vitest";
import type { PrismaClient } from "#prisma";
import { fakeResourceGrants } from "../../core/grants.test-support.js";
import { canReadRun, canReadRunDetail } from "./run-access.js";

type Row = { id: string; ownerId: string | null; deletedAt: Date | null };

function fakeDb(agents: Row[]) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  return {
    resourceGrant: fakeResourceGrants([]),
    agent: {
      findUnique: async ({ where }: { where: { id: string; deletedAt?: null } }) => {
        const row = byId.get(where.id);
        return row && !("deletedAt" in where && row.deletedAt != null) ? row : null;
      },
    },
  } as unknown as PrismaClient;
}

describe("run access for a soft-deleted agent", () => {
  const db = fakeDb([
    { id: "live", ownerId: "owner", deletedAt: null },
    { id: "gone", ownerId: "owner", deletedAt: new Date() },
  ]);
  const run = (agentId: string) => ({ agentId, triggeredById: "starter" });

  it("nobody reads its runs: not the owner, the triggerer or the operator", async () => {
    for (const reader of [{ principalId: "owner" }, { principalId: "starter" }, { principalId: "x", operator: true }]) {
      expect(await canReadRun(db, run("gone"), reader)).toBe(false);
      expect(await canReadRunDetail(db, run("gone"), reader)).toBe(false);
    }
  });

  it("a live agent's runs keep today's readers", async () => {
    expect(await canReadRun(db, run("live"), { principalId: "owner" })).toBe(true);
    expect(await canReadRun(db, run("live"), { principalId: "starter" })).toBe(true);
    expect(await canReadRunDetail(db, run("live"), { principalId: "x", operator: true })).toBe(true);
    expect(await canReadRun(db, run("live"), { principalId: "stranger" })).toBe(false);
  });
});
