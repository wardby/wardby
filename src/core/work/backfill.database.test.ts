/**
 * The work index backfill (data migration 20261231000004_work_index_backfill) against real PostgreSQL, in a scratch
 * schema: every migration before it, then fixture rows, then the backfill, twice. Spec §1: plan sets get a link from
 * their plan's issue; sets and lone documents made by an attributed run get rule 1's link.
 */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const MIGRATIONS = join(process.cwd(), "prisma", "migrations");
const BACKFILL = "20261231000004_work_index_backfill";

function migrationSql(filter: (name: string) => boolean): string[] {
  return readdirSync(MIGRATIONS)
    .filter((name) => /^\d{14}_/.test(name) && filter(name))
    .sort()
    .map((name) => readFileSync(join(MIGRATIONS, name, "migration.sql"), "utf8"));
}

describe.skipIf(!process.env.DATABASE_URL)("work index backfill (scratch schema)", { timeout: 120_000 }, () => {
  const schema = `wi_backfill_${randomUUID().replace(/-/g, "")}`;
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });

  beforeAll(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
  });
  afterAll(async () => {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });

  const links = async () =>
    (
      await client.query(
        `SELECT "workItemId", "setId", "documentId", "source", "createdByRunId", "detachedAt" IS NOT NULL AS "detached"
         FROM "WorkIssueLink" ORDER BY "workItemId", "setId" NULLS LAST, "documentId" NULLS LAST, "detachedAt" NULLS FIRST`,
      )
    ).rows;

  it("links plan sets, attributed runs' sets and lone documents once; a second run inserts nothing", async () => {
    for (const sql of migrationSql((name) => name < BACKFILL)) await client.query(sql);
    await client.query(`
      INSERT INTO "Principal" ("id", "subject") VALUES ('alice', 'sub-alice');
      INSERT INTO "Agent" ("id", "name", "systemPrompt", "model", "budgetUsd", "updatedAt", "ownerId") VALUES
        ('a1', 'writer', 'x', 'm', 1, now(), 'alice');
      INSERT INTO "WorkItem" ("id", "provider", "key", "scopeKey", "updatedAt") VALUES
        ('wi-plan', 'jira', 'PROJ-1', 'PROJ', now()),
        ('wi-run', 'jira', 'PROJ-2', 'PROJ', now()),
        ('wi-gh', 'github', 'your-org/your-repo#5', 'your-org/your-repo', now()),
        ('wi-other', 'jira', 'PROJ-3', 'PROJ', now());
      INSERT INTO "Run" ("id", "agentId") VALUES
        ('r-plan', 'a1'), ('r-native', 'a1'), ('r-created', 'a1'), ('r-none', 'a1'), ('r-doc', 'a1'),
        ('r-doc2', 'a1'), ('r-linked', 'a1'), ('r-tomb', 'a1');
      INSERT INTO "RunAttribution" ("runId", "workItemId", "source") VALUES
        ('r-plan', 'wi-run', 'issue_event'),
        ('r-native', 'wi-run', 'inherited'),
        ('r-created', 'wi-gh', 'created_ticket'),
        ('r-doc', 'wi-run', 'explicit'),
        ('r-linked', 'wi-run', 'issue_event'),
        ('r-tomb', 'wi-run', 'issue_event');
      INSERT INTO "DocumentSet" ("id", "agentId", "ownerId", "name", "createdByRunId", "updatedAt") VALUES
        ('s-plan', 'a1', 'alice', NULL, 'r-plan', now()),
        ('s-plan-unknown', 'a1', 'alice', NULL, 'r-none', now()),
        ('s-plan-noissue', 'a1', 'alice', NULL, 'r-native', now()),
        ('s-native', 'a1', 'alice', 'Stories', 'r-native', now()),
        ('s-created', 'a1', 'alice', 'Tickets', 'r-created', now()),
        ('s-none', 'a1', 'alice', 'Notes', 'r-none', now()),
        ('s-norun', 'a1', 'alice', 'Loose', NULL, now()),
        ('s-linked', 'a1', 'alice', 'Already', 'r-linked', now()),
        ('s-tomb', 'a1', 'alice', 'Detached', 'r-tomb', now());
      INSERT INTO "PlanSet" ("id", "agentId", "repository", "number", "store", "createdByRunId", "issueProvider", "issueKey", "setId", "updatedAt") VALUES
        ('ps1', 'a1', 'o/r', 1, 'wardby', 'r-plan', 'jira', 'PROJ-1', 's-plan', now()),
        ('ps2', 'a1', 'o/r', 2, 'wardby', 'r-none', 'jira', 'NOPE-9', 's-plan-unknown', now()),
        ('ps3', 'a1', 'o/r', 3, 'wardby', 'r-native', NULL, NULL, 's-plan-noissue', now());
      INSERT INTO "Document" ("id", "title", "ownerId", "setId", "updatedAt") VALUES
        ('d-lone', 'lone', 'alice', NULL, now()),
        ('d-lone-later', 'later run', 'alice', NULL, now()),
        ('d-lone-noattr', 'no attribution', 'alice', NULL, now()),
        ('d-in-set', 'in a set', 'alice', 's-none', now()),
        ('d-lone-linked', 'already linked', 'alice', NULL, now());
      INSERT INTO "DocumentVersion" ("id", "documentId", "number", "contentHash", "via", "runId") VALUES
        ('v1', 'd-lone', 1, 'h', 'agent', 'r-doc'),
        ('v2', 'd-lone', 2, 'h', 'agent', 'r-none'),
        ('v3', 'd-lone-later', 1, 'h', 'editor', NULL),
        ('v4', 'd-lone-later', 2, 'h', 'agent', 'r-doc2'),
        ('v5', 'd-lone-noattr', 1, 'h', 'agent', 'r-none'),
        ('v6', 'd-in-set', 1, 'h', 'agent', 'r-doc'),
        ('v7', 'd-lone-linked', 1, 'h', 'agent', 'r-doc');
      -- Already linked by hand to another issue (live): the backfill adds nothing for them.
      INSERT INTO "WorkIssueLink" ("id", "workItemId", "setId", "documentId", "source") VALUES
        ('l-set', 'wi-other', 's-linked', NULL, 'person'),
        ('l-doc', 'wi-other', NULL, 'd-lone-linked', 'person');
      -- A person detached the run's issue from this set: the tombstone stays and nothing is re-linked.
      INSERT INTO "WorkIssueLink" ("id", "workItemId", "setId", "documentId", "source", "detachedAt") VALUES
        ('l-tomb', 'wi-run', 's-tomb', NULL, 'run', now());
    `);

    const [backfill] = migrationSql((name) => name === BACKFILL);
    expect(backfill).toBeDefined();
    await client.query(backfill);
    const first = await links();
    expect(first).toEqual([
      {
        workItemId: "wi-gh",
        setId: "s-created",
        documentId: null,
        source: "run",
        createdByRunId: "r-created",
        detached: false,
      },
      {
        workItemId: "wi-other",
        setId: "s-linked",
        documentId: null,
        source: "person",
        createdByRunId: null,
        detached: false,
      },
      {
        workItemId: "wi-other",
        setId: null,
        documentId: "d-lone-linked",
        source: "person",
        createdByRunId: null,
        detached: false,
      },
      {
        workItemId: "wi-plan",
        setId: "s-plan",
        documentId: null,
        source: "run",
        createdByRunId: "r-plan",
        detached: false,
      },
      {
        workItemId: "wi-run",
        setId: "s-native",
        documentId: null,
        source: "run",
        createdByRunId: "r-native",
        detached: false,
      },
      // A plan set whose plan names no issue falls back to its creating run's attribution (rule 1).
      {
        workItemId: "wi-run",
        setId: "s-plan-noissue",
        documentId: null,
        source: "run",
        createdByRunId: "r-native",
        detached: false,
      },
      { workItemId: "wi-run", setId: "s-tomb", documentId: null, source: "run", createdByRunId: null, detached: true },
      {
        workItemId: "wi-run",
        setId: null,
        documentId: "d-lone",
        source: "run",
        createdByRunId: "r-doc",
        detached: false,
      },
    ]);
    // Plan set s-plan's own issue won over its creating run's attribution (at most one live link per set).
    expect(first.filter((l) => l.setId === "s-plan")).toHaveLength(1);

    await client.query(backfill);
    expect(await links()).toEqual(first);
    // No block writes are requested by the backfill.
    expect((await client.query(`SELECT count(*)::int AS n FROM "IssueDocumentsBlock"`)).rows[0].n).toBe(0);
  });
});
