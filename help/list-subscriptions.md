---
id: list-subscriptions
title: List your event subscriptions (list_subscriptions)
summary: list_subscriptions shows your event subscriptions and your teams', whether you muted each team one, and your default comment mention subscription.
audience: all
tags: [list_subscriptions, subscriptions, subscribe, notify me, event, watchers, get_agent, muted]
appliesTo: ">=0.12.0"
---

# List your event subscriptions

`list_subscriptions` takes no arguments. It returns:

- your default subscriptions first, with the ids `default:comment_mention`
  and `default:waiting_for_me` and whether each is `enabled`;
- every subscription you made, and every one a team you belong to owns, each
  with its `id`, `owner` (you, or the team's name), `events`, `filter`,
  `deliverTo`, and for a team one whether you `muted` it.

## Who is watching my agent?

If you own an agent, `get_agent` returns its `watchers`: who (a person or a
team), which events, and how they get them. You can see them but not change
them.

See [Subscribe to events](subscribe-to-events.md) and
[Unsubscribe or mute](unsubscribe-from-events.md).
