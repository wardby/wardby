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
      expect((byWork.initial as { project: { sets: { id: string }[] } }).project.sets.map((r) => r.id)).toEqual([
        setId,
      ]);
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
        const rows = (await (
          await call("/web/api/work?tab=active", { jar: (await session(mate)).jar })
        ).json()) as Rows;
        expect(rows.rows.find((r) => r.id === teamSet)).toMatchObject({ canArchive: true });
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

    it("redirects a bare issue key search, and lists projects and one project", async () => {
      const { jar } = await session(member);
      expect(await (await call("/web/api/work?q=PROJ-9", { jar })).json()).toEqual({
        redirect: "/d/?issue=jira:PROJ-9",
      });
      const projects = (await (await call("/web/api/work/projects", { jar })).json()) as { rows: { id: string }[] };
      expect(projects.rows.some((p) => p.id === setId)).toBe(true);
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

    it("attaches a tracked key and detaches it; a reader cannot", async () => {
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
        expect(await db.workIssueLink.count({ where: { workItemId, setId, detachedAt: null } })).toBe(1);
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
        expect(await db.workIssueLink.count({ where: { workItemId, setId, detachedAt: null } })).toBe(0);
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

    it("park, stop and reopen a set: origin and CSRF checked, a reason required, a reader refused, the reason stored redacted", async () => {
      const { jar, csrf } = await session(owner);
      const path = "/web/api/work/work-state";
      const park = (body: unknown, who: { jar: Jar; csrf: string } = { jar, csrf }) =>
        call(path, { method: "POST", jar: who.jar, csrf: who.csrf, body });
      expect((await call(path, { method: "POST", jar, body: { setId, state: "parked", reason: "x" } })).status).toBe(
        403,
      );
      expect(await (await call(path, { method: "POST", jar, csrf, body: { setId }, origin: null })).json()).toEqual({
        error: "web_origin_rejected",
      });
      expect(await (await park({ setId, state: "parked" })).json()).toEqual({ error: "work_reason_required" });
      expect(await (await park({ setId, state: "parked", reason: "x".repeat(501) })).json()).toEqual({
        error: "work_reason_too_long",
      });
      expect(await (await park({ setId, state: "later", reason: "x" })).json()).toEqual({ error: "invalid_request" });
      expect(await (await park({ state: "parked", reason: "x" })).json()).toEqual({ error: "invalid_request" });
      // A reader of one document cannot park the set.
      const reader = await session(member);
      expect(await (await park({ setId, state: "parked", reason: "no" }, reader)).json()).toEqual({
        error: "document_access_denied",
      });
      const ok = await park({ setId, state: "parked", reason: `Waiting on ${SECRET}` });
      expect(ok.status).toBe(200);
      const row = await db.documentSet.findUnique({
        where: { id: setId },
        select: { workState: true, workStateReason: true },
      });
      expect(row?.workState).toBe("parked");
      expect(row?.workStateReason).toBe("Waiting on [REDACTED]");
      const list = await (await call("/web/api/work?tab=active", { jar, csrf })).text();
      expect(list).not.toContain(SECRET);
      expect(JSON.parse(list).rows[0]).toMatchObject({ workState: "parked", workStateReason: "Waiting on [REDACTED]" });
      expect((await park({ setId, state: "open" })).status).toBe(200);
      expect((await db.documentSet.findUnique({ where: { id: setId } }))?.workState).toBeNull();
    });

    it("a set parked through its issue names the issue and the set's copy of the reason, until the link is detached", async () => {
      const { jar, csrf } = await session(owner);
      const item = await db.workItem.create({
        data: {
          provider: "jira",
          key: `${project}-77`,
          scopeKey: project,
          workState: "parked",
          workStateReason: "Issue reason",
        },
      });
      const link = await db.workIssueLink.create({ data: { workItemId: item.id, setId, source: "person" } });
      // The set's own copy of the reason (redacted for its agents when the issue was parked), never the issue's.
      await db.documentSet.update({
        where: { id: setId },
        data: { workState: "parked", parkedByIssueId: item.id, workStateReason: "Set reason" },
      });
      const rows = async () =>
        ((await (await call("/web/api/work?tab=active", { jar, csrf })).json()) as { rows: { parkedWith: unknown }[] })
          .rows;
      expect((await rows())[0].parkedWith).toMatchObject({ key: `${project}-77`, reason: "Set reason" });
      await db.workIssueLink.update({ where: { id: link.id }, data: { detachedAt: new Date() } });
      expect((await rows())[0].parkedWith).toBeNull();
      await db.documentSet.update({
        where: { id: setId },
        data: { workState: null, parkedByIssueId: null, workStateReason: null },
      });
      await db.workIssueLink.delete({ where: { id: link.id } });
    });

    it("resume answers 501 without a starter, and spot-check and pin refuse what is not theirs", async () => {
      const { jar, csrf } = await session(owner);
      const post = (path: string, body: unknown) => call(`/web/api/work/${path}`, { method: "POST", jar, csrf, body });
      const resume = await post("resume", { setId });
      expect(resume.status).toBe(501);
      expect(await resume.json()).toEqual({ error: "resume_not_available" });
      expect(await (await post("resume", {})).json()).toEqual({ error: "invalid_request" });
      const spot = await post("spot-check", { spotCheckId: "nope", agreed: true });
      expect(spot.status).toBe(404);
      expect(await spot.json()).toEqual({ error: "spot_check_not_found" });
      expect(await (await post("spot-check", { spotCheckId: "nope", agreed: false })).json()).toEqual({
        error: "invalid_request",
      });
      expect(await (await post("pin", { documentId: readable, pinned: true })).json()).toEqual({
        error: "invalid_request",
      });
      const unlinked = await post("pin", { documentId: readable, workItemId: "no-such", pinned: true });
      expect(unlinked.status).toBeGreaterThanOrEqual(400);
    });

    it("the document API's finish, replace, label and gate actions answer fixed codes", async () => {
      const { jar, csrf } = await session(owner);
      const act = (id: string, body: unknown) => call(`/d/api/${id}/review`, { method: "POST", jar, csrf, body });
      const finished = await act(readable, { action: "finish" });
      // The owner of a draft in a set (not a gate) may finish it.
      expect(finished.status).toBe(200);
      expect(((await finished.json()) as { review: unknown }).review).toMatchObject({ state: "finished" });
      const again = await act(readable, { action: "finish" });
      expect(again.status).toBe(409);
      expect(await again.json()).toEqual({ error: "document_finish_refused" });
      const self = await act(readable, { action: "replace", byDocumentId: readable });
      expect(await self.json()).toEqual({ error: "document_replace_refused" });
      expect(await (await act(readable, { action: "replace", byDocumentId: "not valid" })).json()).toEqual({
        error: "invalid_request",
      });
      const replaced = await act(readable, { action: "replace", byDocumentId: hidden });
      expect(replaced.status).toBe(200);
      expect(((await replaced.json()) as { review: unknown }).review).toMatchObject({
        state: "replaced",
        replacedBy: { id: hidden },
      });
      expect(await (await act(hidden, { action: "label", label: "Nope" })).json()).toEqual({ error: "label_unknown" });
      expect(await (await act(hidden, { action: "gate", gate: "yes" })).json()).toEqual({ error: "invalid_request" });
      const gated = await act(hidden, { action: "gate", gate: true });
      expect(((await gated.json()) as { review: unknown }).review).toMatchObject({
        set: { id: setId, gate: true, gateTier: null },
      });
      const tiered = await act(hidden, { action: "gate_tier", tier: 2 });
      expect(((await tiered.json()) as { review: { set: { gateTier: number } } }).review.set.gateTier).toBe(2);
      expect(await (await act(hidden, { action: "gate_tier", tier: 9 })).json()).toEqual({
        error: "document_review_state_invalid",
      });
      // A reader of the set is refused the toggle.
      const reader = await session(member);
      const denied = await call(`/d/api/${readable}/review`, {
        method: "POST",
        jar: reader.jar,
        csrf: reader.csrf,
        body: { action: "gate", gate: false },
      });
      expect(denied.status).toBe(403);
      await db.documentSet.update({ where: { id: setId }, data: { gate: false, gateTier: null } });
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
          "/web/api/work?q=Story",
          "/web/api/work/recent",
          "/web/api/work/projects",
          "/web/api/work/projects?done=true",
          "/web/api/work/counts?projects=1",
          `/web/api/work/project?work=${setId}`,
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
          data: {
            agentId,
            ownerId: owner,
            name: redactExactSecretValues(`Epic set ${SECRET}`, values),
            // A stage label as doc_create stores it (#721): redacted of the agent's values.
            stage: redactExactSecretValues(`Epic ${SECRET}`, values),
          },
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
            expect(text).toContain('"stage":"Epic ');
            expect(text).toContain(`${project}-31`);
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
        working: { agentName: string; status: string; startedAt: string } | null;
      };
      expect(doc.crumbs[0]).toEqual({ label: "Work", href: "/d/" });
      expect(doc.crumbs[doc.crumbs.length - 1].href).toBe(null);
      expect(doc.working).toMatchObject({ agentName: agentId, status: "working" });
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
