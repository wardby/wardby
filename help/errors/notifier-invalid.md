---
id: errors/notifier-invalid
title: Notifier agent refused (notifier_invalid)
summary: create_notifier_agent or update_notifier could not use a value you gave; the message names which.
audience: all
tags: [error, notifier_invalid, notifier, create_notifier_agent, update_notifier, everyMinutes, at, timezone]
appliesTo: ">=0.12.0"
---

# Notifier agent refused

`notifier_invalid` means
[`create_notifier_agent` or `update_notifier`](../notifier-agents.md) could not
use part of what you asked for. The message names it:

- "set everyMinutes or at, not both": a notifier sends batches every so many
  minutes or at set times, not both.
- "everyMinutes must be a whole number from 5 to 1440".
- "at times look like "09:00"": use 24-hour `HH:MM`, at most 24 of them.
- "is not a timezone": use a name such as `Europe/London`.
- "budgetUsd is per batch run": more than 0 and at most 5.
- "none of the starter models is available": your server can't run Claude
  Haiku 4.5; pass `model` with one from `list_models`.
- "is not an agent you own" or "is not a notifier agent": `update_notifier`
  works only on a notifier agent you (or your team) own. Make one with
  `create_notifier_agent`.
