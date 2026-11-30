import { createPrismaClient } from "./db.js";
import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  attachSecret,
  buildSecretsAccessor,
  createSecret,
  findSecretForOwner,
  listSecrets,
  setSecretBroker,
} from "./secrets.js";
import { mcpNamedSecretValues } from "./mcp-tools.js";
import { agentSecretVersions } from "./secret-versions.js";
describe.skipIf(!process.env.DATABASE_URL)("bounded legacy secret reads (database)", () => {
  const db = createPrismaClient();
  const id = "secret-bound-" + randomUUID();
  afterAll(async () => {
    await db.agentSecret.deleteMany({ where: { agentId: id } });
    await db.secret.deleteMany({ where: { id } });
    await db.agent.deleteMany({ where: { id } });
    await db.principal.deleteMany({ where: { id } });
    await db.$disconnect();
  });
  it("rejects oversized ciphertext before decryption", async () => {
    await db.principal.create({ data: { id, subject: id } });
    await db.agent.create({ data: { id, name: id, systemPrompt: "test", model: "test", budgetUsd: 1, ownerId: id } });
    await db.secret.create({
      data: { id, name: "legacy", ciphertext: "x".repeat(262145), keyId: "test", ownerId: id },
    });
    await db.agentSecret.create({ data: { agentId: id, secretId: id, boundName: "legacy" } });
    let decrypted = false;
    const cipher = {
      keyId: () => "test",
      encrypt: async (s: string) => s,
      decrypt: async (s: string) => {
        decrypted = true;
        return s;
      },
    };
    await expect(buildSecretsAccessor(id, cipher, db).get("legacy")).rejects.toThrow("secret_value_limit");
    expect(decrypted).toBe(false);
  });
  it("two agents resolve the same boundName to distinct secrets via SQL", async () => {
    const a = "bn-a-" + randomUUID();
    const b = "bn-b-" + randomUUID();
    const sa = "bn-sa-" + randomUUID();
    const sb = "bn-sb-" + randomUUID();
    const owner = "bn-owner-" + randomUUID();
    const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
    try {
      await db.principal.create({ data: { id: owner, subject: owner } });
      await db.agent.create({ data: { id: a, name: a, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner } });
      await db.agent.create({ data: { id: b, name: b, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner } });
      await db.secret.create({ data: { id: sa, name: sa, ciphertext: "token-a", keyId: "test", ownerId: owner } });
      await db.secret.create({ data: { id: sb, name: sb, ciphertext: "token-b", keyId: "test", ownerId: owner } });
      await db.agentSecret.create({ data: { agentId: a, secretId: sa, boundName: "bitbucket" } });
      await db.agentSecret.create({ data: { agentId: b, secretId: sb, boundName: "bitbucket" } });

      expect(await buildSecretsAccessor(a, cipher, db).get("bitbucket")).toBe("token-a");
      expect(await buildSecretsAccessor(b, cipher, db).get("bitbucket")).toBe("token-b");
    } finally {
      await db.agentSecret.deleteMany({ where: { agentId: { in: [a, b] } } });
      await db.secret.deleteMany({ where: { id: { in: [sa, sb] } } });
      await db.agent.deleteMany({ where: { id: { in: [a, b] } } });
      await db.principal.deleteMany({ where: { id: owner } });
    }
  });

  it("A2/S2-2: cross-owner binding is inert at run time (SQL)", async () => {
    const owner = "x-owner-" + randomUUID();
    const other = "x-other-" + randomUUID();
    const agent = "x-agent-" + randomUUID();
    const ownerless = "x-ownerless-" + randomUUID();
    const own = "x-own-" + randomUUID();
    const foreign = "x-foreign-" + randomUUID();
    const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
    try {
      await db.principal.createMany({
        data: [
          { id: owner, subject: owner },
          { id: other, subject: other },
        ],
      });
      await db.agent.create({
        data: { id: agent, name: agent, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner },
      });
      await db.agent.create({ data: { id: ownerless, name: ownerless, systemPrompt: "t", model: "t", budgetUsd: 1 } });
      await db.secret.create({ data: { id: own, name: own, ciphertext: "own", keyId: "test", ownerId: owner } });
      await db.secret.create({
        data: { id: foreign, name: foreign, ciphertext: "foreign", keyId: "test", ownerId: other },
      });
      await db.agentSecret.createMany({
        data: [
          { agentId: agent, secretId: own, boundName: "OWN" },
          { agentId: agent, secretId: foreign, boundName: "FOREIGN" },
          { agentId: ownerless, secretId: own, boundName: "OWN" },
        ],
      });

      const accessor = buildSecretsAccessor(agent, cipher, db);
      expect(await accessor.get("OWN")).toBe("own");
      expect(await accessor.get("FOREIGN")).toBeUndefined();
      expect(await buildSecretsAccessor(ownerless, cipher, db).get("OWN")).toBeUndefined();
    } finally {
      await db.agentSecret.deleteMany({ where: { agentId: { in: [agent, ownerless] } } });
      await db.secret.deleteMany({ where: { id: { in: [own, foreign] } } });
      await db.agent.deleteMany({ where: { id: { in: [agent, ownerless] } } });
      await db.principal.deleteMany({ where: { id: { in: [owner, other] } } });
    }
  });
});

