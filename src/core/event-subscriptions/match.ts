/**
 * Which subscriptions an event matches, and who that tells (docs/event-subscriptions.md). One function answers both
 * questions wardby asks: when the event is recorded (every subscription, to queue the messages) and just before
 * each message is sent (only that person's, or only that channel's), so a message goes out only while it would
 * still be queued today: the subscription exists and matches, the team membership is current, the member has not
 * muted it, and the reader can still open what the event is about.
 *
 * Rules:
 * - Every filter set on a subscription must match. `agentId` is a watch: the agent's own runs and every run below
 *   them (Run.parentRunId, up to MAX_DEPTH levels), so a router watch covers the agents it starts.
 * - An event's run is the run it names, else (pull request events with no run) the run that opened the pull request.
 * - Access: the reader must be able to read that run (core/run-visibility.ts); an event with no run needs execute on
 *   its agent, by the same rule; a repository event (no run, agent or pull request: a vulnerability alert) needs
 *   that on any live agent linked to the repository; an event with none of these is never delivered. A document filter also needs read access
 *   to the document. A person reads with their own grants and their teams' (read live); a team owner (channel posts)
 *   with the team's.
 * - DMs: the owner, or each member of an owning team who has not muted it. Channels: only one an admin has linked
 *   (a NotificationChannel row) and still has.
 * - Notifier agents (targetType "agent"): the target must be a live notifier agent the subscription's owner still
 *   owns, and the event is checked with the owner's access (as a channel post is). An event whose run tree includes
 *   the target agent never reaches it (no loops). "Always tell me" (alwaysDirect) also tells the owner directly, as a
 *   dm subscription would.
 * Reads ids, names and statuses only; nothing is logged here.
 */
import type { Prisma, PrismaClient } from "#prisma";
import { projectOf } from "../../providers/issue-tracker/types.js";
import { documentAccess, type DocumentDb } from "../documents/access.js";
import { accessFor, atLeast } from "../grants.js";
import { LIVE_AGENT, liveAgentWhere } from "../live-agent.js";
import { canReadRun } from "../run-visibility.js";
import { actsForPrincipal } from "../teams/standing.js";
import { WAITING_FOR_ME } from "../workflow-events.js";
import { defaultOn } from "./defaults.js";

const MAX_DEPTH = 32;

export type MatchDb = DocumentDb &
  Pick<
    PrismaClient,
    | "eventSubscription"
    | "eventSubscriptionMute"
    | "team"
    | "issuePullRequest"
    | "reviewJob"
    | "notificationChannel"
    | "agentRepository"
    | "agentNotifier"
  >;

/** The live agents linked to a repository: who may read, post and hook a repository-level event. */
export async function repositoryAgentIds(
  db: Pick<PrismaClient, "agentRepository">,
  codeProvider: string,
  repository: string,
): Promise<string[]> {
  const links = await db.agentRepository.findMany({
    where: { provider: codeProvider, repository, agent: LIVE_AGENT },
    select: { agentId: true },
    orderBy: { createdAt: "asc" },
  });
  return [...new Set(links.map((l) => l.agentId))];
}

/** The facts of one event, from the recorder's input or a stored WorkflowEvent row. */
export interface EventFacts {
  kind: string;
  runId: string | null;
  agentId: string | null;
  codeProvider: string | null;
  repository: string | null;
  prNumber: number | null;
  workItem: { provider: string; key: string } | null;
  /** The event's template inputs; only `verdict` and `status` are read here. */
  payload: unknown;
}

export function factsOfEvent(row: {
  kind: string;
  runId: string | null;
  agentId: string | null;
  codeProvider: string | null;
  repository: string | null;
  prNumber: number | null;
  workItemProvider: string | null;
  workItemKey: string | null;
  payload: unknown;
}): EventFacts {
  return {
    kind: row.kind,
    runId: row.runId,
    agentId: row.agentId,
    codeProvider: row.codeProvider,
    repository: row.repository,
    prNumber: row.prNumber,
    workItem: row.workItemProvider && row.workItemKey ? { provider: row.workItemProvider, key: row.workItemKey } : null,
    payload: row.payload,
  };
}

interface Context {
  facts: EventFacts;
  /** The event's run (or the run that opened its pull request), for the access check. */
  run: { agentId: string; triggeredById: string | null } | null;
  runIds: string[];
  /** Agents of the event's run and every run above it, and the event's own agent. */
  agentIds: Set<string>;
  /** The event's agent's owner (live agents only). */
  agentOwnerId: string | null;
  /** Documents whose review started work in the run tree. */
  documentIds: Set<string>;
  /** A repository event's readers' agents: the live agents linked to its repository; empty for any other event. */
  repositoryAgents: string[];
  /** A waiting_for_me event: the person it waits on and the document it is about; null for any other event. */
  waiting: { principalId: string; documentId: string } | null;
}

