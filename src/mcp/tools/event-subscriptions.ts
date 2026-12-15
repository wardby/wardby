/**
 * Event subscriptions over MCP (docs/event-subscriptions.md): each person manages their own (and their teams').
 * list_event_kinds, subscribe, list_subscriptions, unsubscribe, mute_subscription. Subscribing needs no admin; a
 * channel must already be linked by an admin (link_notification_channel). What a message may show is checked again
 * before every message (core/event-subscriptions/match.ts), not only here.
 */
import type { Prisma } from "#prisma";
import { actsForOf, agentAccess } from "../auth/access.js";
import { McpError } from "../errors.js";
import type { McpRequestContext } from "../context.js";
import type { WardbyMcpServer } from "../server.js";
import { PROJECT_KEY } from "../../providers/issue-tracker/types.js";
import { documentAccess } from "../../core/documents/access.js";
import { atLeast } from "../../core/grants.js";
import { liveAgentWhere } from "../../core/live-agent.js";
import {
  COMMENT_MENTION,
  DEFAULT_KINDS,
  EVENT_KINDS,
  FAILED_STATUSES,
  REVIEW_VERDICTS,
  SCOPE_FILTERS,
  TARGET_TYPES,
  allEventKinds,
  eventKindInfo,
  isDefaultKind,
  isEventKind,
  WAITING_FOR_ME,
  type DefaultKind,
  type EventKind,
  type KindFilter,
} from "../../core/event-subscriptions/kinds.js";
import { defaultKey, defaultOn, setDefault } from "../../core/event-subscriptions/defaults.js";
import { deliverToView, filterView, ownerNames } from "../../core/event-subscriptions/views.js";
import { RUN_END_STATUSES } from "../../core/workflow-events.js";
import { textResult } from "./text-result.js";

/** The most subscriptions one person or team may own. */
export const MAX_SUBSCRIPTIONS = 100;
/** The ids list_subscriptions shows for a person's default subscriptions ("default:comment_mention"). */
export const defaultId = (kind: DefaultKind) => `default:${kind}`;
export const DEFAULT_MENTION_ID = defaultId(COMMENT_MENTION);
const defaultOfId = (id: string): DefaultKind | null => {
  const kind = id.startsWith("default:") ? id.slice("default:".length) : "";
  return isDefaultKind(kind) ? kind : null;
};
const CHANNEL_ID = /^[CG][A-Z0-9]{2,20}$/i;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const invalid = (detail: string) =>
  new McpError(400, `subscription_invalid: ${detail} See help article errors/subscription-invalid.`);
const badTarget = (detail: string) =>
  new McpError(400, `subscription_target_invalid: ${detail} See help article errors/subscription-target-invalid.`);
const notFound = (id: string) =>
  new McpError(
    404,
    `subscription_not_found: no subscription "${id}" of yours or your teams'. See help article errors/subscription-not-found.`,
  );

interface FilterArgs {
  agent?: string;
  repository?: string;
  projectKey?: string;
  issueProvider?: "jira";
  document?: string;
  mine?: boolean;
  watching?: boolean;
  verdicts?: string[];
  statuses?: string[];
}

interface SubscribeArgs {
  event: string | string[];
  filter?: FilterArgs;
  deliverTo?: { type: string; channel?: string; provider?: "slack"; agent?: string };
  team?: string;
  alwaysTellMe?: boolean;
}

/** The team a subscription is for: its backing principal, when the caller belongs to it. A Personal team is the caller. */
async function teamOwner(ctx: McpRequestContext, team: string): Promise<string> {
  const row = await ctx.db.team.findFirst({
    where: { OR: [{ id: team }, { name: team }, { principalId: team }] },
    select: { principalId: true, personal: true },
  });
  if (!row || !actsForOf(ctx).includes(row.principalId)) {
    throw invalid(`team "${team}" is not a team you belong to.`);
  }
  return row.personal ? ctx.principal.id : row.principalId;
}

/** The subscriptions the caller may change: their own, and their teams'. */
async function findOwn(ctx: McpRequestContext, id: string) {
  const sub = await ctx.db.eventSubscription.findUnique({ where: { id } });
  if (!sub || !actsForOf(ctx).includes(sub.ownerId)) throw notFound(id);
  return sub;
}

