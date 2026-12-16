---
id: subscribe-to-events
title: Subscribe to events — notify me when an agent's work fails or needs changes
summary: Watch an agent or router over MCP with subscribe and get a Slack direct message (or a linked-channel post) when its runs fail, reviews ask for changes, or pull requests merge.
audience: all
tags:
  [
    subscribe,
    subscriptions,
    notify me,
    notifications,
    event,
    events,
    watch,
    watch agent,
    watch router,
    watchers,
    direct message,
    slack,
    run_failed,
    review_posted,
    team,
    notifier,
    alwaysTellMe,
  ]
appliesTo: ">=0.12.0"
---

# Subscribe to events

`subscribe` tells wardby to message you when something happens: a run fails, a
review asks for changes, a pull request merges. You set it up yourself; no
admin is needed.

## Watch an agent or a router

The usual way to follow work is to watch the agent or router your team uses.
Watching a router also covers every agent it starts.

```json
{
  "event": ["run_failed", "review_posted"],
  "filter": { "agent": "<agent or router id>", "verdicts": ["CHANGES_REQUESTED"] },
  "deliverTo": { "type": "dm" }
}
```

- `event`: one kind or a list. [`list_event_kinds`](list-event-kinds.md)
  shows them all.
- `filter`: at least one of `agent`, `repository`, `projectKey`, `document`,
  `mine` (agents you or your team own) or `watching` (every agent you watch).
  `verdicts` narrows `review_posted`; `statuses` narrows `run_failed` and
  `run_completed`.
- `deliverTo`: `{ "type": "dm" }` (a Slack direct message, the default),
  `{ "type": "channel", "channel": "C…" }` for a channel an admin linked, or
  `{ "type": "agent", "agent": "<id>" }` for your
  [notifier agent](notifier-agents.md), which reads the events in batches and
  messages you what matters. With an agent, `"alwaysTellMe": true` also sends
  every event straight to you.
- `team`: a team you belong to. Every member is told; each can mute it.

## Before you get messages

- Connect Slack from the account menu (see
  [Slack messages when you're mentioned](slack-mention-dms.md)). `subscribe`
  warns you when you haven't, or when your server has no direct messages set
  up.
- You only hear about runs you could open: ones you started, or of agents you
  can run. If you can see an agent but not run it, `subscribe` says so.
  Access is checked again before every message.

You get one message per event, however many of your subscriptions match.

For "a fix is ready for me to look at", subscribe to
[`fix_ready`](fix-ready.md). For vulnerabilities found and fixed in a
repository, see [Vulnerability events](vulnerability-events.md). For a
message when work starts waiting on you, see
[Messages when work waits on you](waiting-for-me-messages.md).

See also [Notifier agents](notifier-agents.md),
[List your subscriptions](list-subscriptions.md),
[Unsubscribe or mute](unsubscribe-from-events.md), and the full guide,
[Subscribe to events](../docs/event-subscriptions.md).

## If it doesn't work

- [`subscription_invalid`](errors/subscription-invalid.md)
- [`subscription_target_invalid`](errors/subscription-target-invalid.md)
- [`subscription_limit`](errors/subscription-limit.md)
