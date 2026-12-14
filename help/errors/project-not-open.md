---
id: errors/project-not-open
title: The project is parked, done or ended (project_not_open)
summary: No router or agent run starts for a project that is parked, done or ended. Unpark or reopen the project first.
audience: operator
tags: [error, projects, parked, ended, router, sub-agent, project_not_open]
appliesTo: ">=0.12.0"
---

# project_not_open

`project_not_open` (HTTP 409). No router or agent run starts for a project that is parked, done or ended. You see it when:

- a router run for the project would start (a review action queued before the project was parked or ended records this outcome on its router job, and nothing starts);
- a run working for the project tries to start a sub-agent: the tool result says `project_not_open`, and the run carries on without it.

Review actions on a parked project's documents are held and route nothing, so they never reach this refusal; on a done or ended project they are refused with [`project_closed`](project-closed.md). Runs that were already going when the project was parked or ended are not stopped.

To start work on it again, its owner unparks it (**Unpark**, or `update_project` with `action: "unpark"`) or reopens it (**Reopen project**, or `action: "reopen"`). Every review action held while it was closed is then routed in the order it was made, and router jobs that waited start. Reopening a done project that held none asks its router again what comes next, with your optional note.

A router's `project_done` or `project_waiting` on a project that is not open is refused with `project_not_open` too.

See [Projects](../projects.md#project-actions).
