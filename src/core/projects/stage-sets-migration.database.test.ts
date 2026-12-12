/**
 * The data-moving migrations of the stored-projects fixes, replayed on a scratch schema against real PostgreSQL:
 *
 * - 20261231000021_stage_sets_and_updates puts every stage stored with only a current document into a set: a
 *   document in no set gets a set of its own (its issue links and router jobs move to it), a document already in a
 *   set no stage uses brings that set, and a document in a set another stage uses is left as it was. Its backfill
 *   steps run again change nothing.
 * - 20261231000022_document_review_marks fills each document's newest review event time and latest force approval.
 *
 * Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const MIGRATIONS = join(process.cwd(), "prisma", "migrations");
const STAGE_SETS = "20261231000021_stage_sets_and_updates";
const REVIEW_MARKS = "20261231000022_document_review_marks";
const sqlOf = (name: string) => readFileSync(join(MIGRATIONS, name, "migration.sql"), "utf8");
const before = (name: string) =>
  readdirSync(MIGRATIONS)
    .filter((n) => /^\d{14}_/.test(n) && n < name)
    .sort();

describe.skipIf(!process.env.DATABASE_URL)("stage sets and review marks migrations (scratch schema)", () => {
  const schema = `stage_sets_${randomUUID().replace(/-/g, "")}`;
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  const q = async <T extends pg.QueryResultRow>(sql: string) => (await client.query<T>(sql)).rows;

  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    for (const name of before(STAGE_SETS)) await client.query(sqlOf(name));
  }, 120_000);
  afterAll(async () => {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });

  it("gives every lone stage a set, moving its document's links and jobs; a rerun changes nothing", async () => {
    await client.query(`
      INSERT INTO "Principal" ("id", "subject") VALUES ('alice', 'sub-alice');
      INSERT INTO "Agent" ("id", "name", "systemPrompt", "model", "budgetUsd", "updatedAt", "ownerId") VALUES
        ('writer', 'writer', 'x', 'm', 1, now(), 'alice'),
        ('router', 'router', 'x', 'm', 1, now(), 'alice'),
        ('doc-router', 'doc-router', 'x', 'm', 1, now(), 'alice');
      INSERT INTO "Project" ("id", "ownerId", "triggerKind", "routerAgentId", "updatedAt") VALUES
        ('p-routed', 'alice', 'document', 'router', now()),
        ('p-plain', 'alice', 'document', NULL, now());
      -- A: in no set, with an issue link and a router job. B: in no set, no title, a project with no router.
      -- C: already in a set no stage uses. D: in a set another stage (E) uses.
      INSERT INTO "DocumentSet" ("id", "agentId", "ownerId", "name", "updatedAt") VALUES
        ('set-free', 'writer', 'alice', 'Free', now()),
        ('set-taken', 'writer', 'alice', 'Taken', now());
      INSERT INTO "Document" ("id", "ownerId", "agentId", "title", "routerAgentId", "setId", "updatedAt") VALUES
        ('doc-a', 'alice', 'writer', 'Brief', NULL, NULL, now()),
        ('doc-b', 'alice', 'writer', '', 'doc-router', NULL, now()),
        ('doc-c', 'alice', 'writer', 'In a free set', NULL, 'set-free', now()),
        ('doc-d', 'alice', 'writer', 'In a taken set', NULL, 'set-taken', now());
      INSERT INTO "Stage" ("id", "projectId", "position", "label", "setId", "currentDocumentId", "updatedAt") VALUES
        ('st-a', 'p-routed', 0, 'Brief', NULL, 'doc-a', now()),
        ('st-b', 'p-plain', 0, 'Untitled', NULL, 'doc-b', now()),
        ('st-c', 'p-routed', 1, 'Free', NULL, 'doc-c', now()),
        ('st-d', 'p-plain', 1, 'Taken', NULL, 'doc-d', now()),
        ('st-e', 'p-plain', 2, 'Taken', 'set-taken', NULL, now());
      INSERT INTO "WorkItem" ("id", "provider", "scopeKey", "key", "updatedAt") VALUES
        ('wi-1', 'jira', 'scope', 'KEY-1', now());
      INSERT INTO "WorkIssueLink" ("id", "workItemId", "source", "documentId") VALUES
        ('link-a', 'wi-1', 'manual', 'doc-a');
      INSERT INTO "ReviewJob" ("id", "reviewEventId", "routerAgentId", "documentId", "outcome", "updatedAt") VALUES
        ('job-a', 'ev-a', 'router', 'doc-a', 'started', now());
    `);
    await client.query(sqlOf(STAGE_SETS));

    const stages = await q<{ id: string; setId: string | null }>(`SELECT "id", "setId" FROM "Stage" ORDER BY "id"`);
    expect(stages).toEqual([
      { id: "st-a", setId: "stageset_st-a" },
      { id: "st-b", setId: "stageset_st-b" },
      { id: "st-c", setId: "set-free" },
      { id: "st-d", setId: null },
      { id: "st-e", setId: "set-taken" },
    ]);
    expect(
      await q(`SELECT "id", "agentId", "ownerId", "name", "routerAgentId" FROM "DocumentSet" ORDER BY "id"`),
    ).toEqual([
      { id: "set-free", agentId: "writer", ownerId: "alice", name: "Free", routerAgentId: null },
      { id: "set-taken", agentId: "writer", ownerId: "alice", name: "Taken", routerAgentId: null },
      // Named after the document, with the project's router, else the document's.
      { id: "stageset_st-a", agentId: "writer", ownerId: "alice", name: "Brief", routerAgentId: "router" },
      { id: "stageset_st-b", agentId: "writer", ownerId: "alice", name: "Untitled", routerAgentId: "doc-router" },
    ]);
    expect(await q(`SELECT "id", "setId" FROM "Document" ORDER BY "id"`)).toEqual([
      { id: "doc-a", setId: "stageset_st-a" },
      { id: "doc-b", setId: "stageset_st-b" },
      { id: "doc-c", setId: "set-free" },
      { id: "doc-d", setId: "set-taken" },
    ]);
    expect(await q(`SELECT "setId", "documentId" FROM "WorkIssueLink"`)).toEqual([
      { setId: "stageset_st-a", documentId: null },
    ]);
    expect(await q(`SELECT "setId", "documentId" FROM "ReviewJob"`)).toEqual([
      { setId: "stageset_st-a", documentId: null },
    ]);

    // The backfill steps (everything before the new columns) run again: nothing changes.
    const snapshot = async () => [
      await q(`SELECT * FROM "Stage" ORDER BY "id"`),
      await q(`SELECT * FROM "DocumentSet" ORDER BY "id"`),
      await q(`SELECT "id", "setId" FROM "Document" ORDER BY "id"`),
      await q(`SELECT * FROM "WorkIssueLink" ORDER BY "id"`),
      await q(`SELECT * FROM "ReviewJob" ORDER BY "id"`),
    ];
    const once = await snapshot();
    const backfill = sqlOf(STAGE_SETS).split("-- When the owner last reopened")[0];
    expect(backfill).toContain("6. The stage points at its set.");
    await client.query(backfill);
    expect(await snapshot()).toEqual(once);
  });

  it("fills each document's newest review event time and its latest force approval", async () => {
    await client.query(`
      INSERT INTO "Principal" ("id", "subject") VALUES ('bob', 'sub-bob');
      INSERT INTO "Document" ("id", "ownerId", "title", "updatedAt") VALUES
        ('rm-1', 'bob', 'Forced twice', now()), ('rm-2', 'bob', 'Never forced', now()), ('rm-3', 'bob', 'Quiet', now());
      INSERT INTO "DocumentReviewEvent" ("id", "documentId", "kind", "fromState", "toState", "versionNumber", "createdAt") VALUES
        ('e1', 'rm-1', 'submitted', 'draft', 'in_review', 1, '2026-01-01 00:00:01'),
        ('e2', 'rm-1', 'force_approved', 'in_review', 'approved', 1, '2026-01-01 00:00:02'),
        ('e3', 'rm-1', 'reopened', 'approved', 'in_review', 2, '2026-01-01 00:00:03'),
        ('e4', 'rm-1', 'force_approved', 'in_review', 'approved', 2, '2026-01-01 00:00:04'),
        ('e5', 'rm-1', 'changes_requested', 'approved', 'changes_requested', 2, '2026-01-01 00:00:05'),
        ('e6', 'rm-2', 'submitted', 'draft', 'in_review', 1, '2026-01-02 00:00:00');
    `);
    await client.query(sqlOf(REVIEW_MARKS));
    // Times as text, in SQL: the columns have no time zone, and the driver would read them as local time.
    const rows = await q<{ id: string; last: string | null; version: number | null; forced: string | null }>(
      `SELECT "id", to_char("lastReviewEventAt", 'YYYY-MM-DD"T"HH24:MI:SS') AS "last",
              "forceApprovedVersion" AS "version", to_char("forceApprovedAt", 'YYYY-MM-DD"T"HH24:MI:SS') AS "forced"
       FROM "Document" WHERE "id" LIKE 'rm-%' ORDER BY "id"`,
    );
    expect(rows.map((r) => [r.id, r.last, r.version, r.forced])).toEqual([
      ["rm-1", "2026-01-01T00:00:05", 2, "2026-01-01T00:00:04"],
      ["rm-2", "2026-01-02T00:00:00", null, null],
      ["rm-3", null, null, null],
    ]);
  });
});
