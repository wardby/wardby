/**
 * Delivers pending NotificationDelivery rows to chat (Slack), one thread per
 * work item (or PR, or run) per channel.
 *
 * Rules:
 * - Lease-gated: only the holder of the "notification-dispatch" SchedulerLease
 *   delivers. The lease is renewed before every delivery and the pass ends
 *   when renewal fails; a pass also stops after PASS_BUDGET_MS so a delivery
 *   always starts well inside the lease TTL. Replicas therefore don't
 *   double-post while the lease is held. Delivery is still at-least-once: a
 *   failed "delivered" write after a successful post retries (and reposts).
 * - Threads: the first delivery for a (provider, channel, threadKey) posts a
 *   parent message and stores its ts in NotificationThread; every event is a
 *   reply under it. The thread status is derived from its delivered events;
 *   NotificationThread.status is the status last rendered on the parent, which
 *   is re-rendered with chat.update whenever the two differ. A deleted parent
 *   (message_not_found on update) drops the thread row; the next event posts
 *   a fresh parent.
 * - Ordering: within a thread, deliveries go strictly oldest-first. A thread is
 *   only worked when its oldest pending delivery is due, and it stops at its
 *   first failure in a pass, so a reply never overtakes an older one.
 * - Pacing: at most one Slack call per second per channel (posts and updates).
 * - Errors: rate_limited defers by Retry-After without counting an attempt and
 *   holds the whole channel (every thread on it) until Retry-After passes;
 *   transient (and any non-ChatError) backs
 *   off exponentially and fails at MAX_ATTEMPTS; channel_unreachable fails
 *   every pending delivery for the channel and stamps lastError on its links;
 *   auth_failed pauses the whole dispatcher for 5 minutes (no attempt counted),
 *   then re-checks each provider with auth.test.
 * - Sender: with WARDBY_SLACK_CUSTOMIZE on, a message's display name is the
 *   agent the event names (picked up, review, failure), else "wardby".
 * - The pause and channel holds live on `deps.state` (created on first use), not in module
 *   state: one dispatcher (or one test) per deps object.
 * - Personal messages (PersonalNotification: a Slack DM when someone is @-mentioned) go after the channel
 *   deliveries in the same pass, under the same lease, budget, auth pause and back-off, oldest first. Each
 *   goes to the person's address as it is now (resolveAddress): a person who unlinked or turned mention
 *   messages off since it was queued gets nothing (the row fails). A subscription message (kind "event") is
 *   rendered from its WorkflowEvent with the channel wording, and only after the person's subscriptions are
 *   matched again (event-subscriptions/match.ts): unsubscribed, muted, off the team or without access now
 *   fails the row (`not_subscribed`); a mention needs the person's mention subscription and read access to the
 *   document now (`turned_off`, `no_access`). Channel posts that only a subscription asked for
 *   (viaSubscription) are checked the same way before posting. A notifier agent's message (agent_message) and its
 *   budget notice (notifier_stopped) go only while the agent is live and the person is still its owner or a member
 *   of the team that owns it (`agent_gone`, `not_owner`). recipient_unreachable (the account is
 *   gone or deactivated) fails the row; rate_limited holds that provider until Retry-After; at most one
 *   call per second per person. A provider not set up any more (absent from `personal`) sends nothing and
 *   its rows wait.
 */
