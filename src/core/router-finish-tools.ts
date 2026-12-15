/**
 * Built-in router tools for a router's own word on its project (docs/states.md "How a router finishes";
 * projects/router-finish.ts): project_done for every native router, project_waiting for a router whose finish is
 * explicit. Never throws: failures are JSON error results with fixed messages (never an argument value).
 */
import { z } from "zod";
import type { PrismaClient } from "#prisma";
import type { LoadedTool } from "../providers/engine/types.js";
import { MAX_ROUTER_REASON_CHARS, routerProjectDone, routerProjectWaiting } from "./projects/router-finish.js";
import { PROJECT_DONE_TOOL_NAME, PROJECT_WAITING_TOOL_NAME } from "./router-finish-names.js";
import { logger } from "./logger.js";

const log = logger.child({ module: "router-finish-tools" });

const reasonSchema = {
  type: "string",
  maxLength: MAX_ROUTER_REASON_CHARS,
  description: "One or two lines a person reads in the project's history. Never put a secret in it.",
};

export const PROJECT_DONE_TOOL_DEF: LoadedTool = {
  name: PROJECT_DONE_TOOL_NAME,
  description:
    "Says the project this run works for is done: its newest stage reads Last stage done and the project closes, with your reason in its history. Call it only when the work is finished, never to wait. Refused project_done_not_approved unless the newest stage is approved, project_not_open when the project is not open, and document_review_forbidden unless you are the project's router.",
  jsonSchema: {
    type: "object",
    properties: { reason: { ...reasonSchema, description: `Why the work is done. ${reasonSchema.description}` } },
    required: ["reason"],
    additionalProperties: false,
  },
};

export const PROJECT_WAITING_TOOL_DEF: LoadedTool = {
  name: PROJECT_WAITING_TOOL_NAME,
  description:
    "Says what the project is waiting on before its next stage can start (for example 'Kickoff: target user is empty; Q1 and Q2 block Prototype'). Your projects close only through project_done: when this run starts nothing and does not call project_done, the newest stage stays approved and shows 'waiting on: <reason>' to its owner, and the project's history records it. The next review action on the stage brings the work back to you. Calling it again in the same run replaces the reason. Refused project_not_waiting_stage when the newest stage has ended or moved on, and project_not_open when the project is not open.",
  jsonSchema: {
    type: "object",
    properties: {
      reason: { ...reasonSchema, description: `What is not met yet. ${reasonSchema.description}` },
    },
    required: ["reason"],
    additionalProperties: false,
  },
};

/** The router tools a native router is offered, by its finish. */
export function routerFinishToolDefs(agent: { kind: string; router: boolean; routerFinish: string }): LoadedTool[] {
  if (agent.kind !== "native" || !agent.router) return [];
  return agent.routerFinish === "explicit"
    ? [PROJECT_DONE_TOOL_DEF, PROJECT_WAITING_TOOL_DEF]
    : [PROJECT_DONE_TOOL_DEF];
}

const MESSAGES: Record<string, string> = {
  invalid_arguments: "Give reason: a non-empty string of at most 500 characters.",
  project_done_not_approved: "The project's newest stage is not approved, so it cannot be done yet.",
  project_not_open: "The project is not open.",
  project_not_waiting_stage: "The project's newest stage has ended or moved on.",
  router_finish_not_explicit: "This router's projects finish when a run after an approval starts nothing.",
  document_review_forbidden: "Only the project's router may say this, in a run working for the project.",
};

const Args = z.object({ reason: z.string().trim().min(1).max(MAX_ROUTER_REASON_CHARS) }).strict();

type Cipher = Parameters<typeof routerProjectDone>[1];

export async function handleRouterFinishTool(
  name: string,
  argsJson: string,
  ctx: { db: PrismaClient; cipher: Cipher; agentId: string; runId: string },
): Promise<string> {
  const error = (code: string) => JSON.stringify({ error: code, message: MESSAGES[code] ?? "The call failed." });
  let raw: unknown;
  try {
    raw = argsJson.trim() === "" ? {} : JSON.parse(argsJson);
  } catch {
    return error("invalid_arguments");
  }
  const parsed = Args.safeParse(raw);
  if (!parsed.success) return error("invalid_arguments");
  const input = { runId: ctx.runId, agentId: ctx.agentId, reason: parsed.data.reason };
  try {
    if (name === PROJECT_DONE_TOOL_NAME) return JSON.stringify(await routerProjectDone(ctx.db, ctx.cipher, input));
    if (name === PROJECT_WAITING_TOOL_NAME) {
      return JSON.stringify({ ...(await routerProjectWaiting(ctx.db, ctx.cipher, input)), waiting: true });
    }
    return error("unknown_tool");
  } catch (err) {
    const code = err instanceof Error && err.message in MESSAGES ? err.message : "router_tool_failed";
    // The tool name and a fixed code only: never the reason.
    if (code === "router_tool_failed") log.warn({ tool: name, code }, "router finish tool failed");
    return error(code);
  }
}
