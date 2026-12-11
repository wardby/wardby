---
id: notifier-agents
title: Notifier agents — a cheap agent that reads your events and messages you
summary: create_notifier_agent makes a small agent from the starter template that gets your subscribed events in batches, applies your preferences in plain words, and messages you what matters.
audience: all
tags:
  [
    notifier,
    notifier agent,
    create_notifier_agent,
    update_notifier,
    starter template,
    preferences,
    batch,
    batching,
    digest,
    summary,
    notify me,
    always tell me,
    alwaysTellMe,
    deliverTo agent,
    subscribe,
  ]
appliesTo: ">=0.12.0"
---

# Notifier agents

A notifier agent reads the events you [subscribe](subscribe-to-events.md) it
to, in batches, and decides what to tell you, how to group it and how to word
it, following preferences you write in plain words. It runs on a cheap model
and its spend is capped like any agent's.

## Set one up

1. `create_notifier_agent` with a `name` and your `preferences`, for example
   `"- Tell me about failures on your-org/payments.\n- Skip runs that succeeded."`.
   The starter template uses Claude Haiku 4.5, $0.25 per batch run, and a
   batch every 15 minutes. Pass `ownerId` (a team's principal id) for a team
   notifier: it messages each member.
2. `subscribe` with `"deliverTo": { "type": "agent", "agent": "<its id>" }`.
   The notifier must be yours (or, with `team`, the team's).
3. Change your preferences later with `update_agent` (`systemPrompt`); they
   sit under `## My preferences`.

## Alerts that must reach you

Add `"alwaysTellMe": true` to the subscription. Those events go straight to
you as direct messages whatever the agent decides, and reach the agent only
for context.

## When batches go out

- `everyMinutes`: every 5 to 1440 minutes (default 15), or
- `at`: times such as `["09:00", "17:00"]` in the agent's `timezone`.

Change them with `update_notifier`. An empty batch starts no run, and a batch
lists at most 50 events ("and N more" past that).

## Why wasn't something sent?

Read the batch run's final text with `get_run_text`: the agent ends with one
line per event, sent or skipped, and why. Events you can no longer see are
dropped before the batch reaches the agent.

## When the budget runs out

The notifier stops and you get one direct message. "Always tell me" events
keep coming. Raise `budgetUsd` with `update_agent`, then call
`update_notifier` to start it again. `get_agent` and `update_notifier` show
whether it is stopped and how many events are waiting.

The agent can only message you: see [message_owner](message-owner-tool.md).
The full guide is
[Notifier agents](../docs/event-subscriptions.md#notifier-agents).

## If it doesn't work

- [`notifier_invalid`](errors/notifier-invalid.md)
- [`subscription_target_invalid`](errors/subscription-target-invalid.md)
