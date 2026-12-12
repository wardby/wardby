---
id: errors/subscription-limit
title: Too many subscriptions (subscription_limit)
summary: A person or team may own at most 100 event subscriptions.
audience: all
tags: [error, subscription_limit, subscribe, subscriptions, limit]
appliesTo: ">=0.12.0"
---

# Too many subscriptions

`subscription_limit` means you (or the team) already own 100 event
subscriptions. Remove ones you no longer need with
[`unsubscribe`](../unsubscribe-from-events.md), or combine them: one
subscription can list several event kinds, and `watching` covers every agent
you watch.