import { Prisma, type PrismaClient } from "#prisma";
import {
  ChatError,
  type ChatProvider,
  type ChatProviderName,
  type ChatProviderRegistry,
} from "../providers/chat/types.js";
import { pullRequestWebUrl, repositoryWebUrl } from "../coding/code-host.js";
import { startInterval } from "./interval.js";
import { tryAcquireLease } from "./lease.js";
import { logger } from "./logger.js";
import {
  broadcasts,
  nextStatus,
  renderEvent,
  renderParent,
  senderName,
  type ThreadStatus,
} from "./notification-templates.js";
import { spendLine } from "./run-spend.js";
import {
  renderAgentMessage,
  renderEventMessage,
  renderMention,
  renderNotifierStopped,
  type MentionPayload,
} from "./notification-templates.js";
import { liveAgentWhere } from "./live-agent.js";
import { ownerRecipients } from "./notifier/recipients.js";
import { documentAccess } from "./documents/access.js";
import { channelStillSubscribed, factsOfEvent, personStillSubscribed } from "./event-subscriptions/match.js";
import { peopleWantingMention } from "./event-subscriptions/mentions.js";
import { actsForPrincipal } from "./teams/standing.js";
import {
  PersonalNotifyError,
  type PersonalNotifierRegistry,
  type PersonalNotifyProvider,
} from "./personal-notify/types.js";
import { LOOP_TICK_TIMEOUT_MS } from "./timing.js";
import {
  shortReason,
  WAITING_FOR_ME,
  type RecordedPayload,
  type ThreadSubject,
  type WaitingForMePayload,
  type WorkflowPayload,
} from "./workflow-events.js";

const log = logger.child({ module: "notification-dispatcher" });

export const DISPATCH_LEASE_SCOPE = "notification-dispatch";
export const MAX_ATTEMPTS = 10;
const LEASE_TTL_MS = 30_000;
/** A pass stops starting deliveries after this long; the rest wait for the next tick. */
const PASS_BUDGET_MS = 20_000;
const BATCH = 100;
const AUTH_PAUSE_MS = 5 * 60_000;
const AUTH_RECHECK_RETRY_MS = 30_000;
const CHANNEL_GAP_MS = 1000;
const PRUNE_EVERY_MS = 3_600_000;

/** Per-dispatcher mutable state; `dispatchOnce` creates it on `deps` when absent. */
export interface DispatcherState {
  /** While set and in the future, passes deliver nothing. */
  pausedUntil?: Date;
  /** provider\0channel → no Slack call to that channel before this time (rate limit Retry-After). */
  channelBlockedUntil?: Map<string, Date>;
  /** Personal-notification provider → no message through it before this time (rate limit Retry-After). */
  personalBlockedUntil?: Map<string, Date>;
}

export interface DispatcherDeps {
  db: PrismaClient; // full client: lease uses $queryRaw, threads need several models
  chat: ChatProviderRegistry;
  holder: string; // lease holder id (process-unique)
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>; // pacing; tests pass a no-op
  state?: DispatcherState;
  /** Test-only: deliver only rows whose channelId starts with this (keeps parallel DB suites apart). */
  channelIdPrefix?: string;
  /** Personal-notification providers set up fully (Slack DM); absent or empty = no personal messages. */
  personal?: PersonalNotifierRegistry;
  /** The origin links to wardby's pages use (MCP_CANONICAL_URI's); null = messages carry no link. */
  origin?: string | null;
  /** Test-only: deliver only personal messages to these people (keeps parallel DB suites apart). */
  personalPrincipalIds?: readonly string[];
  /** Test-only: the lease scope (default DISPATCH_LEASE_SCOPE), so a suite's passes never take another suite's lease. */
  leaseScope?: string;
}

/** Exponential back-off: 5s · 2^(attempts-1), capped at 1h. */
export function backoffMs(attempts: number): number {
  return Math.min(5000 * 2 ** (Math.max(1, attempts) - 1), 3_600_000);
}

type Delivery = Prisma.NotificationDeliveryGetPayload<{ include: { event: true } }>;
type Thread = { id: string; parentTs: string; status: string };

interface Pass {
  deps: DispatcherDeps;
  state: DispatcherState;
  now: Date;
  /** provider\0channel → stop for the rest of the pass. */
  blocked: Set<string>;
  /** provider\0channel → wall-clock ms of the last Slack call in this pass. */
  lastCall: Map<string, number>;
}

