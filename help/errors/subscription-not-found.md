---
id: errors/subscription-not-found
title: Subscription not found (subscription_not_found)
summary: No event subscription with that id is yours or a team's you belong to.
audience: all
tags: [error, subscription_not_found, unsubscribe, mute_subscription, subscriptions]
appliesTo: ">=0.12.0"
---

# Subscription not found

`subscription_not_found` means the id you gave to
[`unsubscribe` or `mute_subscription`](../unsubscribe-from-events.md) is not one
of your subscriptions or your teams'. It may already be removed, or belong to
someone else: you can't change another person's subscriptions, even on an
agent you own.

Get the ids from [`list_subscriptions`](../list-subscriptions.md).
