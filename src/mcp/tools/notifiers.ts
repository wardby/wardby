/**
 * Notifier agents over MCP (docs/event-subscriptions.md, "Notifier agents"): create_notifier_agent makes one from the
 * starter template; update_notifier changes when its batches go out and starts it again after its budget ran out.
 * Events reach it through subscribe with deliverTo { type: "agent" } (event-subscriptions.ts).
 */
import type { PrismaClient } from "#prisma";
import { McpError } from "../errors.js";
import type { McpRequestContext } from "../context.js";
import type { WardbyMcpServer } from "../server.js";
import { OWNER_ID_PROP, ownsAgent, resolveCreateOwner } from "../auth/access.js";
import { recordPromptVersion } from "../../core/agent-prompt-versions.js";
import { liveAgentWhere } from "../../core/live-agent.js";
import { assertAgentModelAvailable } from "../../core/run-pricing.js";
import {
  MAX_AT_TIMES,
  MAX_EVERY_MINUTES,
  MIN_EVERY_MINUTES,
  DEFAULT_EVERY_MINUTES,
  batchingView,
  checkBatching,
} from "../../core/notifier/settings.js";
import {
  NOTIFIER_DEFAULT_BUDGET_USD,
  NOTIFIER_MAX_TURNS,
  NOTIFIER_MODELS,
  NOTIFIER_TIMEOUT_SEC,
  notifierPrompt,
} from "../../core/notifier/template.js";
import { textResult } from "./text-result.js";

const invalid = (detail: string) =>
  new McpError(400, `notifier_invalid: ${detail} See help article errors/notifier-invalid.`);

const MAX_BUDGET_USD = 5;
const MAX_PREFERENCES_CHARS = 4000;

/** The cheapest starter model this server can run, or a refusal naming them. */
function pickModel(ctx: McpRequestContext): string {
  for (const model of NOTIFIER_MODELS) {
    try {
      assertAgentModelAvailable(model, ctx.providers.llm);
      return model;
    } catch {
      // try the next one
    }
  }
  throw invalid(
    `none of the starter models (${NOTIFIER_MODELS.join(", ")}) is available on this server; pass model with one that is (list_models).`,
  );
}

/** How a notifier shows to its owner. Never event text or messages. */
export async function notifierView(db: Pick<PrismaClient, "agentNotifier" | "notifierEvent">, agentId: string) {
  const n = await db.agentNotifier.findUnique({ where: { agentId } });
  if (!n) return null;
  const waiting = await db.notifierEvent.count({ where: { agentId, state: "pending" } });
  return {
    batching: batchingView(n),
    lastBatchAt: n.lastBatchAt.toISOString(),
    stopped: n.stoppedAt !== null,
    ...(n.stoppedAt ? { stoppedAt: n.stoppedAt.toISOString() } : {}),
    waiting,
  };
}

interface CreateArgs {
  name: string;
  ownerId?: string;
  preferences?: string;
  model?: string;
  budgetUsd?: number;
  everyMinutes?: number;
  at?: string[];
  timezone?: string;
}

const BATCHING_PROPS = {
  everyMinutes: {
    type: "integer",
    minimum: MIN_EVERY_MINUTES,
    maximum: MAX_EVERY_MINUTES,
    description: `Send a batch every this many minutes (default ${DEFAULT_EVERY_MINUTES}). Not with at.`,
  },
  at: {
    type: "array",
    items: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" },
    minItems: 1,
    maxItems: MAX_AT_TIMES,
    description:
      'Send batches only at these times of day, 24-hour "HH:MM" in the agent\'s timezone. Not with everyMinutes.',
  },
  timezone: { type: "string", description: 'The timezone for at, for example "Europe/London" (default UTC).' },
} as const;

function checkTimezone(timezone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw invalid(`"${timezone}" is not a timezone (for example "Europe/London").`);
  }
}

async function createNotifier(ctx: McpRequestContext, args: CreateArgs) {
  const ownerId = await resolveCreateOwner(ctx, args.ownerId);
  const batching = checkBatching(args);
  if (typeof batching === "string") throw invalid(batching);
  const timezone = args.timezone ?? "UTC";
  checkTimezone(timezone);
  if ((args.preferences ?? "").length > MAX_PREFERENCES_CHARS) {
    throw invalid(`preferences can be at most ${MAX_PREFERENCES_CHARS} characters.`);
  }
  const budgetUsd = args.budgetUsd ?? NOTIFIER_DEFAULT_BUDGET_USD;
  if (!(budgetUsd > 0 && budgetUsd <= MAX_BUDGET_USD)) {
    throw invalid(`budgetUsd is per batch run: more than 0 and at most ${MAX_BUDGET_USD}.`);
  }
  let model: string;
  if (args.model) {
    try {
      assertAgentModelAvailable(args.model, ctx.providers.llm);
    } catch {
      throw invalid(`model "${args.model}" is not available on this server (list_models).`);
    }
    model = args.model;
  } else {
    model = pickModel(ctx);
  }
  const agent = await ctx.db.$transaction(async (tx) => {
    const created = await tx.agent.create({
      data: {
        name: args.name,
        description: "Notifier agent: reads subscribed events in batches and messages its owner.",
        systemPrompt: notifierPrompt(args.preferences),
        model,
        budgetUsd,
        maxTurns: NOTIFIER_MAX_TURNS,
        timeoutSec: NOTIFIER_TIMEOUT_SEC,
        timezone,
        ownerId,
      },
    });
    await tx.agentNotifier.create({
      data: { agentId: created.id, everyMinutes: batching.everyMinutes, at: batching.at },
    });
    await recordPromptVersion(tx, {
      agentId: created.id,
      systemPrompt: created.systemPrompt,
      via: "create",
      createdById: ctx.principal.id,
    });
    return created;
  });
  return {
    agent: { id: agent.id, name: agent.name, model, budgetUsd, timezone },
    notifier: await notifierView(ctx.db, agent.id),
    next:
      "Send it events with subscribe, deliverTo { type: 'agent', agent: '" +
      agent.id +
      "' }. Mark alerts that must always reach you with alwaysTellMe. Edit its preferences with update_agent (systemPrompt).",
  };
}