type Outcome = "ok" | "stop_thread" | "stop_pass";

const channelKey = (d: { provider: string; channelId: string }) => `${d.provider}\u0000${d.channelId}`;

/** Holds every thread on the channel until `retryAfterMs` from now (across passes). */
function holdChannel(pass: Pass, d: Delivery, retryAfterMs: number | undefined): void {
  const key = channelKey(d);
  pass.blocked.add(key);
  const holds = (pass.state.channelBlockedUntil ??= new Map());
  holds.set(key, new Date(pass.now.getTime() + (retryAfterMs ?? CHANNEL_GAP_MS)));
}

async function pace(pass: Pass, key: string): Promise<void> {
  const last = pass.lastCall.get(key);
  if (last !== undefined) {
    const wait = CHANNEL_GAP_MS - (Date.now() - last);
    if (wait > 0) await (pass.deps.sleep ?? defaultSleep)(wait);
  }
  pass.lastCall.set(key, Date.now());
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type EventRow = Delivery["event"];

async function subjectOf(
  db: PrismaClient,
  d: { event: EventRow; threadKey: string },
  origin: string | null = null,
): Promise<ThreadSubject> {
  const ev = d.event;
  if (ev.workItemProvider && ev.workItemKey) {
    const item = await db.workItem.findUnique({
      where: { provider_key: { provider: ev.workItemProvider, key: ev.workItemKey } },
      select: { title: true, url: true },
    });
    return { label: ev.workItemKey, title: item?.title ?? null, url: item?.url ?? null };
  }
  if (ev.repository && ev.prNumber != null) {
    const url = pullRequestWebUrl(ev.codeProvider ?? "", ev.repository, ev.prNumber);
    return { label: `${ev.repository}#${ev.prNumber}`, title: null, url };
  }
  if (ev.runId) return { label: `run ${ev.runId.slice(0, 8)}`, title: null, url: null };
  if (ev.repository)
    return { label: ev.repository, title: null, url: repositoryWebUrl(ev.codeProvider ?? "", ev.repository) };
  const waiting = waitingPayload(ev.payload);
  if (waiting) {
    // A project with no issue: its thread is the project's, named as the project page names it.
    const url = origin ? `${origin}/d/?project=${encodeURIComponent(waiting.projectId)}` : null;
    return { label: waiting.projectName, title: null, url };
  }
  return { label: d.threadKey, title: null, url: null };
}

/** The event's payload when it is a waiting_for_me one. */
function waitingPayload(payload: unknown): WaitingForMePayload | null {
  const p = payload as { kind?: unknown } | null;
  return p && p.kind === WAITING_FOR_ME ? (payload as WaitingForMePayload) : null;
}

/** A subscribed event as a direct message (and a notifier batch) words it: the same template inputs as a channel post. */
export async function renderSubscribedEvent(
  db: PrismaClient,
  event: EventRow,
  origin: string | null = null,
): Promise<{ text: string; blocks: unknown[] }> {
  const subject = await subjectOf(db, { event, threadKey: event.dedupeKey }, origin);
  return renderEventMessage(subject, event.payload as unknown as RecordedPayload, origin);
}

/** Posts the thread's parent and records it; a lost create race adopts the winner's parent. */
async function openThread(pass: Pass, provider: ChatProvider, d: Delivery, payload: WorkflowPayload): Promise<Thread> {
  const { db } = pass.deps;
  const status = nextStatus(null, payload);
  const subject = await subjectOf(db, d, pass.deps.origin ?? null);
  await pace(pass, channelKey(d));
  const { ts } = await provider.postMessage(d.channelId, {
    ...renderParent(subject, status),
    username: senderName(payload),
  });
  const where = { provider: d.provider, channelId: d.channelId, threadKey: d.threadKey };
  try {
    return await db.notificationThread.create({ data: { ...where, parentTs: ts, status } });
  } catch (err) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    log.warn({ channelId: d.channelId, threadKey: d.threadKey, ts }, "lost a thread-parent race; extra parent posted");
    return db.notificationThread.findUniqueOrThrow({ where: { provider_channelId_threadKey: where } });
  }
}