function usedFilters(f: FilterArgs): KindFilter[] {
  const out: KindFilter[] = [];
  if (f.agent !== undefined) out.push("agent");
  if (f.repository !== undefined) out.push("repository");
  if (f.projectKey !== undefined || f.issueProvider !== undefined) out.push("project");
  if (f.document !== undefined) out.push("document");
  if (f.mine) out.push("mine");
  if (f.watching) out.push("watching");
  if (f.verdicts?.length) out.push("verdicts");
  if (f.statuses?.length) out.push("statuses");
  return out;
}

async function subscribe(ctx: McpRequestContext, args: SubscribeArgs) {
  const kinds = [...new Set(Array.isArray(args.event) ? args.event : [args.event])];
  if (kinds.length === 0) throw invalid("name at least one event kind (list_event_kinds).");
  for (const kind of kinds) if (!isEventKind(kind)) throw invalid(`"${kind}" is not an event kind (list_event_kinds).`);
  const events = kinds as EventKind[];
  const filter = args.filter ?? {};
  const deliverTo = args.deliverTo ?? { type: "dm" };
  const used = usedFilters(filter);
  const warnings: string[] = [];

  if (!(TARGET_TYPES as readonly string[]).includes(deliverTo.type)) {
    throw badTarget(`deliverTo.type must be one of ${TARGET_TYPES.join(", ")}.`);
  }
  for (const kind of events) {
    const info = eventKindInfo(kind);
    for (const f of used) {
      if (!info.filters.includes(f)) throw invalid(`${kind} does not take the ${f} filter (list_event_kinds).`);
    }
    if (!(info.targets as readonly string[]).includes(deliverTo.type)) {
      throw badTarget(`${kind} can only be delivered as ${info.targets.join(" or ")}.`);
    }
  }
  if (args.alwaysTellMe && deliverTo.type !== "agent") {
    throw invalid("alwaysTellMe goes with deliverTo { type: 'agent' }: a dm subscription already tells you directly.");
  }
  const personal = events.find(isDefaultKind);
  if (personal && events.length > 1) {
    throw invalid(`subscribe to ${personal} on its own.`);
  }
  if (personal && args.team !== undefined) {
    throw invalid(`${personal} is personal: a team cannot subscribe to it.`);
  }
  // A personal kind with no filter, by direct message, is everyone's default subscription: subscribing turns it back on.
  if (personal && used.length === 0 && deliverTo.type === "dm") {
    await setDefault(ctx.db, personal, ctx.principal.id, true);
    return { subscription: await defaultView(ctx, personal), warnings: await dmWarnings(ctx) };
  }
  // waiting_for_me is only ever about the subscriber, so it never covers everything: it needs no scope filter.
  if (personal !== WAITING_FOR_ME && !used.some((f) => (SCOPE_FILTERS as readonly string[]).includes(f))) {
    throw invalid(
      `set at least one of ${SCOPE_FILTERS.join(", ")} in filter, so a subscription never covers everything.`,
    );
  }

  const ownerId = args.team !== undefined ? await teamOwner(ctx, args.team) : ctx.principal.id;
  const data: Prisma.EventSubscriptionUncheckedCreateInput = {
    ownerId,
    events,
    targetType: deliverTo.type,
    createdById: ctx.principal.id,
    mine: filter.mine === true,
    watching: filter.watching === true,
  };

  if (filter.agent !== undefined) {
    const agent = await ctx.db.agent.findUnique({
      where: liveAgentWhere({ id: filter.agent }),
      select: { id: true, ownerId: true, deletedAt: true },
    });
    const access = agent ? await agentAccess(ctx, agent) : "none";
    if (!agent || access === "none") throw invalid(`agent "${filter.agent}" is not an agent you can see.`);
    if (!atLeast("agent", access, "execute")) {
      warnings.push(
        "You can see this agent but not run it, so you will only hear about runs you start. Ask its owner for execute to hear about all of them.",
      );
    }
    data.agentId = agent.id;
  }
  if (filter.repository !== undefined) {
    const repository = filter.repository.trim();
    if (!REPOSITORY.test(repository)) throw invalid(`repository must look like "org/repo".`);
    data.repository = repository;
  }
  if (filter.projectKey !== undefined || filter.issueProvider !== undefined) {
    const key = (filter.projectKey ?? "").trim().toUpperCase();
    if (!PROJECT_KEY.test(key)) throw invalid(`projectKey "${filter.projectKey ?? ""}" is not a project key.`);
    data.issueProvider = filter.issueProvider ?? "jira";
    data.projectKey = key;
  }
  if (filter.document !== undefined) {
    const access = await documentAccess(ctx.db, filter.document, {
      kind: "principal",
      principalId: ctx.principal.id,
      actsFor: actsForOf(ctx),
    });
    if (access === "none") throw invalid(`document "${filter.document}" is not a document you can read.`);
    data.documentId = filter.document;
  }
  if (filter.verdicts?.length) {
    for (const v of filter.verdicts) {
      if (!(REVIEW_VERDICTS as readonly string[]).includes(v)) {
        throw invalid(`verdicts takes ${REVIEW_VERDICTS.join(", ")}.`);
      }
    }
    data.verdicts = [...new Set(filter.verdicts)];
  }
  if (filter.statuses?.length) {
    const allowed: readonly string[] = events.includes("run_completed") ? RUN_END_STATUSES : FAILED_STATUSES;
    for (const st of filter.statuses) {
      if (!allowed.includes(st)) throw invalid(`statuses takes ${allowed.join(", ")} for these events.`);
    }
    data.statuses = [...new Set(filter.statuses)];
  }

  if (deliverTo.type === "channel") {
    const provider = deliverTo.provider ?? "slack";
    const channelId = (deliverTo.channel ?? "").trim().toUpperCase();
    if (!CHANNEL_ID.test(channelId)) throw badTarget("pass the Slack channel id (C…) as deliverTo.channel.");
    const linked = await ctx.db.notificationChannel.count({ where: { provider, channelId } });
    if (linked === 0) {
      throw badTarget(`channel ${channelId} is not linked. Ask an admin to link it with link_notification_channel.`);
    }
    data.target = { provider, channelId };
  } else if (deliverTo.type === "agent") {
    const ref = (deliverTo.agent ?? "").trim();
    if (!ref) throw badTarget("pass your notifier agent's id or name as deliverTo.agent.");
    const agent = await ctx.db.agent.findFirst({
      where: liveAgentWhere({ OR: [{ id: ref }, { name: ref }] }),
      select: { id: true, ownerId: true, notifier: { select: { agentId: true } } },
    });
    if (!agent || !agent.notifier) {
      throw badTarget(`"${ref}" is not a notifier agent. Make one with create_notifier_agent.`);
    }
    if (agent.ownerId !== ownerId) {
      throw badTarget(
        args.team !== undefined
          ? "the notifier agent must be owned by that team."
          : "the notifier agent must be yours (for a team's notifier, pass team).",
      );
    }
    if (data.agentId === agent.id) throw invalid("a notifier agent cannot watch itself.");
    data.target = {};
    data.targetAgentId = agent.id;
    data.alwaysDirect = args.alwaysTellMe === true;
    warnings.push(...(await dmWarnings(ctx)));
  } else {
    data.target = {};
    warnings.push(...(await dmWarnings(ctx)));
  }

  const count = await ctx.db.eventSubscription.count({ where: { ownerId, defaultKey: null } });
  if (count >= MAX_SUBSCRIPTIONS) {
    throw new McpError(
      400,
      `subscription_limit: at most ${MAX_SUBSCRIPTIONS} subscriptions each. Remove some with unsubscribe. See help article errors/subscription-limit.`,
    );
  }
  const sub = await ctx.db.eventSubscription.create({ data });
  const [view] = await views(ctx, [sub]);
  return { subscription: view, warnings };
}

