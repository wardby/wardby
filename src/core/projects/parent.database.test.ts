/**
 * Parent and child projects (spec section 6), against real PostgreSQL: a project's parent is found when it gets its
 * issue (on creation, when a joining set's issue moves up, on a switch and on attach), from the issue's
 * `created_ticket` link first and else the tracker's parent; never itself, never a cycle, never changed once set
 * except by hand (update_project's `parent`). A router stage list's `children` entry becomes a stage with no set when
 * it is next and the project has child projects. Errors are fixed codes. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { createDocument } from "../documents/service.js";
import { reviewDocument, submitForReview } from "../documents/review.js";
import { getProject } from "../work/projects.js";
import { createProject } from "./create.js";
import { attachProjectIssue, resolveProjectIssue } from "./issue.js";
import { addChildrenStageIfNext, setProjectParent } from "./parent.js";

describe.skipIf(!process.env.DATABASE_URL)("parent and child projects (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "t", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID();
  const SECRET = `sk-fake-project-parent-${s}`;
  const jira = `PP${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  const router = `pp-router-${s}`;
  const listed = `pp-listed-${s}`;
  const writer = `pp-writer-${s}`;
  let ownerId: string;
  let otherId: string;
  let reviewerId: string;
  let n = 0;

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `pp-owner-${s}` } })).id;
    otherId = (await db.principal.create({ data: { subject: `pp-other-${s}` } })).id;
    reviewerId = (await db.principal.create({ data: { subject: `pp-reviewer-${s}` } })).id;
    const base = { systemPrompt: "t", model: "t", budgetUsd: 1, ownerId };
    await db.agent.create({ data: { ...base, id: router, name: router, router: true } });
    await db.agent.create({
      data: {
        ...base,
        id: listed,
        name: listed,
        router: true,
        stages: [
          { label: "Plan", shape: "bundle", optional: false },
          { label: "Wait for tickets", shape: "children", optional: true },
        ],
      },
    });
    await db.agent.create({ data: { ...base, id: writer, name: writer } });
  });

  afterAll(async () => {
    await db.project.updateMany({ where: { ownerId: { in: [ownerId, otherId] } }, data: { parentProjectId: null } });
    await db.project.deleteMany({ where: { ownerId: { in: [ownerId, otherId] } } });
    await db.document.deleteMany({ where: { ownerId } });
    await db.documentSet.deleteMany({ where: { ownerId: { in: [ownerId, otherId] } } });
    await db.workItem.deleteMany({ where: { scopeKey: jira } });
    await db.agent.deleteMany({ where: { id: { in: [router, listed, writer] } } });
    await db.principal.deleteMany({ where: { id: { in: [ownerId, otherId, reviewerId] } } });
    await db.$disconnect();
  });

  const item = async (parentKey: string | null = null) => {
    n++;
    const key = `${jira}-${n}`;
    const id = (await db.workItem.create({ data: { provider: "jira", key, scopeKey: jira, title: SECRET, parentKey } }))
      .id;
    return { id, key };
  };
  /** A set (with one document by the writer); its live link to `issue`, if any, with that source. */
  const set = async (name: string, issue: string | null = null, source = "run") => {
    const setId = (await db.documentSet.create({ data: { ownerId, agentId: writer, name } })).id;
    const documentId = (
      await createDocument(db, cipher, { ownerId, title: name, markdown: `# ${name}\n`, setId, agentId: writer })
    ).id;
    if (issue) await db.workIssueLink.create({ data: { workItemId: issue, setId, source } });
    return { setId, documentId };
  };
  /** A project whose first stage is a new set (linked to `issue`), made the real way. */
  const project = async (issue: string | null = null, routerAgentId = router, name = "Work") => {
    const work = await set(name, issue);
    const { projectId } = await createProject(db, {
      ownerId,
      routerAgentId,
      triggerKind: "request",
      setId: work.setId,
    });
    return { projectId, ...work };
  };
  const parentOf = async (projectId: string) =>
    (await db.project.findUniqueOrThrow({ where: { id: projectId } })).parentProjectId;
  const codeOf = async (p: Promise<unknown>) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain(SECRET);
    expect((err as Error).message).toMatch(/^[a-z_]+$/);
    return (err as Error).message;
  };

  it("on creation: the ticket's created_ticket link names the parent (the stage's project that created it)", async () => {
    const epic = await item();
    const parent = await project(epic.id);
    const ticket = await item();
    // The parent's set created the ticket.
    await db.workIssueLink.create({ data: { workItemId: ticket.id, setId: parent.setId, source: "created_ticket" } });
    const child = await project(ticket.id);
    expect(await parentOf(child.projectId)).toBe(parent.projectId);
  });

  it("a ticket created by a set its project's run made (no stage) names that project", async () => {
    const parent = await project();
    const routerRun = await db.run.create({
      data: { agentId: router, status: "succeeded", trigger: "manual", projectId: parent.projectId },
    });
    const made = (
      await db.documentSet.create({ data: { ownerId, agentId: writer, name: "Stories", createdByRunId: routerRun.id } })
    ).id;
    const ticket = await item();
    await db.workIssueLink.create({ data: { workItemId: ticket.id, setId: made, source: "created_ticket" } });
    const child = await project(ticket.id);
    expect(await parentOf(child.projectId)).toBe(parent.projectId);
    await db.workIssueLink.deleteMany({ where: { setId: made } });
    await db.documentSet.delete({ where: { id: made } });
    await db.run.delete({ where: { id: routerRun.id } });
  });

  it("else the tracker's parent issue: the project holding the parent key", async () => {
    const epic = await item();
    const parent = await project(epic.id);
    const story = await item(epic.key);
    const child = await project(story.id);
    expect(await parentOf(child.projectId)).toBe(parent.projectId);
  });

  it("never another owner's project: neither the tracker's parent issue nor a created_ticket link makes one a parent", async () => {
    const epic = await item();
    // Another owner's project holds the epic, and another owner's set created the story.
    const theirs = (
      await db.project.create({ data: { ownerId: otherId, triggerKind: "request", workItemId: epic.id } })
    ).id;
    const story = await item(epic.key);
    const theirSet = (await db.documentSet.create({ data: { ownerId: otherId, agentId: writer, name: "Theirs" } })).id;
    await db.stage.create({ data: { projectId: theirs, position: 0, label: "Theirs", setId: theirSet } });
    await db.workIssueLink.create({ data: { workItemId: story.id, setId: theirSet, source: "created_ticket" } });
    const child = await project(story.id);
    expect(await parentOf(child.projectId)).toBeNull();
    expect(await db.stage.count({ where: { projectId: theirs } })).toBe(1);
  });

  it("never itself: a ticket its own set created falls back to the tracker's parent", async () => {
    const epic = await item();
    const parent = await project(epic.id);
    const ticket = await item(epic.key);
    const child = await project();
    // The child's own set created the ticket, which is then attached to the child.
    await db.workIssueLink.create({ data: { workItemId: ticket.id, setId: child.setId, source: "created_ticket" } });
    const stage = await db.stage.findUniqueOrThrow({
      where: { setId: child.setId },
      select: { id: true, projectId: true, setId: true, currentDocumentId: true, project: true },
    });
    await attachProjectIssue(db, { stage, workItemId: ticket.id, who: ownerId });
    expect(await parentOf(child.projectId)).toBe(parent.projectId);
  });

  it("no created_ticket link and no tracker parent with a project: no parent", async () => {
    const orphan = await item(`${jira}-NONE`);
    const child = await project(orphan.id);
    expect(await parentOf(child.projectId)).toBeNull();
  });

  it("on attach and on a switch the parent is found, and once set it is not changed", async () => {
    const epicA = await item();
    const a = await project(epicA.id);
    const epicB = await item();
    const b = await project(epicB.id);
    const storyA = await item(epicA.key);
    const storyB = await item(epicB.key);
    // A project with no issue yet: attaching one finds its parent.
    const child = await project();
    const stage = await db.stage.findUniqueOrThrow({
      where: { setId: child.setId },
      select: { id: true, projectId: true, setId: true, currentDocumentId: true, project: true },
    });
    await attachProjectIssue(db, { stage, workItemId: storyA.id, who: ownerId });
    expect(await parentOf(child.projectId)).toBe(a.projectId);
    // A set joining with a different issue, and the owner switching to it: the parent stays.
    await db.workIssueLink.create({
      data: { workItemId: storyB.id, setId: child.setId, source: "run", pending: true },
    });
    await resolveProjectIssue(db, { stage: { setId: child.setId }, use: "set", who: ownerId });
    expect((await db.project.findUniqueOrThrow({ where: { id: child.projectId } })).workItemId).toBe(storyB.id);
    expect(await parentOf(child.projectId)).toBe(a.projectId);
    void b;
  });

  it("on a switch the parent is found when there was none", async () => {
    const epic = await item();
    const parent = await project(epic.id);
    const loose = await item();
    const child = await project(loose.id);
    expect(await parentOf(child.projectId)).toBeNull();
    const story = await item(epic.key);
    await db.workIssueLink.create({ data: { workItemId: story.id, setId: child.setId, source: "run", pending: true } });
    await resolveProjectIssue(db, { stage: { setId: child.setId }, use: "set", who: ownerId });
    expect(await parentOf(child.projectId)).toBe(parent.projectId);
  });

  it("never a cycle: a parent whose own parent is the child is not taken", async () => {
    const epic = await item();
    const top = await project(epic.id);
    const story = await item(epic.key);
    const below = await project(story.id);
    expect(await parentOf(below.projectId)).toBe(top.projectId);
    // top has no parent yet; giving it an issue whose tracker parent is below's issue would make a loop.
    const loop = await item(story.key);
    const stage = await db.stage.findUniqueOrThrow({
      where: { setId: top.setId },
      select: { id: true, projectId: true, setId: true, currentDocumentId: true, project: true },
    });
    await db.project.update({ where: { id: top.projectId }, data: { workItemId: null } });
    await attachProjectIssue(db, { stage, workItemId: loop.id, who: ownerId });
    expect(await parentOf(top.projectId)).toBeNull();
  });

  it("update_project parent: set and clear by hand; refused for itself, a cycle, or a project not yours", async () => {
    const a = await project();
    const b = await project();
    const c = await project();
    expect(await setProjectParent(db, { projectId: b.projectId, parent: a.projectId, who: ownerId })).toEqual({
      projectId: b.projectId,
      parentProjectId: a.projectId,
    });
    expect(await parentOf(b.projectId)).toBe(a.projectId);
    // By hand it may change a parent already set.
    await setProjectParent(db, { projectId: b.projectId, parent: c.projectId, who: ownerId });
    expect(await parentOf(b.projectId)).toBe(c.projectId);
    expect(await codeOf(setProjectParent(db, { projectId: b.projectId, parent: b.projectId, who: ownerId }))).toBe(
      "project_parent_cycle",
    );
    expect(await codeOf(setProjectParent(db, { projectId: c.projectId, parent: b.projectId, who: ownerId }))).toBe(
      "project_parent_cycle",
    );
    expect(await codeOf(setProjectParent(db, { projectId: b.projectId, parent: "nope", who: ownerId }))).toBe(
      "project_parent_not_found",
    );
    const theirs = (await db.project.create({ data: { ownerId: otherId, triggerKind: "request" } })).id;
    expect(await codeOf(setProjectParent(db, { projectId: b.projectId, parent: theirs, who: ownerId }))).toBe(
      "project_parent_not_found",
    );
    // Same owner only: a caller acting for both owners still cannot put one owner's project under the other's.
    const both = { principalId: ownerId, actsFor: [ownerId, otherId] };
    expect(await codeOf(setProjectParent(db, { projectId: b.projectId, parent: theirs, who: both }))).toBe(
      "project_parent_not_found",
    );
    // Only the child's owner: someone who cannot see it gets work_not_found.
    expect(await codeOf(setProjectParent(db, { projectId: b.projectId, parent: theirs, who: otherId }))).toBe(
      "work_not_found",
    );
    expect(await setProjectParent(db, { projectId: b.projectId, parent: null, who: ownerId })).toEqual({
      projectId: b.projectId,
      parentProjectId: null,
    });
    expect(await parentOf(b.projectId)).toBeNull();
  });

  /** A project of the listed router whose Plan stage is a set with one document, approved when `approved`. */
  const planProject = async (approved: boolean) => {
    const p = await project(null, listed, "Plan");
    await submitForReview(db, cipher, {
      documentId: p.documentId,
      viewer: { kind: "principal", principalId: ownerId },
      reviewers: [reviewerId],
    });
    if (approved) {
      await reviewDocument(db, cipher, {
        documentId: p.documentId,
        viewer: { kind: "principal", principalId: reviewerId },
        verdict: "approve",
        versionNumber: 1,
      });
    }
    return p;
  };
  const stagesOf = (projectId: string) => db.stage.findMany({ where: { projectId }, orderBy: { position: "asc" } });

  it("an optional children entry is added once the stage before it is approved and a child project exists", async () => {
    const parent = await planProject(true);
    // No child yet: an optional entry waits.
    expect(await addChildrenStageIfNext(db, parent.projectId)).toBeNull();
    expect(await stagesOf(parent.projectId)).toHaveLength(1);
    // A child project names it as parent: the children stage is added, and Plan moved on to it.
    const child = await project();
    await setProjectParent(db, { projectId: child.projectId, parent: parent.projectId, who: ownerId });
    const [plan, wait] = await stagesOf(parent.projectId);
    expect(wait).toMatchObject({ position: 1, label: "Wait for tickets", shape: "children", setId: null });
    expect(plan).toMatchObject({ outcome: "moved_on", nextStageId: wait.id });
    // Asked again: nothing more is added.
    expect(await addChildrenStageIfNext(db, parent.projectId)).toBeNull();
    expect(await stagesOf(parent.projectId)).toHaveLength(2);
    // The strip shows it waiting on the one open child, and the page counts the children.
    const view = await getProject(db, ownerId, { project: parent.projectId });
    const chip = view?.project?.strip.stages.find((st) => st.stageId === wait.id);
    expect(chip).toMatchObject({ chip: "Wait for tickets · Waiting on children", code: "waiting_on_children" });
    expect(view?.project?.state).toBe("open");
    expect(view?.project?.childProjects).toEqual({ done: 0, total: 1, line: "0 of 1 child project done", hint: null });
  });

  it("not added while the stage before it is still in review", async () => {
    const parent = await planProject(false);
    const child = await project();
    await setProjectParent(db, { projectId: child.projectId, parent: parent.projectId, who: ownerId });
    expect(await stagesOf(parent.projectId)).toHaveLength(1);
  });

  it("a non-optional children entry is added when reached, even with no child projects", async () => {
    const required = `pp-required-${s}`;
    await db.agent.create({
      data: {
        id: required,
        name: required,
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId,
        router: true,
        stages: [
          { label: "Plan", shape: "bundle" },
          { label: "Wait for tickets", shape: "children" },
        ],
      },
    });
    const p = await project(null, required, "Plan");
    await submitForReview(db, cipher, {
      documentId: p.documentId,
      viewer: { kind: "principal", principalId: ownerId },
      reviewers: [reviewerId],
    });
    await reviewDocument(db, cipher, {
      documentId: p.documentId,
      viewer: { kind: "principal", principalId: reviewerId },
      verdict: "approve",
      versionNumber: 1,
    });
    expect(await addChildrenStageIfNext(db, p.projectId)).not.toBeNull();
    const stages = await stagesOf(p.projectId);
    expect(stages.map((st) => [st.label, st.shape])).toEqual([
      ["Plan", "bundle"],
      ["Wait for tickets", "children"],
    ]);
    await db.project.deleteMany({ where: { routerAgentId: required } });
    await db.agent.delete({ where: { id: required } });
  });

  it("the parent page counts its child projects, with a hint once all are done or ended", async () => {
    const parent = await project();
    const kids = [await project(), await project(), await project()];
    for (const k of kids)
      await setProjectParent(db, { projectId: k.projectId, parent: parent.projectId, who: ownerId });
    await db.project.update({ where: { id: kids[0].projectId }, data: { state: "done" } });
    await db.project.update({ where: { id: kids[1].projectId }, data: { state: "ended", endKind: "stopped" } });
    let view = await getProject(db, ownerId, { project: parent.projectId });
    expect(view?.project?.childProjects).toEqual({ done: 2, total: 3, line: "2 of 3 child projects done", hint: null });
    await db.project.update({ where: { id: kids[2].projectId }, data: { state: "done" } });
    view = await getProject(db, ownerId, { project: parent.projectId });
    expect(view?.project?.childProjects?.line).toBe("3 of 3 child projects done");
    expect(view?.project?.childProjects?.hint).toBe(
      "All child projects are done. Mark this one done when its own work is finished.",
    );
    // A parent's state does not depend on its children (it has no children stage).
    expect(view?.project?.state).toBe("open");
    // A project with no children shows no count.
    expect((await getProject(db, ownerId, { project: kids[0].projectId }))?.project?.childProjects).toBeNull();
  });
});
