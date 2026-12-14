/**
 * The work index routes against real PostgreSQL (spec §2, §2b, §4): the /d/ page and its bootstrap, members only,
 * the work API's readable rows, CSRF and same-origin on writes, issue attach errors, Show on issue, visits recorded
 * on document pages, the document payload's crumbs and working marker, and no secret value in any work response.
 * Skipped without DATABASE_URL.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../core/db.js";
import { documentSecretValues } from "../core/documents/redact.js";
import { setArchived } from "../core/documents/review.js";
import { createDocument } from "../core/documents/service.js";
import { createShareLink, registerGuest } from "../core/documents/share-links.js";
import { attachSecret, createSecret } from "../core/secrets.js";
import { redactExactSecretValues } from "../core/secret-spans.js";
import type { HttpServerHandle } from "../mcp/transport/streamable-http.js";
import { isSafeReturnTo } from "./return-to.js";
import { createWebSession } from "./session.js";
import { freePort, Jar, startWebHttpServer } from "./test-server.test-support.js";

const DEV = { secure: false };
const WJS = "work-abc123.js";
const WCSS = "work-abc123.css";
const TEXT: Record<string, string> = { [WJS]: "console.log('work');", [WCSS]: ".work{}" };
const sri = (text: string) => `sha384-${createHash("sha384").update(text).digest("base64")}`;
const SECRET = "FAKE-WORK-INDEX-SECRET-3b81e0";

function bootstrapOf(html: string): Record<string, unknown> {
  const m = /<script nonce="([^"]+)">window\.__WARDBY__ = (.*?);<\/script>/s.exec(html);
  if (!m) throw new Error("no bootstrap");
  return JSON.parse(m[2]) as Record<string, unknown>;
}

describe.skipIf(!process.env.DATABASE_URL)("work index routes (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const agentId = `wi-agent-${s}`;
  const secretName = `WI_SECRET_${s.slice(0, 8).replace(/-/g, "_").toUpperCase()}`;
  const project = `WI${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  let owner: string;
  let member: string;
  let outsider: string;
  let setId: string;
  let projectId: string;
  let readable: string;
  let hidden: string;
  let assets: string;
  let origin: string;
  let handle: HttpServerHandle;

  const session = async (principalId: string) => {
    const created = await createWebSession(db, { principalId }, DEV);
    return { jar: new Jar({ "wardby-dev-web": created.token }), csrf: created.csrf };
  };
  const guestSession = async (documentId: string) => {
    const link = await createShareLink(db, {
      documentId,
      viewer: { kind: "principal", principalId: owner },
      permission: "comment",
    });
    const { guestId } = await registerGuest(db, { shareLinkId: link.id, name: "Gail Guest" });
    const created = await createWebSession(db, { guestId, shareLinkId: link.id }, DEV);
    return { jar: new Jar({ "wardby-dev-web": created.token }), csrf: created.csrf };
  };
  type Init = { method?: string; jar?: Jar; csrf?: string; body?: unknown; origin?: string | null };
  const call = (path: string, init: Init = {}) =>
    fetch(origin + path, {
      method: init.method ?? "GET",
      redirect: "manual",
      headers: {
        ...(init.jar ? { cookie: init.jar.header() } : {}),
        ...(init.csrf ? { "x-wardby-csrf": init.csrf } : {}),
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(init.origin === null ? {} : init.method && init.method !== "GET" ? { origin: init.origin ?? origin } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  const grant = (documentId: string, principalId: string, level: "read" | "comment" | "write") =>
    db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: documentId,
        granteeKind: "principal",
        granteePrincipalId: principalId,
        granteeKey: `principal:${principalId}`,
        level,
      },
    });

  beforeAll(async () => {
    owner = (await db.principal.create({ data: { subject: `wi-owner-${s}` } })).id;
    member = (await db.principal.create({ data: { subject: `wi-member-${s}` } })).id;
    outsider = (await db.principal.create({ data: { subject: `wi-out-${s}` } })).id;
    await db.principalProfile.create({
      data: { principalId: member, displayName: "Mel Member", email: "mel@example.com", source: "oidc" },
    });
    await db.agent.create({
      data: { id: agentId, name: agentId, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner },
    });
    await createSecret(secretName, SECRET, owner, cipher, db);
    await attachSecret(agentId, secretName, owner, db);
    setId = (await db.documentSet.create({ data: { agentId, ownerId: owner, name: "Stories" } })).id;
    const run = await db.run.create({ data: { agentId, status: "running", trigger: "manual" } });
    readable = (
      await createDocument(db, cipher, {
        ownerId: owner,
        title: `Story with ${SECRET}`,
        markdown: "# A\n",
        agentId,
        setId,
        runId: run.id,
      })
    ).id;
    hidden = (
      await createDocument(db, cipher, { ownerId: owner, title: "Hidden story", markdown: "# B\n", agentId, setId })
    ).id;
    await grant(readable, member, "comment");
    // The set is the one stage of a stored project (as a hand-off to a router writes it).
    projectId = (await db.project.create({ data: { ownerId: owner, triggerKind: "request" }, select: { id: true } }))
      .id;
    await db.stage.create({ data: { projectId, position: 0, label: "Stories", setId, currentDocumentId: readable } });
    assets = await mkdtemp(join(tmpdir(), "wardby-work-assets-"));
    for (const [name, text] of Object.entries(TEXT)) await writeFile(join(assets, name), text);
    await writeFile(join(assets, "manifest.json"), JSON.stringify({ "work.js": WJS, "work.css": WCSS }));
    await writeFile(
      join(assets, "integrity.json"),
      JSON.stringify({ "work.js": sri(TEXT[WJS]), "work.css": sri(TEXT[WCSS]) }),
    );
    const port = await freePort();
    origin = `http://127.0.0.1:${port}`;
    handle = await startWebHttpServer(db, port, { cipher, assetsRoot: assets });
  });

  afterAll(async () => {
    await handle?.close();
    const people = [owner, member, outsider];
    await db.webSession.deleteMany({ where: { principalId: { in: people } } });
    await db.project.deleteMany({ where: { ownerId: owner } });
    await db.document.deleteMany({ where: { ownerId: owner } });
    await db.documentSet.deleteMany({ where: { agentId } });
    await db.run.deleteMany({ where: { agentId } });
    await db.workItem.deleteMany({ where: { scopeKey: project } });
    await db.agentSecret.deleteMany({ where: { agentId } });
    await db.secret.deleteMany({ where: { name: secretName } });
    await db.agent.deleteMany({ where: { id: agentId } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: people } } });
    await db.principal.deleteMany({ where: { id: { in: people } } });
    await rm(assets, { recursive: true, force: true });
    await db.$disconnect();
  });

  describe("the page", () => {
    it("sends a visitor without a session to sign in, coming back to /d/", async () => {
      const res = await call("/d/");
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/web/login?returnTo=%2Fd%2F");
      const issue = await call("/d/?issue=jira:PROJ-1");
      expect(issue.headers.get("location")).toBe(`/web/login?returnTo=${encodeURIComponent("/d/?issue=jira:PROJ-1")}`);
      expect(isSafeReturnTo("/d/")).toBe(true);
      expect(isSafeReturnTo("/d/?issue=jira:PROJ-1")).toBe(true);
      expect(isSafeReturnTo("/d//evil")).toBe(false);
    });

    it("redirects /d to /d/", async () => {
      const res = await call("/d");
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/d/");
    });

    it("serves a member the work page: the work bundle with integrity, strict headers, and the index bootstrap", async () => {
      const { jar, csrf } = await session(member);
      const res = await call("/d/", { jar });
      expect(res.status).toBe(200);
      const csp = res.headers.get("content-security-policy")!;
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("style-src 'self';");
      const html = await res.text();
      expect(html).toContain(
        `<script src="/web/static/${WJS}" integrity="${sri(TEXT[WJS])}" crossorigin="anonymous" defer blocking="render"></script>`,
      );
      expect(html).toContain(`href="/web/static/${WCSS}" integrity="${sri(TEXT[WCSS])}"`);
      const boot = bootstrapOf(html);
      expect(boot).toMatchObject({
        csrf,
        viewer: { kind: "member", name: "Mel Member" },
        loginUrl: "/web/login?returnTo=%2Fd%2F",
        logoutUrl: "/web/logout",
        view: { kind: "index" },
      });
      const initial = boot.initial as { tab: string; work: { rows: { id: string }[] }; recent: unknown };
      expect(["waiting", "active"]).toContain(initial.tab);
      expect(initial.recent).toEqual({ rows: [] });
      expect(html).not.toContain(SECRET);
    });

    it("opens a project view by issue or by work", async () => {
      const { jar } = await session(member);
      const byIssue = bootstrapOf(await (await call("/d/?issue=jira:proj-1", { jar })).text());
      expect(byIssue.view).toEqual({ kind: "project", issue: "jira:PROJ-1" });
      expect(byIssue.initial).toEqual({ project: null });
      const byWork = bootstrapOf(await (await call(`/d/?work=${setId}`, { jar })).text());
      expect(byWork.view).toEqual({ kind: "project", work: setId });
      type Initial = { project: { project: { id: string; sets: { id: string }[] } } };
      expect((byWork.initial as Initial).project.project.sets.map((r) => r.id)).toEqual([setId]);
      const byProject = bootstrapOf(await (await call(`/d/?project=${projectId}`, { jar })).text());
      expect(byProject.view).toEqual({ kind: "project", project: projectId });
      expect((byProject.initial as Initial).project.project.id).toBe(projectId);
      expect((await call(`/d/?project=${projectId}&work=${setId}`, { jar })).status).toBe(400);
      expect((await call("/d/?issue=nonsense", { jar })).status).toBe(400);
    });

    it("answers a share-link guest 404 on the page and the API", async () => {
      const { jar } = await guestSession(readable);
      const page = await call("/d/", { jar });
      expect(page.status).toBe(404);
      expect(await page.text()).toContain("not_found");
      for (const path of ["/web/api/work", "/web/api/work/recent", "/web/api/work/projects"]) {
        const res = await call(path, { jar });
        expect(res.status).toBe(404);
      }
    });
  });

  describe("the work API", () => {
    it("needs a session (401)", async () => {
      const res = await call("/web/api/work");
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "web_session_required" });
    });

    it("lists only rows and documents the viewer can read, with ISO dates", async () => {
      const { jar } = await session(member);
      const body = (await (await call("/web/api/work?tab=active", { jar })).json()) as {
        rows: { id: string; updatedAt: string; documents: { id: string }[] }[];
      };
      const row = body.rows.find((r) => r.id === setId)!;
      expect(row.documents.map((d) => d.id)).toEqual([readable]);
      expect(row.updatedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      expect(JSON.stringify(body)).not.toContain("Hidden story");
      const out = (await (await call("/web/api/work?tab=active", { jar: (await session(outsider)).jar })).json()) as {
        rows: { id: string }[];
      };
      expect(out.rows.some((r) => r.id === setId)).toBe(false);
      expect((await call("/web/api/work?tab=projects", { jar })).status).toBe(400);
      expect((await call(`/web/api/work?q=${"x".repeat(201)}`, { jar })).status).toBe(400);
    });

    it("a Team member's index lists the Team's documents as their own (Archive on a Team-owned row); a non-member's does not", async () => {
      // A Team (main #639): its backing principal owns a set and holds a grant on a document the owner keeps.
      const backing = (await db.principal.create({ data: { subject: `wi-team-${s}` } })).id;
      const mate = (await db.principal.create({ data: { subject: `wi-mate-${s}` } })).id;
      const team = await db.team.create({
        data: { name: `wi-team-${s}`, principalId: backing, members: { create: [{ principalId: mate }] } },
      });
      try {
        const teamSet = (await db.documentSet.create({ data: { agentId, ownerId: backing, name: "Team stories" } })).id;
        await createDocument(db, cipher, {
          ownerId: backing,
          title: "Team story",
          markdown: "# T\n",
          agentId,
          setId: teamSet,
        });
        const shared = (await createDocument(db, cipher, { ownerId: owner, title: "Team shared", markdown: "# S\n" }))
          .id;
        await grant(shared, backing, "read");
        type Rows = { rows: { id: string; canArchive: boolean }[] };
        const mateJar = (await session(mate)).jar;
        const rows = (await (await call("/web/api/work?tab=active", { jar: mateJar })).json()) as Rows;
        // The Team's draft with no live run is the Team's to pick up (docs/states.md "Being written, no live run":
        // the owner has it), so it is in the member's Waiting for me.
        const waiting = (await (await call("/web/api/work?tab=waiting", { jar: mateJar })).json()) as Rows;
        expect(waiting.rows.find((r) => r.id === teamSet)).toMatchObject({ canArchive: true });
        expect(rows.rows.find((r) => r.id === shared)).toMatchObject({ canArchive: false });
        const out = (await (
          await call("/web/api/work?tab=active", { jar: (await session(outsider)).jar })
        ).json()) as Rows;
        expect(out.rows.some((r) => r.id === teamSet || r.id === shared)).toBe(false);
      } finally {
        await db.webSession.deleteMany({ where: { principalId: mate } });
        await db.document.deleteMany({
          where: { OR: [{ ownerId: backing }, { title: "Team shared", ownerId: owner }] },
        });
        await db.documentSet.deleteMany({ where: { ownerId: backing } });
        await db.resourceGrant.deleteMany({ where: { granteePrincipalId: backing } });
        await db.team.delete({ where: { id: team.id } });
        await db.principal.deleteMany({ where: { id: { in: [backing, mate] } } });
      }
    });

    it("the Archived tab lists the viewer's archived documents, with Unarchive for the owner", async () => {
      const gone = (await createDocument(db, cipher, { ownerId: owner, title: "Route archived", markdown: "# A\n" }))
        .id;
      try {
        await setArchived(db, { documentId: gone, viewer: { kind: "principal", principalId: owner }, archived: true });
        type Archived = {
          rows: { id: string; canUnarchive: boolean; archivedAt: string }[];
          counts: { archived: number };
        };
        const res = (await (
          await call("/web/api/work?tab=archived", { jar: (await session(owner)).jar })
        ).json()) as Archived;
        expect(res.rows.find((r) => r.id === gone)).toMatchObject({ canUnarchive: true });
        expect(res.counts.archived).toBeGreaterThan(0);
        const out = (await (
          await call("/web/api/work?tab=archived", { jar: (await session(outsider)).jar })
        ).json()) as Archived;
        expect(out.rows.some((r) => r.id === gone)).toBe(false);
      } finally {
        await db.document.deleteMany({ where: { id: gone } });
      }
    });

    it("redirects a bare issue key search, and lists projects and one project", async () => {
      const { jar } = await session(member);
      expect(await (await call("/web/api/work?q=PROJ-9", { jar })).json()).toEqual({
        redirect: "/d/?issue=jira:PROJ-9",
      });
      const projects = (await (await call("/web/api/work/projects", { jar })).json()) as { rows: { id: string }[] };
      expect(projects.rows.some((p) => p.id === projectId)).toBe(true);
      const one = await call(`/web/api/work/project?work=${setId}`, { jar });
      expect(one.status).toBe(200);
      const missing = await call("/web/api/work/project?work=no-such-set", { jar });
      expect(missing.status).toBe(404);
      expect(await missing.json()).toEqual({ error: "work_not_found" });
      const hiddenProject = await call(`/web/api/work/project?work=${setId}`, { jar: (await session(outsider)).jar });
      expect(await hiddenProject.json()).toEqual({ error: "work_not_found" });
    });

    it("counts open projects alone (/counts?projects=1), as the Projects list counts them, per viewer", async () => {
      for (const principalId of [owner, member, outsider]) {
        const { jar } = await session(principalId);
        const list = (await (await call("/web/api/work/projects", { jar })).json()) as { openCount: number };
        const res = await call("/web/api/work/counts?projects=1", { jar });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ projects: list.openCount });
      }
      const { jar } = await session(member);
      expect(
        ((await (await call("/web/api/work/counts?projects=1", { jar })).json()) as { projects: number }).projects,
      ).toBeGreaterThan(0);
      expect((await call("/web/api/work/counts", { jar })).status).toBe(400);
      expect((await call("/web/api/work/counts?projects=1")).status).toBe(401);
      expect((await call("/web/api/work/counts?projects=1", { jar: (await guestSession(readable)).jar })).status).toBe(
        404,
      );
    });

    it("attach needs the origin and the CSRF value, and refuses an untracked key", async () => {
      const { jar, csrf } = await session(owner);
      const body = { setId, issue: "jira:NOPE-1" };
      const noCsrf = await call("/web/api/work/attach", { method: "POST", jar, body });
      expect(noCsrf.status).toBe(403);
      expect(await noCsrf.json()).toEqual({ error: "web_csrf_failed" });
      const noOrigin = await call("/web/api/work/attach", { method: "POST", jar, csrf, body, origin: null });
      expect(await noOrigin.json()).toEqual({ error: "web_origin_rejected" });
      const untracked = await call("/web/api/work/attach", { method: "POST", jar, csrf, body });
      expect(untracked.status).toBe(400);
      expect(await untracked.json()).toEqual({ error: "issue_not_tracked" });
      const bad = await call("/web/api/work/attach", { method: "POST", jar, csrf, body: { setId, issue: "x" } });
      expect(await bad.json()).toEqual({ error: "invalid_request" });
      const both = await call("/web/api/work/attach", {
        method: "POST",
        jar,
        csrf,
        body: { setId, documentId: readable, issue: "jira:NOPE-1" },
      });
      expect(await both.json()).toEqual({ error: "invalid_request" });
    });

    it("attaches a tracked key and detaches it (on a project's stage: the project's issue); a reader cannot", async () => {
      await db.agentIssueProject.create({
        data: { agentId, provider: "jira", projectKey: project, access: "read", authorizedById: owner },
      });
      try {
        const { jar, csrf } = await session(owner);
        const key = `${project}-7`;
        const res = await call("/web/api/work/attach", {
          method: "POST",
          jar,
          csrf,
          body: { setId, issue: `jira:${key}` },
        });
        expect(res.status).toBe(200);
        const { workItemId } = (await res.json()) as { workItemId: string };
        // The set is a project's stage: the issue is the project's, and the set gets no link of its own.
        expect((await db.project.findUniqueOrThrow({ where: { id: projectId } })).workItemId).toBe(workItemId);
        expect(await db.workIssueLink.count({ where: { workItemId, setId, detachedAt: null } })).toBe(0);
        const m = await session(member);
        const denied = await call("/web/api/work/detach", {
          method: "POST",
          jar: m.jar,
          csrf: m.csrf,
          body: { setId, workItemId },
        });
        expect(await denied.json()).toEqual({ error: "document_access_denied" });
        const ok = await call("/web/api/work/detach", { method: "POST", jar, csrf, body: { setId, workItemId } });
        expect(await ok.json()).toEqual({ ok: true });
        expect((await db.project.findUniqueOrThrow({ where: { id: projectId } })).workItemId).toBeNull();
      } finally {
        await db.agentIssueProject.deleteMany({ where: { agentId } });
      }
    });

    it("show-on-issue: the deciding agent's owner or a writer turns the block back on; a reader and an outsider cannot", async () => {
      const item = await db.workItem.create({ data: { provider: "jira", key: `${project}-8`, scopeKey: project } });
      await db.workIssueLink.create({ data: { workItemId: item.id, setId, source: "person" } });
      await db.issueDocumentsBlock.create({ data: { workItemId: item.id, agentId, blockRemovedAt: new Date() } });
      const show = async (principalId: string) => {
        const { jar, csrf } = await session(principalId);
        return call("/web/api/work/show-on-issue", { method: "POST", jar, csrf, body: { workItemId: item.id } });
      };
      expect(await (await show(outsider)).json()).toEqual({ error: "work_not_found" });
      expect(await (await show(member)).json()).toEqual({ error: "document_access_denied" });
      expect((await db.issueDocumentsBlock.findUnique({ where: { workItemId: item.id } }))?.blockRemovedAt).not.toBe(
        null,
      );
      expect(await (await show(owner)).json()).toEqual({ ok: true });
      expect((await db.issueDocumentsBlock.findUnique({ where: { workItemId: item.id } }))?.blockRemovedAt).toBe(null);

      // A writer on one of the issue's documents who does not own the agent.
      await db.issueDocumentsBlock.update({ where: { workItemId: item.id }, data: { blockRemovedAt: new Date() } });
      await grant(hidden, outsider, "write");
      expect(await (await show(outsider)).json()).toEqual({ ok: true });
      await db.resourceGrant.deleteMany({ where: { granteePrincipalId: outsider } });
      const unknown = await (async () => {
        const { jar, csrf } = await session(owner);
        return call("/web/api/work/show-on-issue", { method: "POST", jar, csrf, body: { workItemId: "no-such" } });
      })();
      expect(await unknown.json()).toEqual({ error: "work_not_found" });
    });

    it("project-action: the owner parks and unparks, stops with a reason that is never echoed; others are refused", async () => {
      const actSet = (await db.documentSet.create({ data: { agentId, ownerId: owner, name: "Acting" } })).id;
      const actDoc = (
        await createDocument(db, cipher, {
          ownerId: owner,
          title: "Acting doc",
          markdown: "# A\n",
          agentId,
          setId: actSet,
        })
      ).id;
      await grant(actDoc, member, "comment");
      const pid = (await db.project.create({ data: { ownerId: owner, triggerKind: "request" }, select: { id: true } }))
        .id;
      await db.stage.create({
        data: { projectId: pid, position: 0, label: "Acting", setId: actSet, currentDocumentId: actDoc },
      });
      const act = (who: { jar: Jar; csrf: string }, body: unknown, init: Partial<Init> = {}) =>
        call("/web/api/work/project-action", { method: "POST", jar: who.jar, csrf: who.csrf, body, ...init });
      const o = await session(owner);
      // Same origin and CSRF, as every write.
      expect(
        await (
          await call("/web/api/work/project-action", {
            method: "POST",
            jar: o.jar,
            body: { projectId: pid, action: "park" },
          })
        ).json(),
      ).toEqual({ error: "web_csrf_failed" });
      expect(await (await act(o, { projectId: pid, action: "park" }, { origin: null })).json()).toEqual({
        error: "web_origin_rejected",
      });
      // Arguments that do not fit: invalid_request, nothing echoed.
      for (const body of [
        { projectId: pid, action: "explode" },
        { action: "park" },
        { projectId: pid, action: "change_date" },
        { projectId: pid, action: "park", until: "not a date" },
        { projectId: pid, action: "stop", reason: 7 },
        { projectId: pid, action: "stop", reason: "x".repeat(501) },
      ]) {
        const res = await act(o, body);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: "invalid_request" });
      }
      // A reader who does not own it, and someone who cannot see it.
      const m = await session(member);
      const reader = await act(m, { projectId: pid, action: "park" });
      expect(reader.status).toBe(403);
      expect(await reader.json()).toEqual({ error: "project_owner_only" });
      const out = await act(await session(outsider), { projectId: pid, action: "park" });
      expect(out.status).toBe(404);
      expect(await out.json()).toEqual({ error: "work_not_found" });
      // The owner parks; parking again is not offered.
      const parked = await act(o, { projectId: pid, action: "park" });
      expect(parked.status).toBe(200);
      expect(await parked.json()).toEqual({ projectId: pid, state: "parked", parkedUntil: null });
      const again = await act(o, { projectId: pid, action: "park" });
      expect(again.status).toBe(409);
      expect(await again.json()).toEqual({ error: "project_action_invalid" });
      expect(await (await act(o, { projectId: pid, action: "unpark" })).json()).toMatchObject({ state: "open" });
      // The list says who may act, and the owner by name.
      const rowOf = async (who: { jar: Jar }) =>
        (
          (await (await call("/web/api/work/projects", { jar: who.jar })).json()) as {
            rows: { id: string; canAct: boolean; owner: { name: string }; parentId: string | null }[];
          }
        ).rows.find((r) => r.id === pid);
      expect(await rowOf(o)).toMatchObject({ canAct: true, parentId: null });
      expect(await rowOf(m)).toMatchObject({ canAct: false });
      // Stop with a reason: the answer carries no reason, and a secret value in it is not stored.
      const reason = `Out of scope ${SECRET}`;
      const stopped = await act(o, { projectId: pid, action: "stop", reason });
      expect(stopped.status).toBe(200);
      const text = await stopped.text();
      expect(text).not.toContain("Out of scope");
      expect(text).not.toContain(SECRET);
      expect(JSON.parse(text)).toEqual({ projectId: pid, state: "ended", parkedUntil: null });
      const stored = await db.project.findUniqueOrThrow({ where: { id: pid } });
      expect(stored.endReason ?? "").not.toContain(SECRET);
      expect(await (await act(o, { projectId: pid, action: "reopen" })).json()).toMatchObject({ state: "open" });
    });

    it("pin: the owner pins and unpins a stage's document; the note is never echoed; others are refused", async () => {
      const pinSet = (await db.documentSet.create({ data: { agentId, ownerId: owner, name: "Pinning" } })).id;
      const pinDoc = (
        await createDocument(db, cipher, {
          ownerId: owner,
          title: "Pin doc",
          markdown: "# P\n",
          agentId,
          setId: pinSet,
        })
      ).id;
      await grant(pinDoc, member, "comment");
      const pid = (await db.project.create({ data: { ownerId: owner, triggerKind: "request" }, select: { id: true } }))
        .id;
      await db.stage.create({
        data: { projectId: pid, position: 0, label: "Pinning", setId: pinSet, currentDocumentId: pinDoc },
      });
      const pin = (who: { jar: Jar; csrf: string }, body: unknown, init: Partial<Init> = {}) =>
        call("/web/api/work/pin", { method: "POST", jar: who.jar, csrf: who.csrf, body, ...init });
      const o = await session(owner);
      expect(
        await (await call("/web/api/work/pin", { method: "POST", jar: o.jar, body: { projectId: pid } })).json(),
      ).toEqual({ error: "web_csrf_failed" });
      for (const body of [
        { projectId: pid, documentId: pinDoc },
        { projectId: pid, pinned: true },
        { documentId: pinDoc, pinned: true },
        { projectId: pid, documentId: pinDoc, pinned: true, note: 7 },
        { projectId: pid, documentId: pinDoc, pinned: true, note: "x".repeat(501) },
      ]) {
        const res = await pin(o, body);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: "invalid_request" });
      }
      // A commenter may not pin; someone who cannot see it gets not found.
      const reader = await pin(await session(member), { projectId: pid, documentId: pinDoc, pinned: true });
      expect(reader.status).toBe(403);
      expect(await reader.json()).toEqual({ error: "document_access_denied" });
      const out = await pin(await session(outsider), { projectId: pid, documentId: pinDoc, pinned: true });
      expect(out.status).toBe(404);
      // The owner pins with a note: the answer carries ids and the flag only, and no secret value is stored.
      const pinned = await pin(o, { projectId: pid, documentId: pinDoc, pinned: true, note: `Chosen ${SECRET}` });
      expect(pinned.status).toBe(200);
      const text = await pinned.text();
      expect(text).not.toContain("Chosen");
      expect(JSON.parse(text)).toEqual({ projectId: pid, documentId: pinDoc, pinned: true });
      expect((await db.projectPin.findFirstOrThrow({ where: { projectId: pid } })).note ?? "").not.toContain(SECRET);
      // The Projects list and the project carry it; the project says the owner may pin it.
      const list = (await (await call("/web/api/work/projects", { jar: o.jar })).json()) as {
        rows: { id: string; pinned: { documentId: string; title: string }[] }[];
      };
      expect(list.rows.find((r) => r.id === pid)?.pinned).toEqual([
        expect.objectContaining({ documentId: pinDoc, title: "Pin doc" }),
      ]);
      const view = (await (await call(`/web/api/work/project?project=${pid}`, { jar: o.jar })).json()) as {
        project: { canPin: string[] };
      };
      expect(view.project.canPin).toEqual([pinDoc]);
      expect(await (await pin(o, { projectId: pid, documentId: pinDoc, pinned: false })).json()).toEqual({
        projectId: pid,
        documentId: pinDoc,
        pinned: false,
      });
      const notLinked = await pin(o, { projectId: pid, documentId: readable, pinned: true });
      expect([notLinked.status, await notLinked.json()]).toEqual([409, { error: "project_pin_not_linked" }]);
    });

    it("peek: a row's documents the viewer can read, with version, writer and reviewers; bad ids are refused", async () => {
      const { jar } = await session(member);
      expect((await call(`/web/api/work/peek?ids=${readable}`)).status).toBe(401);
      const res = await call(`/web/api/work/peek?ids=${readable},${hidden}`, { jar });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        documents: { id: string; version: number; by: string; reviewers: unknown[] }[];
      };
      expect(body.documents.map((d) => [d.id, d.version, d.by])).toEqual([[readable, 1, agentId]]);
      expect(body.documents[0].reviewers).toEqual([]);
      const out = (await (
        await call(`/web/api/work/peek?ids=${readable}`, { jar: (await session(outsider)).jar })
      ).json()) as {
        documents: unknown[];
      };
      expect(out.documents).toEqual([]);
      expect((await call("/web/api/work/peek", { jar })).status).toBe(400);
      expect((await call("/web/api/work/peek?ids=bad%20id", { jar })).status).toBe(400);
      const many = Array.from({ length: 51 }, (_, i) => `d${i}`).join(",");
      expect((await call(`/web/api/work/peek?ids=${many}`, { jar })).status).toBe(400);
      expect(
        (await call(`/web/api/work/peek?ids=${readable}`, { jar: (await guestSession(readable)).jar })).status,
      ).toBe(404);
    });

    it("never carries a secret value attached to the agent", async () => {
      const stored = await db.document.findUniqueOrThrow({ where: { id: readable }, select: { title: true } });
      expect(stored.title).not.toContain(SECRET);
      for (const principalId of [owner, member]) {
        const { jar } = await session(principalId);
        await call(`/d/${readable}`, { jar });
        for (const path of [
          "/web/api/work?tab=waiting",
          "/web/api/work?tab=active",
          "/web/api/work?tab=approved",
          "/web/api/work?tab=archived",
          "/web/api/work?q=Story",
          "/web/api/work/recent",
          "/web/api/work/projects",
          "/web/api/work/projects?done=true",
          "/web/api/work/counts?projects=1",
          `/web/api/work/project?work=${setId}`,
          `/web/api/work/peek?ids=${readable},${hidden}`,
        ]) {
          const res = await call(path, { jar });
          expect(res.status).toBe(200);
          expect(await res.text()).not.toContain(SECRET);
        }
        expect(await (await call("/d/", { jar })).text()).not.toContain(SECRET);
      }
    });

    it("never carries a secret value on a document's crumbs and working marker, or an issue view's block and child rows", async () => {
      // As the writer tools store them: a set name and a document title are redacted of the agent's values when written.
      const values = await documentSecretValues(db, cipher, agentId);
      const epicSet = (
        await db.documentSet.create({
          data: { agentId, ownerId: owner, name: redactExactSecretValues(`Epic set ${SECRET}`, values) },
        })
      ).id;
      const childSet = (
        await db.documentSet.create({
          data: { agentId, ownerId: owner, name: redactExactSecretValues(`Child set ${SECRET}`, values) },
        })
      ).id;
      const run = await db.run.create({ data: { agentId, status: "running", trigger: "manual" } });
      const epicDoc = (
        await createDocument(db, cipher, {
          ownerId: owner,
          title: `Epic doc ${SECRET}`,
          markdown: "# E\n",
          agentId,
          setId: epicSet,
          runId: run.id,
        })
      ).id;
      const childDoc = (
        await createDocument(db, cipher, {
          ownerId: owner,
          title: `Child doc ${SECRET}`,
          markdown: "# C\n",
          agentId,
          setId: childSet,
          runId: run.id,
        })
      ).id;
      await grant(epicDoc, member, "read");
      await grant(childDoc, member, "read");
      const epic = await db.workItem.create({ data: { provider: "jira", key: `${project}-30`, scopeKey: project } });
      const child = await db.workItem.create({
        data: { provider: "jira", key: `${project}-31`, scopeKey: project, parentKey: `${project}-30` },
      });
      await db.workIssueLink.create({ data: { workItemId: epic.id, setId: epicSet, source: "run" } });
      await db.workIssueLink.create({ data: { workItemId: child.id, setId: childSet, source: "run" } });
      // The epic's set is a stage of a stored project on the epic (its strip is swept too).
      const stored = await db.project.create({
        data: { ownerId: owner, triggerKind: "request", workItemId: epic.id },
        select: { id: true },
      });
      await db.stage.create({
        data: { projectId: stored.id, position: 0, label: "Epic stage", setId: epicSet, currentDocumentId: epicDoc },
      });
      await db.issueDocumentsBlock.create({
        data: { workItemId: epic.id, agentId, lastError: "tracker_api_error 503", lastWrittenAt: new Date() },
      });
      for (const principalId of [owner, member]) {
        const { jar } = await session(principalId);
        for (const path of [
          `/d/api/${epicDoc}`,
          `/d/api/${childDoc}`,
          `/web/api/work/project?issue=${encodeURIComponent(`jira:${project}-30`)}`,
          `/web/api/work/project?issue=${encodeURIComponent(`jira:${project}-31`)}`,
        ]) {
          const res = await call(path, { jar });
          expect(res.status).toBe(200);
          const text = await res.text();
          expect(text).not.toContain(SECRET);
          // The paths do read these rows (so the sweep covers them).
          if (path.includes("-30")) {
            expect(text).toContain("Epic set");
            expect(text).toContain("Epic stage");
            expect(text).toContain('"block"');
          }
        }
        const crumbs = (await (await call(`/d/api/${childDoc}`, { jar })).json()) as { crumbs: { label: string }[] };
        expect(crumbs.crumbs.map((c) => c.label)).toEqual(expect.arrayContaining([`${project}-31`]));
        expect(crumbs.crumbs[crumbs.crumbs.length - 1].label).toContain("Child doc");
      }
    });
  });

  describe("document pages", () => {
    it("record a visit for a member, not for a guest, and Recently opened lists it", async () => {
      const { jar } = await session(member);
      await db.documentVisit.deleteMany({ where: { documentId: readable } });
      expect((await call(`/d/${readable}`, { jar })).status).toBe(200);
      expect(await db.documentVisit.count({ where: { principalId: member, documentId: readable } })).toBe(1);
      const recent = (await (await call("/web/api/work/recent", { jar })).json()) as { rows: { documentId: string }[] };
      expect(recent.rows.map((r) => r.documentId)).toEqual([readable]);

      const guest = await guestSession(readable);
      expect((await call(`/d/${readable}`, { jar: guest.jar })).status).toBe(200);
      expect(await db.documentVisit.count({ where: { documentId: readable } })).toBe(1);
      // A page the member cannot read records nothing.
      expect((await call(`/d/${hidden}`, { jar })).status).toBe(404);
      expect(await db.documentVisit.count({ where: { principalId: member, documentId: hidden } })).toBe(0);
    });

    it("carry crumbs and the working marker for members; a guest gets the plain title and no marker", async () => {
      const { jar } = await session(member);
      const doc = (await (await call(`/d/api/${readable}`, { jar })).json()) as {
        crumbs: { label: string; href: string | null }[];
        working: { text: string; status: string; startedAt: string | null } | null;
      };
      expect(doc.crumbs[0]).toEqual({ label: "Work", href: "/d/" });
      expect(doc.crumbs[doc.crumbs.length - 1].href).toBe(null);
      // The stage's own words from the state model: its writer is writing v1, with when the run started.
      expect(doc.working).toMatchObject({ status: "working", text: expect.stringContaining("is writing v1") });
      expect(doc.working?.startedAt).toEqual(expect.any(String));
      const guest = await guestSession(readable);
      const asGuest = (await (await call(`/d/api/${readable}`, { jar: guest.jar })).json()) as {
        crumbs: { label: string; href: string | null }[];
        working: unknown;
      };
      expect(asGuest.crumbs).toHaveLength(1);
      expect(asGuest.crumbs[0].href).toBe(null);
      expect(asGuest.working).toBe(null);
    });
  });
});