describe.skipIf(!process.env.DATABASE_URL)("brokered secrets (database)", () => {
  const db = createPrismaClient();
  const owner = "brk-owner-" + randomUUID();
  const agent = "brk-agent-" + randomUUID();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const broker = {
    hosts: ["api.example.com"],
    placement: { kind: "header" as const, name: "Authorization", format: "Bearer {value}" },
  };
  afterAll(async () => {
    await db.agentSecret.deleteMany({ where: { agentId: agent } });
    await db.secretBrokerChange.deleteMany({ where: { ownerId: owner } });
    await db.secret.deleteMany({ where: { ownerId: owner } });
    await db.agent.deleteMany({ where: { id: agent } });
    await db.principal.deleteMany({ where: { id: owner } });
    await db.$disconnect();
  });

  it("creates brokered, audits, hides from get, exposes via resolve, lists config", async () => {
    await db.principal.create({ data: { id: owner, subject: owner } });
    await db.agent.create({
      data: { id: agent, name: agent, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner },
    });
    await createSecret("GH", "ghp_abcdef123", owner, cipher, db, { broker, via: "mcp" });
    await attachSecret(agent, "GH", owner, db);
    const accessor = buildSecretsAccessor(agent, cipher, db);
    await expect(accessor.get("GH")).rejects.toThrow("secret_brokered");
    expect(await accessor.resolve!("GH")).toEqual({ value: "ghp_abcdef123", broker });
    expect((await listSecrets(owner, db)).find((s) => s.name === "GH")?.broker).toEqual(broker);
    const rows = await db.secretBrokerChange.findMany({ where: { ownerId: owner } });
    expect(rows).toMatchObject([{ secretName: "GH", actorId: owner, before: null, after: broker, via: "mcp" }]);
  });

  it("refuses to create a brokered secret with an unscrubbable value", async () => {
    await expect(createSecret("SHORT", "abc", owner, cipher, db, { broker })).rejects.toThrow(
      "secret_broker_value_invalid",
    );
    expect(await db.secret.findUnique({ where: { ownerId_name: { ownerId: owner, name: "SHORT" } } })).toBeNull();
  });

  it("set, change, and remove each write one audit row; unchanged writes none", async () => {
    await createSecret("K", "plain-value-1", owner, cipher, db);
    await setSecretBroker(db, cipher, { ownerId: owner, name: "K", broker, actorId: owner, via: "mcp" });
    await setSecretBroker(db, cipher, { ownerId: owner, name: "K", broker, actorId: owner, via: "mcp" });
    const changed = { ...broker, pathPrefixes: ["/repos/"] };
    await setSecretBroker(db, cipher, { ownerId: owner, name: "K", broker: changed, actorId: owner, via: "mcp" });
    const result = await setSecretBroker(db, cipher, {
      ownerId: owner,
      name: "K",
      broker: null,
      actorId: owner,
      via: "browser",
    });
    expect(result).toEqual({ before: changed, after: null });
    // SQL NULL, not a JSON null: "unbrokered" has one representation in the column.
    const [{ unset }] = await db.$queryRaw<{ unset: boolean }[]>`
      SELECT "broker" IS NULL AS "unset" FROM "Secret" WHERE "ownerId" = ${owner} AND "name" = 'K'`;
    expect(unset).toBe(true);
    const rows = await db.secretBrokerChange.findMany({
      where: { ownerId: owner, secretName: "K" },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.map((r) => [r.before, r.after, r.via])).toEqual([
      [null, broker, "mcp"],
      [broker, changed, "mcp"],
      [changed, null, "browser"],
    ]);
    const accessor = buildSecretsAccessor(agent, cipher, db);
    await attachSecret(agent, "K", owner, db);
    expect(await accessor.get("K")).toBe("plain-value-1");
  });

  it("set on a missing secret throws secret_not_found", async () => {
    await expect(
      setSecretBroker(db, cipher, { ownerId: owner, name: "NOPE", broker, actorId: owner, via: "mcp" }),
    ).rejects.toThrow("secret_not_found");
  });
  it("createSecret's OAuth check holds against a connect committing at the same moment", async () => {
    const owner = "oauth-race-" + randomUUID();
    await db.principal.create({ data: { id: owner, subject: owner } });
    try {
      const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
      await db.secret.create({ data: { ownerId: owner, name: "racy", ciphertext: "old", keyId: "test" } });
      let release!: () => void;
      const hold = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const lockedP = new Promise<void>((r) => (locked = r));
      // A "connect" holds the row, turns it into an OAuth secret, then commits.
      const connecting = db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Secret" WHERE "ownerId" = ${owner} AND "name" = 'racy' FOR UPDATE`;
        locked();
        await hold;
        await tx.secret.update({
          where: { ownerId_name: { ownerId: owner, name: "racy" } },
          data: { oauth: { status: "connected" } },
        });
      });
      await lockedP;
      const plain = createSecret("racy", "plain-value", owner, cipher, db);
      const outcome = plain.then(
        () => "written",
        (e: Error) => e.message,
      );
      await new Promise((r) => setTimeout(r, 200));
      release();
      await connecting;
      expect(await outcome).toContain("secret_oauth_managed");
      expect((await db.secret.findFirstOrThrow({ where: { ownerId: owner, name: "racy" } })).ciphertext).toBe("old");
    } finally {
      await db.secret.deleteMany({ where: { ownerId: owner } });
      await db.principal.deleteMany({ where: { id: owner } });
    }
  });
  for (const brokered of [false, true]) {
    it(`createSecret ${brokered ? "(broker) " : ""}refuses a name a connect inserts at the same moment`, async () => {
      const owner = "oauth-new-" + randomUUID();
      await db.principal.create({ data: { id: owner, subject: owner } });
      try {
        const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
        let release!: () => void;
        const hold = new Promise<void>((r) => (release = r));
        let inserted!: () => void;
        const insertedP = new Promise<void>((r) => (inserted = r));
        // A "connect" inserts a new OAuth row, uncommitted, while the plain write starts.
        const connecting = db.$transaction(async (tx) => {
          await tx.secret.create({
            data: {
              ownerId: owner,
              name: "fresh",
              ciphertext: "oauth-cipher",
              keyId: "test",
              oauth: { status: "connected" },
            },
          });
          inserted();
          await hold;
        });
        await insertedP;
        const plain = createSecret(
          "fresh",
          "plain-value-123",
          owner,
          cipher,
          db,
          brokered ? { broker, via: "mcp" } : {},
        );
        const outcome = plain.then(
          () => "written",
          (e: Error) => e.message,
        );
        await new Promise((r) => setTimeout(r, 300));
        release();
        await connecting;
        expect(await outcome).toContain("secret_oauth_managed");
        const row = await db.secret.findFirstOrThrow({ where: { ownerId: owner, name: "fresh" } });
        expect(row.ciphertext).toBe("oauth-cipher");
        expect(row.oauth).toEqual({ status: "connected" });
        expect(row.broker).toBeNull();
      } finally {
        await db.secretBrokerChange.deleteMany({ where: { ownerId: owner } });
        await db.secret.deleteMany({ where: { ownerId: owner } });
        await db.principal.deleteMany({ where: { id: owner } });
      }
    });
  }
});

