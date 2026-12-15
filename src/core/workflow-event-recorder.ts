/**
 * Turns an emitted workflow event into outbox rows: resolves the event's work
 * item (given, else the run's attribution, else the PR's issue link), finds
 * the channel links that match (project links by the item's project, agent
 * links by the event's agent), filters each link's event kinds, de-duplicates
 * by channel, and writes one WorkflowEvent plus one NotificationDelivery per
 * channel in a transaction. The same transaction writes one RunHookDelivery
 * per run hook on the event's agent that takes the event (hookWants), so Slack
 * and run hooks share one event stream. Channel links never take run_completed.
 * Event subscriptions are the third reader (core/event-subscriptions/match.ts): a
 * matched channel joins the link channels (one post per channel, marked
 * viaSubscription when no link asked for it), and each person to tell gets one
 * PersonalNotification per ready personal provider they linked (once per event,
 * person and provider), rendered from the event when it is sent. A matched notifier agent gets one NotifierEvent
 * (core/notifier/batches.ts takes them in batches), only when a personal provider is set up: without one its
 * messages could reach nobody.
 * A dedupeKey that already exists is a no-op, so redeliveries and repeated
 * finalizers record a fact once. Writes nothing when nothing matches.
 */
import { Prisma, type PrismaClient } from "#prisma";
import { projectOf } from "../providers/issue-tracker/types.js";
import { matchSubscriptions, repositoryAgentIds, type MatchDb } from "./event-subscriptions/match.js";
import { hookWants } from "./run-hooks/match.js";
import { threadKeys, WAITING_FOR_ME, type WorkflowEventInput, type WorkflowEventSink } from "./workflow-events.js";

export type RecorderDb = MatchDb &
  Pick<
    PrismaClient,
    | "notificationChannel"
    | "workflowEvent"
    | "notificationDelivery"
    | "runAttribution"
    | "issuePullRequest"
    | "runHook"
    | "runHookDelivery"
    | "hostIdentity"
    | "personalNotification"
    | "notifierEvent"
    | "$transaction"
  >;

type ChannelRow = { provider: string; channelId: string; includeCost: boolean; viaSubscription: boolean };

/** The channel deliveries an event gets: none for run_completed or without a chat provider. */
async function matchChannels(
  db: RecorderDb,
  input: WorkflowEventInput,
  item: { provider: string; key: string } | null,
  enabledProviders: readonly string[],
  agentIds: readonly string[],
): Promise<ChannelRow[]> {
  // run_completed reaches hooks only; waiting_for_me is about one person and reaches only their own subscriptions.
  if (enabledProviders.length === 0 || input.payload.kind === "run_completed" || input.payload.kind === WAITING_FOR_ME)
    return [];
  const or: Prisma.NotificationChannelWhereInput[] = [];
  if (item) or.push({ issueProvider: item.provider, projectKey: projectOf(item.key) });
  if (agentIds.length > 0) or.push({ agentId: { in: [...agentIds] } });
  if (or.length === 0) return [];
  const links = await db.notificationChannel.findMany({
    where: { provider: { in: [...enabledProviders] }, OR: or },
    select: { provider: true, channelId: true, events: true, includeCost: true },
  });
  const kind = input.payload.kind;
  const byChannel = new Map<string, ChannelRow>();
  for (const link of links) {
    if (link.events.length > 0 && !link.events.includes(kind)) continue;
    const key = `${link.provider}\u0000${link.channelId}`;
    const prev = byChannel.get(key);
    byChannel.set(key, {
      provider: link.provider,
      channelId: link.channelId,
      includeCost: (prev?.includeCost ?? false) || link.includeCost,
      viaSubscription: false,
    });
  }
  return [...byChannel.values()];
}

/** The enabled run hooks on the event's agents (its agent, or a repository event's linked agents) that take it. */
async function matchHooks(db: RecorderDb, input: WorkflowEventInput, agentIds: readonly string[]): Promise<string[]> {
  if (agentIds.length === 0) return [];
  const hooks = await db.runHook.findMany({
    where: { agentId: { in: [...agentIds] }, enabled: true },
    select: { id: true, events: true, statuses: true, runs: true },
  });
  const payload = input.payload as { kind: string; status?: unknown; parentRunId?: unknown };
  return hooks.filter((h) => hookWants(h, payload.kind, payload)).map((h) => h.id);
}

async function resolveWorkItem(
  db: RecorderDb,
  input: WorkflowEventInput,
): Promise<{ provider: string; key: string } | null> {
  if (input.workItem) return input.workItem;
  if (input.runId) {
    const attribution = await db.runAttribution.findUnique({
      where: { runId: input.runId },
      select: { workItem: { select: { provider: true, key: true } } },
    });
    if (attribution) return attribution.workItem;
  }
  if (input.pullRequest) {
    const pr = await db.issuePullRequest.findFirst({
      where: {
        codeProvider: input.pullRequest.codeProvider,
        repository: input.pullRequest.repository,
        number: input.pullRequest.number,
      },
      orderBy: { createdAt: "asc" },
      select: { issueProvider: true, issueKey: true },
    });
    if (pr) return { provider: pr.issueProvider, key: pr.issueKey };
  }
  return null;
}

