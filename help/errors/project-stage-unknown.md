---
id: errors/project-stage-unknown
title: Start at a stage that is not on the router's list (project_stage_unknown)
summary: request_work startAt named a stage that is not on the chosen router's stage list, or the router has no stage list; nothing started.
audience: operator
tags: [error, projects, request_work, startAt, start at a stage, stage list, project_stage_unknown]
appliesTo: ">=0.12.0"
---

# project_stage_unknown

`project_stage_unknown` (HTTP 400). Returned by `request_work` when `startAt` is not a label on the chosen router's stage list (labels match ignoring case), or the router has no stage list. Nothing started and no project was made.

What to do:

- Read the router's list with `get_agent` (`stages`) and call again with one of its labels.
- Leave out `startAt` to let the router start the work where it decides.
- If you own the router, give it a list with `update_agent` `stages`.

See [A router's stage list](../router-stage-list.md#start-at-a-later-stage).
