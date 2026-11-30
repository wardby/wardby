/**
 * The issue documents block's outbox (work index spec §3) against real PostgreSQL, with a fake Jira tracker and a
 * fake GitHub host: combining, the hash, removal by a person (D3), the comment fallback (D4), backoff, the deciding
 * link (D8), the parent's block (D11), and fake secret values kept out of every output.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AdfNode } from "../../providers/issue-tracker/adf.js";
import { IssueTrackerError, type IssueTracker } from "../../providers/issue-tracker/types.js";
import { ReviewHostError, type CodeReviewHost } from "../../providers/review-host/types.js";
import { createPrismaClient } from "../db.js";
import { setArchived } from "../documents/review.js";
import { createDocument } from "../documents/service.js";
import { attachSecret, createSecret } from "../secrets.js";
import { GITHUB_END, GITHUB_START, replaceGithubSection } from "./block-render.js";
import {
  BLOCK_COMBINE_MS,
  BLOCK_FALLBACK_LINE,
  drainIssueDocumentBlocks,
  requestBlockWrite,
  requestBlockWritesForDocument,
  requestBlockWritesForSet,
} from "./block-writer.js";

const ORIGIN = "https://wardby.example.test";

class FakeJira {
  description: AdfNode | null = {
    type: "doc",
    version: 1,
    content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }],
  };
  writes: AdfNode[] = [];
  comments: { id: string; markdown: string }[] = [];
  edits: { id: string; markdown: string }[] = [];
  failSet: Error[] = [];
  async getDescription(): Promise<AdfNode | null> {
    return this.description;
  }
  async setDescription(_key: string, adf: AdfNode): Promise<void> {
    const fail = this.failSet.shift();
    if (fail) throw fail;
    this.writes.push(adf);
    this.description = adf;
  }
  async comment(_key: string, input: { markdown: string }): Promise<{ id: string; url: string }> {
    const id = `c${this.comments.length + 1}`;
    this.comments.push({ id, markdown: input.markdown });
    return { id, url: `https://jira.example.test/${id}` };
  }
  async editComment(_key: string, id: string, input: { markdown: string }): Promise<void> {
    this.edits.push({ id, markdown: input.markdown });
  }
  asTracker(): IssueTracker {
    return this as unknown as IssueTracker;
  }
}

class FakeGitHub {
  body = "Person text";
  writes: string[] = [];
  comments: { id: string; body: string }[] = [];
  edits: { id: string; body: string }[] = [];
  fail: (Error | "refused")[] = [];
  async replaceIssueSection(
    _repository: string,
    _number: number,
    input: { block: string; wroteBefore: boolean },
  ): Promise<"updated" | "unchanged" | "removed" | "refused"> {
    const fail = this.fail.shift();
    if (fail === "refused") return "refused";
    if (fail) throw fail;
    const r = replaceGithubSection(this.body, input.block, input.wroteBefore);
    if ("refused" in r) return "refused";
    if ("removed" in r) return "removed";
    if ("unchanged" in r) return "unchanged";
    this.body = r.body;
    this.writes.push(r.body);
    return "updated";
  }
  async comment(_repository: string, input: { number: number; body: string }): Promise<{ id: string; url: string }> {
    const id = `g${this.comments.length + 1}`;
    this.comments.push({ id, body: input.body });
    return { id, url: `https://github.example.test/${id}` };
  }
  async editComment(_repository: string, input: { id: string; body: string }): Promise<void> {
    this.edits.push({ id: input.id, body: input.body });
  }
  asHost(withSection = true): CodeReviewHost {
    if (withSection) return this as unknown as CodeReviewHost;
    return {
      provider: "github",
      comment: this.comment.bind(this),
      editComment: this.editComment.bind(this),
    } as unknown as CodeReviewHost;
  }
}

describe.skipIf(!process.env.DATABASE_URL)("issue documents block writer (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const tag = s.slice(0, 8).replace(/[^a-z0-9]/g, "x");
  const project = `BW${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  const repo = `bw-${tag}/repo`;
  const agentId = `bw-agent-${s}`;
  const otherAgent = `bw-other-${s}`;
  const FAKE_SECRET = `bwSECRET${tag}value`;
  let ownerId: string;
  let n = 0;
  let jira: FakeJira;
  let gh: FakeGitHub;
  let withSection: boolean;

  const later = (ms: number) => new Date(Date.now() + ms);
  const drain = (at: Date) =>
    drainIssueDocumentBlocks({
      db,
      trackers: { jira: jira.asTracker() },
      host: gh.asHost(withSection),
      cipher,
      canonicalUri: `${ORIGIN}/mcp`,
      now: () => at,
    });
  const block = (workItemId: string) => db.issueDocumentsBlock.findUnique({ where: { workItemId } });

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `bw-owner-${s}` } })).id;
    for (const id of [agentId, otherAgent]) {
      await db.agent.create({ data: { id, name: id, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId } });
    }
    await createSecret(`BW_KEY_${tag}`, FAKE_SECRET, ownerId, cipher, db);
    await attachSecret(agentId, `BW_KEY_${tag}`, ownerId, db);
    await db.agentIssueProject.create({
      data: {
        agentId,
        provider: "jira",
        projectKey: project,
        access: "write",
        issueDocumentsBlock: true,
        authorizedById: ownerId,
      },
    });
    // Another agent's write link without the flag never decides.
    await db.agentIssueProject.create({
      data: { agentId: otherAgent, provider: "jira", projectKey: project, access: "write", authorizedById: ownerId },
    });
    await db.agentRepository.create({
      data: {
        agentId,
        provider: "github",
        repository: repo,
        name: `github:${repo}`,
        access: "write",
        issueDocumentsBlock: true,
        authorizedVia: "admin",
      },
    });
  });

  beforeEach(async () => {
    jira = new FakeJira();
    gh = new FakeGitHub();
    withSection = true;
    // Rows an earlier test left due (a backoff) are not this test's.
    await db.issueDocumentsBlock.updateMany({ where: { agentId }, data: { pendingSince: null, nextAttemptAt: null } });
  });

  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId } });
    await db.documentSet.deleteMany({ where: { agentId } });
    await db.run.deleteMany({ where: { agentId: { in: [agentId, otherAgent] } } });
    await db.workItem.deleteMany({ where: { OR: [{ scopeKey: project }, { scopeKey: repo }] } });
    await db.agentSecret.deleteMany({ where: { agentId } });
    await db.agent.deleteMany({ where: { id: { in: [agentId, otherAgent] } } });
    await db.secret.deleteMany({ where: { ownerId } });
    await db.principal.deleteMany({ where: { id: ownerId } });
    await db.$disconnect();
  });

  /** An issue the agent's run started (issue_event), with one set of one document linked. */
  const issue = async (
    opts: { provider?: "jira" | "github"; title?: string; parentKey?: string; by?: string; key?: string } = {},
  ) => {
    n += 1;
    const provider = opts.provider ?? "jira";
    const key = opts.key ?? (provider === "jira" ? `${project}-${n}` : `${repo}#${n}`);
    const item = await db.workItem.create({
      data: {
        provider,
        key,
        scopeKey: provider === "jira" ? project : repo,
        title: opts.title ?? `Issue ${n}`,
        parentKey: opts.parentKey ?? null,
      },
    });
    const run = await db.run.create({ data: { agentId: opts.by ?? agentId, status: "succeeded", trigger: "manual" } });
    await db.runAttribution.create({ data: { runId: run.id, workItemId: item.id, source: "issue_event" } });
    return { id: item.id, key };
  };
  const setWithDoc = async (workItemId: string, name = "Stories", title = "Story one") => {
    const setId = (await db.documentSet.create({ data: { agentId, ownerId, name }, select: { id: true } })).id;
    const documentId = (await createDocument(db, cipher, { ownerId, title, markdown: `# ${title}\n`, agentId, setId }))
      .id;
    await db.workIssueLink.create({ data: { workItemId, setId, source: "run" } });
    return { setId, documentId };
  };
  /** A document outside a set, linked on its own: its row shows the document's title. */
  const docAlone = async (workItemId: string, title: string) => {
    const documentId = (await createDocument(db, cipher, { ownerId, title, markdown: `# ${title}\n`, agentId })).id;
    await db.workIssueLink.create({ data: { workItemId, documentId, source: "run" } });
    return documentId;
  };
  const renameSet = (setId: string, name: string) => db.documentSet.update({ where: { id: setId }, data: { name } });
  const adfText = (doc: AdfNode | null): string => JSON.stringify(doc);

  it("a review on a linked set writes once after 2 min; three reviews within 2 min write once", async () => {
    const it1 = await issue();
    const { documentId } = await setWithDoc(it1.id);
    const viewer = { kind: "principal" as const, principalId: ownerId };
    await setArchived(db, { documentId, viewer, archived: true });
    await setArchived(db, { documentId, viewer, archived: false });
    await setArchived(db, { documentId, viewer, archived: true });
    await setArchived(db, { documentId, viewer, archived: false });
    const row = await block(it1.id);
    expect(row?.agentId).toBe(agentId);
    expect(row?.nextAttemptAt?.getTime()).toBe((row?.pendingSince?.getTime() ?? 0) + BLOCK_COMBINE_MS);

    await drain(later(60_000));
    expect(jira.writes).toHaveLength(0);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(jira.writes).toHaveLength(1);
    const text = adfText(jira.writes[0]);
    expect(text).toContain("Wardby documents");
    expect(text).toContain("Stories");
    expect(text).toContain(`${ORIGIN}/d/?issue=jira:${it1.key}`);
    expect(text).toContain('"Hi"');
    const after = await block(it1.id);
    expect(after).toMatchObject({ pendingSince: null, nextAttemptAt: null, attempts: 0, lastError: null });
    expect(after?.lastHash).toMatch(/^[0-9a-f]{64}$/);
    expect(after?.lastWrittenAt).toBeInstanceOf(Date);
    await drain(later(10 * BLOCK_COMBINE_MS));
    expect(jira.writes).toHaveLength(1);
  });

  it("an unchanged block is not written again", async () => {
    const it1 = await issue();
    await setWithDoc(it1.id);
    await requestBlockWrite(db, it1.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(jira.writes).toHaveLength(1);
    await requestBlockWrite(db, it1.id);
    await drain(later(2 * BLOCK_COMBINE_MS + 2000));
    expect(jira.writes).toHaveLength(1);
    expect((await block(it1.id))?.pendingSince).toBeNull();
  });

  it("a description without the block after a write: blockRemovedAt, then nothing until Show on issue", async () => {
    const it1 = await issue();
    const { documentId, setId } = await setWithDoc(it1.id);
    await requestBlockWrite(db, it1.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(jira.writes).toHaveLength(1);
    jira.description = {
      type: "doc",
      version: 1,
      content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }],
    };
    await renameSet(setId, "Stories, renamed");
    await requestBlockWritesForDocument(db, documentId);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(jira.writes).toHaveLength(1);
    expect((await block(it1.id))?.blockRemovedAt).toBeInstanceOf(Date);

    await requestBlockWrite(db, it1.id);
    expect((await block(it1.id))?.pendingSince).toBeNull();
    await drain(later(3 * BLOCK_COMBINE_MS));
    expect(jira.writes).toHaveLength(1);

    // Show on issue (web work-routes.ts): clears the removal and asks again; the block is written as new.
    await db.issueDocumentsBlock.update({ where: { workItemId: it1.id }, data: { blockRemovedAt: null } });
    await requestBlockWrite(db, it1.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(jira.writes).toHaveLength(2);
    expect(adfText(jira.writes[1])).toContain("Stories, renamed");
  });

  it("a 403 on the description: one comment starting with the fallback line, then edits in place", async () => {
    const it1 = await issue();
    const { documentId, setId } = await setWithDoc(it1.id);
    jira.failSet.push(new IssueTrackerError("tracker_permission_denied", "tracker_permission_denied", 403));
    await requestBlockWrite(db, it1.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(jira.writes).toHaveLength(0);
    expect(jira.comments).toHaveLength(1);
    expect(jira.comments[0].markdown.startsWith(`${BLOCK_FALLBACK_LINE}\n\n### Wardby documents`)).toBe(true);
    expect(await block(it1.id)).toMatchObject({ mode: "comment", commentId: "c1", lastError: null });

    await renameSet(setId, "Stories two");
    await requestBlockWritesForDocument(db, documentId);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(jira.comments).toHaveLength(1);
    expect(jira.edits).toEqual([{ id: "c1", markdown: expect.stringContaining("Stories two") }]);
    expect(jira.edits[0].markdown.startsWith(BLOCK_FALLBACK_LINE)).toBe(true);
    expect(jira.writes).toHaveLength(0);
  });

  it("a 500 backs off; lastError holds only the code and status", async () => {
    const it1 = await issue();
    await setWithDoc(it1.id);
    jira.failSet.push(new IssueTrackerError("tracker_api_error", `tracker said ${FAKE_SECRET} and more`, 500));
    await requestBlockWrite(db, it1.id);
    const at = later(BLOCK_COMBINE_MS + 1000);
    await drain(at);
    const row = await block(it1.id);
    expect(row).toMatchObject({ mode: "body", attempts: 1, lastError: "tracker_api_error 500" });
    expect(row?.nextAttemptAt?.getTime()).toBe(at.getTime() + 5000);
    expect(row?.pendingSince).toBeInstanceOf(Date);
    // The second failure in a row waits 10 s; then it writes.
    jira.failSet.push(new IssueTrackerError("tracker_api_error", "tracker_api_error", 502));
    const at2 = new Date(at.getTime() + 5000);
    await drain(at2);
    expect((await block(it1.id))?.nextAttemptAt?.getTime()).toBe(at2.getTime() + 10_000);
    await drain(new Date(at2.getTime() + 10_000));
    expect(jira.writes).toHaveLength(1);
    expect(await block(it1.id)).toMatchObject({ attempts: 0, lastError: null, mode: "body" });
  });

  it("a Jira 401 (the credential) backs off and stays in body mode", async () => {
    const it1 = await issue();
    await setWithDoc(it1.id);
    jira.failSet.push(new IssueTrackerError("tracker_permission_denied", "tracker_permission_denied", 401));
    await requestBlockWrite(db, it1.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(jira.comments).toHaveLength(0);
    expect(await block(it1.id)).toMatchObject({
      mode: "body",
      attempts: 1,
      lastError: "tracker_permission_denied 401",
    });
  });

  it("no deciding link: nothing is queued", async () => {
    const it1 = await issue({ by: otherAgent });
    await setWithDoc(it1.id);
    await requestBlockWrite(db, it1.id);
    expect(await block(it1.id)).toBeNull();
  });

  it("a child's change requests the parent's block too, which lists the child", async () => {
    const parent = await issue({ title: "The epic" });
    // A parent is a project root once work is linked to it (projects.ts rootPaths).
    await setWithDoc(parent.id, "Epic stories", "Epic story");
    const child = await issue({ parentKey: parent.key, by: otherAgent, title: "The child" });
    await setWithDoc(child.id, "Plan", "Plan doc");
    await requestBlockWrite(db, child.id);
    expect(await block(child.id)).toBeNull();
    expect((await block(parent.id))?.pendingSince).toBeInstanceOf(Date);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    const text = adfText(jira.writes[0]);
    expect(text).toContain("Child tickets");
    expect(text).toContain(`${child.key} The child`);
  });

  it("a plan's build start (requestBlockWritesForSet) queues the set's issue", async () => {
    const it1 = await issue();
    const { setId } = await setWithDoc(it1.id);
    await requestBlockWritesForSet(db, setId);
    expect((await block(it1.id))?.pendingSince).toBeInstanceOf(Date);
  });

  it("secrets: fake values in a title, a set name and an issue title never reach the body, the comment or lastError", async () => {
    const parent = await issue({ title: `Epic ${FAKE_SECRET}` });
    const it1 = await issue({ title: `Issue ${FAKE_SECRET}`, parentKey: parent.key });
    const { setId } = await setWithDoc(it1.id, "Set", "Doc");
    const alone = await docAlone(it1.id, "Alone");
    // Stored raw on purpose (bypassing the write-time redaction): the writer must redact on its own.
    await renameSet(setId, `Set ${FAKE_SECRET}`);
    await db.document.update({ where: { id: alone }, data: { title: `Alone ${FAKE_SECRET}` } });
    const child = await issue({ title: `Child ${FAKE_SECRET}`, parentKey: it1.key });
    await setWithDoc(child.id, "Child set", "Child doc");

    await requestBlockWrite(db, it1.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    // The issue's block and its parent's (which lists the issue as a child).
    expect(jira.writes).toHaveLength(2);
    const bodies = jira.writes.map(adfText).join("\n");
    expect(bodies).toContain("Part of");
    expect(bodies).toContain("Child tickets");
    expect(bodies).toContain("Alone ");
    expect(bodies).toContain("Set ");
    expect(bodies).not.toContain(FAKE_SECRET);

    // The comment path (a 400 whose message carries the value), then a failure whose message carries it.
    jira.description = null;
    await db.issueDocumentsBlock.update({ where: { workItemId: it1.id }, data: { lastHash: null } });
    jira.failSet.push(new IssueTrackerError("tracker_invalid_request", `bad ${FAKE_SECRET}`, 400));
    await requestBlockWrite(db, it1.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(jira.comments).toHaveLength(1);
    expect(jira.comments[0].markdown).toContain("Alone ");
    expect(jira.comments[0].markdown).not.toContain(FAKE_SECRET);

    const failing = async () => {
      throw new IssueTrackerError("tracker_api_error", `oops ${FAKE_SECRET}`, 503);
    };
    jira.editComment = failing;
    await renameSet(setId, `Set 2 ${FAKE_SECRET}`);
    await requestBlockWrite(db, it1.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    const row = await block(it1.id);
    expect(row?.lastError).toBe("tracker_api_error 503");
    expect(JSON.stringify(row)).not.toContain(FAKE_SECRET);
    await db.issueDocumentsBlock.updateMany({ where: { agentId }, data: { pendingSince: null, nextAttemptAt: null } });

    // GitHub: the body and the comment.
    const g = await issue({ provider: "github" });
    const gs = await setWithDoc(g.id, "GH set", "GH doc");
    await renameSet(gs.setId, `GH set ${FAKE_SECRET}`);
    await requestBlockWrite(db, g.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(gh.writes).toHaveLength(1);
    expect(gh.body).toContain("GH set");
    expect(gh.body).not.toContain(FAKE_SECRET);
    const g2 = await issue({ provider: "github" });
    const g2s = await setWithDoc(g2.id, "GH set 2", "GH doc 2");
    await renameSet(g2s.setId, `GH set 2 ${FAKE_SECRET}`);
    gh.fail.push("refused");
    await requestBlockWrite(db, g2.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0].body).toContain("GH set 2");
    expect(gh.comments[0].body).not.toContain(FAKE_SECRET);
  });

  it("GitHub: written between the markers, person text kept", async () => {
    const g = await issue({ provider: "github" });
    await setWithDoc(g.id, "GH stories", "GH story");
    await requestBlockWrite(db, g.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(gh.body.startsWith("Person text\n\n---\n")).toBe(true);
    expect(gh.body).toContain(GITHUB_START);
    expect(gh.body).toContain(GITHUB_END);
    expect(gh.body).toContain("GH stories");
    expect(gh.body).toContain("Delete this block to stop it.");
    expect((await block(g.id))?.mode).toBe("body");
  });

  it("GitHub: a removed block stops it, as on Jira", async () => {
    const g = await issue({ provider: "github" });
    const { setId } = await setWithDoc(g.id);
    await requestBlockWrite(db, g.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    gh.body = "Person text only";
    await renameSet(setId, "Renamed");
    await requestBlockWrite(db, g.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(gh.writes).toHaveLength(1);
    expect((await block(g.id))?.blockRemovedAt).toBeInstanceOf(Date);
  });

  it("GitHub: a rate-limited 403 backs off and stays in body mode", async () => {
    const g = await issue({ provider: "github" });
    await setWithDoc(g.id);
    gh.fail.push(new ReviewHostError("host_api_error", "github_rate_limited"));
    await requestBlockWrite(db, g.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(gh.comments).toHaveLength(0);
    expect(await block(g.id)).toMatchObject({ mode: "body", attempts: 1, lastError: "github_rate_limited" });
  });

  it("GitHub: refused, or a host without replaceIssueSection, keeps the list in a comment edited in place", async () => {
    withSection = false;
    const g = await issue({ provider: "github" });
    const { setId } = await setWithDoc(g.id, "First", "First doc");
    await requestBlockWrite(db, g.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0].body.startsWith(`${BLOCK_FALLBACK_LINE}\n\n### Wardby documents`)).toBe(true);
    expect(await block(g.id)).toMatchObject({ mode: "comment", commentId: "g1" });
    await renameSet(setId, "Second");
    await requestBlockWrite(db, g.id);
    await drain(later(BLOCK_COMBINE_MS + 1000));
    expect(gh.comments).toHaveLength(1);
    expect(gh.edits).toEqual([{ id: "g1", body: expect.stringContaining("Second") }]);
  });

  it("the flag turned off after the request: the drain writes nothing", async () => {
    const it1 = await issue();
    await setWithDoc(it1.id);
    await requestBlockWrite(db, it1.id);
    await db.agentIssueProject.updateMany({
      where: { agentId, projectKey: project },
      data: { issueDocumentsBlock: false },
    });
    try {
      await drain(later(BLOCK_COMBINE_MS + 1000));
      expect(jira.writes).toHaveLength(0);
      expect((await block(it1.id))?.nextAttemptAt).toBeNull();
    } finally {
      await db.agentIssueProject.updateMany({
        where: { agentId, projectKey: project },
        data: { issueDocumentsBlock: true },
      });
    }
  });
});
