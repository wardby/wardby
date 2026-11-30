/**
 * Built-in `set_run_badge` tool: a native agent labels its own run with a short key/value badge
 * (for example repository: owner/name), shown with the run in the admin UI and get_run. The value
 * passes the secret write guard before it is stored, so every read surface carries checked text.
 * Never throws: failures are JSON error results, like memory-tools.ts.
 */
import { z } from "zod";
import type { PrismaClient } from "#prisma";
import type { LoadedTool } from "../providers/engine/types.js";
import { SecretCheckUnavailableError, SecretInValueError, type SecretWriteGuard } from "./secret-guard.js";

export const RUN_BADGE_TOOL_NAME = "set_run_badge";
export const RUN_BADGE_MAX_PER_RUN = 10;
export const RUN_BADGE_VALUE_MAX_CHARS = 200;
export const RUN_BADGE_KEY = /^[a-z0-9][a-z0-9_.-]{0,39}$/;

/** A runs filter `key`, `key=value` or `key:value` (as the UI chip shows it); null when malformed. */
export function parseRunBadgeFilter(text: string): { key: string; value?: string } | null {
  const at = text.search(/[=:]/);
  const key = (at < 0 ? text : text.slice(0, at)).trim().toLowerCase();
  if (!RUN_BADGE_KEY.test(key)) return null;
  if (at < 0) return { key };
  const value = text.slice(at + 1).trim();
  return value && value.length <= RUN_BADGE_VALUE_MAX_CHARS ? { key, value } : null;
}

export const RUN_BADGE_TOOL_DEF: LoadedTool = {
  name: RUN_BADGE_TOOL_NAME,
  description:
    "Labels this run with a short badge shown with the run to people (for example key repository, value owner/name). " +
    `Setting a key again replaces its value. Key: lowercase letters, digits, _ . - (up to 40). Value: one line, up to ${RUN_BADGE_VALUE_MAX_CHARS} characters. At most ${RUN_BADGE_MAX_PER_RUN} badges per run. Never put a secret in a badge.`,
  jsonSchema: {
    type: "object",
    properties: { key: { type: "string" }, value: { type: "string" } },
    required: ["key", "value"],
    additionalProperties: false,
  },
};

const Args = z
  .object({
    key: z.string().regex(RUN_BADGE_KEY, "must be 1-40 of a-z 0-9 _ . - starting with a letter or digit"),
    value: z
      .string()
      .min(1)
      .max(RUN_BADGE_VALUE_MAX_CHARS)
      .refine((v) => !/\p{Cc}/u.test(v), "must be one line with no control characters"),
  })
  .strict();

export interface RunBadgeToolContext {
  db: Pick<PrismaClient, "runBadge">;
  runId: string;
  agentId: string;
  guard: SecretWriteGuard;
}

export async function handleRunBadgeTool(argsJson: string, ctx: RunBadgeToolContext): Promise<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(argsJson || "{}");
  } catch (err) {
    return JSON.stringify({
      error: "invalid_arguments_json",
      message: err instanceof Error ? err.message : String(err),
    });
  }
  try {
    const { key, value } = Args.parse(parsed);
    await ctx.guard.assertNoSecrets(ctx.agentId, [key, value]);
    const { runId } = ctx;
    const existing = await ctx.db.runBadge.findUnique({ where: { runId_key: { runId, key } }, select: { key: true } });
    // shortcut: read-then-write count, parallel calls in one turn can overshoot; move to a locked insert if that matters
    if (!existing && (await ctx.db.runBadge.count({ where: { runId } })) >= RUN_BADGE_MAX_PER_RUN) {
      return JSON.stringify({
        error: "run_badge_limit",
        message: `this run already has ${RUN_BADGE_MAX_PER_RUN} badges; set an existing key instead`,
      });
    }
    await ctx.db.runBadge.upsert({
      where: { runId_key: { runId, key } },
      create: { runId, key, value },
      update: { value },
    });
    return JSON.stringify({ ok: true });
  } catch (err) {
    if (err instanceof z.ZodError) {
      return JSON.stringify({
        error: "validation_failed",
        message: err.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "),
      });
    }
    if (err instanceof SecretInValueError) {
      return JSON.stringify({ error: err.code, message: err.message, secretNames: err.secretNames });
    }
    if (err instanceof SecretCheckUnavailableError) {
      return JSON.stringify({ error: err.code, message: err.message });
    }
    // Never echo the error text: a database error could quote the value.
    return JSON.stringify({ error: "run_badge_error", message: "the badge could not be stored; try again" });
  }
}
