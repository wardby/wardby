/**
 * A project's one issue as its owner changes it (spec section 9), against real PostgreSQL: the two answers to an
 * "issue to confirm" marker, attach_issue / detach_issue on a project's stage, and who may do either. Errors are fixed
 * codes that carry no text people or agents wrote, so no secret value. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "#prisma";
import { createPrismaClient } from "../db.js";
import { createDocument } from "../documents/service.js";
import { loadSetStages } from "../states/load.js";
import { attachIssue, detachIssue, issueOfSet } from "../work/issue-links.js";
import { resolveProjectIssue } from "./issue.js";
import { addToSet } from "../documents/set-membership.js";
import { crumbsFor } from "../work/crumbs.js";
import { createProject } from "./create.js";

describe.skipIf(!process.env.DATABASE_URL)("project issue (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "t", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID();
  const SECRET = `sk-fake-project-issue-${s}`;
  const jira = `PI${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  const writer = `pi-writer-${s}`;
  let ownerId: string;
  let otherId: string;
  let strangerId: string;
  let n = 0;

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `pi-owner-${s}` } })).id;
    otherId = (await db.principal.create({ data: { subject: `pi-other-${s}` } })).id;
    strangerId = (await db.principal.create({ data: { subject: `pi-stranger-${s}` } })).id;
    await db.agent.create({
      data: { id: writer, name: writer, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId, router: true },
    });
    await db.agentIssueProject.create({
      data: { agentId: writer, provider: "jira", projectKey: jira, access: "read", authorizedById: ownerId },
    });
  });

  afterAll(async () => {
    await db.project.deleteMany({ where: { ownerId } });
    await db.document.deleteMany({ where: { ownerId } });
    await db.documentSet.deleteMany({ where: { ownerId } });
    await db.workItem.deleteMany({ where: { scopeKey: jira } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: [otherId, strangerId] } } });
    await db.agent.deleteMany({ where: { id: writer } });
    await db.principal.deleteMany({ where: { id: { in: [ownerId, otherId, strangerId] } } });
    await db.$disconnect();
  });

  const item = async (k: number) =>
    (await db.workItem.create({ data: { provider: "jira", key: `${jira}-${k}`, scopeKey: jira, title: SECRET } })).id;

  /** A project (with `projectIssue`) whose stage is a set with one document; the set's link to `setIssue`, if any. */
  const stage = async (projectIssue: string | null, setIssue: string | null, pending = true) => {
    n++;
    const projectId = (
      await db.project.create({
        data: { ownerId, routerAgentId: writer, triggerKind: "request", workItemId: projectIssue },
      })
    ).id;
    // Names and text people wrote hold a secret value: no error may carry them.
    const setId = (await db.documentSet.create({ data: { ownerId, agentId: writer, name: `${SECRET} ${n}` } })).id;
    const documentId = (await createDocument(db, cipher, { ownerId, title: SECRET, markdown: `# ${SECRET}\n`, setId }))
      .id;
    const stageId = (await db.stage.create({ data: { projectId, position: 0, label: SECRET, shape: "bundle", setId } }))
      .id;
    if (setIssue) await db.workIssueLink.create({ data: { workItemId: setIssue, setId, source: "run", pending } });
    return { projectId, setId, documentId, stageId };
  };
  const issueOf = async (projectId: string) =>
    (await db.project.findUniqueOrThrow({ where: { id: projectId } })).workItemId;
  const pendingOf = (setId: string) =>
    db.workIssueLink.findFirst({ where: { setId, detachedAt: null, pending: true } });
  const readGrant = (documentId: string, principalId: string, level: "read" | "write" = "read") =>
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
  /** The error's message, which must be the bare code: no name, title, key or secret value. */
  const codeOf = async (p: Promise<unknown>) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    const message = (err as Error).message;
    expect(message).not.toContain(SECRET);
    expect(message).toMatch(/^[a-z_]+$/);
    return message;
  };

  it("use the project's issue: the pending link goes and the marker is off", async () => {
    const x = await item(1);
    const y = await item(2);
    const st = await stage(x, y);
    // Both issues are named: the set's pending one and the project's.
    expect((await loadSetStages(db, [st.setId])).get(st.setId)?.facts.markers.issueToConfirm).toEqual({
      set: expect.stringMatching(/-2$/),
      project: expect.stringMatching(/-1$/),
    });
    const out = await resolveProjectIssue(db, { stage: { stageId: st.stageId }, use: "project", who: ownerId });
    expect(out).toEqual({ projectId: st.projectId, stageId: st.stageId, workItemId: x });
    expect(await pendingOf(st.setId)).toBeNull();
    expect(await issueOf(st.projectId)).toBe(x);
    expect((await loadSetStages(db, [st.setId])).get(st.setId)?.facts.markers.issueToConfirm).toBeNull();
    // Nothing left to confirm.
    expect(await codeOf(resolveProjectIssue(db, { stage: { setId: st.setId }, use: "project", who: ownerId }))).toBe(
      "project_issue_not_pending",
    );
  });

  it("switch the project to the set's issue: the project takes it and the old one is no longer its", async () => {
    const x = await item(3);
    const y = await item(4);
    const st = await stage(x, y);
    // By a document in the stage, as the page does.
    const out = await resolveProjectIssue(db, { stage: { documentId: st.documentId }, use: "set", who: ownerId });
    expect(out.workItemId).toBe(y);
    expect(await issueOf(st.projectId)).toBe(y);
    expect(await pendingOf(st.setId)).toBeNull();
    expect(await db.project.findUnique({ where: { workItemId: x } })).toBeNull();
    expect(await issueOfSet(db, st.setId)).toBe(y);
  });

  it("switching to an issue another project holds is project_issue_taken, and changes nothing", async () => {
    const x = await item(5);
    const y = await item(6);
    await stage(y, null);
    const st = await stage(x, y);
    expect(await codeOf(resolveProjectIssue(db, { stage: { stageId: st.stageId }, use: "set", who: ownerId }))).toBe(
      "project_issue_taken",
    );
    expect(await issueOf(st.projectId)).toBe(x);
    expect(await pendingOf(st.setId)).not.toBeNull();
  });

  it("only the project's owner: a reader is project_owner_only, anyone else work_not_found", async () => {
    const st = await stage(await item(7), await item(8));
    await readGrant(st.documentId, otherId, "write");
    expect(await codeOf(resolveProjectIssue(db, { stage: { stageId: st.stageId }, use: "set", who: otherId }))).toBe(
      "project_owner_only",
    );
    expect(await codeOf(resolveProjectIssue(db, { stage: { stageId: st.stageId }, use: "set", who: strangerId }))).toBe(
      "work_not_found",
    );
    expect(
      await codeOf(
        resolveProjectIssue(db, { stage: { stageId: "cnonenonenonenonenonenone" }, use: "set", who: ownerId }),
      ),
    ).toBe("work_not_found");
    expect(await pendingOf(st.setId)).not.toBeNull();
  });

  it("attach_issue on a project's stage sets the project's issue; one another project holds is refused", async () => {
    const st = await stage(null, null);
    const { workItemId, projectId } = await attachIssue(db, undefined, {
      target: { setId: st.setId },
      provider: "jira",
      key: `${jira}-20`,
      viewer: ownerId,
    });
    expect(projectId).toBe(st.projectId);
    expect(await issueOf(st.projectId)).toBe(workItemId);
    // The set gets no link of its own: the project's issue applies.
    expect(await db.workIssueLink.count({ where: { setId: st.setId, detachedAt: null } })).toBe(0);

    const other = await stage(null, null);
    expect(
      await codeOf(
        attachIssue(db, undefined, {
          target: { setId: other.setId },
          provider: "jira",
          key: `${jira}-20`,
          viewer: ownerId,
        }),
      ),
    ).toBe("project_issue_taken");
    expect(await issueOf(other.projectId)).toBeNull();

    // A writer of the stage's documents who is not the project's owner may not change its issue.
    await readGrant(other.documentId, otherId, "write");
    // They can read the agent that tracks the Jira project, so the key itself is tracked for them.
    await db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: writer,
        granteeKind: "principal",
        granteePrincipalId: otherId,
        granteeKey: `principal:${otherId}`,
        level: "read",
      },
    });
    expect(
      await codeOf(
        attachIssue(db, undefined, {
          target: { setId: other.setId },
          provider: "jira",
          key: `${jira}-21`,
          viewer: otherId,
        }),
      ),
    ).toBe("project_owner_only");
  });

  it("attach_issue of the pending issue settles it; detach_issue clears the project's issue", async () => {
    const x = await item(30);
    const y = await item(31);
    const st = await stage(x, y);
    await attachIssue(db, undefined, {
      target: { setId: st.setId },
      provider: "jira",
      key: `${jira}-31`,
      viewer: ownerId,
    });
    expect(await issueOf(st.projectId)).toBe(y);
    expect(await pendingOf(st.setId)).toBeNull();

    await detachIssue(db, { target: { setId: st.setId }, workItemId: y, viewer: ownerId });
    expect(await issueOf(st.projectId)).toBeNull();
    expect(await issueOfSet(db, st.setId)).toBeNull();
  });

  it("a stage with neither a set nor a document has no issue to settle, and touches no other link", async () => {
    const other = await stage(await item(900), await item(901));
    const projectId = (await db.project.create({ data: { ownerId, routerAgentId: writer, triggerKind: "request" } }))
      .id;
    const bare = (await db.stage.create({ data: { projectId, position: 0, label: "Children", shape: "children" } })).id;
    expect(await codeOf(resolveProjectIssue(db, { stage: { stageId: bare }, use: "set", who: ownerId }))).toBe(
      "project_issue_not_pending",
    );
    expect(await pendingOf(other.setId)).not.toBeNull();
    expect(await issueOf(projectId)).toBeNull();
  });

  it("a document joining a stage's set brings its issue to the project's rule, not a second live issue", async () => {
    const projectIssue = await item(910);
    const st = await stage(projectIssue, null);
    const lone = (await createDocument(db, cipher, { ownerId, title: SECRET, markdown: "# x\n" })).id;
    const theirs = await item(911);
    await db.workIssueLink.create({ data: { workItemId: theirs, documentId: lone, source: "person" } });
    await addToSet(db, { documentIds: [lone], set: st.setId, viewer: { kind: "principal", principalId: ownerId } });
    // The project keeps its issue; the brought one waits on the owner, so no second live issue counts.
    expect(await issueOf(st.projectId)).toBe(projectIssue);
    expect((await pendingOf(st.setId))?.workItemId).toBe(theirs);
    expect(await db.workIssueLink.count({ where: { setId: st.setId, detachedAt: null, pending: false } })).toBe(0);
  });

  it("a join that loses the race for an issue runs again and finds it held by the other project", async () => {
    const st = await stage(null, null);
    const lone = (await createDocument(db, cipher, { ownerId, title: SECRET, markdown: "# x\n" })).id;
    const contested = await item(912);
    await db.workIssueLink.create({ data: { workItemId: contested, documentId: lone, source: "person" } });
    const rival = (await db.project.create({ data: { ownerId, routerAgentId: writer, triggerKind: "request" } })).id;
    // The first try loses: the rival project takes the issue, and the join fails on the unique key as it would.
    let tries = 0;
    const racing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "$transaction") return Reflect.get(target, prop, receiver);
        return async (...args: unknown[]) => {
          if (tries++ === 0) {
            await db.project.update({ where: { id: rival }, data: { workItemId: contested } });
            throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
              code: "P2002",
              clientVersion: "test",
            });
          }
          return (target.$transaction as (...a: unknown[]) => unknown)(...args);
        };
      },
    });
    const result = await addToSet(racing, {
      documentIds: [lone],
      set: st.setId,
      viewer: { kind: "principal", principalId: ownerId },
    });
    expect(tries).toBe(2);
    expect(result.joined).toEqual([lone]);
    // Held elsewhere: this project does not take it.
    expect(await issueOf(st.projectId)).toBeNull();
    expect(await issueOf(rival)).toBe(contested);
  });

  it("a document handed to a router on its own is in its stage's set, under its project's issue in the breadcrumb", async () => {
    const projectIssue = await item(920);
    const lone = (await createDocument(db, cipher, { ownerId, title: "Lone crumb", markdown: "# x\n" })).id;
    const { projectId } = await createProject(db, {
      ownerId,
      routerAgentId: writer,
      triggerKind: "document",
      documentId: lone,
    });
    await db.project.update({ where: { id: projectId }, data: { workItemId: projectIssue } });
    const { setId } = await db.document.findUniqueOrThrow({ where: { id: lone }, select: { setId: true } });
    expect((await db.stage.findFirstOrThrow({ where: { projectId } })).setId).toBe(setId);
    const labels = (await crumbsFor(db, lone, { kind: "principal", principalId: ownerId }, null)).map((c) => c.label);
    expect(labels.some((l) => l.startsWith(`${jira}-920`))).toBe(true);
  });

  it("a loose set keeps its own link, as before", async () => {
    const setId = (await db.documentSet.create({ data: { ownerId, agentId: writer, name: `Loose ${s}` } })).id;
    await createDocument(db, cipher, { ownerId, title: "Loose", markdown: "# Loose\n", setId });
    const { workItemId, projectId } = await attachIssue(db, undefined, {
      target: { setId },
      provider: "jira",
      key: `${jira}-40`,
      viewer: ownerId,
    });
    expect(projectId).toBeUndefined();
    expect(await issueOfSet(db, setId)).toBe(workItemId);
    await detachIssue(db, { target: { setId }, workItemId, viewer: ownerId });
    expect(await issueOfSet(db, setId)).toBeNull();
  });
});