/** The thread's status as implied by its delivered events, oldest first (terminal statuses stick). */
async function derivedStatus(db: PrismaClient, d: Delivery): Promise<ThreadStatus | null> {
  const rows = await db.notificationDelivery.findMany({
    where: { provider: d.provider, channelId: d.channelId, threadKey: d.threadKey, state: "delivered" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { event: { select: { payload: true } } },
  });
  return rows.reduce<ThreadStatus | null>((s, r) => nextStatus(s, r.event.payload as unknown as WorkflowPayload), null);
}

/**
 * Re-renders the parent when the derived status differs from the one last
 * rendered (NotificationThread.status). Re-derives once after an edit so a
 * status another replica delivered meanwhile still reaches the parent. A
 * failed edit leaves the status alone: the next event re-derives and retries.
 * Never throws: the reply is already delivered.
 */
async function refreshParent(pass: Pass, provider: ChatProvider, d: Delivery): Promise<void> {
  const { db } = pass.deps;
  const key = { provider: d.provider, channelId: d.channelId, threadKey: d.threadKey };
  let threadId: string | null = null;
  try {
    let subject: ThreadSubject | null = null;
    for (let round = 0; round < 2; round++) {
      const thread = await db.notificationThread.findUnique({ where: { provider_channelId_threadKey: key } });
      const derived = await derivedStatus(db, d);
      if (!thread || !derived || derived === thread.status) return;
      threadId = thread.id;
      subject ??= await subjectOf(db, d, pass.deps.origin ?? null);
      await pace(pass, channelKey(d));
      await provider.updateMessage(d.channelId, thread.parentTs, renderParent(subject, derived));
      await db.notificationThread.updateMany({ where: { id: thread.id }, data: { status: derived } });
    }
  } catch (err) {
    if (err instanceof ChatError && err.code === "message_not_found" && threadId) {
      log.info({ ...key }, "thread parent is gone; next event starts a new one");
      await db.notificationThread.deleteMany({ where: { id: threadId } }).catch((e: unknown) => {
        log.warn({ err: e, threadId }, "could not drop the stale thread row");
      });
      return;
    }
    if (err instanceof ChatError && err.code === "rate_limited") holdChannel(pass, d, err.retryAfterMs);
    log.warn({ err, ...key }, "could not update the thread parent status");
  }
}

async function deliver(pass: Pass, provider: ChatProvider, d: Delivery): Promise<Outcome> {
  const { db } = pass.deps;
  const payload = d.event.payload as unknown as WorkflowPayload;
  try {
    if (
      d.viaSubscription &&
      !(await channelStillSubscribed(db, factsOfEvent(d.event), { provider: d.provider, channelId: d.channelId }))
    ) {
      await db.notificationDelivery.update({
        where: { id: d.id },
        data: { state: "failed", lastError: "not_subscribed" },
      });
      return "ok";
    }
    const where = { provider: d.provider, channelId: d.channelId, threadKey: d.threadKey };
    const thread =
      (await db.notificationThread.findUnique({ where: { provider_channelId_threadKey: where } })) ??
      (await openThread(pass, provider, d, payload));
    const spend = d.includeCost && d.event.runId ? (await spendLine(db, d.event.runId)) || null : null;
    await pace(pass, channelKey(d));
    const msg = { ...renderEvent(payload, spend, pass.deps.origin ?? null), username: senderName(payload) };
    const { ts } = await provider.postMessage(d.channelId, msg, {
      threadTs: thread.parentTs,
      broadcast: broadcasts(payload),
    });
    await db.notificationDelivery.update({
      where: { id: d.id },
      data: { state: "delivered", deliveredAt: pass.now, messageTs: ts, lastError: null, attempts: { increment: 1 } },
    });
    await refreshParent(pass, provider, d);
    return "ok";
  } catch (err) {
    return handleFailure(pass, d, err);
  }
}

async function handleFailure(pass: Pass, d: Delivery, err: unknown): Promise<Outcome> {
  const { db } = pass.deps;
  const { now } = pass;
  const chat = err instanceof ChatError ? err : null;
  const message = chat?.slackError ?? shortReason(err instanceof Error ? err.message : String(err)) ?? "unknown error";
  switch (chat?.code) {
    case "rate_limited":
      holdChannel(pass, d, chat.retryAfterMs);
      await db.notificationDelivery.update({
        where: { id: d.id },
        data: { nextAttemptAt: new Date(now.getTime() + (chat.retryAfterMs ?? CHANNEL_GAP_MS)) },
      });
      return "stop_thread";
    case "channel_unreachable":
      pass.blocked.add(channelKey(d));
      log.warn(
        { provider: d.provider, channelId: d.channelId, error: message },
        "channel unreachable; failing its deliveries",
      );
      await db.notificationDelivery.updateMany({
        where: { provider: d.provider, channelId: d.channelId, state: "pending" },
        data: { state: "failed", lastError: message },
      });
      await db.notificationChannel.updateMany({
        where: { provider: d.provider, channelId: d.channelId },
        data: { lastError: message, lastErrorAt: now },
      });
      return "stop_thread";
    case "auth_failed":
      pass.state.pausedUntil = new Date(now.getTime() + AUTH_PAUSE_MS);
      log.error(
        { provider: d.provider, error: message },
        "chat auth failed; pausing notification delivery for 5 minutes",
      );
      return "stop_pass";
    default: {
      if (chat?.code === "message_not_found") {
        // The thread's parent is gone (reply to a deleted parent): start over on the retry.
        await db.notificationThread.deleteMany({
          where: { provider: d.provider, channelId: d.channelId, threadKey: d.threadKey },
        });
      }
      const attempts = d.attempts + 1;
      const failed = attempts >= MAX_ATTEMPTS;
      if (!chat) log.warn({ err, deliveryId: d.id }, "notification delivery failed");
      await db.notificationDelivery.update({
        where: { id: d.id },
        data: {
          attempts,
          lastError: message,
          ...(failed ? { state: "failed" } : { nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)) }),
        },
      });
      return "stop_thread";
    }
  }
}

