---
id: errors/project-stage-unknown
title: Start at a stage that is not on the router's list (project_stage_unknown)
summary: request_work startAt, or a router's delegate_to_* stage, named a stage that is not on the router's stage list, or the router has no stage list; nothing started.
audience: operator
tags: [error, projects, request_work, startAt, start at a stage, stage list, delegate_to, project_stage_unknown]
appliesTo: ">=0.12.0"
---

# project_stage_unknown

`project_stage_unknown` (HTTP 400). Returned by `request_work` when `startAt` is not a label on the chosen router's stage list (labels match ignoring case), or the router has no stage list, or the router makes no project (`routerProject` `none`, see [A router that answers without a project](../router-project.md)). Nothing started and no project was made.

A router's `delegate_to_<agent>` call gets the same refusal, as its tool result, when its `stage` is not a label on the stage list of the router of the project it works for. No sub-agent started.

What to do:

- Read the router's list with `get_agent` (`stages`) and call again with one of its labels.
- Leave out `startAt` to let the router start the work where it decides, or `stage` for work that starts no stage.
- If you own the router, give it a list with `update_agent` `stages`.

See [A router's stage list](../router-stage-list.md#start-at-a-later-stage).
