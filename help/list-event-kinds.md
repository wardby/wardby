---
id: list-event-kinds
title: List the events you can subscribe to (list_event_kinds)
summary: list_event_kinds shows every event kind with a plain description, the filters it takes, and where its messages can go.
audience: all
tags: [list_event_kinds, event, events, event kinds, subscribe, notify me, filters]
appliesTo: ">=0.12.0"
---

# List the events you can subscribe to

`list_event_kinds` takes no arguments. For each event kind it returns:

- `description`: what happened, in plain words;
- `filters`: the filters [`subscribe`](subscribe-to-events.md) accepts for it;
- `targets`: where its messages can go (`dm`, `channel`, or `agent`: your
  [notifier agent](notifier-agents.md)).

Today's kinds: `issue_picked_up`, `run_failed`, `run_blocked`, `pr_opened`,
`review_posted`, `review_fix`, [`fix_ready`](fix-ready.md), `pr_closed`, `packages_audited`,
[`vulnerability_found` and `vulnerability_fixed`](vulnerability-events.md),
`run_completed`, `comment_mention` and
[`waiting_for_me`](waiting-for-me-messages.md). New kinds show up here as
wardby adds them.

`comment_mention` and `waiting_for_me` are personal: they only reach the
person mentioned, or the person the work waits on, and everyone has them on
by default as direct messages.

See [Subscribe to events](subscribe-to-events.md).
