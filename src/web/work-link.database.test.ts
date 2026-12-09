/**
 * Linking a not-tracked issue's project from the Attach dialog, against real PostgreSQL: GET
 * /web/api/work/link-options and POST /web/api/work/link-project. One rule for Jira and GitHub: a person links a
 * native agent with an owner that everyone cannot write: for Jira when they own it or hold execute or write on it (not
 * through a grant to everyone), for GitHub only when they own it (a repository link is an owner binding); or any
 * native agent they can read when a role grants them agents:admin. The link is a read
 * link they approve; a GitHub one keeps the account boundary and, for a non-admin, the agent owner's GitHub read
 * check. Then the attach finds the issue tracked. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../core/db.js";
import { createDocument } from "../core/documents/service.js";
import type { RepoAccessGate } from "../core/repo-access.js";
import { linkTrackerProject } from "../core/work/tracker-links.js";
import type { HttpServerHandle } from "../mcp/transport/streamable-http.js";
import { createWebSession } from "./session.js";
import { freePort, Jar, startWebHttpServer } from "./test-server.test-support.js";

const DEV = { secure: false };

describe.skipIf(!process.env.DATABASE_URL)("Attach dialog: link the project (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const tag = s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X");
  const project = `LK${tag}`;
  const repo = `lk-${s.slice(0, 8)}/repo`;
  const adminRepo = `lk-${s.slice(0, 8)}/admin`;
  const deniedRepo = `lk-${s.slice(0, 8)}/denied`;
  const blockedRepo = `blocked-${s.slice(0, 8)}/repo`;
  const agentId = `lk-agent-${s}`;
  const codingId = `lk-coding-${s}`;
  const publicId = `lk-public-${s}`;
  const othersId = `lk-others-${s}`;
  const everyoneRunsId = `lk-everyone-${s}`;
  let owner: string;
  let runner: string;
  let reader: string;
  let teamAdmin: string;
  let stranger: string;
  let teamPrincipal: string;
  let docId: string;
  let origin: string;
  let handle: HttpServerHandle;
  const hostChecks: { principalId: string; repository: string; required: string }[] = [];

  const repoAccess = {
    checkAccount: async (_provider: string, repository: string) =>
      repository === blockedRepo ? { ok: false as const, reason: "github_account_not_allowed" as const } : undefined,
    authorizePrincipal: async (i: { principalId: string; repository: string; required: string }) => {
      hostChecks.push({ principalId: i.principalId, repository: i.repository, required: i.required });
      return i.repository === repo
        ? { ok: true as const }
        : { ok: false as const, reason: "identity_not_linked" as const };
    },
  } as unknown as RepoAccessGate;

  const session = async (principalId: string) => {
    const created = await createWebSession(db, { principalId }, DEV);
    return { jar: new Jar({ "wardby-dev-web": created.token }), csrf: created.csrf };
  };
  const options = async (principalId: string, issue: string) => {
    const { jar } = await session(principalId);
    const res = await fetch(`${origin}/web/api/work/link-options?${new URLSearchParams({ issue }).toString()}`, {
      headers: { cookie: jar.header() },
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const post = async (principalId: string, path: string, body: unknown, opts: { csrf?: boolean } = {}) => {
    const { jar, csrf } = await session(principalId);
    const res = await fetch(`${origin}/web/api/work/${path}`, {
      method: "POST",
      headers: {
        cookie: jar.header(),
        "content-type": "application/json",
        origin,
        ...(opts.csrf === false ? {} : { "x-wardby-csrf": csrf }),
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const agent = (id: string, ownerId: string, kind: "native" | "coding" = "native") =>
    db.agent.create({ data: { id, name: id, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId, kind } });
  const grant = (resourceType: string, resourceId: string, principalId: string | null, level: string) =>
    db.resourceGrant.create({
      data: principalId
        ? {
            resourceType,
            resourceId,
            granteeKind: "principal",
            granteePrincipalId: principalId,
            granteeKey: `principal:${principalId}`,
            level,
          }
        : { resourceType, resourceId, granteeKind: "everyone", granteeKey: "everyone", level },
    });
  const only = (id: string) => [{ id, name: id }];

  beforeAll(async () => {
    const principal = async (name: string) => (await db.principal.create({ data: { subject: `lk-${name}-${s}` } })).id;
    owner = await principal("owner");
    runner = await principal("runner");
    reader = await principal("reader");
    teamAdmin = await principal("teamadmin");
    stranger = await principal("stranger");
    teamPrincipal = await principal("team");
    const team = await db.team.create({ data: { name: `lk-team-${s}`, principalId: teamPrincipal, roles: ["admin"] } });
    await db.teamMember.create({ data: { teamId: team.id, principalId: teamAdmin } });
    await agent(agentId, owner);
    await agent(codingId, owner, "coding");
    await agent(publicId, owner);
    await agent(othersId, stranger);
    await agent(everyoneRunsId, stranger);
    await grant("agent", publicId, null, "write");
    await grant("agent", everyoneRunsId, null, "execute");
    await grant("agent", agentId, runner, "execute");
    await grant("agent", agentId, reader, "read");
    await grant("agent", agentId, teamAdmin, "read");
    docId = (await createDocument(db, cipher, { ownerId: owner, title: "Story", markdown: "# A\n" })).id;
    await grant("document", docId, runner, "write");
    const port = await freePort();
    origin = `http://127.0.0.1:${port}`;
    handle = await startWebHttpServer(db, port, {
      cipher,
      // A tracker whose issue lookup fails: the attach records the key alone.
      trackers: {
        jira: {
          snapshotIssue: async () => {
            throw new Error("offline");
          },
        },
      } as never,
      repoAccess,
    });
  });

  afterAll(async () => {
    await handle?.close();
    const people = [owner, runner, reader, teamAdmin, stranger];
    await db.webSession.deleteMany({ where: { principalId: { in: people } } });
    await db.workIssueLink.deleteMany({ where: { documentId: docId } });
    await db.workItem.deleteMany({ where: { key: { in: [`${project}-1`, `${repo}#3`] } } });
    await db.document.deleteMany({ where: { ownerId: owner } });
    const agentIds = [agentId, codingId, publicId, othersId, everyoneRunsId];
    await db.resourceGrant.deleteMany({ where: { resourceId: { in: [...agentIds, docId] } } });
    await db.agent.deleteMany({ where: { id: { in: agentIds } } });
    await db.team.deleteMany({ where: { principalId: teamPrincipal } });
    await db.principal.deleteMany({ where: { id: { in: [...people, teamPrincipal] } } });
    await db.$disconnect();
  });

  it("read access alone, or a grant to everyone, offers no agent, and the link is refused", async () => {
    expect(await options(reader, `jira:${project}-1`)).toEqual({
      status: 200,
      body: { provider: "jira", project, agents: [] },
    });
    for (const id of [agentId, everyoneRunsId]) {
      const refused = await post(reader, "link-project", { issue: `jira:${project}-1`, agentId: id });
      expect(refused).toEqual({ status: 403, body: { error: "issue_link_forbidden" } });
    }
    expect(await db.agentIssueProject.count({ where: { agentId: { in: [agentId, everyoneRunsId] } } })).toBe(0);
  });

  it("the owner, an execute grantee and an admin who reads it are offered native agents, never a coding or public-writable one", async () => {
    for (const p of [owner, runner]) {
      expect((await options(p, `jira:${project}-1`)).body).toEqual({
        provider: "jira",
        project,
        agents: only(agentId),
      });
    }
    // An admin may link any native agent they can read, here one everyone may run as well.
    expect((await options(teamAdmin, `jira:${project}-1`)).body).toEqual({
      provider: "jira",
      project,
      agents: [...only(agentId), ...only(everyoneRunsId)],
    });
    expect((await options(owner, `github:${repo}#3`)).body).toEqual({
      provider: "github",
      project: repo,
      agents: only(agentId),
    });
  });

  it("link-project needs the CSRF value, a valid key and an agent the person may link", async () => {
    const noCsrf = await post(owner, "link-project", { issue: `jira:${project}-1`, agentId }, { csrf: false });
    expect(noCsrf.body).toEqual({ error: "web_csrf_failed" });
    for (const id of [codingId, publicId, othersId, "no-such-agent"]) {
      const res = await post(owner, "link-project", { issue: `jira:${project}-1`, agentId: id });
      expect(res).toEqual({ status: 403, body: { error: "issue_link_forbidden" } });
    }
    expect((await post(owner, "link-project", { issue: "jira:nope", agentId })).body).toEqual({
      error: "invalid_request",
    });
  });

  it("Jira: an execute grantee links the project, approved by them, and the attach then succeeds", async () => {
    const before = await post(runner, "attach", { documentId: docId, issue: `jira:${project}-1` });
    expect(before.body).toEqual({ error: "issue_not_tracked" });
    const linked = await post(runner, "link-project", { issue: `jira:${project}-1`, agentId });
    expect(linked).toEqual({ status: 200, body: { provider: "jira", project, linked: true } });
    const link = await db.agentIssueProject.findFirstOrThrow({ where: { agentId, projectKey: project } });
    expect(link).toMatchObject({ provider: "jira", access: "read", triggers: [], authorizedById: runner });
    expect((await post(runner, "attach", { documentId: docId, issue: `jira:${project}-1` })).status).toBe(200);
    // Linking again keeps the existing link as it is, and the agent is no longer offered for this project.
    const again = await post(owner, "link-project", { issue: `jira:${project}-1`, agentId });
    expect(again.body).toEqual({ provider: "jira", project, linked: false });
    expect(link.authorizedById).toBe(runner);
    expect((await options(owner, `jira:${project}-2`)).body.agents).toEqual([]);
  });

  it("GitHub, not an admin: only the owner links (an owner binding), then the account boundary and the owner's GitHub read access decide", async () => {
    // An execute grantee may link a Jira project, never a repository: none is offered and the link is refused.
    expect((await options(runner, `github:${repo}#3`)).body).toEqual({ provider: "github", project: repo, agents: [] });
    expect(await post(runner, "link-project", { issue: `github:${repo}#3`, agentId })).toEqual({
      status: 403,
      body: { error: "issue_link_forbidden" },
    });
    expect(hostChecks).toEqual([]);
    const blocked = await post(owner, "link-project", { issue: `github:${blockedRepo}#1`, agentId });
    expect(blocked).toEqual({ status: 403, body: { error: "github_account_not_allowed" } });
    const denied = await post(owner, "link-project", { issue: `github:${deniedRepo}#1`, agentId });
    expect(denied).toEqual({ status: 403, body: { error: "issue_link_repo_access_denied" } });
    const linked = await post(owner, "link-project", { issue: `github:${repo}#3`, agentId });
    expect(linked.body).toEqual({ provider: "github", project: repo, linked: true });
    // The owner's account is checked, never the linker's.
    expect(hostChecks).toEqual([
      { principalId: owner, repository: deniedRepo, required: "read" },
      { principalId: owner, repository: repo, required: "read" },
    ]);
    const link = await db.agentRepository.findFirstOrThrow({ where: { agentId, repository: repo } });
    expect(link).toMatchObject({
      name: `github:${repo}`,
      access: "read",
      authorizedVia: "host_permission",
      authorizedById: owner,
    });
    expect(await db.agentRepository.count({ where: { agentId, repository: { in: [deniedRepo, blockedRepo] } } })).toBe(
      0,
    );
    expect((await post(owner, "attach", { documentId: docId, issue: `github:${repo}#3` })).status).toBe(200);
  });

  it("GitHub, an admin through a Team role: an admin approval, with no owner access check", async () => {
    hostChecks.length = 0;
    const linked = await post(teamAdmin, "link-project", { issue: `github:${adminRepo}#1`, agentId });
    expect(linked.body).toEqual({ provider: "github", project: adminRepo, linked: true });
    expect(hostChecks).toEqual([]);
    const link = await db.agentRepository.findFirstOrThrow({ where: { agentId, repository: adminRepo } });
    expect(link).toMatchObject({ authorizedVia: "admin", authorizedById: teamAdmin });
  });

  it("Jira not configured: issue_link_unavailable, and nothing is written", async () => {
    await expect(
      linkTrackerProject(
        db,
        {},
        { provider: "jira", key: "ZZ-1", agentId, viewer: { principalId: owner, actsFor: [owner] }, roles: [] },
      ),
    ).rejects.toThrow("issue_link_unavailable");
    expect(await db.agentIssueProject.count({ where: { agentId, projectKey: "ZZ" } })).toBe(0);
  });
});