/** A waiting_for_me event's matching facts (its payload's ids), or null for any other event. */
function waitingFacts(
  facts: EventFacts,
): { principalId: string; documentId: string; routerAgentId: string | null } | null {
  if (facts.kind !== WAITING_FOR_ME || !facts.payload || typeof facts.payload !== "object") return null;
  const p = facts.payload as Record<string, unknown>;
  if (typeof p.principalId !== "string" || typeof p.documentId !== "string") return null;
  return {
    principalId: p.principalId,
    documentId: p.documentId,
    routerAgentId: typeof p.routerAgentId === "string" ? p.routerAgentId : null,
  };
}

async function loadContext(db: MatchDb, facts: EventFacts): Promise<Context> {
  const waiting = waitingFacts(facts);
  if (waiting) {
    // About a person, not a run: the agent filter is the project's router, the document filter the document.
    return {
      facts,
      run: null,
      runIds: [],
      agentIds: new Set(waiting.routerAgentId ? [waiting.routerAgentId] : []),
      agentOwnerId: null,
      documentIds: new Set([waiting.documentId]),
      repositoryAgents: [],
      waiting: { principalId: waiting.principalId, documentId: waiting.documentId },
    };
  }
  let start = facts.runId;
  if (!start && facts.repository && facts.prNumber !== null) {
    const pr = await db.issuePullRequest.findFirst({
      where: {
        ...(facts.codeProvider ? { codeProvider: facts.codeProvider } : {}),
        repository: facts.repository,
        number: facts.prNumber,
      },
      orderBy: { createdAt: "asc" },
      select: { openedByRunId: true },
    });
    start = pr?.openedByRunId ?? null;
  }
  const runIds: string[] = [];
  const agentIds = new Set<string>();
  if (facts.agentId) agentIds.add(facts.agentId);
  let run: Context["run"] = null;
  let id = start;
  for (let i = 0; id && i < MAX_DEPTH; i++) {
    const row = await db.run.findUnique({
      where: { id },
      select: { id: true, agentId: true, parentRunId: true, triggeredById: true },
    });
    if (!row) break;
    if (i === 0) run = { agentId: row.agentId, triggeredById: row.triggeredById };
    runIds.push(row.id);
    agentIds.add(row.agentId);
    id = row.parentRunId;
  }
  const agentOwnerId = facts.agentId
    ? ((await db.agent.findUnique({ where: liveAgentWhere({ id: facts.agentId }), select: { ownerId: true } }))
        ?.ownerId ?? null)
    : null;
  const jobs = runIds.length
    ? await db.reviewJob.findMany({
        where: { routerRunId: { in: runIds }, documentId: { not: null } },
        select: { documentId: true },
      })
    : [];
  const documentIds = new Set(jobs.map((j) => j.documentId).filter((d): d is string => d !== null));
  const repositoryAgents =
    !facts.runId && !facts.agentId && facts.repository && facts.prNumber === null
      ? await repositoryAgentIds(db, facts.codeProvider ?? "github", facts.repository)
      : [];
  return { facts, run, runIds, agentIds, agentOwnerId, documentIds, repositoryAgents, waiting: null };
}

type Sub = Prisma.EventSubscriptionGetPayload<{ include: { mutes: { select: { principalId: true } } } }>;

/** Who a principal acts for: a person's own id and their teams' (read live), or a team principal alone. */
class Standing {
  private readonly cache = new Map<string, Promise<string[]>>();
  private readonly teams = new Map<string, Promise<{ personal: boolean; members: string[] } | null>>();
  constructor(private readonly db: MatchDb) {}

  team(principalId: string): Promise<{ personal: boolean; members: string[] } | null> {
    let hit = this.teams.get(principalId);
    if (!hit) {
      hit = this.db.team
        .findUnique({
          where: { principalId },
          select: { personal: true, members: { select: { principalId: true } } },
        })
        .then((t) => (t ? { personal: t.personal, members: t.members.map((m) => m.principalId) } : null));
      this.teams.set(principalId, hit);
    }
    return hit;
  }

