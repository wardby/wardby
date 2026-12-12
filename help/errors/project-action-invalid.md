---
id: errors/project-action-invalid
title: Not offered in the project's state (project_action_invalid)
summary: A project action was asked for in a state that does not offer it, for example Park on a parked project or Reopen on an open one. Nothing changed.
audience: operator
tags: [error, projects, project actions, update_project, project_action_invalid]
appliesTo: ">=0.12.0"
---

# project_action_invalid

`project_action_invalid` (HTTP 409). Returned by `update_project`, and by the **Project** buttons on a document page, when the action is not offered in the project's current state. Nothing changed.

| Action                  | Offered when |
| ----------------------- | ------------ |
| `stop`, `mark_done`     | open, parked |
| `park`                  | open         |
| `change_date`, `unpark` | parked       |
| `reopen`                | done, ended  |

Someone else may have acted on the project first. Reload the page, or call `get_project` with `project: "<projectId>"`, to see its state now, then pick an action it offers.

Arguments that do not fit the action (a `reason` on anything but `stop`, a past `until`, `change_date` with no `until`) are `invalid_request` instead.

See [Projects](../projects.md#project-actions).
