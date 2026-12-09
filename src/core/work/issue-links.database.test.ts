/**
 * Issue links against real PostgreSQL (work index spec §1, rules 1, 3 and 5): a set or document a run creates links
 * to the run's issue, the Inputs chain carries a set's issue back to the sets it builds on, and people attach and
 * detach by hand. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { createDocument, publishVersion } from "../documents/service.js";
import { ensureNamedSet } from "../documents/sets.js";
import { walkChains } from "./chains.js";
import { originSetsOf } from "./earlier-sets.js";
import {
  attachIssue,
  detachIssue,
  issueOfRun,
  issueOfSet,
  issuesOfDocument,
  joinEarlierIssue,
  joinInputsChain,
  linkCreatedWork,
  linkFromRun,
  linkWork,
} from "./issue-links.js";

describe.skipIf(!process.env.DATABASE_URL)("issue links (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const project = `WL${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  const untracked = `WZ${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  const repository = `wl-${s.slice(0, 8)}/repo`;
  const key = (n: number) => `${project}-${n}`;
  let ownerId: string;
  let patId: string;
  let outsiderId: string;
  const writer = `wl-writer-${s}`;
  const router = `wl-router-${s}`;
  const otherRouter = `wl-router2-${s}`;
  const workItems: string[] = [];

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `wl-owner-${s}` } })).id;
    patId = (await db.principal.create({ data: { subject: `wl-pat-${s}` } })).id;
    outsiderId = (await db.principal.create({ data: { subject: `wl-out-${s}` } })).id;
    for (const [id, isRouter] of [
      [writer, false],
      [router, true],
      [otherRouter, true],
    ] as const) {
      await db.agent.create({
        data: { id, name: id, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId, router: isRouter },
      });
    }
    await db.agentIssueProject.create({
      data: { agentId: writer, provider: "jira", projectKey: project, access: "read", authorizedById: ownerId },
    });
    await db.agentRepository.create({
      data: {
        agentId: writer,
        provider: "github",
        repository,
        access: "read",
        name: `github:${repository}`,
        authorizedVia: "admin",
      },
    });
  });

  afterAll(async () => {
    const agents = [writer, router, otherRouter];
    await db.document.deleteMany({ where: { ownerId } });
    await db.documentSet.deleteMany({ where: { agentId: { in: agents } } });
    await db.reviewJob.deleteMany({ where: { routerAgentId: { in: agents } } });
    // Children before parents (Run.parentRunId has no cascade).
    for (let i = 0; i < 4; i++) {
      await db.run.deleteMany({ where: { agentId: { in: agents }, childRuns: { none: {} } } });
    }
    await db.run.deleteMany({ where: { agentId: { in: agents } } });
    await db.workItem.deleteMany({
      where: { OR: [{ id: { in: workItems } }, { scopeKey: { in: [project, repository] } }] },
    });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: [patId, outsiderId] } } });
    await db.agent.deleteMany({ where: { id: { in: agents } } });
    await db.principal.deleteMany({ where: { id: { in: [ownerId, patId, outsiderId] } } });
    await db.$disconnect();
  });

  const item = async (n: number): Promise<string> => {
    const row = await db.workItem.create({ data: { provider: "jira", key: key(n), scopeKey: project } });
    workItems.push(row.id);
    return row.id;
  };
  let nextKey = 100;
  const freshItem = () => item(nextKey++);

  const run = async (workItemId?: string, agentId = writer): Promise<string> => {
    const r = await db.run.create({ data: { agentId, status: "running", trigger: "manual" } });
    if (workItemId) await db.runAttribution.create({ data: { runId: r.id, workItemId, source: "issue_event" } });
    return r.id;
  };

  const set = (routerAgentId: string | null = router) =>
    db.documentSet
      .create({ data: { agentId: writer, ownerId, routerAgentId }, select: { id: true } })
      .then((r) => r.id);

  const doc = async (setId: string | null, markdown = "# Doc\n") =>
    (await createDocument(db, cipher, { ownerId, title: "Doc", markdown, ...(setId ? { setId } : {}) })).id;

  const links = (where: { setId?: string; documentId?: string }) =>
    db.workIssueLink.findMany({ where, orderBy: { createdAt: "asc" } });

  const grantAgentRead = (agentId: string, principalId: string) =>
    db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: agentId,
        granteeKind: "principal",
        granteePrincipalId: principalId,
        granteeKey: `principal:${principalId}`,
        level: "read",
      },
    });

  const grantWrite = (documentId: string, principalId: string) =>
    db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: documentId,
        granteeKind: "principal",
        granteePrincipalId: principalId,
        granteeKey: `principal:${principalId}`,
        level: "write",
      },
    });

  it("a set created by a run with an attribution is linked to its WorkItem with source run", async () => {
    const workItemId = await freshItem();
    const runId = await run(workItemId);
    expect(await issueOfRun(db, runId)).toBe(workItemId);
    const setId = await ensureNamedSet(db, { agentId: writer, ownerId, runId, name: "options" });
    const rows = await links({ setId });
    expect(rows.map((r) => [r.workItemId, r.source, r.createdByRunId, r.detachedAt])).toEqual([
      [workItemId, "run", runId, null],
    ]);
    expect(await issueOfSet(db, setId)).toBe(workItemId);
  });

  it("a lone document created by such a run is linked at document level", async () => {
    const workItemId = await freshItem();
    const runId = await run(workItemId);
    const { id } = await createDocument(db, cipher, {
      ownerId,
      title: "Lone",
      markdown: "# Lone\n",
      agentId: writer,
      via: "agent",
      runId,
    });
    const rows = await links({ documentId: id });
    expect(rows.map((r) => [r.workItemId, r.source, r.setId])).toEqual([[workItemId, "run", null]]);
    expect(await issuesOfDocument(db, id)).toEqual([workItemId]);
  });

  it("a run with no attribution links nothing", async () => {
    const runId = await run();
    expect(await issueOfRun(db, runId)).toBeNull();
    const setId = await ensureNamedSet(db, { agentId: writer, ownerId, runId, name: "unlinked" });
    const { id } = await createDocument(db, cipher, {
      ownerId,
      title: "Lone",
      markdown: "# Lone\n",
      agentId: writer,
      via: "agent",
      runId,
    });
    expect(await links({ setId })).toEqual([]);
    expect(await links({ documentId: id })).toEqual([]);
    expect(await issueOfSet(db, setId)).toBeNull();
  });

  it("the Inputs chain through the real path: a run's linked set walks its Inputs when its documents are written", async () => {
    const epicItem = await freshItem();
    const otherItem = await freshItem();
    const conceptSet = await set(router);
    const conceptDoc = await doc(conceptSet);
    const laterSet = await set(router);
    const laterDoc = await doc(laterSet);
    const glossarySet = await set(otherRouter);
    const glossaryDoc = await doc(glossarySet);
    const claimedSet = await set(router);
    const claimedDoc = await doc(claimedSet);
    await linkWork(db, { setId: claimedSet }, otherItem, "person", { principalId: ownerId });
    // The router's run has the issue; its writer child inherits it, so the set it names is linked by rule 1, empty.
    const routerRun = await run(epicItem, router);
    const writerRun = (await db.run.create({ data: { agentId: writer, status: "running", parentRunId: routerRun } }))
      .id;
    await db.runAttribution.create({ data: { runId: writerRun, workItemId: epicItem, source: "inherited" } });
    const epicSet = await ensureNamedSet(db, { agentId: writer, ownerId, runId: writerRun, name: "epic" });
    expect((await links({ setId: epicSet })).map((r) => [r.workItemId, r.source])).toEqual([[epicItem, "run"]]);
    expect(await links({ setId: conceptSet })).toEqual([]);
    // The epic document is created into the set: its Inputs join.
    const epic = await createDocument(db, cipher, {
      ownerId,
      title: "Epic",
      markdown: `# Epic\n\nSee [concept](/d/${conceptDoc}), [glossary](/d/${glossaryDoc}), [x](/d/${claimedDoc}).\n`,
      agentId: writer,
      via: "agent",
      runId: writerRun,
      setId: epicSet,
    });
    expect((await links({ setId: conceptSet })).map((r) => [r.workItemId, r.source])).toEqual([
      [epicItem, "inputs_chain"],
    ]);
    expect(await links({ setId: glossarySet })).toEqual([]);
    expect((await links({ setId: claimedSet })).map((r) => [r.workItemId, r.source])).toEqual([[otherItem, "person"]]);
    // A later version links another set of the same router's work: it joins on publish.
    await publishVersion(db, cipher, {
      documentId: epic.id,
      markdown: `# Epic\n\nSee [concept](/d/${conceptDoc}) and [later](/d/${laterDoc}).\n`,
      via: "agent",
      runId: writerRun,
    });
    expect((await links({ setId: laterSet })).map((r) => [r.workItemId, r.source])).toEqual([
      [epicItem, "inputs_chain"],
    ]);
  });

  it("the Inputs chain: sets made under the same root review-job chain join; an unrelated reference set does not", async () => {
    const workItemId = await freshItem();
    // A person's review action started router run R1 (job J1); an agent's action inside that work started R2 (J2).
    const r1 = await run(undefined, router);
    const r2 = await run(undefined, otherRouter);
    const j1 = await db.reviewJob.create({
      data: { reviewEventId: `wl-ev1-${s}`, routerAgentId: router, routerRunId: r1, outcome: "started" },
    });
    await db.reviewJob.create({
      data: {
        reviewEventId: `wl-ev2-${s}`,
        routerAgentId: otherRouter,
        routerRunId: r2,
        rootJobId: j1.id,
        outcome: "started",
      },
    });
    const child = async (parentRunId: string) =>
      (await db.run.create({ data: { agentId: writer, status: "running", parentRunId } })).id;
    const unrelated = await run();
    // The concept set records no creating run: its earliest document's version 1 names it.
    const conceptSet = await set(null);
    const conceptDoc = (
      await createDocument(db, cipher, {
        ownerId,
        title: "Concept",
        markdown: "# Concept\n",
        agentId: writer,
        via: "agent",
        runId: await child(r2),
        setId: conceptSet,
      })
    ).id;
    const referenceSet = (
      await db.documentSet.create({
        data: { agentId: writer, ownerId, routerAgentId: null, createdByRunId: unrelated },
      })
    ).id;
    const referenceDoc = await doc(referenceSet);
    const epicSet = (
      await db.documentSet.create({
        data: { agentId: writer, ownerId, routerAgentId: null, createdByRunId: await child(await child(r1)) },
      })
    ).id;
    await doc(epicSet, `# Epic\n\n[concept](/d/${conceptDoc}) and [reference](/d/${referenceDoc})\n`);
    // The project walk (chains.ts) joins by the same rule before any issue: the concept set, not the reference.
    expect((await walkChains(db, [epicSet])).get(epicSet)?.reached.sort()).toEqual([epicSet, conceptSet].sort());
    expect(await linkWork(db, { setId: epicSet }, workItemId, "person", { principalId: ownerId })).toBe("linked");
    expect(await joinInputsChain(db, epicSet, workItemId)).toEqual([conceptSet]);
    expect(await issueOfSet(db, referenceSet)).toBeNull();
  });

  it("the Inputs chain walk stops at depth 10", async () => {
    const workItemId = await freshItem();
    const sets: string[] = [];
    let previousDoc: string | null = null;
    // Built from the far end: set i's document links set i+1's.
    for (let i = 11; i >= 0; i--) {
      const setId = await set(router);
      previousDoc = await doc(setId, previousDoc ? `# Step ${i}\n\n[next](/d/${previousDoc})\n` : `# Step ${i}\n`);
      sets.unshift(setId);
    }
    expect((await linkWork(db, { setId: sets[0] }, workItemId, "run")) === "linked").toBe(true);
    const joined = await joinInputsChain(db, sets[0], workItemId);
    expect(joined).toEqual(sets.slice(1, 11));
    expect(await issueOfSet(db, sets[10])).toBe(workItemId);
    expect(await issueOfSet(db, sets[11])).toBeNull();
  });

  it("attachIssue: tracked means linked by an agent the person can read; another owner's link is issue_not_tracked", async () => {
    const setId = await set(null);
    await doc(setId);
    const second = await doc(setId);
    await grantWrite(second, patId);
    // pat can write the document but cannot read `writer`, the only agent linking the project and repository.
    await expect(
      attachIssue(db, undefined, { target: { setId }, provider: "jira", key: key(20), viewer: patId }),
    ).rejects.toThrow("issue_not_tracked");
    await expect(
      attachIssue(db, undefined, { target: { setId }, provider: "github", key: `${repository}#20`, viewer: patId }),
    ).rejects.toThrow("issue_not_tracked");
    expect(await db.workItem.count({ where: { provider: "jira", key: key(20) } })).toBe(0);
    // A read grant on the agent makes its links count for pat.
    await grantAgentRead(writer, patId);
    await expect(
      attachIssue(db, undefined, { target: { setId }, provider: "jira", key: key(20), viewer: patId }),
    ).resolves.toMatchObject({ workItemId: expect.any(String) });
    await db.resourceGrant.deleteMany({ where: { resourceType: "agent", granteePrincipalId: patId } });
    // Acting for a Team that owns no linking agent changes nothing; the owner (acting for themselves) is tracked.
    await expect(
      attachIssue(db, undefined, {
        target: { setId },
        provider: "jira",
        key: key(21),
        viewer: { principalId: patId, actsFor: [patId, outsiderId] },
      }),
    ).rejects.toThrow("issue_not_tracked");
    await expect(
      attachIssue(db, undefined, {
        target: { setId },
        provider: "jira",
        key: key(21),
        viewer: { principalId: patId, actsFor: [patId, ownerId] },
      }),
    ).resolves.toMatchObject({ workItemId: expect.any(String) });
  });

  it("attachIssue: write on one of the set's documents links with person; no write is refused; an untracked key is refused", async () => {
    await grantAgentRead(writer, patId);
    const setId = await set(null);
    await doc(setId);
    const second = await doc(setId);
    await grantWrite(second, patId);
    const { workItemId } = await attachIssue(db, undefined, {
      target: { setId },
      provider: "jira",
      key: ` ${key(7).toLowerCase()} `,
      viewer: patId,
    });
    const row = await db.workItem.findUniqueOrThrow({ where: { id: workItemId } });
    expect([row.provider, row.key]).toEqual(["jira", key(7)]);
    expect((await links({ setId })).map((r) => [r.workItemId, r.source, r.createdById])).toEqual([
      [workItemId, "person", patId],
    ]);
    await expect(
      attachIssue(db, undefined, { target: { setId }, provider: "jira", key: key(8), viewer: outsiderId }),
    ).rejects.toThrow("document_access_denied");
    await expect(
      attachIssue(db, undefined, { target: { setId }, provider: "jira", key: `${untracked}-1`, viewer: patId }),
    ).rejects.toThrow("issue_not_tracked");
    await expect(
      attachIssue(db, undefined, { target: { setId }, provider: "github", key: "nobody/else#3", viewer: patId }),
    ).rejects.toThrow("issue_not_tracked");
    const lone = await doc(null);
    await grantWrite(lone, patId);
    const github = await attachIssue(db, undefined, {
      target: { documentId: lone },
      provider: "github",
      key: `${repository}#3`,
      viewer: patId,
    });
    expect(await issuesOfDocument(db, lone)).toEqual([github.workItemId]);
  });

  it("detachIssue tombstones the link; a later linkFromRun for the same set and item leaves it detached", async () => {
    const workItemId = await freshItem();
    const runId = await run(workItemId);
    const setId = await ensureNamedSet(db, { agentId: writer, ownerId, runId, name: "detach-me" });
    await doc(setId);
    await detachIssue(db, { target: { setId }, workItemId, viewer: ownerId });
    const [row] = await links({ setId });
    expect(row.detachedAt).not.toBeNull();
    expect(row.createdById).toBe(ownerId);
    expect(await linkFromRun(db, { setId }, runId)).toBe("tombstoned");
    expect((await links({ setId }))[0].detachedAt).not.toBeNull();
    expect(await issueOfSet(db, setId)).toBeNull();
  });

  it("a person link is never replaced by an automatic one; only a person moves a set's issue", async () => {
    const first = await freshItem();
    const second = await freshItem();
    const setId = await set(router);
    expect(await linkWork(db, { setId }, first, "person", { principalId: patId })).toBe("linked");
    expect(await linkWork(db, { setId }, second, "run")).toBe("exists");
    expect(await linkWork(db, { setId }, second, "inputs_chain")).toBe("exists");
    expect(await linkWork(db, { setId }, first, "run")).toBe("exists");
    expect((await links({ setId })).map((r) => [r.workItemId, r.source, r.detachedAt])).toEqual([
      [first, "person", null],
    ]);
    expect(await linkWork(db, { setId }, second, "person", { principalId: patId })).toBe("linked");
    const rows = await links({ setId });
    expect(rows.find((r) => r.workItemId === first)?.detachedAt).not.toBeNull();
    expect(rows.find((r) => r.workItemId === second)).toMatchObject({ source: "person", detachedAt: null });
    expect(await issueOfSet(db, setId)).toBe(second);
  });

  it("attachIssue on a set walks its Inputs chain", async () => {
    const conceptSet = await set(router);
    const conceptDoc = await doc(conceptSet);
    const epicSet = await set(router);
    await doc(epicSet, `# Epic\n\n[concept](/d/${conceptDoc})\n`);
    const { workItemId } = await attachIssue(db, undefined, {
      target: { setId: epicSet },
      provider: "jira",
      key: key(9),
      viewer: ownerId,
    });
    expect((await links({ setId: conceptSet })).map((r) => [r.workItemId, r.source])).toEqual([
      [workItemId, "inputs_chain"],
    ]);
  });

  it("a create path's link never throws: a target that is gone is logged and skipped", async () => {
    const runId = await run(await freshItem());
    await expect(linkFromRun(db, { setId: "cgonegonegonegonegonegone" }, runId)).rejects.toThrow("document_not_found");
    await expect(linkCreatedWork(db, { setId: "cgonegonegonegonegonegone" }, runId)).resolves.toBeUndefined();
  });

  it("issuesOfDocument: the set's live link first, then the document's own", async () => {
    const setItem = await freshItem();
    const docItem = await freshItem();
    const setId = await set(router);
    const documentId = await doc(setId);
    await linkWork(db, { documentId }, docItem, "created_ticket");
    await linkWork(db, { setId }, setItem, "run");
    expect(await issuesOfDocument(db, documentId)).toEqual([setItem, docItem]);
  });

  describe("origin sets: a set joins the set its work was started from", () => {
    let ev = 0;
    /** A router run started by review actions (one lead job, the rest combined into it), and a writer run under it. */
    const startedFrom = async (
      jobs: { setId?: string; documentId?: string }[],
      routerAgentId: string = router,
    ): Promise<string> => {
      const routerRun = await run(undefined, routerAgentId);
      let lead: string | null = null;
      for (const j of jobs) {
        const row: { id: string } = await db.reviewJob.create({
          data: {
            reviewEventId: `wl-origin-${s}-${ev++}`,
            routerAgentId,
            setId: j.setId ?? null,
            documentId: j.documentId ?? null,
            ...(lead ? { outcome: "combined", combinedIntoId: lead } : { outcome: "started", routerRunId: routerRun }),
          },
        });
        lead ??= row.id;
      }
      return (await db.run.create({ data: { agentId: writer, status: "running", parentRunId: routerRun } })).id;
    };
    const madeBy = async (runId: string, routerAgentId: string = router) =>
      (await db.documentSet.create({ data: { agentId: writer, ownerId, routerAgentId, createdByRunId: runId } })).id;
    const reached = async (setId: string) => (await walkChains(db, [setId])).get(setId)?.reached.sort();

    it("an unlinked loop: brief, directions, critique chain by origin with no links anywhere", async () => {
      const brief = await doc(null, "# Brief\n");
      const directions = await madeBy(await startedFrom([{ documentId: brief }]));
      const overview = await doc(directions, "# Overview\n");
      const critique = await madeBy(await startedFrom([{ setId: directions, documentId: overview }]));
      await doc(critique, "# Critique\n");
      // The brief is outside any set: the directions set has no origin, and nothing breaks.
      expect((await originSetsOf(db, [directions, critique])).get(directions)).toEqual([]);
      expect(await reached(directions)).toEqual([directions]);
      expect(await reached(critique)).toEqual([directions, critique].sort());
      const chains = await walkChains(db, [directions, critique]);
      expect(chains.get(critique)?.firstSetId).toBe(directions);
      expect(chains.get(directions)?.firstSetId).toBe(directions);
      expect(await db.workIssueLink.count({ where: { setId: { in: [directions, critique] } } })).toBe(0);
    });

    it("a router run that took several actions on one set (combined) has that set as its one origin", async () => {
      const a = await set(router);
      const first = await doc(a);
      const second = await doc(a);
      // The queue combines only actions with the same work key: the lead and the job combined into it share the set.
      const later = await madeBy(
        await startedFrom([
          { setId: a, documentId: first },
          { setId: a, documentId: second },
        ]),
      );
      expect((await originSetsOf(db, [later])).get(later)).toEqual([a]);
      expect(await reached(later)).toEqual([a, later].sort());
    });

    it("a set started from another router's set does not join it", async () => {
      const theirs = await set(otherRouter);
      const mine = await madeBy(await startedFrom([{ setId: theirs }]));
      expect((await originSetsOf(db, [mine])).get(mine)).toEqual([theirs]);
      expect(await reached(mine)).toEqual([mine]);
    });

    it("rule 3: a critique started from an issue-linked directions set joins that issue when it is made", async () => {
      const workItemId = await freshItem();
      const directions = await set(router);
      const overview = await doc(directions);
      await linkWork(db, { setId: directions }, workItemId, "person", { principalId: ownerId });
      // The critic's run has no attribution of its own: the set joins through its origin.
      const critic = await startedFrom([{ setId: directions, documentId: overview }]);
      const critique = await ensureNamedSet(db, { agentId: writer, ownerId, runId: critic, name: "critique" });
      expect((await links({ setId: critique })).map((r) => [r.workItemId, r.source])).toEqual([
        [workItemId, "inputs_chain"],
      ]);
    });

    it("a person-made set has no origin and joins only through its Inputs", async () => {
      const target = await set(router);
      const targetDoc = await doc(target);
      const alone = await set(router);
      await doc(alone);
      const linking = await set(router);
      await doc(linking, `# Notes\n\n[x](/d/${targetDoc})\n`);
      expect(await originSetsOf(db, [alone, linking])).toEqual(
        new Map([
          [alone, []],
          [linking, []],
        ]),
      );
      expect(await reached(alone)).toEqual([alone]);
      expect(await reached(linking)).toEqual([linking, target].sort());
    });

    it("a detach is a person's override: a set detached from its origin's issue is not pulled back into it", async () => {
      const workItemId = await freshItem();
      const d = await set(router);
      await linkWork(db, { setId: d }, workItemId, "person", { principalId: ownerId });
      const c = await madeBy(await startedFrom([{ setId: d }]));
      await doc(c);
      expect(await joinEarlierIssue(db, c)).toBe(workItemId);
      expect((await walkChains(db, [c])).get(c)?.issue?.workItemId).toBe(workItemId);
      await detachIssue(db, { target: { setId: c }, workItemId, viewer: ownerId });
      // Neither the walk nor rule 3 brings the detached issue back.
      expect((await walkChains(db, [c])).get(c)).toMatchObject({ issue: null, reached: [c] });
      expect(await joinEarlierIssue(db, c)).toBeNull();
      expect(await issueOfSet(db, c)).toBeNull();
      expect((await links({ setId: c })).map((r) => [r.workItemId, r.detachedAt !== null])).toEqual([
        [workItemId, true],
      ]);
    });

    it("a detach also holds for work started later from the detached set", async () => {
      const workItemId = await freshItem();
      const o = await set(router);
      await linkWork(db, { setId: o }, workItemId, "person", { principalId: ownerId });
      const sSet = await madeBy(await startedFrom([{ setId: o }]));
      await db.workIssueLink.create({
        data: { setId: sSet, workItemId, source: "person", detachedAt: new Date() },
      });
      const p = await madeBy(await startedFrom([{ setId: sSet }]));
      expect((await walkChains(db, [p])).get(p)).toMatchObject({ issue: null });
      expect((await walkChains(db, [p])).get(p)?.reached).not.toContain(o);
      const later = await madeBy(await startedFrom([{ setId: p }]));
      expect(await joinEarlierIssue(db, later)).toBeNull();
      expect(await issueOfSet(db, later)).toBeNull();
    });

    it("joinEarlierIssue: a second call is a no-op; a plan's set and another router's work never join", async () => {
      const workItemId = await freshItem();
      const d = await set(router);
      await linkWork(db, { setId: d }, workItemId, "person", { principalId: ownerId });
      const c = await madeBy(await startedFrom([{ setId: d }]));
      expect(await joinEarlierIssue(db, c)).toBe(workItemId);
      expect(await joinEarlierIssue(db, c)).toBeNull();
      expect(await links({ setId: c })).toHaveLength(1);
      // A plan's set started from the same work.
      const planRun = await startedFrom([{ setId: d }]);
      const planSetId = await madeBy(planRun);
      await db.planSet.create({
        data: {
          agentId: writer,
          repository: `wl-${s.slice(0, 8)}/plans`,
          number: ev++,
          store: "native",
          createdByRunId: planRun,
          setId: planSetId,
        },
      });
      expect(await joinEarlierIssue(db, planSetId)).toBeNull();
      expect(await issueOfSet(db, planSetId)).toBeNull();
      // Another router's issue-linked set: this router's set started from it does not join.
      const theirs = await set(otherRouter);
      await linkWork(db, { setId: theirs }, workItemId, "person", { principalId: ownerId });
      const mine = await madeBy(await startedFrom([{ setId: theirs }]));
      expect(await joinEarlierIssue(db, mine)).toBeNull();
      expect(await issueOfSet(db, mine)).toBeNull();
    });

    it("rule 3 does not cross routers through an origin", async () => {
      const workItemId = await freshItem();
      const theirs = await set(otherRouter);
      const mine = await madeBy(await startedFrom([{ setId: theirs }]));
      await linkWork(db, { setId: mine }, workItemId, "person", { principalId: ownerId });
      expect(await joinInputsChain(db, mine, workItemId)).toEqual([]);
      expect(await issueOfSet(db, theirs)).toBeNull();
    });

    it("an origin cycle ends", async () => {
      // A's work was started from B, and B's from A.
      const runA = await run(undefined, router);
      const runB = await run(undefined, router);
      const a = await madeBy((await db.run.create({ data: { agentId: writer, parentRunId: runA } })).id);
      const b = await madeBy((await db.run.create({ data: { agentId: writer, parentRunId: runB } })).id);
      for (const [routerRunId, setId] of [
        [runA, b],
        [runB, a],
      ]) {
        await db.reviewJob.create({
          data: {
            reviewEventId: `wl-origin-${s}-${ev++}`,
            routerAgentId: router,
            routerRunId,
            setId,
            outcome: "started",
          },
        });
      }
      expect(await reached(a)).toEqual([a, b].sort());
      const workItemId = await freshItem();
      await linkWork(db, { setId: a }, workItemId, "person", { principalId: ownerId });
      expect(await joinInputsChain(db, a, workItemId)).toEqual([b]);
    });
  });
});
