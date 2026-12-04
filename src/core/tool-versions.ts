/**
 * A tool's history (#707): an append-only ToolVersion row per distinct stored form of a tool
 * (description, paramsZod, code, timeoutMs, requires, probe), the highest number always equal to the
 * live Tool row.
 *
 * A version is copied from the Tool row by SQL in the caller's transaction (recordToolVersion), so the
 * snapshot is exactly what was written, and its hash is one SQL expression shared with the backfill
 * migration (prisma/migrations/20261231000011_tool_versions). A write that leaves the six fields as they
 * were records nothing. At most TOOL_VERSIONS_KEPT versions are kept per tool; the oldest go first.
 *
 * Output: a snapshot's code and paramsZod are output only to whoever may read the live tool's code
 * (the MCP layer decides; see mcp/tools/tool-versions.ts). Tool code holds no secret values of its own
 * (secrets reach a tool only at run time, by grant), so it is output raw there, as list_tools and
 * update_tool output Tool.code now. list returns metadata only.
 */
import type { PrismaClient, ToolVersion } from "#prisma";

type RawDb = Pick<PrismaClient, "$executeRaw">;
type Db = Pick<PrismaClient, "toolVersion">;

/** Versions kept per tool; recording one more drops the oldest. */
export const TOOL_VERSIONS_KEPT = 100;
export const DEFAULT_TOOL_VERSIONS_PAGE = 50;
export const MAX_TOOL_VERSIONS_PAGE = TOOL_VERSIONS_KEPT;

export type ToolVersionVia = "create" | "update" | "restore" | "import" | "cli" | "backfill";

/** The six versioned fields, in the order the hash covers them. */
export const TOOL_VERSION_FIELDS = ["description", "paramsZod", "code", "timeoutMs", "requires", "probe"] as const;
export type ToolVersionField = (typeof TOOL_VERSION_FIELDS)[number];

/**
 * Records the tool's live form as the next version unless it equals the latest one. Run it in the same
 * transaction as the Tool write it follows. Returns whether a version was written.
 */
export async function recordToolVersion(
  db: RawDb,
  input: { toolId: string; via: ToolVersionVia; createdById?: string | null; summary?: string | null },
): Promise<boolean> {
  const inserted = await db.$executeRaw`
    INSERT INTO "ToolVersion" ("id", "toolId", "number", "description", "paramsZod", "code", "timeoutMs",
                               "requires", "probe", "contentHash", "via", "createdById", "summary")
    SELECT gen_random_uuid()::text, t."id",
           COALESCE((SELECT max(v."number") FROM "ToolVersion" v WHERE v."toolId" = t."id"), 0) + 1,
           t."description", t."paramsZod", t."code", t."timeoutMs", t."requires", t."probe",
           h."hash", ${input.via}::text, ${input.createdById ?? null}::text, ${input.summary ?? null}::text
    FROM "Tool" t
    CROSS JOIN LATERAL (
      SELECT encode(sha256(convert_to(jsonb_build_array(t."description", t."paramsZod", t."code",
                                                        t."timeoutMs", t."requires", t."probe")::text, 'UTF8')), 'hex') AS "hash"
    ) h
    WHERE t."id" = ${input.toolId}
      AND h."hash" IS DISTINCT FROM (
        SELECT v."contentHash" FROM "ToolVersion" v WHERE v."toolId" = t."id" ORDER BY v."number" DESC LIMIT 1
      )`;
  if (inserted === 0) return false;
  await db.$executeRaw`
    DELETE FROM "ToolVersion"
    WHERE "toolId" = ${input.toolId}
      AND "number" <= (SELECT max("number") FROM "ToolVersion" WHERE "toolId" = ${input.toolId}) - ${TOOL_VERSIONS_KEPT}::int`;
  return true;
}

/** The latest version number of a tool, or null when it has none. */
export async function latestToolVersionNumber(db: Db, toolId: string): Promise<number | null> {
  const row = await db.toolVersion.findFirst({
    where: { toolId },
    orderBy: { number: "desc" },
    select: { number: true },
  });
  return row?.number ?? null;
}

/** The versioned fields that differ between two snapshots (jsonb values compare by content). */
export function changedToolFields(
  before: Pick<ToolVersion, ToolVersionField>,
  after: Pick<ToolVersion, ToolVersionField>,
): ToolVersionField[] {
  return TOOL_VERSION_FIELDS.filter((field) => !sameJson(before[field], after[field]));
}

/** Deep equality of two JSON values, key order ignored (jsonb does not keep it). */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return (a ?? null) === (b ?? null);
  if (typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length === other.length && a.every((value, i) => sameJson(value, other[i]));
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return (
    ka.length === kb.length &&
    ka.every((key) => sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  );
}

/**
 * Metadata only, newest first: number, hash, via, who, summary, when, the code's size and which fields
 * changed from the version before it (null for the oldest kept version, which has none to compare to).
 */
export async function listToolVersions(db: Db, toolId: string, limit = DEFAULT_TOOL_VERSIONS_PAGE) {
  const take = Math.min(Math.max(1, limit), MAX_TOOL_VERSIONS_PAGE);
  // One more than the page, so the last listed version has a predecessor to compare with.
  const rows = await db.toolVersion.findMany({ where: { toolId }, orderBy: { number: "desc" }, take: take + 1 });
  return rows.slice(0, take).map((row, i) => {
    const previous = rows[i + 1];
    return {
      number: row.number,
      contentHash: row.contentHash,
      via: row.via,
      createdById: row.createdById,
      summary: row.summary,
      createdAt: row.createdAt,
      codeChars: row.code.length,
      changed: previous ? changedToolFields(previous, row) : null,
    };
  });
}

/** One version's full snapshot; rejects with tool_version_not_found. */
export async function readToolVersion(db: Db, toolId: string, number: number): Promise<ToolVersion> {
  const row = await db.toolVersion.findUnique({ where: { toolId_number: { toolId, number } } });
  if (!row) throw new Error("tool_version_not_found");
  return row;
}

/**
 * The newest version whose runnable form (code, paramsZod, timeoutMs) equals `tool`'s, for a log line:
 * the version that ran. Null when none matches (pruned, or written since).
 */
export async function versionOfToolForm(
  db: Db,
  tool: { id: string; code: string; paramsZod: string; timeoutMs: number | null },
): Promise<number | null> {
  const row = await db.toolVersion.findFirst({
    where: { toolId: tool.id, code: tool.code, paramsZod: tool.paramsZod, timeoutMs: tool.timeoutMs },
    orderBy: { number: "desc" },
    select: { number: true },
  });
  return row?.number ?? null;
}