/** Why a direct message may not reach the caller yet: no personal provider set up, or no account linked. */
async function dmWarnings(ctx: McpRequestContext): Promise<string[]> {
  const ready = Object.keys(ctx.providers.personal ?? {});
  if (ready.length === 0) {
    return ["Direct messages are not set up on this server yet, so nothing will be sent until an admin sets up Slack."];
  }
  const linked = await ctx.db.hostIdentity.count({ where: { principalId: ctx.principal.id, provider: { in: ready } } });
  return linked === 0
    ? ["Link your Slack account (account menu → Notifications) to get direct messages. Until then nothing is sent."]
    : [];
}

async function defaultView(ctx: McpRequestContext, kind: DefaultKind) {
  return {
    id: defaultId(kind),
    default: true,
    owner: { kind: "person", name: "you" },
    events: [kind],
    filter: {},
    deliverTo: { type: "dm" },
    enabled: await defaultOn(ctx.db, kind, ctx.principal.id),
  };
}

const defaultViews = (ctx: McpRequestContext) => Promise.all(DEFAULT_KINDS.map((k) => defaultView(ctx, k)));

type SubRow = Prisma.EventSubscriptionGetPayload<object>;

async function views(ctx: McpRequestContext, subs: SubRow[]) {
  const names = await ownerNames(
    ctx.db,
    subs.map((s) => s.ownerId),
  );
  const muted = new Set(
    (
      await ctx.db.eventSubscriptionMute.findMany({
        where: { principalId: ctx.principal.id, subscriptionId: { in: subs.map((s) => s.id) } },
        select: { subscriptionId: true },
      })
    ).map((m) => m.subscriptionId),
  );
  return subs.map((s) => {
    const owner = names.get(s.ownerId) ?? { kind: "person" as const, name: "you" };
    return {
      id: s.id,
      owner: s.ownerId === ctx.principal.id ? { kind: "person", name: "you" } : owner,
      events: s.events,
      filter: filterView(s),
      deliverTo: deliverToView(s),
      ...(owner.kind === "team" ? { muted: muted.has(s.id) } : {}),
      createdAt: s.createdAt.toISOString(),
    };
  });
}

