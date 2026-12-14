---
id: errors/project-done-not-approved
title: The project's newest stage is not approved (project_done_not_approved)
summary: A router's project_done was refused because the project's newest stage is not approved, or has already moved on or ended.
audience: operator
tags: [error, router, project_done, projects, project_done_not_approved]
appliesTo: ">=0.12.0"
---

# project_done_not_approved

A router's `project_done` tool returns `project_done_not_approved` when the project's newest stage is not approved: its documents are still being written or in review, an options stage has no option chosen, it is a children stage, or the stage has moved on or ended. Nothing changed.

The router finishes a project only after the newest stage's work is approved. If the work is not finished, the router starts the next stage, or (with an explicit finish) says what it is waiting on with `project_waiting`.

See [How a router finishes a project](../router-finish.md).