/** Expired pause: auth.test every provider; true when delivery may resume. */
async function recheckAuth(deps: DispatcherDeps, state: DispatcherState, now: Date): Promise<boolean> {
  for (const provider of Object.values(deps.chat)) {
    if (!provider) continue;
    try {
      await provider.authTest();
    } catch (err) {
      const stillRevoked = err instanceof ChatError && err.code === "auth_failed";
      state.pausedUntil = new Date(now.getTime() + (stillRevoked ? AUTH_PAUSE_MS : AUTH_RECHECK_RETRY_MS));
      if (!stillRevoked) log.warn({ err, provider: provider.name }, "auth re-check failed; retrying shortly");
      return false;
    }
  }
  for (const notifier of Object.values(deps.personal ?? {})) {
    if (!notifier) continue;
    try {
      await notifier.check();
    } catch (err) {
      const stillRevoked = err instanceof PersonalNotifyError && err.code === "auth_failed";
      state.pausedUntil = new Date(now.getTime() + (stillRevoked ? AUTH_PAUSE_MS : AUTH_RECHECK_RETRY_MS));
      return false;
    }
  }
  state.pausedUntil = undefined;
  log.info("chat auth restored; resuming notification delivery");
  return true;
}

type PersonalRow = Prisma.PersonalNotificationGetPayload<object>;

