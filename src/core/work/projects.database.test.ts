/**
 * Projects and their strips (spec sections 6, 9, 11 and 12) against real PostgreSQL: projects come from the stored
 * Project and Stage rows only; a set in no project is loose and not listed.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { createDocument } from "../documents/service.js";
import { getProject, listProjects, projectHref, projectParts } from "./projects.js";

describe.skipIf(!process.env.DATABASE_URL)("work projects (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const writer = `wp-writer-${s}`;
  const router = `wp-router-${s}`;
  const project = `WP${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  const key = (n: number) => `${project}-${n}`;
  const principals: string[] = [];
  const fresh = async (tag: string) => {
    const id = (
      await db.principal.create({
        data: { subject: `wp-${tag}-${s}`, profile: { create: { displayName: tag, source: "self-hosted" } } },
      })
    ).id;
    principals.push(id);
    return id;
  };

  beforeAll(async () => {
    const ownerId = await fresh("agents");
    await db.agent.create({ data: { id: writer, name: writer, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId } });
    await db.agent.create({
      data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId, router: true },
    });
  });

  afterAll(async () => {
    await db.project.deleteMany({ where: { ownerId: { in: principals } } });
    await db.document.deleteMany({ where: { ownerId: { in: principals } } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: principals } } });
    await db.workItem.deleteMany({ where: { scopeKey: project } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, router] } } });
    await db.agent.deleteMany({ where: { id: { in: [writer, router] } } });
    await db.principalProfile.deleteMany({ where: { principalId: { in: principals } } });
    await db.principal.deleteMany({ where: { id: { in: principals } } });
    await db.$disconnect();
  });

  const newSet = async (ownerId: string, name: string) =>
    (
      await db.documentSet.create({
        data: { agentId: writer, ownerId, name, routerAgentId: router },
        select: { id: true },
      })
    ).id;
  const doc = async (ownerId: string, title: string, setId?: string) =>
    (
      await createDocument(db, cipher, {
        ownerId,
        title,
        markdown: `# ${title}\n`,
        agentId: writer,
        ...(setId ? { setId } : {}),
      })
    ).id;
  const item = async (n: number, title: string) =>
    (await db.workItem.create({ data: { provider: "jira", key: key(n), scopeKey: project, title } })).id;
  const linkSet = (workItemId: string, setId: string) =>
    db.workIssueLink.create({ data: { workItemId, setId, source: "person" } });
  const grantRead = (documentId: string, principalId: string) =>
    db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: documentId,
        granteeKind: "principal",
        granteePrincipalId: principalId,
        granteeKey: `principal:${principalId}`,
        level: "read",
      },
    });
  const setState = (id: string, reviewState: string) => db.document.update({ where: { id }, data: { reviewState } });

  /** A project as createProject writes it, with one stage per [label, setId, documentId], in that order. */
  const newProject = async (
    ownerId: string,
    stages: [label: string, setId: string, documentId: string][],
    extra: { workItemId?: string; state?: string; parkedById?: string; endedById?: string } = {},
  ) => {
    const p = await db.project.create({
      data: { ownerId, routerAgentId: router, triggerKind: "request", ...extra },
      select: { id: true },
    });
    const ids: string[] = [];
    for (const [i, [label, setId, documentId]] of stages.entries()) {
      ids.push(
        (
          await db.stage.create({
            data: { projectId: p.id, position: i, label, setId, currentDocumentId: documentId },
            select: { id: true },
          })
        ).id,
      );
    }
    // Every stage but the last was approved and moved on to the next (a moved-on stage holds only while approved).
    for (let i = 0; i < ids.length - 1; i++) {
      await db.document.update({ where: { id: stages[i][2] }, data: { reviewState: "approved" } });
      await db.stage.update({ where: { id: ids[i] }, data: { outcome: "moved_on", nextStageId: ids[i + 1] } });
    }
    return { id: p.id, stageIds: ids };
  };

  it("a set in no project is not listed in Projects", async () => {
    const owner = await fresh("loose-owner");
    const setId = await newSet(owner, "Loose set");
    await doc(owner, "Loose draft", setId);
    for (const done of [false, true]) {
      const list = await listProjects(db, owner, { done });
      expect(list.rows).toEqual([]);
      expect(list.openCount).toBe(0);
    }
    // Opened by its set, it is a loose row with no project.
    const view = await getProject(db, owner, { work: setId });
    expect(view?.project).toBeNull();
    expect(view?.loose.map((r) => r.id)).toEqual([setId]);
  });

  it("stages show in position order with their chips, the current stage marked", async () => {
    const owner = await fresh("Dana");
    const directions = await newSet(owner, "Directions set");
    const directionsDoc = await doc(owner, "Directions", directions);
    await setState(directionsDoc, "approved");
    const critique = await newSet(owner, "Critique set");
    const critiqueDoc = await doc(owner, "Critique", critique);
    await setState(critiqueDoc, "in_review");
    const p = await newProject(owner, [
      ["Directions", directions, directionsDoc],
      ["Critique", critique, critiqueDoc],
    ]);
    const { rows, openCount } = await listProjects(db, owner, { done: false });
    expect(openCount).toBe(1);
    const row = rows.find((r) => r.id === p.id);
    expect(row).toMatchObject({ state: "open", line: "Open", name: "Directions set", href: projectHref(p.id) });
    expect(row?.strip.stages.map((st) => st.chip)).toEqual(["Directions · Moved on", "Critique · In review"]);
    expect(row?.strip.stages.map((st) => st.code)).toEqual(["moved_on", "in_review"]);
    expect(row?.strip.stages.map((st) => st.here)).toEqual([false, true]);
    expect(row?.strip.here).toBe(p.stageIds[1]);
    expect(row?.strip.stages[0].href).toBe(`${projectHref(p.id)}#stage-${directions}`);

    const view = await getProject(db, owner, { project: p.id });
    expect(view?.project?.sets.map((r) => r.id)).toEqual([directions, critique]);
    // A set resolves set -> stage -> project.
    expect((await getProject(db, owner, { work: critique }))?.project?.id).toBe(p.id);
  });

  it("with a stage list, entries before the start, passed over, and after the last stage show as Not run", async () => {
    const owner = await fresh("Staged");
    const staged = `wp-staged-${s}`;
    await db.agent.create({
      data: {
        id: staged,
        name: staged,
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId: owner,
        router: true,
        stages: [
          { label: "Directions", shape: "options", optional: false },
          { label: "Critique", shape: "single", optional: false },
          { label: "Review", shape: "single", optional: false },
          { label: "Plan", shape: "bundle", optional: false },
          { label: "Wait for tickets", shape: "children", optional: true },
        ],
      },
    });
    try {
      const critique = await newSet(owner, "Critique");
      const critiqueDoc = await doc(owner, "Critique", critique);
      await setState(critiqueDoc, "approved");
      const plan = await newSet(owner, "Plan");
      const planDoc = await doc(owner, "Plan", plan);
      await setState(planDoc, "in_review");
      const p = await db.project.create({
        data: { ownerId: owner, routerAgentId: staged, triggerKind: "request", startStage: "Critique" },
        select: { id: true },
      });
      const second = await db.stage.create({
        data: { projectId: p.id, position: 1, label: "Plan", shape: "bundle", setId: plan },
        select: { id: true },
      });
      await db.stage.create({
        data: {
          projectId: p.id,
          position: 0,
          label: "Critique",
          shape: "single",
          setId: critique,
          outcome: "moved_on",
          nextStageId: second.id,
        },
      });
      const row = (await listProjects(db, owner, { done: false })).rows.find((r) => r.id === p.id);
      expect(row?.strip.stages.map((st) => st.chip)).toEqual([
        "Directions · Not run",
        "Critique · Moved on",
        "Review · Not run",
        "Plan · In review",
      ]);
      expect(row?.strip.stages.map((st) => st.code)).toEqual(["not_run", "moved_on", "not_run", "in_review"]);
      expect(row?.strip.stages.map((st) => st.mark)).toEqual(["todo", "done", "todo", "progress"]);
      expect(row?.strip.stages.map((st) => st.stageId)).toEqual([null, expect.any(String), null, second.id]);
      expect(row?.strip.here).toBe(second.id);
      // An entry after the last stored stage is Not run too; the optional one is not shown.
      await db.stage.update({ where: { id: second.id }, data: { label: "Review" } });
      const later = (await listProjects(db, owner, { done: false })).rows.find((r) => r.id === p.id);
      expect(later?.strip.stages.map((st) => st.code)).toEqual(["not_run", "moved_on", "in_review", "not_run"]);
      expect(later?.strip.stages.at(-1)?.chip).toBe("Plan · Not run");
    } finally {
      await db.project.deleteMany({ where: { routerAgentId: staged } });
      await db.agent.deleteMany({ where: { id: staged } });
    }
  });

  it("the parts list: stages in order with their words and documents, options choosing, removed last, optional marked", async () => {
    const owner = await fresh("Parts");
    const reader = await fresh("parts-reader");
    const staged = `wp-parts-${s}`;
    await db.agent.create({
      data: {
        id: staged,
        name: staged,
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId: owner,
        router: true,
        stages: [
          { label: "Brief", shape: "single", optional: true },
          { label: "Directions", shape: "options", optional: false },
          { label: "Build", shape: "single", optional: false },
        ],
      },
    });
    try {
      const brief = await newSet(owner, "Brief set");
      const briefDoc = await doc(owner, "Secret brief", brief);
      await setState(briefDoc, "approved");
      const directions = await newSet(owner, "Directions set");
      const a = await doc(owner, "Option A", directions);
      const b = await doc(owner, "Option B", directions);
      const old = await doc(owner, "Old option", directions);
      await db.document.update({ where: { id: a }, data: { option: "a", reviewState: "approved" } });
      await db.document.update({ where: { id: b }, data: { option: "b", reviewState: "approved" } });
      await db.document.update({ where: { id: old }, data: { option: "c", reviewState: "rejected" } });
      const p = await db.project.create({
        data: { ownerId: owner, routerAgentId: staged, triggerKind: "request" },
        select: { id: true },
      });
      const second = await db.stage.create({
        data: { projectId: p.id, position: 1, label: "Directions", shape: "options", setId: directions },
        select: { id: true },
      });
      await db.stage.create({
        data: {
          projectId: p.id,
          position: 0,
          label: "Brief",
          shape: "single",
          setId: brief,
          currentDocumentId: briefDoc,
          outcome: "moved_on",
          nextStageId: second.id,
        },
      });

      const parts = await projectParts(db, owner, b);
      expect(parts).toMatchObject({ name: "Brief set", summary: "Open · stage 2 of 3", issue: null });
      // Each stage's words are its states/words.ts label (this fixture's options have no overview, so the count is
      // not checked here).
      expect(
        parts?.stages.map((st) => [st.label, st.mark, st.here, st.optional, st.headline?.split(" · ")[0]]),
      ).toEqual([
        ["Brief", "done", false, true, "Moved on"],
        ["Directions", "progress", true, false, "Choosing"],
        ["Build", "todo", false, false, "Not run"],
      ]);
      expect(parts?.stages[0].headline).toBe("Moved on · to Directions");
      const dirs = parts!.stages[1];
      // In the set first (options in order), what left it last; this page marked.
      expect(dirs.documents.map((d) => [d.title, d.removed, d.current])).toEqual([
        ["Option A", false, false],
        ["Option B", false, true],
        ["Old option", true, false],
      ]);
      // The owner may choose: the choose step of an option.
      expect(dirs.chooseHref).toMatch(/^\/d\/[^?]+\?step=choose$/);
      expect(parts!.stages[2].documents).toEqual([]);

      // Once chosen, the chosen option is marked and nothing is offered.
      await db.stage.update({ where: { id: second.id }, data: { chosenDocumentId: a } });
      const chosen = await projectParts(db, owner, b);
      expect(chosen?.stages[1].documents.find((d) => d.id === a)?.chosen).toBe(true);
      expect(chosen?.stages[1].chooseHref).toBeNull();

      // A viewer who reads only one option: the brief keeps its mark and loses its name, words and documents.
      await grantRead(b, reader);
      const theirs = await projectParts(db, reader, b);
      expect(theirs?.stages[0]).toMatchObject({ label: null, headline: null, documents: [], mark: "done" });
      expect(theirs?.stages[1].documents.map((d) => d.title)).toEqual(["Option B"]);
      expect(JSON.stringify(theirs)).not.toContain("Secret");
      // Someone who sees none of it, and a document in no project, get no list.
      expect(await projectParts(db, await fresh("parts-outsider"), b)).toBeNull();
      expect(await projectParts(db, owner, await doc(owner, "Loose"))).toBeNull();
    } finally {
      await db.project.deleteMany({ where: { routerAgentId: staged } });
      await db.agent.deleteMany({ where: { id: staged } });
    }
  });

  it("parts: a stage with a live run carries its working mark and the document it writes; never for an unreadable stage or a failed run", async () => {
    const owner = await fresh("parts-working-owner");
    const reader = await fresh("parts-working-reader");
    // Stage 1: a document the reader can open, nobody writing. Stage 2: the writer's live run writes one document;
    // an archived document in the set is not being written.
    const shared = await newSet(owner, "Shared stage");
    const sharedDoc = await doc(owner, "Shared doc", shared);
    const busy = await newSet(owner, "Busy stage");
    const runId = (
      await db.run.create({ data: { agentId: writer, status: "running", trigger: "manual" }, select: { id: true } })
    ).id;
    const written = (
      await createDocument(db, cipher, {
        ownerId: owner,
        title: "Being written",
        markdown: "# W\n",
        agentId: writer,
        runId,
        setId: busy,
      })
    ).id;
    // Archived, so it does not count toward the stage's state, which stays the live run's.
    const idle = await doc(owner, "Not written", busy);
    await setState(idle, "archived");
    const p = await db.project.create({
      data: { ownerId: owner, routerAgentId: router, triggerKind: "request" },
      select: { id: true },
    });
    await db.stage.create({ data: { projectId: p.id, position: 0, label: "Shared", setId: shared } });
    await db.stage.create({ data: { projectId: p.id, position: 1, label: "Busy", setId: busy } });

    const started = (await db.run.findUniqueOrThrow({ where: { id: runId } })).startedAt;
    const mine = await projectParts(db, owner, sharedDoc);
    expect(mine?.stages.map((st) => st.working)).toEqual([
      null,
      { agentName: writer, startedAt: started.toISOString(), status: "working" },
    ]);
    const rows = new Map(mine!.stages[1].documents.map((d) => [d.id, d.writing]));
    expect(rows.get(written)).toBe(true);
    expect(rows.get(idle)).toBe(false);
    expect(mine!.stages[0].documents.every((d) => !d.writing)).toBe(true);

    // A viewer who reads only the shared stage: the busy stage shows no agent and no documents.
    await grantRead(sharedDoc, reader);
    const theirs = await projectParts(db, reader, sharedDoc);
    expect(theirs?.stages[1]).toMatchObject({ label: null, working: null, documents: [] });
    expect(JSON.stringify(theirs)).not.toContain(writer);

    // A failed run is the Run failed marker, never a working mark, and marks no document as being written.
    await db.run.update({ where: { id: runId }, data: { status: "failed", finishedAt: new Date(Date.now() + 1000) } });
    const failed = await projectParts(db, owner, sharedDoc);
    expect(failed?.stages[1].working).toBeNull();
    expect(failed?.stages[1].documents.some((d) => d.writing)).toBe(false);
  });

  it("parts (side bar): pins without their notes, who may pin, and a document's own In review label and version", async () => {
    const owner = await fresh("parts-side-owner");
    const reader = await fresh("parts-side-reader");
    const lee = await fresh("Lee B");
    const priya = await fresh("Priya B");
    const setId = await newSet(owner, "Critique set");
    const critique = await doc(owner, "Payment step critique and accessibility notes", setId);
    const layout = await doc(owner, "Payment step layout", setId);
    await setState(critique, "in_review");
    await db.documentReviewer.create({
      data: { documentId: critique, principalId: lee, verdict: "approved", versionNumber: 1 },
    });
    await db.documentReviewer.create({ data: { documentId: critique, principalId: priya } });
    const p = await db.project.create({
      data: { ownerId: owner, routerAgentId: router, triggerKind: "request" },
      select: { id: true },
    });
    await db.stage.create({
      data: { projectId: p.id, position: 0, label: "Critique", setId, currentDocumentId: critique },
    });
    // A pin with a note that holds a fake secret value: the side bar carries the pin, never the note.
    await db.projectPin.create({
      data: { projectId: p.id, documentId: layout, position: 0, pinnedByPrincipalId: owner, note: "fake-secret-820" },
    });

    const mine = await projectParts(db, owner, critique);
    expect(mine?.id).toBe(p.id);
    expect(mine?.pinned).toEqual([
      {
        documentId: layout,
        title: "Payment step layout",
        kind: "document",
        words: "Content · not in review",
        pagePath: `/d/${layout}`,
      },
    ]);
    expect(new Set(mine?.canPin)).toEqual(new Set([critique, layout]));
    const row = mine!.stages[0].documents.find((d) => d.id === critique)!;
    expect([row.stateWords, row.label, row.version]).toEqual([
      "In review",
      "In review · 1 of 2 approved · waiting for Priya B",
      1,
    ]);
    // Anything not in review reads as its state words.
    expect(mine!.stages[0].documents.find((d) => d.id === layout)?.label).toBe("Content · not in review");
    expect(JSON.stringify(mine)).not.toContain("fake-secret-820");

    // A reader sees the pins they can read, and may pin nothing.
    await grantRead(critique, reader);
    await grantRead(layout, reader);
    const theirs = await projectParts(db, reader, critique);
    expect(theirs?.pinned.map((x) => x.documentId)).toEqual([layout]);
    expect(theirs?.canPin).toEqual([]);
    expect(JSON.stringify(theirs)).not.toContain("fake-secret-820");
  });

  it("a viewer who reads one stage's set sees the project; other stages keep their mark, not their name", async () => {
    const owner = await fresh("vis-owner");
    const reader = await fresh("vis-reader");
    const outsider = await fresh("vis-outsider");
    const first = await newSet(owner, "Secret directions");
    const firstDoc = await doc(owner, "Secret directions", first);
    const second = await newSet(owner, "Shared critique");
    const secondDoc = await doc(owner, "Shared critique", second);
    await grantRead(secondDoc, reader);
    const p = await newProject(owner, [
      ["Hidden stage", first, firstDoc],
      ["Critique", second, secondDoc],
    ]);
    const row = (await listProjects(db, reader, { done: false })).rows.find((r) => r.id === p.id);
    expect(row?.strip.stages.map((st) => st.label)).toEqual([null, "Critique"]);
    expect(row?.strip.stages[0]).toMatchObject({ chip: null, href: null, code: "moved_on", mark: "done" });
    expect(JSON.stringify(row)).not.toContain("Secret");
    expect(JSON.stringify(row)).not.toContain("Hidden stage");
    expect((await listProjects(db, outsider, { done: false })).rows.find((r) => r.id === p.id)).toBeUndefined();
    expect(await getProject(db, outsider, { project: p.id })).toBeNull();
  });

  it("a stage whose set was deleted keeps its title from viewers; a children stage still shows", async () => {
    const owner = await fresh("gone-owner");
    const reader = await fresh("gone-reader");
    const gone = await newSet(owner, "Gone set");
    const goneDoc = await doc(owner, "Gone set", gone);
    const shared = await newSet(owner, "Shared plan");
    const sharedDoc = await doc(owner, "Shared plan", shared);
    await grantRead(sharedDoc, reader);
    const p = await newProject(owner, [
      ["Secret gone stage", gone, goneDoc],
      ["Plan", shared, sharedDoc],
    ]);
    await db.stage.create({ data: { projectId: p.id, position: 2, label: "Wait for tickets", shape: "children" } });
    // Deleting the set and its document leaves the stage with no set and no document (onDelete: SetNull).
    await db.document.delete({ where: { id: goneDoc } });
    await db.documentSet.delete({ where: { id: gone } });
    const row = (await listProjects(db, reader, { done: false })).rows.find((r) => r.id === p.id);
    expect(row?.strip.stages.map((st) => st.label)).toEqual([null, "Plan", "Wait for tickets"]);
    expect(JSON.stringify(row)).not.toContain("Secret gone stage");
  });

  it("a parked project shows Parked, stays in the open list, and its stage reads Parked", async () => {
    const owner = await fresh("Priya");
    const setId = await newSet(owner, "Parked work");
    const d = await doc(owner, "Parked doc", setId);
    await setState(d, "in_review");
    const p = await newProject(owner, [["Directions", setId, d]], { state: "parked", parkedById: owner });
    const row = (await listProjects(db, owner, { done: false })).rows.find((r) => r.id === p.id);
    expect(row).toMatchObject({ state: "parked", line: "Parked", holder: [], working: false });
    expect(row?.strip.stages[0]).toMatchObject({
      chip: "Directions · In review · Parked",
      markers: ["parked"],
      here: true,
    });
    expect(row?.strip.done).toBe(false);
  });

  it("a done or ended project moves to the Done group with its line", async () => {
    const owner = await fresh("Frank");
    const setId = await newSet(owner, "Ended work");
    const d = await doc(owner, "Ended doc", setId);
    const p = await newProject(owner, [["Critique", setId, d]], { state: "ended", endedById: owner });
    await db.stage.update({ where: { id: p.stageIds[0] }, data: { outcome: "ended" } });
    expect((await listProjects(db, owner, { done: false })).rows.find((r) => r.id === p.id)).toBeUndefined();
    const row = (await listProjects(db, owner, { done: true })).rows.find((r) => r.id === p.id);
    expect(row).toMatchObject({ state: "ended", line: "Ended · by Frank" });
    expect(row?.strip).toMatchObject({ done: true, here: null });
    expect(row?.strip.stages[0].chip).toBe("Critique · Ended");
  });

  it("the issue lookup finds the project with that issue and the loose sets linked to it", async () => {
    const owner = await fresh("issue-owner");
    const workItemId = await item(10, "Lead-to-cash");
    const staged = await newSet(owner, "Staged set");
    const stagedDoc = await doc(owner, "Staged", staged);
    const p = await newProject(owner, [["Directions", staged, stagedDoc]], { workItemId });
    const loose = await newSet(owner, "Loose set on the issue");
    await doc(owner, "Loose", loose);
    await linkSet(workItemId, loose);
    const other = await newSet(owner, "Unrelated loose set");
    await doc(owner, "Unrelated", other);

    const view = await getProject(db, owner, { issue: { provider: "jira", key: key(10) } });
    expect(view?.issue).toMatchObject({ workItemId, key: key(10), title: "Lead-to-cash" });
    expect(view?.project?.id).toBe(p.id);
    expect(view?.project?.href).toBe(`/d/?issue=jira:${encodeURIComponent(key(10))}`);
    expect(view?.project?.name).toBe("Lead-to-cash");
    expect(view?.loose.map((r) => r.id)).toEqual([loose]);

    // An issue with only loose sets: no project, the loose sets alone.
    const bare = await item(11, "Only loose");
    const lone = await newSet(owner, "Lone loose");
    await doc(owner, "Lone", lone);
    await linkSet(bare, lone);
    const looseOnly = await getProject(db, owner, { issue: { provider: "jira", key: key(11) } });
    expect(looseOnly?.project).toBeNull();
    expect(looseOnly?.loose.map((r) => r.id)).toEqual([lone]);
    expect(await getProject(db, owner, { issue: { provider: "jira", key: key(99) } })).toBeNull();
  });

  it("child projects are listed on their parent", async () => {
    const owner = await fresh("parent-owner");
    const a = await newSet(owner, "Parent work");
    const aDoc = await doc(owner, "Parent", a);
    const b = await newSet(owner, "Child work");
    const bDoc = await doc(owner, "Child", b);
    const parent = await newProject(owner, [["Plan", a, aDoc]]);
    const child = await newProject(owner, [["Build", b, bDoc]]);
    await db.project.update({ where: { id: child.id }, data: { parentProjectId: parent.id } });
    const view = await getProject(db, owner, { project: parent.id });
    expect(view?.project?.children).toEqual([
      { id: child.id, name: "Child work", state: "open", line: "Open", href: projectHref(child.id) },
    ]);
  });

  describe("the issue documents block (Show on issue)", () => {
    const setup = async (n: number) => {
      const owner = (await db.agent.findUniqueOrThrow({ where: { id: writer } })).ownerId ?? "";
      expect(owner).not.toBe("");
      const reader = await fresh(`block-reader-${n}`);
      const setId = await newSet(owner, `Block set ${n}`);
      const d = await doc(owner, `Block doc ${n}`, setId);
      await grantRead(d, reader);
      const workItemId = await item(n, `Block issue ${n}`);
      await linkSet(workItemId, setId);
      return { owner, reader, workItemId };
    };
    const blockOf = async (principal: string) =>
      (await getProject(db, principal, { issue: { provider: "jira", key: key(60) } }))?.block;

    it("is null when no block row exists", async () => {
      const { owner } = await setup(60);
      expect(await blockOf(owner)).toBeNull();
    });

    it("state: pending, body, comment, off; and canShow for the agent's owner but not a reader", async () => {
      const { owner, reader, workItemId } = await setup(61);
      const at = (p: string) => getProject(db, p, { issue: { provider: "jira", key: key(61) } }).then((x) => x?.block);
      await db.issueDocumentsBlock.create({ data: { workItemId, agentId: writer } });
      expect(await at(owner)).toEqual({
        workItemId,
        state: "pending",
        lastWrittenAt: null,
        lastError: null,
        canShow: true,
      });
      expect((await at(reader))?.canShow).toBe(false);

      const when = new Date("2026-11-29T10:00:00Z");
      await db.issueDocumentsBlock.update({ where: { workItemId }, data: { lastWrittenAt: when } });
      expect(await at(owner)).toEqual({
        workItemId,
        state: "body",
        lastWrittenAt: when.toISOString(),
        lastError: null,
        canShow: true,
      });

      await db.issueDocumentsBlock.update({
        where: { workItemId },
        data: { mode: "comment", lastError: "tracker_permission_denied 403" },
      });
      const comment = await at(owner);
      expect(comment?.state).toBe("comment");
      expect(comment?.lastError).toBe("tracker_permission_denied 403");

      await db.issueDocumentsBlock.update({ where: { workItemId }, data: { blockRemovedAt: new Date() } });
      expect((await at(owner))?.state).toBe("off");
      expect((await at(reader))?.canShow).toBe(false);

      // Show on issue (or any change) asks for a write: pending until something is written after the request.
      // (Due far ahead: a drain in another test file must never claim this row.)
      const asked = new Date("2026-11-29T11:00:00Z");
      const due = new Date("2099-01-01T00:00:00Z");
      await db.issueDocumentsBlock.update({
        where: { workItemId },
        data: { blockRemovedAt: null, mode: "body", pendingSince: asked, nextAttemptAt: due },
      });
      expect((await at(owner))?.state).toBe("pending");
      await db.issueDocumentsBlock.update({
        where: { workItemId },
        data: { lastWrittenAt: new Date("2026-11-29T11:02:00Z"), pendingSince: null, nextAttemptAt: null },
      });
      expect((await at(owner))?.state).toBe("body");
      // A change while a drain writes keeps pendingSince newer than the write: still pending.
      await db.issueDocumentsBlock.update({
        where: { workItemId },
        data: { pendingSince: new Date("2026-11-29T11:03:00Z"), nextAttemptAt: due },
      });
      expect((await at(owner))?.state).toBe("pending");
    });

    it("canShow for a writer on one of the issue's documents who does not own the agent", async () => {
      const { reader, workItemId } = await setup(62);
      await db.issueDocumentsBlock.create({ data: { workItemId, agentId: writer, blockRemovedAt: new Date() } });
      await db.resourceGrant.updateMany({ where: { granteePrincipalId: reader }, data: { level: "write" } });
      const p = await getProject(db, reader, { issue: { provider: "jira", key: key(62) } });
      expect(p?.block).toMatchObject({ state: "off", canShow: true });
    });
  });
});