  /** A shared team's principal acts for itself only; a person (or a Personal team) for themselves and their teams. */
  actsFor(principalId: string): Promise<string[]> {
    let hit = this.cache.get(principalId);
    if (!hit) {
      hit = this.team(principalId).then((t) =>
        t && !t.personal ? [principalId] : actsForPrincipal(this.db, principalId),
      );
      this.cache.set(principalId, hit);
    }
    return hit;
  }
}

function payloadField(payload: unknown, key: "verdict" | "status"): string | null {
  if (payload && typeof payload === "object" && key in payload) {
    const value = (payload as Record<string, unknown>)[key];
    return typeof value === "string" ? value : null;
  }
  return null;
}

/** The filters that need no per-owner reads. */
function plainFiltersMatch(sub: Sub, ctx: Context): boolean {
  const f = ctx.facts;
  if (sub.agentId && !ctx.agentIds.has(sub.agentId)) return false;
  if (sub.repository && sub.repository !== f.repository) return false;
  if (sub.projectKey) {
    if (!f.workItem || f.workItem.provider !== sub.issueProvider) return false;
    if (projectOf(f.workItem.key) !== sub.projectKey) return false;
  }
  if (sub.documentId && !ctx.documentIds.has(sub.documentId)) return false;
  if (sub.verdicts.length > 0 && !sub.verdicts.includes(payloadField(f.payload, "verdict") ?? "")) return false;
  if (sub.statuses.length > 0 && !sub.statuses.includes(payloadField(f.payload, "status") ?? "")) return false;
  return true;
}

class Matcher {
  readonly standing: Standing;
  private watchers: Promise<Set<string>> | null = null;
  private readonly notifiers = new Map<string, Promise<string | null>>();
  constructor(
    private readonly db: MatchDb,
    readonly ctx: Context,
  ) {
    this.standing = new Standing(db);
  }

  /** Principals with an enabled agent watch on an agent in the run tree. */
  watchOwners(): Promise<Set<string>> {
    this.watchers ??= this.db.eventSubscription
      .findMany({
        where: { enabled: true, agentId: { in: [...this.ctx.agentIds] } },
        select: { ownerId: true },
      })
      .then((rows) => new Set(rows.map((r) => r.ownerId)));
    return this.watchers;
  }

  async filtersMatch(sub: Sub): Promise<boolean> {
    // waiting_for_me only ever tells the person the work waits on: only their own subscriptions match.
    if (this.ctx.waiting && sub.ownerId !== this.ctx.waiting.principalId) return false;
    if (!plainFiltersMatch(sub, this.ctx)) return false;
    if (sub.mine) {
      if (!this.ctx.agentOwnerId) return false;
      if (!(await this.standing.actsFor(sub.ownerId)).includes(this.ctx.agentOwnerId)) return false;
    }
    if (sub.watching) {
      const owners = await this.watchOwners();
      if (!(await this.standing.actsFor(sub.ownerId)).some((id) => owners.has(id))) return false;
    }
    return true;
  }

  /** Whether a reader (acting for `actsFor`) may see the event, and the subscription's document. */
  async visible(sub: Sub, principalId: string, actsFor: readonly string[]): Promise<boolean> {
    const reader = { principalId, actsFor };
    if (this.ctx.waiting) {
      // The reader must still be able to open the document the work waits on.
      const access = await documentAccess(this.db, this.ctx.waiting.documentId, {
        kind: "principal",
        principalId,
        actsFor,
      });
      if (access === "none") return false;
      if (sub.documentId && sub.documentId !== this.ctx.waiting.documentId) return false;
      return true;
    }
    const run =
      this.ctx.run ?? (this.ctx.facts.agentId ? { agentId: this.ctx.facts.agentId, triggeredById: null } : null);
    if (run) {
      if (!(await canReadRun(this.db, run, reader))) return false;
    } else {
      // A repository event: the reader may run one of the agents linked to the repository.
      let any = false;
      for (const agentId of this.ctx.repositoryAgents) {
        if (await canReadRun(this.db, { agentId, triggeredById: null }, reader)) {
          any = true;
          break;
        }
      }
      if (!any) return false;
    }
    if (sub.documentId) {
      const access = await documentAccess(this.db, sub.documentId, { kind: "principal", principalId, actsFor });
      if (access === "none") return false;
    }
    return true;
  }

  /** Whether the agent is a live notifier agent that `ownerId` owns (read live: ownership can move). */
  notifierOwnedBy(agentId: string, ownerId: string): Promise<boolean> {
    let hit = this.notifiers.get(agentId);
    if (!hit) {
      hit = this.db.agentNotifier
        .findFirst({ where: { agentId, agent: liveAgentWhere({}) }, select: { agent: { select: { ownerId: true } } } })
        .then((n) => n?.agent.ownerId ?? null);
      this.notifiers.set(agentId, hit);
    }
    return hit.then((owner) => owner !== null && owner === ownerId);
  }