interface UpdateArgs {
  agent: string;
  everyMinutes?: number;
  at?: string[];
  timezone?: string;
}

async function updateNotifier(ctx: McpRequestContext, args: UpdateArgs) {
  const agent = await ctx.db.agent.findFirst({
    where: liveAgentWhere({ OR: [{ id: args.agent }, { name: args.agent }] }),
    select: { id: true, name: true, ownerId: true, timezone: true, notifier: true },
  });
  if (!agent || !ownsAgent(ctx, agent)) throw invalid(`"${args.agent}" is not an agent you own.`);
  if (!agent.notifier) throw invalid(`"${agent.name}" is not a notifier agent; make one with create_notifier_agent.`);
  const changing = args.everyMinutes !== undefined || args.at !== undefined;
  const batching = changing
    ? checkBatching(args)
    : { everyMinutes: agent.notifier.everyMinutes, at: agent.notifier.at };
  if (typeof batching === "string") throw invalid(batching);
  if (args.timezone !== undefined) checkTimezone(args.timezone);
  const now = new Date();
  await ctx.db.$transaction(async (tx) => {
    if (args.timezone !== undefined && args.timezone !== agent.timezone) {
      await tx.agent.updateMany({ where: liveAgentWhere({ id: agent.id }), data: { timezone: args.timezone } });
    }
    await tx.agentNotifier.update({
      where: { agentId: agent.id },
      // Any update starts a stopped notifier again; changed batching counts from now.
      data: {
        everyMinutes: batching.everyMinutes,
        at: batching.at,
        stoppedAt: null,
        lastRunId: null,
        ...(changing || agent.notifier?.stoppedAt ? { lastBatchAt: now } : {}),
      },
    });
  });
  return { agent: { id: agent.id, name: agent.name }, notifier: await notifierView(ctx.db, agent.id) };
}

export function registerNotifierTools(mcp: WardbyMcpServer): void {
  mcp.registerTool({
    name: "create_notifier_agent",
    permission: "agents:write",
    description:
      "Creates a notifier agent from the starter template: a small agent on a cheap model that gets the events you " +
      "subscribe it to in batches, applies your preferences written in plain words, and messages you (or each member " +
      "of the owning team) with what matters. Its only tool is message_owner, so it can never reach anyone else. " +
      "`preferences` is your list in plain words (for example 'Tell me about failures on the payments repo; skip " +
      "succeeded runs'); edit it later with update_agent. Batches go out every `everyMinutes` (default 15) or at " +
      "the times in `at`; an empty batch starts no run. Each batch is one run capped by budgetUsd (default $0.25). " +
      "Then subscribe with deliverTo { type: 'agent', agent: <id> }. See help article notifier-agents.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        name: { type: "string", minLength: 1, maxLength: 100 },
        ownerId: OWNER_ID_PROP,
        preferences: { type: "string", maxLength: MAX_PREFERENCES_CHARS },
        model: { type: "string", description: "Default: the cheapest starter model this server runs (Haiku 4.5)." },
        budgetUsd: { type: "number", exclusiveMinimum: 0, maximum: MAX_BUDGET_USD },
        ...BATCHING_PROPS,
      },
      required: ["name"],
    },
    handler: async (args: CreateArgs, ctx) => textResult(await createNotifier(ctx, args)),
  });

  mcp.registerTool({
    name: "update_notifier",
    permission: "agents:write",
    description:
      "Changes when a notifier agent's batches go out (everyMinutes, or at times in its timezone). Every call also " +
      "starts it again if it stopped because its budget ran out (raise budgetUsd with update_agent first). Returns " +
      "its batching, whether it is stopped, and how many events are waiting. Edit its preferences with update_agent " +
      "(systemPrompt).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { agent: { type: "string", description: "The notifier agent's id or name." }, ...BATCHING_PROPS },
      required: ["agent"],
    },
    handler: async (args: UpdateArgs, ctx) => textResult(await updateNotifier(ctx, args)),
  });
}
