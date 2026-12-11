/**
 * Moving a secret, datastore, MCP server or skill to another owner (a team's backing principal, for
 * example), so that make_owner can later move agents without dropping what they use.
 *
 * Runs inside the caller's Serializable transaction. Nothing here reads, decrypts or returns a secret's
 * ciphertext, key id or value: the ciphertext is not bound to the owner (decryptEntry uses it alone), so a
 * move is an owner update. Errors and results carry only ids, names and owner ids.
 *
 * After the move bindings are re-evaluated: those on agents of the new owner or of the old owner stay (the
 * old owner's agents are moved next with make_owner, which keeps what the new owner owns); any other
 * agent's binding is removed and reported (an org-wide secret is never moved).
 */
import type { Prisma } from "#prisma";
import { filterUnusableMcpServers } from "./grants.js";
import { mcpServersUsingSecret } from "./mcp-servers.js";
import { OAUTH_SECRET_PURPOSE } from "./oauth-secrets.js";
import { findSecretForOwner, hostProvidersUsingSecret } from "./secrets.js";

export const TRANSFER_KINDS = ["secret", "datastore", "mcp_server", "skill"] as const;
export type TransferKind = (typeof TRANSFER_KINDS)[number];

/** A refusal with the HTTP status the tool reports it under. */
export class ResourceTransferError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ResourceTransferError";
  }
}

export interface BindingRemoved {
  kind: TransferKind;
  boundName: string;
  resourceId: string;
}

export interface TransferResult {
  kind: TransferKind;
  id: string;
  name: string;
  fromOwnerId: string;
  ownerId: string;
  /** Secrets moved along with an MCP server (includeSecrets). */
  secretsMoved: { id: string; name: string }[];
  bindingsRemoved: BindingRemoved[];
  /** Grants on the resource to the new owner itself, deleted as redundant. */
  redundantGrantsRemoved: number;
}

export interface TransferInput {
  kind: TransferKind;
  id: string;
  newOwner: string;
  includeSecrets?: boolean;
  /** True when the caller may move a resource owned by this principal (it acts for it). */
  callerOwns: (ownerId: string | null) => boolean;
}

type Tx = Prisma.TransactionClient;

/**
 * A binding survives the move when its agent belongs to the new owner, or still to the old owner: the old
 * owner's agents keep their (dormant) bindings until make_owner moves them, which is the point of moving
 * resources first. Runs ignore a binding whose resource owner is not the agent's owner.
 */
const stays = (agentOwner: string | null, oldOwner: string, newOwner: string) =>
  agentOwner === newOwner || agentOwner === oldOwner;

const taken = (what: string, name: string, existing: { id: string; ownerId: string | null }) =>
  new ResourceTransferError(
    409,
    `The new owner already has a ${what} named "${name}" (id ${existing.id}, owner ${existing.ownerId ?? "none"}); delete or transfer it first. Nothing was changed.`,
  );