  /** The people a matched DM subscription tells: the owner, or the owning team's current members who have not muted it. */
  async dmRecipients(sub: Sub): Promise<string[]> {
    const team = await this.standing.team(sub.ownerId);
    if (!team || team.personal) return [sub.ownerId];
    const muted = new Set(sub.mutes.map((m) => m.principalId));
    return team.members.filter((id) => !muted.has(id));
  }
}

export interface ChannelTarget {
  provider: string;
  channelId: string;
}

export function channelTarget(target: unknown): ChannelTarget | null {
  if (!target || typeof target !== "object") return null;
  const { provider, channelId } = target as Record<string, unknown>;
  return typeof provider === "string" && typeof channelId === "string" ? { provider, channelId } : null;
}

export interface Matches {
  /** People to message directly. */
  people: Set<string>;
  /** "provider\0channelId" → channel. */
  channels: Map<string, ChannelTarget>;
  /** Notifier agent id → whether an "always tell me" subscription to it matched (the owner was told directly). */
  agents: Map<string, boolean>;
}

const noMatches = (): Matches => ({ people: new Set(), channels: new Map(), agents: new Map() });

/** expand's `onlyPerson` when no person is asked about: nobody is added to `people`. */
const NO_PERSON = "\u0000";

const SUB_INCLUDE = { mutes: { select: { principalId: true } } } as const;

async function expand(db: MatchDb, m: Matcher, subs: Sub[], onlyPerson?: string): Promise<Matches> {
  const out = noMatches();
  const linked = new Map<string, Promise<boolean>>();
  const addPeople = async (sub: Sub) => {
    for (const person of await m.dmRecipients(sub)) {
      if (onlyPerson && person !== onlyPerson) continue;
      if (out.people.has(person)) continue;
      if (await m.visible(sub, person, await m.standing.actsFor(person))) out.people.add(person);
    }
  };
  for (const sub of subs) {
    if (!(await m.filtersMatch(sub))) continue;
    if (sub.targetType === "dm") {
      await addPeople(sub);
    } else if (sub.targetType === "agent") {
      const agentId = sub.targetAgentId;
      // No loops: the notifier's own runs (and runs it started) never reach it.
      if (!agentId || m.ctx.agentIds.has(agentId)) continue;
      if (!(await m.notifierOwnedBy(agentId, sub.ownerId))) continue;
      if (!(await m.visible(sub, sub.ownerId, await m.standing.actsFor(sub.ownerId)))) continue;
      const direct = sub.alwaysDirect === true;
      if (direct) await addPeople(sub);
      out.agents.set(agentId, (out.agents.get(agentId) ?? false) || direct);
    } else if (sub.targetType === "channel") {
      const target = channelTarget(sub.target);
      if (!target) continue;
      const key = `${target.provider}\u0000${target.channelId}`;
      if (out.channels.has(key)) continue;
      let isLinked = linked.get(key);
      if (!isLinked) {
        isLinked = db.notificationChannel
          .count({ where: { provider: target.provider, channelId: target.channelId } })
          .then((n) => n > 0);
        linked.set(key, isLinked);
      }
      if (!(await isLinked)) continue;
      if (await m.visible(sub, sub.ownerId, await m.standing.actsFor(sub.ownerId))) out.channels.set(key, target);
    }
    // Any other target type is a later delivery kind this server does not run: it matches nothing.
  }
  return out;
}

