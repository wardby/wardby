import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "./db.js";
import {
  TOOL_VERSIONS_KEPT,
  latestToolVersionNumber,
  listToolVersions,
  recordToolVersion,
  versionOfToolForm,
} from "./tool-versions.js";

describe.skipIf(!process.env.DATABASE_URL)("tool versions (database)", () => {
  const db = createPrismaClient();
  const ids: string[] = [];

  async function tool(code = "return 1;") {
    const t = await db.tool.create({
      data: { name: `tv-${randomUUID()}`, description: "d", paramsZod: "z.object({})", jsonSchema: {}, code },
    });
    ids.push(t.id);
    return t;
  }
  const numbers = async (toolId: string) => (await listToolVersions(db, toolId)).map((v) => v.number);

  afterAll(async () => {
    await db.tool.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });

  it("records v1 from the row, skips an unchanged row, and increments on a change", async () => {
    const t = await tool();
    expect(await recordToolVersion(db, { toolId: t.id, via: "create" })).toBe(true);
    expect(await recordToolVersion(db, { toolId: t.id, via: "update" })).toBe(false);
    expect(await numbers(t.id)).toEqual([1]);

    await db.tool.update({ where: { id: t.id }, data: { code: "return 2;", requires: { hosts: ["a.example"] } } });
    await recordToolVersion(db, { toolId: t.id, via: "update", createdById: "p1", summary: "s" });
    const list = await listToolVersions(db, t.id);
    expect(list.map((v) => v.number)).toEqual([2, 1]);
    expect(list[0]).toMatchObject({ via: "update", createdById: "p1", summary: "s", codeChars: 9 });
    expect(list[0].changed).toEqual(["code", "requires"]);
    expect(list[1].changed).toBeNull();
    expect(list[0]).not.toHaveProperty("code");
    const row = await db.toolVersion.findUnique({ where: { toolId_number: { toolId: t.id, number: 2 } } });
    expect(row).toMatchObject({ code: "return 2;", requires: { hosts: ["a.example"] } });
  });

  it("hashes the same form to the same hash, whatever wrote it", async () => {
    const t = await tool("return 'x';");
    await recordToolVersion(db, { toolId: t.id, via: "create" });
    await db.tool.update({ where: { id: t.id }, data: { code: "return 'y';" } });
    await recordToolVersion(db, { toolId: t.id, via: "update" });
    await db.tool.update({ where: { id: t.id }, data: { code: "return 'x';" } });
    await recordToolVersion(db, { toolId: t.id, via: "restore" });
    const list = await listToolVersions(db, t.id);
    expect(list[0].contentHash).toBe(list[2].contentHash);
    expect(list[0].contentHash).not.toBe(list[1].contentHash);
  });

  it(`keeps only the latest ${TOOL_VERSIONS_KEPT} versions`, async () => {
    const t = await tool();
    for (let i = 0; i < TOOL_VERSIONS_KEPT + 3; i++) {
      await db.tool.update({ where: { id: t.id }, data: { code: `return ${i};` } });
      await recordToolVersion(db, { toolId: t.id, via: "update" });
    }
    expect(await db.toolVersion.count({ where: { toolId: t.id } })).toBe(TOOL_VERSIONS_KEPT);
    expect(await latestToolVersionNumber(db, t.id)).toBe(TOOL_VERSIONS_KEPT + 3);
    const oldest = await db.toolVersion.findFirst({ where: { toolId: t.id }, orderBy: { number: "asc" } });
    expect(oldest?.number).toBe(4);
  });

  it("names the newest version with a tool's runnable form", async () => {
    const t = await tool("return 'a';");
    await recordToolVersion(db, { toolId: t.id, via: "create" });
    const live = await db.tool.update({ where: { id: t.id }, data: { description: "changed" } });
    await recordToolVersion(db, { toolId: t.id, via: "update" });
    expect(await versionOfToolForm(db, live)).toBe(2);
    expect(await versionOfToolForm(db, { ...live, code: "never stored" })).toBeNull();
  });
});