export async function transferResource(tx: Tx, input: TransferInput): Promise<TransferResult> {
  const { kind, id, newOwner } = input;
  const out: TransferResult = {
    kind,
    id,
    name: "",
    fromOwnerId: "",
    ownerId: newOwner,
    secretsMoved: [],
    bindingsRemoved: [],
    redundantGrantsRemoved: 0,
  };
  const notFound = () => new ResourceTransferError(404, `${kind} "${id}" not found.`);
  const own = (row: { ownerId: string | null } | null) => {
    if (!row || !input.callerOwns(row.ownerId)) throw notFound();
    if (row.ownerId === newOwner)
      throw new ResourceTransferError(409, `${kind} "${id}" already belongs to that owner.`);
    return row.ownerId as string;
  };

  if (kind === "secret") {
    const secret = await tx.secret.findUnique({ where: { id }, select: { id: true, name: true, ownerId: true } });
    out.fromOwnerId = own(secret);
    out.name = secret!.name;
    await moveSecret(tx, secret!.id, newOwner, out);
  } else if (kind === "datastore") {
    const row = await tx.datastore.findUnique({ where: { id }, select: { id: true, name: true, ownerId: true } });
    out.fromOwnerId = own(row);
    out.name = row!.name;
    const clash = await tx.datastore.findUnique({ where: { ownerId_name: { ownerId: newOwner, name: row!.name } } });
    if (clash) throw taken("datastore", row!.name, clash);
    await tx.datastore.update({ where: { id }, data: { ownerId: newOwner } });
    out.redundantGrantsRemoved = await dropOwnGrants(tx, "datastore", id, newOwner);
    const bindings = await tx.agentDatastore.findMany({
      where: { datastoreId: id },
      include: { agent: { select: { ownerId: true } } },
    });
    const foreign = bindings.filter((b) => !stays(b.agent.ownerId, out.fromOwnerId, newOwner));
    if (foreign.length > 0) {
      await tx.agentDatastore.deleteMany({
        where: { datastoreId: id, agentId: { in: foreign.map((b) => b.agentId) } },
      });
    }
    out.bindingsRemoved = foreign.map((b) => ({ kind, boundName: b.boundName, resourceId: id }));
  } else if (kind === "skill") {
    const row = await tx.skill.findUnique({ where: { id }, select: { id: true, name: true, ownerId: true } });
    out.fromOwnerId = own(row);
    out.name = row!.name;
    const clash = await tx.skill.findUnique({ where: { ownerId_name: { ownerId: newOwner, name: row!.name } } });
    if (clash) throw taken("skill", row!.name, clash);
    await tx.skill.update({ where: { id }, data: { ownerId: newOwner } });
    const bindings = await tx.agentSkill.findMany({
      where: { skillId: id },
      include: { agent: { select: { ownerId: true } } },
    });
    const foreign = bindings.filter((b) => !stays(b.agent.ownerId, out.fromOwnerId, newOwner));
    if (foreign.length > 0) {
      await tx.agentSkill.deleteMany({ where: { skillId: id, agentId: { in: foreign.map((b) => b.agentId) } } });
    }
    out.bindingsRemoved = foreign.map(() => ({ kind, boundName: row!.name, resourceId: id }));
  } else {
    await moveMcpServer(tx, input, out, own);
  }
  return out;
}

async function moveMcpServer(
  tx: Tx,
  input: TransferInput,
  out: TransferResult,
  own: (row: { ownerId: string | null } | null) => string,
): Promise<void> {
  const { id, newOwner } = input;
  const server = await tx.mcpServer.findUnique({
    where: { id },
    select: { id: true, name: true, ownerId: true, secretNames: true },
  });
  out.fromOwnerId = own(server);
  out.name = server!.name;
  const clash = await tx.mcpServer.findUnique({ where: { ownerId_name: { ownerId: newOwner, name: server!.name } } });
  if (clash) throw taken("MCP server", server!.name, clash);

  // Its secrets must resolve at the new owner (their own, or org-wide). Others are moved or refused by name.
  const toMove: { id: string; name: string }[] = [];
  const missing: string[] = [];
  for (const name of server!.secretNames) {
    if (await findSecretForOwner(tx, newOwner, name)) continue;
    const mine = input.includeSecrets
      ? await tx.secret.findUnique({
          where: { ownerId_name: { ownerId: out.fromOwnerId, name } },
          select: { id: true },
        })
      : null;
    if (mine) toMove.push({ id: mine.id, name });
    else missing.push(name);
  }
  if (missing.length > 0) {
    throw new ResourceTransferError(
      409,
      `MCP server "${server!.name}" names secret(s) ${missing.map((n) => `"${n}"`).join(", ")} that the new owner does not have. ` +
        "Create them for the new owner, or pass includeSecrets: true to move the ones you own. Nothing was changed.",
    );
  }

  await tx.mcpServer.update({ where: { id }, data: { ownerId: newOwner } });
  // The server now belongs to the new owner, so the secrets moving with it are no longer named by a server left behind.
  for (const secret of toMove) {
    await moveSecret(tx, secret.id, newOwner, out);
    out.secretsMoved.push(secret);
  }
  out.redundantGrantsRemoved += await dropOwnGrants(tx, "mcp_server", id, newOwner);

  const attachments = await tx.agentMcpServer.findMany({
    where: { serverId: id },
    include: { server: { select: { id: true, name: true, ownerId: true } }, agent: { select: { ownerId: true } } },
  });
  const unusable = (await filterUnusableMcpServers(tx, (row) => row.agent.ownerId, attachments)).filter(
    (row) => row.agent.ownerId !== out.fromOwnerId,
  );
  if (unusable.length > 0) {
    await tx.agentMcpServer.deleteMany({
      where: { serverId: id, agentId: { in: unusable.map((row) => row.agentId) } },
    });
  }
  out.bindingsRemoved.push(
    ...unusable.map((row) => ({ kind: "mcp_server" as const, boundName: row.server.name, resourceId: id })),
  );
}

