/** probeTools against real PostgreSQL. Skipped without DATABASE_URL. */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createPrismaClient } from "./db.js";
import type { SecretCipher } from "../providers/secrets/types.js";
import { checkTool, probeTools } from "./tool-health.js";

describe.skipIf(!process.env.DATABASE_URL)("tool health probe (database)", () => {
  const db = createPrismaClient();
  const prefix = `th-${randomUUID().slice(0, 8)}`;
  const make = (name: string, code: string) =>
    db.tool.create({
      data: { name: `${prefix}-${name}`, description: "d", paramsZod: "z.object({})", jsonSchema: {}, code },
    });

  afterAll(async () => {
    await db.tool.deleteMany({ where: { name: { startsWith: prefix } } });
    await db.$disconnect();
  });

  it("stores a fixed code, skips tools already checked, and never stores a result for changed or deleted text", async () => {
    const good = await make("good", "return 1;");
    const bad = await make("bad", "return (");
    const edited = await make("edited", "return 2;");
    const gone = await make("gone", "return 3;");
    const ours = [good.id, bad.id, edited.id, gone.id];
    const check = vi.fn(async (row: { id?: string; paramsZod: string; code: string }) => {
      if (row.id === edited.id) await db.tool.update({ where: { id: edited.id }, data: { code: "return 4;" } });
      if (row.id === gone.id) await db.tool.delete({ where: { id: gone.id } });
      return ours.includes(row.id!) ? checkTool(row) : null;
    });

    // A large batch so tools other test files left unchecked cannot crowd these out.
    await probeTools({ db, batch: 10_000, check });

    const rows = await db.tool.findMany({ where: { name: { startsWith: prefix } } });
    const by = Object.fromEntries(rows.map((r) => [r.name.replace(`${prefix}-`, ""), r]));
    expect(by.good).toMatchObject({ healthError: null, healthCheckedAt: expect.any(Date) });
    expect(by.bad).toMatchObject({ healthError: "tool_code_invalid", healthCheckedAt: expect.any(Date) });
    expect(by.edited).toMatchObject({ healthError: null, healthCheckedAt: null });
    expect(by.gone).toBeUndefined();

    // Checked after this process started: not picked again; the edited one is.
    check.mockClear();
    await probeTools({ db, batch: 10_000, check });
    const picked = check.mock.calls.map(([row]) => (row as { id: string }).id);
    expect(picked).not.toContain(good.id);
    expect(picked).not.toContain(bad.id);
    expect(picked).toContain(edited.id);
  });
  it("re-runs a probe tool every pass, stores the probe's code, and drops the result when the declaration changed mid-probe", async () => {
    const cipher = {} as SecretCipher;
    const probed = await db.tool.create({
      data: {
        name: `${prefix}-probed`,
        description: "d",
        paramsZod: "z.object({})",
        jsonSchema: {},
        code: "return 1;",
        probe: { args: {} },
      },
    });
    const plain = await make("plain", "return 1;");
    const edited = await db.tool.create({
      data: {
        name: `${prefix}-probe-edited`,
        description: "d",
        paramsZod: "z.object({})",
        jsonSchema: {},
        code: "return 1;",
        probe: { args: {} },
      },
    });
    const ours = [probed.id, plain.id, edited.id];
    const check = async (row: { id?: string; paramsZod: string; code: string }) =>
      ours.includes(row.id!) ? checkTool(row) : null;
    const probeCall = vi.fn(async (row: { id: string }) => {
      if (row.id === edited.id) await db.tool.update({ where: { id: edited.id }, data: { probe: { args: { x: 1 } } } });
      return "tool_probe_failed" as const;
    });

    await probeTools({ db, batch: 10_000, check, cipher, probeCall });
    const by = Object.fromEntries(
      (await db.tool.findMany({ where: { name: { startsWith: prefix } } })).map((r) => [r.id, r]),
    );
    expect(by[probed.id]).toMatchObject({ healthError: "tool_probe_failed", healthCheckedAt: expect.any(Date) });
    // A tool without a probe is never probed; an edit mid-probe leaves it unchecked for the next pass.
    expect(probeCall.mock.calls.map(([row]) => row.id)).not.toContain(plain.id);
    expect(by[edited.id]).toMatchObject({ healthError: null, healthCheckedAt: null });

    // Checked a moment ago: not due. Checked longer ago than the interval allows: due again.
    probeCall.mockClear();
    await probeTools({ db, batch: 10_000, check, cipher, probeCall });
    expect(probeCall.mock.calls.map(([row]) => row.id)).not.toContain(probed.id);
    await db.tool.update({ where: { id: probed.id }, data: { healthCheckedAt: new Date(Date.now() - 10 * 60_000) } });
    probeCall.mockClear();
    await probeTools({ db, batch: 10_000, check, cipher, probeCall });
    expect(probeCall.mock.calls.map(([row]) => row.id)).toContain(probed.id);
  });
});
