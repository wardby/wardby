---
id: errors/subscription-target-invalid
title: Subscription target refused (subscription_target_invalid)
summary: deliverTo names a Slack channel no admin has linked, or a target that event kind cannot use.
audience: all
tags: [error, subscription_target_invalid, subscribe, deliverTo, dm]
appliesTo: ">=0.12.0"
---

# Subscription target refused

`subscription_target_invalid` means [`subscribe`](../subscribe-to-events.md)
can't send to the `deliverTo` you gave:

- "is not linked": a subscription can post only to a Slack channel an admin
  has linked with `link_notification_channel`. Ask an admin to link it, or use
  `{ "type": "dm" }`.
- "pass the Slack channel id": use the channel's id (`C…`, from the channel's
  details in Slack), not its `#name`.
- "can only be delivered as dm": `comment_mention` messages go only to the
  person mentioned.

See [Send workflow updates to Slack](../slack-notifications.md).