/** Moves one private secret. Refuses what would break something that stays behind. */
async function moveSecret(tx: Tx, secretId: string, newOwner: string, out: TransferResult): Promise<void> {
  const secret = await tx.secret.findUniqueOrThrow({
    where: { id: secretId },
    select: { id: true, name: true, ownerId: true, orgWideAt: true },
  });
  const oldOwner = secret.ownerId as string;
  const name = secret.name;
  if (secret.orgWideAt !== null) {
    throw new ResourceTransferError(
      409,
      `Secret "${name}" is org-wide; make it private (set_secret_org_wide) before moving it. Nothing was changed.`,
    );
  }
  const { providers } = await hostProvidersUsingSecret(tx, secretId);
  if (providers.length > 0) {
    throw new ResourceTransferError(
      409,
      `Secret "${name}" is used by host provider ${providers.map((p) => `"${p}"`).join(", ")}; a host provider's secret stays where it is.`,
    );
  }
  const servers = await mcpServersUsingSecret(tx, oldOwner, name);
  if (servers.length > 0) {
    throw new ResourceTransferError(
      409,
      `Secret "${name}" is named by MCP server(s) ${servers.join(", ")} that its owner keeps; moving it would break them. ` +
        "Transfer the server with includeSecrets: true instead.",
    );
  }
  const clash = await tx.secret.findUnique({ where: { ownerId_name: { ownerId: newOwner, name } } });
  if (clash) throw taken("secret", name, clash);

  await tx.secret.update({ where: { id: secretId }, data: { ownerId: newOwner } });
  out.redundantGrantsRemoved += await dropOwnGrants(tx, "secret", secretId, newOwner);
  // Rows keyed by the secret's owner and name follow it, or (one-time browser links) are dropped.
  await tx.secretBrokerChange.updateMany({ where: { secretId }, data: { ownerId: newOwner } });
  await tx.secretElicitationOutcome.deleteMany({ where: { ownerId: oldOwner, secretName: name } });
  await tx.oAuthLinkRequest.deleteMany({
    where: { principalId: oldOwner, purpose: OAUTH_SECRET_PURPOSE, context: { path: ["name"], equals: name } },
  });

  const bindings = await tx.agentSecret.findMany({
    where: { secretId },
    include: { agent: { select: { ownerId: true } } },
  });
  const foreign = bindings.filter((b) => !stays(b.agent.ownerId, oldOwner, newOwner));
  if (foreign.length > 0) {
    await tx.agentSecret.deleteMany({ where: { secretId, agentId: { in: foreign.map((b) => b.agentId) } } });
  }
  out.bindingsRemoved.push(
    ...foreign.map((b) => ({ kind: "secret" as const, boundName: b.boundName, resourceId: secretId })),
  );
}

/** A grant to the new owner itself is redundant once it owns the resource. */
async function dropOwnGrants(
  tx: Tx,
  type: "secret" | "datastore" | "mcp_server",
  resourceId: string,
  newOwner: string,
): Promise<number> {
  const { count } = await tx.resourceGrant.deleteMany({
    where: { resourceType: type, resourceId, granteePrincipalId: newOwner },
  });
  return count;
}