/** Every subscription the event matches, expanded to people and channels (recording time). */
export async function matchSubscriptions(db: MatchDb, facts: EventFacts): Promise<Matches> {
  const ctx = await loadContext(db, facts);
  const m = new Matcher(db, ctx);
  const or: Prisma.EventSubscriptionWhereInput[] = [];
  if (ctx.agentIds.size > 0) or.push({ agentId: { in: [...ctx.agentIds] } });
  if (facts.repository) or.push({ repository: facts.repository });
  if (facts.workItem) or.push({ issueProvider: facts.workItem.provider, projectKey: projectOf(facts.workItem.key) });
  if (ctx.documentIds.size > 0) or.push({ documentId: { in: [...ctx.documentIds] } });
  if (ctx.agentOwnerId) {
    // A "mine" subscription can only match for the agent's owner, or a member of the team that owns it.
    const team = await m.standing.team(ctx.agentOwnerId);
    or.push({ mine: true, ownerId: { in: [ctx.agentOwnerId, ...(team?.members ?? [])] } });
  }
  if (ctx.waiting) {
    // Only their own subscriptions can match, then their default direct message.
    const subs = await db.eventSubscription.findMany({
      where: { enabled: true, events: { has: facts.kind }, ownerId: ctx.waiting.principalId },
      include: SUB_INCLUDE,
      orderBy: { createdAt: "asc" },
    });
    const out = await expand(db, m, subs);
    if (await defaultDirect(db, m, ctx.waiting.principalId)) out.people.add(ctx.waiting.principalId);
    return out;
  }
  const watchers = await m.watchOwners();
  if (watchers.size > 0) {
    const ids = new Set(watchers);
    for (const id of watchers) for (const member of (await m.standing.team(id))?.members ?? []) ids.add(member);
    or.push({ watching: true, ownerId: { in: [...ids] } });
  }
  if (or.length === 0) return noMatches();
  const subs = await db.eventSubscription.findMany({
    where: { enabled: true, events: { has: facts.kind }, OR: or },
    include: SUB_INCLUDE,
    orderBy: { createdAt: "asc" },
  });
  return expand(db, m, subs);
}

/** A waiting_for_me event's default direct message: the person has not turned it off, and may open the document. */
async function defaultDirect(db: MatchDb, m: Matcher, principalId: string): Promise<boolean> {
  if (!(await defaultOn(db, WAITING_FOR_ME, principalId))) return false;
  const none = { documentId: null } as Sub;
  return m.visible(none, principalId, await m.standing.actsFor(principalId));
}

/** Send-time check for a DM: one of the person's subscriptions (or their teams', unmuted) still matches and they may see it. */
export async function personStillSubscribed(db: MatchDb, facts: EventFacts, principalId: string): Promise<boolean> {
  const ctx = await loadContext(db, facts);
  const m = new Matcher(db, ctx);
  if (ctx.waiting) {
    if (principalId !== ctx.waiting.principalId) return false;
    if (await defaultDirect(db, m, principalId)) return true;
  }
  const owners = await m.standing.actsFor(principalId);
  const subs = await db.eventSubscription.findMany({
    where: {
      enabled: true,
      events: { has: facts.kind },
      ownerId: { in: owners },
      OR: [{ targetType: "dm" }, { targetType: "agent", alwaysDirect: true }],
    },
    include: SUB_INCLUDE,
  });
  return (await expand(db, m, subs, principalId)).people.has(principalId);
}

/** Batch-time check for a notifier agent: a subscription to it still matches and its owner may see the event. */
export async function agentStillSubscribed(db: MatchDb, facts: EventFacts, agentId: string): Promise<boolean> {
  const ctx = await loadContext(db, facts);
  const m = new Matcher(db, ctx);
  const subs = await db.eventSubscription.findMany({
    where: { enabled: true, events: { has: facts.kind }, targetType: "agent", targetAgentId: agentId },
    include: SUB_INCLUDE,
  });
  // Only the agent's own entry counts: an always-direct copy for the owner is not asked about here.
  return (await expand(db, m, subs, NO_PERSON)).agents.has(agentId);
}

/** Send-time check for a subscription channel post: a subscription to that channel still matches and its owner may see it. */
export async function channelStillSubscribed(db: MatchDb, facts: EventFacts, target: ChannelTarget): Promise<boolean> {
  const ctx = await loadContext(db, facts);
  const m = new Matcher(db, ctx);
  const subs = await db.eventSubscription.findMany({
    where: {
      enabled: true,
      events: { has: facts.kind },
      targetType: "channel",
      AND: [
        { target: { path: ["provider"], equals: target.provider } },
        { target: { path: ["channelId"], equals: target.channelId } },
      ],
    },
    include: SUB_INCLUDE,
  });
  return (await expand(db, m, subs)).channels.has(`${target.provider}\u0000${target.channelId}`);
}

/** Whether any enabled subscription takes this kind (a cheap gate before an emitter does extra reads). */
export async function anySubscriptionFor(db: Pick<PrismaClient, "eventSubscription">, kind: string): Promise<boolean> {
  return (await db.eventSubscription.count({ where: { enabled: true, events: { has: kind } }, take: 1 })) > 0;
}

/** Re-exported for the agent-level checks the tools make when subscribing. */
export async function canExecuteAgent(
  db: MatchDb,
  agent: { id: string; ownerId: string | null },
  actsFor: readonly string[],
): Promise<boolean> {
  return atLeast("agent", await accessFor(db, "agent", agent, actsFor, { excludeEveryone: true }), "execute");
}