/** The message for a personal row, or the reason it must not go out now (checked live, just before sending). */
async function personalMessage(pass: Pass, d: PersonalRow): Promise<{ text: string; blocks: unknown[] } | string> {
  const { db } = pass.deps;
  if (d.kind === "mention") {
    const payload = d.payload as unknown as MentionPayload;
    if (!(await peopleWantingMention(db, [d.principalId], payload.documentId)).has(d.principalId)) return "turned_off";
    const viewer = {
      kind: "principal" as const,
      principalId: d.principalId,
      actsFor: await actsForPrincipal(db, d.principalId),
    };
    if ((await documentAccess(db, payload.documentId, viewer)) === "none") return "no_access";
    return renderMention(payload, pass.deps.origin ?? null);
  }
  if (d.kind === "event" && d.eventId) {
    const event = await db.workflowEvent.findUnique({ where: { id: d.eventId } });
    if (!event) return "event_gone";
    if (!(await personStillSubscribed(db, factsOfEvent(event), d.principalId))) return "not_subscribed";
    return renderSubscribedEvent(db, event, pass.deps.origin ?? null);
  }
  if (d.kind === "agent_message" || d.kind === "notifier_stopped") {
    const payload = d.payload as unknown as { agentId?: unknown; text?: unknown };
    if (typeof payload.agentId !== "string") return "unknown_kind";
    const agent = await db.agent.findUnique({
      where: liveAgentWhere({ id: payload.agentId }),
      select: { name: true, ownerId: true },
    });
    if (!agent) return "agent_gone";
    // Only the agent's owner, or a current member of the team that owns it: never anyone else.
    if (!(await ownerRecipients(db, agent.ownerId)).includes(d.principalId)) return "not_owner";
    if (d.kind === "notifier_stopped") return renderNotifierStopped(agent.name);
    return typeof payload.text === "string" ? renderAgentMessage(agent.name, payload.text) : "unknown_kind";
  }
  return "unknown_kind";
}

/** Delivers one personal message; "stop_pass" on an auth failure, "stop_provider" on a rate limit. */
async function deliverPersonal(
  pass: Pass,
  provider: PersonalNotifyProvider,
  d: PersonalRow,
): Promise<"ok" | "stop_provider" | "stop_pass"> {
  const { db } = pass.deps;
  const notifier = pass.deps.personal?.[provider];
  if (!notifier) return "ok";
  const fail = (lastError: string) =>
    db.personalNotification.update({ where: { id: d.id }, data: { state: "failed", lastError } });
  try {
    const address = await notifier.resolveAddress(db, d.principalId);
    if (!address) {
      await fail("not_linked");
      return "ok";
    }
    const message = await personalMessage(pass, d);
    if (typeof message === "string") {
      await fail(message);
      return "ok";
    }
    await pace(pass, `personal\u0000${provider}\u0000${d.principalId}`);
    await notifier.send(address, message);
    await db.personalNotification.update({
      where: { id: d.id },
      data: { state: "delivered", deliveredAt: pass.now, lastError: null, attempts: { increment: 1 } },
    });
    return "ok";
  } catch (err) {
    const e = err instanceof PersonalNotifyError ? err : null;
    const reason = e?.reason ?? "unknown_error";
    switch (e?.code) {
      case "rate_limited": {
        const until = new Date(pass.now.getTime() + (e.retryAfterMs ?? CHANNEL_GAP_MS));
        (pass.state.personalBlockedUntil ??= new Map()).set(provider, until);
        await db.personalNotification.update({ where: { id: d.id }, data: { nextAttemptAt: until } });
        return "stop_provider";
      }
      case "recipient_unreachable":
        log.warn({ provider, deliveryId: d.id, error: reason }, "person unreachable; their message failed");
        await fail(reason);
        return "ok";
      case "auth_failed":
        pass.state.pausedUntil = new Date(pass.now.getTime() + AUTH_PAUSE_MS);
        log.error(
          { provider, error: reason },
          "personal notify auth failed; pausing notification delivery for 5 minutes",
        );
        return "stop_pass";
      default: {
        // Never the error itself: a provider's message could carry the person's text.
        if (!e)
          log.warn(
            { provider, deliveryId: d.id, errorName: err instanceof Error ? err.name : typeof err },
            "personal message failed",
          );
        const attempts = d.attempts + 1;
        const failed = attempts >= MAX_ATTEMPTS;
        await db.personalNotification.update({
          where: { id: d.id },
          data: {
            attempts,
            lastError: reason,
            ...(failed ? { state: "failed" } : { nextAttemptAt: new Date(pass.now.getTime() + backoffMs(attempts)) }),
          },
        });
        return "ok";
      }
    }
  }
}