export interface RecorderOptions {
  /** Chat providers configured (channel posts). */
  chat: readonly string[];
  /** Personal-notification providers set up fully (subscription DMs). */
  personal?: readonly string[];
}

export function createWorkflowEventRecorder(db: RecorderDb, opts: RecorderOptions): WorkflowEventSink {
  const enabledProviders = opts.chat;
  const personalProviders = opts.personal ?? [];
  return async (input) => {
    // Without a chat or personal provider only an agent's run hooks can take the event:
    // look for them first, so an event no hook takes costs one query.
    const noDelivery = enabledProviders.length === 0 && personalProviders.length === 0;
    if (noDelivery && !input.agentId && !input.repository) return;
    // A repository event has no agent of its own: the live agents linked to the repository stand in.
    const agentIds = input.agentId
      ? [input.agentId]
      : input.repository
        ? await repositoryAgentIds(db, input.repository.codeProvider, input.repository.repository)
        : [];
    const hookIds = await matchHooks(db, input, agentIds);
    if (noDelivery && hookIds.length === 0) return;
    const existing = await db.workflowEvent.findUnique({
      where: { dedupeKey: input.dedupeKey },
      select: { id: true },
    });
    if (existing) return;
    const item = await resolveWorkItem(db, input);
    const channels = await matchChannels(db, input, item, enabledProviders, agentIds);
    const where = input.pullRequest ?? input.repository;
    const subscribed = noDelivery
      ? null
      : await matchSubscriptions(db, {
          kind: input.payload.kind,
          runId: input.runId ?? null,
          agentId: input.agentId ?? null,
          codeProvider: where?.codeProvider ?? null,
          repository: where?.repository ?? null,
          prNumber: input.pullRequest?.number ?? null,
          workItem: item,
          payload: input.payload,
        });
    const allChannels = new Map(channels.map((c) => [`${c.provider}\u0000${c.channelId}`, c]));
    for (const [key, target] of subscribed?.channels ?? []) {
      if (!enabledProviders.includes(target.provider) || allChannels.has(key)) continue;
      allChannels.set(key, { ...target, includeCost: false, viaSubscription: true });
    }
    const people = [...(subscribed?.people ?? [])];
    const dms =
      people.length > 0 && personalProviders.length > 0
        ? await db.hostIdentity.findMany({
            where: { principalId: { in: people }, provider: { in: [...personalProviders] } },
            select: { principalId: true, provider: true },
          })
        : [];
    const threadKey = item
      ? threadKeys.issue(item.provider, item.key)
      : input.pullRequest
        ? threadKeys.pr(input.pullRequest.codeProvider, input.pullRequest.repository, input.pullRequest.number)
        : input.runId
          ? threadKeys.run(input.runId)
          : input.repository
            ? threadKeys.repository(input.repository.codeProvider, input.repository.repository)
            : input.payload.kind === WAITING_FOR_ME
              ? threadKeys.project(input.payload.projectId)
              : null;
    const notifiers = personalProviders.length > 0 ? [...(subscribed?.agents ?? [])] : [];
    // Channel deliveries need a thread; hook deliveries, DMs and notifier agents don't.
    const channelRows = threadKey ? [...allChannels.values()] : [];
    if (channelRows.length === 0 && hookIds.length === 0 && dms.length === 0 && notifiers.length === 0) return;
    const kind = input.payload.kind;
    try {
      await db.$transaction(async (tx) => {
        const event = await tx.workflowEvent.create({
          data: {
            kind,
            dedupeKey: input.dedupeKey,
            runId: input.runId ?? null,
            agentId: input.agentId ?? null,
            workItemProvider: item?.provider ?? null,
            workItemKey: item?.key ?? null,
            codeProvider: where?.codeProvider ?? null,
            repository: where?.repository ?? null,
            prNumber: input.pullRequest?.number ?? null,
            payload: input.payload,
          },
        });
        if (channelRows.length > 0 && threadKey) {
          await tx.notificationDelivery.createMany({
            data: channelRows.map((c) => ({
              eventId: event.id,
              provider: c.provider,
              channelId: c.channelId,
              threadKey,
              includeCost: c.includeCost,
              viaSubscription: c.viaSubscription,
            })),
          });
        }
        if (hookIds.length > 0) {
          await tx.runHookDelivery.createMany({ data: hookIds.map((hookId) => ({ eventId: event.id, hookId })) });
        }
        if (dms.length > 0) {
          // No text is stored: the dispatcher renders the event's own template inputs when it sends.
          await tx.personalNotification.createMany({
            data: dms.map((d) => ({
              kind: "event",
              dedupeKey: `event:${event.id}:${d.principalId}:${d.provider}`,
              principalId: d.principalId,
              provider: d.provider,
              eventId: event.id,
              payload: { kind: "event" },
            })),
            skipDuplicates: true,
          });
        }
        if (notifiers.length > 0) {
          await tx.notifierEvent.createMany({
            data: notifiers.map(([agentId, alwaysDirect]) => ({ agentId, eventId: event.id, alwaysDirect })),
            skipDuplicates: true,
          });
        }
      });
    } catch (err) {
      // A concurrent recording of the same fact won the dedupeKey: nothing to do.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return;
      throw err;
    }
  };
}
