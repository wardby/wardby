/** The requirement columns round-trip through real PostgreSQL. Skipped without DATABASE_URL. */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { Prisma } from "#prisma";
import { createPrismaClient } from "./db.js";

describe.skipIf(!process.env.DATABASE_URL)("tool requirements columns (database)", () => {
  const db = createPrismaClient();
  const name = `tr-${randomUUID().slice(0, 8)}`;

  afterAll(async () => {
    await db.tool.deleteMany({ where: { name } });
    await db.$disconnect();
  });

  it("stores requires and probe on a tool, and clears them with a database NULL", async () => {
    const requires = { secrets: ["K"], hosts: ["h.example.com"], datastorePrefixes: [] };
    const tool = await db.tool.create({
      data: {
        name,
        description: "d",
        paramsZod: "z.object({})",
        jsonSchema: {},
        code: "return 1;",
        requires,
        probe: { args: { action: "version" } },
      },
    });
    expect(await db.tool.findUnique({ where: { id: tool.id } })).toMatchObject({
      requires,
      probe: { args: { action: "version" } },
    });
    await db.tool.update({ where: { id: tool.id }, data: { requires: Prisma.DbNull, probe: Prisma.DbNull } });
    expect(await db.tool.findUnique({ where: { id: tool.id } })).toMatchObject({ requires: null, probe: null });
  });
});
