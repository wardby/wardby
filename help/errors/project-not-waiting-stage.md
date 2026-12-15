---
id: errors/project-not-waiting-stage
title: The newest stage cannot wait (project_not_waiting_stage)
summary: project_waiting was refused because the project's newest stage has moved on or ended, or has no documents.
audience: operator
tags: [error, router, project_waiting, project_not_waiting_stage]
appliesTo: ">=0.12.0"
---

# project_not_waiting_stage

A router's `project_waiting` tool returns `project_not_waiting_stage` when the project's newest stage cannot wait: it has moved on or ended, or it is a stage with no set (a children stage). Nothing changed.

See [How a router finishes a project](../router-finish.md).
