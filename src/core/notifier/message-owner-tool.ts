/**
 * Built-in `message_owner` tool: the only tool a notifier agent's runs get (docs/event-subscriptions.md, "Notifier
 * agents"). It queues one personal message (a Slack direct message today) to the agent's owner, or to each current
 * member of the team that owns it. It takes no recipient, so whatever the event text says, it can reach no one else.
 *
 * The runner masks every attached secret's value in the arguments before this handler runs (POSTING_TOOL_NAMES in
 * secret-guard.ts), so the stored text is already redacted. Messages go through the same outbox, retries and pacing
 * as every other direct message (notification-dispatcher.ts), which checks the recipient again before sending.
 * Never throws: failures are JSON error results.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PrismaClient } from "#prisma";
import type { LoadedTool } from "../../providers/engine/types.js";
import { liveAgentWhere } from "../live-agent.js";
import { PERSONAL_NOTIFY_PROVIDERS } from "../personal-notify/types.js";
import { ownerRecipients } from "./recipients.js";

export const MESSAGE_OWNER_TOOL_NAME = "message_owner";
export const MESSAGE_OWNER_MAX_CHARS = 2000;
export const MESSAGE_OWNER_MAX_PER_RUN = 5;

export const MESSAGE_OWNER_TOOL_DEF: LoadedTool = {
  name: MESSAGE_OWNER_TOOL_NAME,
  description:
    "Sends a direct message to the people this agent works for: its owner, or each member of the team that owns it. " +
    "It cannot be sent to anyone else. Write plain words: what happened, why it matters, and a link when you have one. " +
    `Up to ${MESSAGE_OWNER_MAX_CHARS} characters; at most ${MESSAGE_OWNER_MAX_PER_RUN} messages per run, so group events ` +
    "into one message where you can.",
  jsonSchema: {
    type: "object",
    properties: { text: { type: "string", minLength: 1, maxLength: MESSAGE_OWNER_MAX_CHARS } },
    required: ["text"],
    additionalProperties: false,
  },
};

const Args = z.object({ text: z.string().trim().min(1).max(MESSAGE_OWNER_MAX_CHARS) }).strict();

export interface MessageOwnerPayload {
  kind: "agent_message";
  agentId: string;
  runId: string;
  text: string;
}

export interface MessageOwnerContext {
  db: Pick<PrismaClient, "agent" | "team" | "hostIdentity" | "personalNotification">;
  runId: string;
  agentId: string;
}

const result = (value: Record<string, unknown>) => JSON.stringify(value);

/**
 * `toolCallId` (the model's call id) keys the rows, so a replayed step queues nothing twice; without one (tests,
 * an engine that gives none) a random key is used.
 */
export async function handleMessageOwnerTool(
  argsJson: string,
  ctx: MessageOwnerContext,
  toolCallId?: string,
): Promise<string> {
  let raw: unknown;
  try {
    raw = JSON.parse(argsJson);
  } catch {
    return result({ error: "invalid_arguments", message: "Arguments must be a JSON object with text." });
  }
  const parsed = Args.safeParse(raw);
  if (!parsed.success) {
    return result({
      error: "invalid_arguments",
      message: `text must be 1 to ${MESSAGE_OWNER_MAX_CHARS} characters.`,
    });
  }
  const { db, runId, agentId } = ctx;
  try {
    const sent = await db.personalNotification.findMany({
      where: { kind: "agent_message", dedupeKey: { startsWith: `agent_message:${runId}:` } },
      select: { dedupeKey: true },
    });
    const call = (toolCallId ?? randomUUID()).replaceAll(":", "_");
    const calls = new Set(sent.map((s) => s.dedupeKey.split(":")[2]));
    if (calls.has(call)) return result({ sent: true });
    if (calls.size >= MESSAGE_OWNER_MAX_PER_RUN) {
      return result({
        error: "message_limit",
        message: `This run already sent ${MESSAGE_OWNER_MAX_PER_RUN} messages. Put anything else in your final summary.`,
      });
    }
    const agent = await db.agent.findUnique({ where: liveAgentWhere({ id: agentId }), select: { ownerId: true } });
    const people = await ownerRecipients(db, agent?.ownerId ?? null);
    const links = people.length
      ? await db.hostIdentity.findMany({
          where: { principalId: { in: people }, provider: { in: [...PERSONAL_NOTIFY_PROVIDERS] } },
          select: { principalId: true, provider: true },
        })
      : [];
    if (links.length === 0) {
      return result({
        error: "no_recipient",
        message: "Nobody this agent works for has linked an account for direct messages, so nothing was sent.",
      });
    }
    const payload: MessageOwnerPayload = { kind: "agent_message", agentId, runId, text: parsed.data.text };
    await db.personalNotification.createMany({
      data: links.map((l) => ({
        kind: "agent_message",
        dedupeKey: `agent_message:${runId}:${call}:${l.principalId}:${l.provider}`,
        principalId: l.principalId,
        provider: l.provider,
        payload: { ...payload },
      })),
      skipDuplicates: true,
    });
    return result({ sent: true, recipients: new Set(links.map((l) => l.principalId)).size });
  } catch {
    // Never the error itself: it could carry the message text.
    return result({ error: "message_failed", message: "The message could not be queued. Try once more." });
  }
}
