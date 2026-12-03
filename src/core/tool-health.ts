/**
 * Custom tool health (docs/security-deployment.md, "Custom tool health"): a static check that never
 * runs the tool's body. The parameter schema must compile and derive its JSON Schema, the code must
 * parse, and the schema must compile with Zod 4. Stores only when it finished and a fixed code; never
 * error text, so nothing a tool or its schema produces can reach storage, logs or the UI.
 */
import { Prisma, type PrismaClient } from "#prisma";
import type { SecretCipher } from "../providers/secrets/types.js";
import type { safeFetch } from "../sandbox/safe-fetch.js";
import { evalToJson } from "../sandbox/eval-core.js";
import { deriveJsonSchema } from "../sandbox/zod-params.js";
import { startInterval, type IntervalHandle } from "./interval.js";
import { logger } from "./logger.js";
import { healthData } from "./mcp-server-health.js";
import { probeToolCall, type ProbeTool } from "./tool-probe.js";
import { cachedZod4Compatibility } from "./zod3-window.js";

const healthLog = logger.child({ module: "tool-health" });

export type ToolHealthCode =
  | "tool_params_invalid"
  | "tool_code_invalid"
  | "tool_params_zod3"
  | "tool_check_failed"
  // A tool with a probe (src/core/tool-probe.ts): its own call, run with the declared requirements.
  | "tool_probe_failed"
  | "tool_probe_timeout"
  | "tool_requirement_secret_missing"
  | "tool_requirement_host_invalid"
  | "tool_probe_args_invalid";

/** A static result only changes with the tool's text (reset on update) or with Wardby (a restart). */
const STARTED_AT = new Date();

const PROBE_BATCH = 20;
const PROBE_EVERY_MS = 5 * 60_000;
const PROBE_TICK_TIMEOUT_MS = 11 * 60_000;
/**
 * A tool with a probe is re-run on every pass (a dependency can break with no edit), a little under
 * the interval so a check that finished just after the last tick is still due on this one.
 * shortcut: with more than ~PROBE_BATCH probe tools one pass cannot cover them all within the interval; raise the batch then.
 */
const REPROBE_AFTER_MS = PROBE_EVERY_MS - 60_000;

/** Compiles the body as an async function (the code is a string argument, never spliced) without calling it. */
const parseScript = (code: string) =>
  `(async () => { new (async function () {}).constructor("params", ${JSON.stringify(code)}); return JSON.stringify(true); })()`;

/** The first failing check's fixed code, or null when the tool passes. Never throws. */
export async function checkTool(tool: { paramsZod: string; code: string }): Promise<ToolHealthCode | null> {
  try {
    const schema = await deriveJsonSchema(tool.paramsZod);
    if (!schema.ok) return schema.errorKind === "thrown" ? "tool_params_invalid" : "tool_check_failed";
    // No host API installed: no fetch, secrets or datastores.
    const parsed = await evalToJson(parseScript(tool.code), undefined, () => {});
    if (!parsed.ok) return parsed.errorKind === "thrown" ? "tool_code_invalid" : "tool_check_failed";
    const zod4 = await cachedZod4Compatibility(tool.paramsZod);
    return zod4.compatible === false ? "tool_params_zod3" : null;
  } catch {
    return "tool_check_failed";
  }
}

/**
 * One pass: tools never checked, or last checked before this process started, and tools with a probe
 * that were last checked a while ago. Returns how many were checked. Never throws. Without a `cipher`
 * a probe cannot resolve secrets, so probe tools get only the static check.
 */
export async function probeTools(deps: {
  db: PrismaClient;
  batch?: number;
  check?: typeof checkTool;
  cipher?: SecretCipher;
  /** Overrides the sandbox's outbound network call: tests only. */
  fetchImpl?: typeof safeFetch;
  probeCall?: typeof probeToolCall;
}): Promise<number> {
  const check = deps.check ?? checkTool;
  const probeCall = deps.probeCall ?? probeToolCall;
  const rows = await deps.db.tool
    .findMany({
      select: {
        id: true,
        name: true,
        ownerId: true,
        paramsZod: true,
        code: true,
        timeoutMs: true,
        requires: true,
        probe: true,
        healthCheckedAt: true,
        healthError: true,
      },
      where: {
        OR: [
          { healthCheckedAt: null },
          { healthCheckedAt: { lt: STARTED_AT } },
          ...(deps.cipher
            ? [{ probe: { not: Prisma.DbNull }, healthCheckedAt: { lt: new Date(Date.now() - REPROBE_AFTER_MS) } }]
            : []),
        ],
      },
      orderBy: [{ healthCheckedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
      take: deps.batch ?? PROBE_BATCH,
    })
    .catch((err: unknown) => {
      healthLog.warn({ code: (err as { code?: unknown }).code }, "Tool health pass could not list tools");
      return [];
    });
  // A tool someone else may use gets only org-wide secrets in its probe (what a consumer gets).
  const probeIds = deps.cipher ? rows.filter((row) => row.probe !== null).map((row) => row.id) : [];
  const sharedIds = new Set(
    probeIds.length > 0
      ? (
          await deps.db.resourceGrant
            .findMany({ where: { resourceType: "tool", resourceId: { in: probeIds } }, select: { resourceId: true } })
            .catch(() => [])
        ).map((grant) => grant.resourceId)
      : [],
  );
  let checked = 0;
  for (const row of rows) {
    let code = await check(row);
    // A static failure wins: a tool that does not parse is not worth running.
    if (code === null && deps.cipher && row.probe !== null) {
      const tool: ProbeTool = row;
      code = await probeCall(tool, {
        db: deps.db,
        cipher: deps.cipher,
        shared: row.ownerId === null || sharedIds.has(row.id),
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      });
    }
    try {
      // The text and the declaration in the where: a tool edited (or deleted) mid-check is a no-op, rechecked next pass.
      const { count } = await deps.db.tool.updateMany({
        where: {
          id: row.id,
          code: row.code,
          paramsZod: row.paramsZod,
          requires: { equals: row.requires ?? Prisma.DbNull },
          probe: { equals: row.probe ?? Prisma.DbNull },
        },
        data: healthData(code),
      });
      if (count === 0) continue;
      checked++;
    } catch {
      healthLog.warn({ toolId: row.id }, "Tool health not saved");
      continue;
    }
    if (row.healthCheckedAt === null || code !== row.healthError) {
      healthLog.info(
        { event: "tool.health", toolId: row.id, status: code ? "failing" : "healthy", code },
        "Tool health changed",
      );
    }
  }
  return checked;
}

/** The check's own loop (serve.ts, cli scheduler): from the scheduler leader only. */
export function startToolHealthLoop(deps: { isLeader: () => boolean; probe: () => Promise<number> }): IntervalHandle {
  return startInterval({
    name: "tool-health",
    everyMs: PROBE_EVERY_MS,
    timeoutMs: PROBE_TICK_TIMEOUT_MS,
    tick: async () => {
      if (!deps.isLeader()) return;
      await deps.probe();
    },
  });
}