/** The personal messages that are due, oldest first; returns how many were attempted and whether the pass is over. */
async function personalPass(pass: Pass, clock: () => Date, attemptedBefore: number): Promise<number> {
  const { deps, state, now } = pass;
  const ready = Object.keys(deps.personal ?? {}) as PersonalNotifyProvider[];
  if (ready.length === 0) return 0;
  const holds = state.personalBlockedUntil;
  for (const [key, until] of holds ?? []) if (until <= now) holds?.delete(key);
  const open = ready.filter((p) => !holds?.has(p));
  if (open.length === 0) return 0;
  const due = await deps.db.personalNotification.findMany({
    where: {
      state: "pending",
      nextAttemptAt: { lte: now },
      provider: { in: open },
      ...(deps.personalPrincipalIds ? { principalId: { in: [...deps.personalPrincipalIds] } } : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: BATCH,
  });
  const stopped = new Set<string>();
  let attempted = 0;
  for (const d of due) {
    if (stopped.has(d.provider)) continue;
    if (attemptedBefore + attempted > 0 && clock().getTime() - now.getTime() >= PASS_BUDGET_MS) return attempted;
    if (!(await tryAcquireLease(deps.db, deps.leaseScope ?? DISPATCH_LEASE_SCOPE, deps.holder, LEASE_TTL_MS))) {
      log.warn({ holder: deps.holder }, "lost the dispatch lease mid-pass; stopping");
      return attempted;
    }
    attempted++;
    const outcome = await deliverPersonal(pass, d.provider as PersonalNotifyProvider, d);
    if (outcome === "stop_pass") return attempted;
    if (outcome === "stop_provider") stopped.add(d.provider);
  }
  return attempted;
}

/** One pass: deliver what is due. Returns the number of deliveries attempted. */
export async function dispatchOnce(deps: DispatcherDeps): Promise<number> {
  const state = (deps.state ??= {});
  const clock = deps.now ?? (() => new Date());
  const now = clock();
  const { db } = deps;
  if (!(await tryAcquireLease(db, deps.leaseScope ?? DISPATCH_LEASE_SCOPE, deps.holder, LEASE_TTL_MS))) return 0;
  if (state.pausedUntil) {
    if (state.pausedUntil > now) return 0;
    if (!(await recheckAuth(deps, state, now))) return 0;
  }

  const pass: Pass = { deps, state, now, blocked: new Set(), lastCall: new Map() };
  const channels = await channelPass(pass, clock);
  if (channels.stop) return channels.attempted;
  return channels.attempted + (await personalPass(pass, clock, channels.attempted));
}

/** The channel deliveries that are due, thread by thread; `stop` ends the whole pass. */
async function channelPass(pass: Pass, clock: () => Date): Promise<{ attempted: number; stop: boolean }> {
  const { deps, state, now } = pass;
  const { db } = deps;
  const holds = state.channelBlockedUntil;
  for (const [key, until] of holds ?? []) if (until <= now) holds?.delete(key);
  const scope = deps.channelIdPrefix ? { channelId: { startsWith: deps.channelIdPrefix } } : {};
  const due = await db.notificationDelivery.findMany({
    where: { state: "pending", nextAttemptAt: { lte: now }, ...scope },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: BATCH,
    include: { event: true },
  });
  const threads = new Map<string, Delivery[]>();
  for (const d of due) {
    const key = `${channelKey(d)}\u0000${d.threadKey}`;
    const group = threads.get(key);
    if (group) group.push(d);
    else threads.set(key, [d]);
  }

  let attempted = 0;
  for (const group of threads.values()) {
    const head = group[0];
    const provider = deps.chat[head.provider as ChatProviderName];
    if (!provider || pass.blocked.has(channelKey(head)) || holds?.has(channelKey(head))) continue;
    // An older pending delivery that is not yet due holds the whole thread.
    const older = await db.notificationDelivery.findFirst({
      where: {
        provider: head.provider,
        channelId: head.channelId,
        threadKey: head.threadKey,
        state: "pending",
        createdAt: { lt: head.createdAt },
      },
      select: { id: true },
    });
    if (older) continue;
    for (const d of group) {
      if (pass.blocked.has(channelKey(d))) break;
      if (attempted > 0 && clock().getTime() - now.getTime() >= PASS_BUDGET_MS) return { attempted, stop: true };
      if (!(await tryAcquireLease(db, deps.leaseScope ?? DISPATCH_LEASE_SCOPE, deps.holder, LEASE_TTL_MS))) {
        log.warn({ holder: deps.holder }, "lost the dispatch lease mid-pass; stopping");
        return { attempted, stop: true };
      }
      attempted++;
      const outcome = await deliver(pass, provider, d);
      if (outcome === "stop_pass") return { attempted, stop: true };
      if (outcome === "stop_thread") break;
    }
  }
  return { attempted, stop: false };
}

/**
 * Deletes events (and their deliveries) older than `days` with no pending
 * delivery. `only` narrows the candidates further (tests scope it to their own rows).
 */
export async function pruneWorkflowEvents(
  db: PrismaClient,
  now: Date,
  days = 30,
  only: Prisma.WorkflowEventWhereInput = {},
): Promise<number> {
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const { count } = await db.workflowEvent.deleteMany({
    where: {
      ...only,
      createdAt: { lt: cutoff },
      deliveries: { none: { state: "pending" } },
      hookDeliveries: { none: { state: "pending" } },
      personalDeliveries: { none: { state: "pending" } },
      notifierEvents: { none: { state: "pending" } },
    },
  });
  return count;
}

/** Deletes personal messages older than `days` that are no longer pending. */
export async function prunePersonalNotifications(db: PrismaClient, now: Date, days = 30): Promise<number> {
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const { count } = await db.personalNotification.deleteMany({
    where: { createdAt: { lt: cutoff }, state: { not: "pending" } },
  });
  return count;
}

export interface DispatcherHandle {
  /** Resolves once a pass already in flight has finished or timed out; no pass starts after. */
  stop(): Promise<void>;
}

export function startNotificationDispatcher(deps: DispatcherDeps & { intervalMs?: number }): DispatcherHandle {
  deps.state ??= {};
  let lastPrune = 0;
  const loop = startInterval({
    name: "notification-dispatcher",
    everyMs: deps.intervalMs ?? 2000,
    timeoutMs: LOOP_TICK_TIMEOUT_MS,
    tick: async () => {
      await dispatchOnce(deps);
      const nowMs = Date.now();
      if (nowMs - lastPrune >= PRUNE_EVERY_MS) {
        lastPrune = nowMs;
        const pruned = await pruneWorkflowEvents(deps.db, new Date(nowMs));
        if (pruned > 0) log.info({ pruned }, "pruned old workflow events");
        const prunedPersonal = await prunePersonalNotifications(deps.db, new Date(nowMs));
        if (prunedPersonal > 0) log.info({ pruned: prunedPersonal }, "pruned old personal messages");
      }
    },
  });
  return { stop: () => loop.stop() };
}
