---
id: unsubscribe-from-events
title: Unsubscribe from events or mute a team's subscription
summary: unsubscribe removes one of your (or your team's) event subscriptions; mute_subscription stops a team's subscription for you only; the default mention subscription turns off and on.
audience: all
tags: [unsubscribe, mute_subscription, mute, subscriptions, notify me, stop notifications, comment_mention, event]
appliesTo: ">=0.12.0"
---

# Unsubscribe or mute

- `unsubscribe { id }` removes a subscription. A team's subscription is
  removed for every member.
- `mute_subscription { id, muted: true }` stops one of your team's
  subscriptions for you only. `muted: false` turns it back on.
- `unsubscribe { id: "default:comment_mention" }` turns off messages when
  you're mentioned in a comment. `subscribe` with
  `"event": "comment_mention"` and no filter turns them back on. This is the
  same switch as **Slack message when mentioned** in the account menu.

Messages already waiting to be sent are dropped too: wardby checks your
subscriptions again just before each message.

Get the ids from [`list_subscriptions`](list-subscriptions.md). An id that is
not yours or your team's gives
[`subscription_not_found`](errors/subscription-not-found.md).

See [Subscribe to events](subscribe-to-events.md).