export function registerEventSubscriptionTools(mcp: WardbyMcpServer): void {
  mcp.registerTool({
    name: "list_event_kinds",
    permission: "agents:read",
    description:
      "Lists every event you can subscribe to with subscribe: each kind with a plain description, the filters it " +
      "takes, and where its messages can go (dm, channel).",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    handler: async () =>
      textResult({
        kinds: allEventKinds(),
        filters: {
          agent:
            "An agent or router id: its runs and every run it starts (watching it); for waiting_for_me, the project's router.",
          repository: 'Pull request events in this repository ("org/repo").',
          project:
            "Events for issues in this Jira project (projectKey, issueProvider jira); for waiting_for_me, a project on such an issue.",
          document: "Mentions in this document, work a review of it started, and this document waiting on you.",
          mine: "Events of agents you own, or a team you belong to owns.",
          watching: "Events of agents and routers you (or your teams) watch with an agent subscription.",
          verdicts: "review_posted only: APPROVE, CHANGES_REQUESTED, COMMENT.",
          statuses: "run_failed and run_completed only: how the run ended.",
        },
        targets: {
          dm: "A direct message to you (or each member of the team) through your linked Slack account.",
          channel: "A Slack channel an admin has linked with link_notification_channel.",
          agent:
            "A notifier agent you (or the team) own (create_notifier_agent): it gets the events in batches and " +
            "messages you by your preferences. alwaysTellMe also sends them to you directly.",
        },
      }),
  });

  mcp.registerTool({
    name: "subscribe",
    permission: "agents:read",
    description:
      "Subscribe to wardby events: be told when one of `event` happens and every filter you set matches. " +
      "`event` is a kind from list_event_kinds, or a list of them. `filter` needs at least one of agent, repository, " +
      "projectKey, document, mine or watching (waiting_for_me needs none: it is only ever about you); an agent filter watches that agent or router, its runs and every run " +
      "it starts. verdicts narrows review_posted (for example CHANGES_REQUESTED) and statuses narrows run_failed and " +
      "run_completed. `deliverTo` is { type: 'dm' } (default: a direct message through your linked Slack account) or " +
      "{ type: 'channel', channel: 'C…' } (only a channel an admin linked) or { type: 'agent', agent: '<id>' } (a " +
      "notifier agent you own, from create_notifier_agent: it gets the events in batches and decides what to tell " +
      "you; alwaysTellMe: true also sends every event straight to you, so an alert never depends on the agent). " +
      "`team` makes it the team's: every member " +
      "is told, and each can mute it for themselves. You only hear about what you could open yourself, checked " +
      "before every message. comment_mention or waiting_for_me with no filter, by direct message, turns that default " +
      "back on.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        event: {
          oneOf: [
            { type: "string", enum: [...EVENT_KINDS] },
            { type: "array", items: { type: "string", enum: [...EVENT_KINDS] }, minItems: 1, uniqueItems: true },
          ],
        },
        filter: {
          type: "object",
          additionalProperties: false,
          properties: {
            agent: { type: "string" },
            repository: { type: "string", maxLength: 200 },
            projectKey: { type: "string", maxLength: 255 },
            issueProvider: { type: "string", enum: ["jira"] },
            document: { type: "string" },
            mine: { type: "boolean" },
            watching: { type: "boolean" },
            verdicts: { type: "array", items: { type: "string", enum: [...REVIEW_VERDICTS] }, uniqueItems: true },
            statuses: { type: "array", items: { type: "string", enum: [...RUN_END_STATUSES] }, uniqueItems: true },
          },
        },
        deliverTo: {
          type: "object",
          additionalProperties: false,
          properties: {
            type: { type: "string", enum: [...TARGET_TYPES] },
            channel: { type: "string", maxLength: 64 },
            provider: { type: "string", enum: ["slack"] },
            agent: { type: "string", maxLength: 200, description: "type agent: your notifier agent's id or name." },
          },
          required: ["type"],
        },
        alwaysTellMe: {
          type: "boolean",
          description:
            "With deliverTo type agent: these events also go straight to you as direct messages, whatever the agent decides.",
        },
        team: { type: "string", description: "A team you belong to (name or id): the subscription is the team's." },
      },
      required: ["event"],
    },
    handler: async (args: SubscribeArgs, ctx) => textResult(await subscribe(ctx, args)),
  });

  mcp.registerTool({
    name: "list_subscriptions",
    permission: "agents:read",
    description:
      "Lists your event subscriptions and your teams' (with whether you muted each team one), plus your default " +
      "comment_mention and waiting_for_me subscriptions. A notifier agent target shows as deliverTo { type: 'agent', agent, alwaysTellMe }.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    handler: async (_args: Record<string, never>, ctx) => {
      const subs = await ctx.db.eventSubscription.findMany({
        where: { ownerId: { in: [...actsForOf(ctx)] }, defaultKey: null },
        orderBy: { createdAt: "asc" },
      });
      return textResult({ subscriptions: [...(await defaultViews(ctx)), ...(await views(ctx, subs))] });
    },
  });

  mcp.registerTool({
    name: "unsubscribe",
    permission: "agents:read",
    description:
      "Removes one of your event subscriptions, or one of your team's (every member stops getting it; to stop it for " +
      "yourself only, use mute_subscription). The ids 'default:comment_mention' and 'default:waiting_for_me' turn " +
      "those direct messages off.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { id: { type: "string" } },
      required: ["id"],
    },
    handler: async (args: { id: string }, ctx) => {
      const byId = defaultOfId(args.id);
      if (byId) {
        await setDefault(ctx.db, byId, ctx.principal.id, false);
        return textResult({ removed: false, subscription: await defaultView(ctx, byId) });
      }
      const sub = await findOwn(ctx, args.id);
      const byKey = DEFAULT_KINDS.find((k) => sub.defaultKey === defaultKey(k, ctx.principal.id));
      if (byKey) {
        await setDefault(ctx.db, byKey, ctx.principal.id, false);
        return textResult({ removed: false, subscription: await defaultView(ctx, byKey) });
      }
      await ctx.db.eventSubscription.deleteMany({ where: { id: sub.id } });
      return textResult({ removed: true, id: sub.id });
    },
  });

  mcp.registerTool({
    name: "mute_subscription",
    permission: "agents:read",
    description:
      "Mutes (muted: true) or unmutes one of your team's event subscriptions for you only; the other members still " +
      "get it.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { id: { type: "string" }, muted: { type: "boolean" } },
      required: ["id", "muted"],
    },
    handler: async (args: { id: string; muted: boolean }, ctx) => {
      const sub = await findOwn(ctx, args.id);
      if (sub.ownerId === ctx.principal.id) {
        throw invalid("this subscription is yours; remove it with unsubscribe instead of muting it.");
      }
      const key = { subscriptionId: sub.id, principalId: ctx.principal.id };
      if (args.muted) {
        await ctx.db.eventSubscriptionMute.upsert({
          where: { subscriptionId_principalId: key },
          create: key,
          update: {},
        });
      } else {
        await ctx.db.eventSubscriptionMute.deleteMany({ where: key });
      }
      return textResult({ id: sub.id, muted: args.muted });
    },
  });
}