describe.skipIf(!process.env.DATABASE_URL)("org-wide secrets (database)", () => {
  const db = createPrismaClient();
  const s = randomUUID();
  const it_ = (n: string) => `org-${n}-${s}`;
  const [owner, other, third] = [it_("owner"), it_("other"), it_("third")];
  const [otherAgent, ownerless] = [it_("other-agent"), it_("ownerless")];
  const name = it_("SHARED");
  const orgId = it_("org-secret");
  const cipher = { keyId: () => "test", encrypt: async (v: string) => v, decrypt: async (v: string) => v };
  const broker = {
    hosts: ["api.example.com"],
    placement: { kind: "header" as const, name: "Authorization", format: "Bearer {value}" },
  };
  afterAll(async () => {
    const agents = [otherAgent, ownerless];
    await db.agentMcpServer.deleteMany({ where: { agentId: { in: agents } } });
    await db.mcpServer.deleteMany({ where: { ownerId: { in: [owner, other, third] } } });
    await db.agentSecret.deleteMany({ where: { agentId: { in: agents } } });
    await db.secret.deleteMany({ where: { ownerId: { in: [owner, other, third] } } });
    await db.agent.deleteMany({ where: { id: { in: agents } } });
    await db.principal.deleteMany({ where: { id: { in: [owner, other, third] } } });
    await db.$disconnect();
  });

  it("resolves for another owner's agent only while org-wide; the owner's own copy wins", async () => {
    await db.principal.createMany({
      data: [owner, other, third].map((id) => ({ id, subject: id })),
    });
    await db.agent.create({
      data: { id: otherAgent, name: otherAgent, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: other },
    });
    await db.agent.create({ data: { id: ownerless, name: ownerless, systemPrompt: "t", model: "t", budgetUsd: 1 } });
    await db.secret.create({
      data: {
        id: orgId,
        name,
        ciphertext: "fake-org-value-7f3c",
        keyId: "test",
        ownerId: owner,
        orgWideAt: new Date(),
      },
    });
    const privateName = it_("PRIVATE");
    await db.secret.create({ data: { name: privateName, ciphertext: "p", keyId: "test", ownerId: owner } });

    await attachSecret(otherAgent, name, other, db);
    await expect(attachSecret(otherAgent, privateName, other, db)).rejects.toThrow(/org-wide/);
    expect(await buildSecretsAccessor(otherAgent, cipher, db).get(name)).toBe("fake-org-value-7f3c");

    // Bound on an owner-less agent: still nothing.
    await db.agentSecret.create({ data: { agentId: ownerless, secretId: orgId, boundName: name } });
    expect(await buildSecretsAccessor(ownerless, cipher, db).get(name)).toBeUndefined();

    // A third owner with their own copy resolves theirs, not the org one.
    const own = await createSecret(name, "fake-own-value", third, cipher, db);
    expect((await findSecretForOwner(db, third, name))?.id).toBe(own.id);
    expect((await findSecretForOwner(db, other, name))?.id).toBe(orgId);

    // Made private again: the leftover binding is inert.
    await db.secret.update({ where: { id: orgId }, data: { orgWideAt: null } });
    expect(await buildSecretsAccessor(otherAgent, cipher, db).get(name)).toBeUndefined();
    expect(await findSecretForOwner(db, other, name)).toBeNull();
    await db.secret.update({ where: { id: orgId }, data: { orgWideAt: new Date() } });
  });

  it("another owner's MCP server resolves, versions and redacts a brokered org secret", async () => {
    const brokered = it_("BROKERED");
    await createSecret(brokered, "fake-org-brokered-9a1e", owner, cipher, db, { broker });
    await db.secret.updateMany({ where: { ownerId: owner, name: brokered }, data: { orgWideAt: new Date() } });
    const server = await db.mcpServer.create({
      data: { ownerId: other, name: it_("srv"), url: "https://api.example.com/mcp", secretNames: [brokered] },
    });
    await db.agentMcpServer.create({
      data: { agentId: otherAgent, serverId: server.id, allowedTools: [], attachedById: other },
    });
    const named = await mcpNamedSecretValues(db, cipher, otherAgent);
    expect(named.find((n) => n.name.endsWith(`/${brokered}`))?.values).toContain("fake-org-brokered-9a1e");
    expect((await agentSecretVersions(db, otherAgent)).map((v) => v.name)).toContain(`mcp:${server.name}/${brokered}`);
  });
});
