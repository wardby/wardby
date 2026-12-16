---
id: errors/subscription-invalid
title: Subscription refused (subscription_invalid)
summary: subscribe could not use an event kind, filter or team you gave; the message names which.
audience: all
tags: [error, subscription_invalid, subscribe, filter, event, team, watch]
appliesTo: ">=0.12.0"
---

# Subscription refused

`subscription_invalid` means [`subscribe`](../subscribe-to-events.md) could not
use part of what you asked for. The message names it:

- "is not an event kind": pick one from
  [`list_event_kinds`](../list-event-kinds.md).
- "set at least one of agent, repository, project, document, mine, watching":
  a subscription must say which work it covers (`waiting_for_me` needs none).
- "does not take the … filter": `verdicts` only works with `review_posted`,
  and `statuses` only with `run_failed` and `run_completed`;
  `comment_mention` only takes `document`, and `waiting_for_me` only `agent`,
  `projectKey` and `document`.
- "is not an agent you can see" or "is not a document you can read": you need
  access to what you watch.
- "repository must look like org/repo" or "is not a project key": check the
  value.
- "is not a team you belong to": `team` must be a team you are a member of.
- "comment_mention is personal" or "waiting_for_me is personal": a team can't
  subscribe to these.
- "subscribe to … on its own": `comment_mention` and `waiting_for_me` can't
  share a subscription with other kinds.
- "alwaysTellMe goes with deliverTo { type: 'agent' }": a `dm` subscription
  already tells you directly; `alwaysTellMe` is for a
  [notifier agent](../notifier-agents.md) subscription.
- "a notifier agent cannot watch itself".
