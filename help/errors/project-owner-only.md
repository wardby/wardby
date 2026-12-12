---
id: errors/project-owner-only
title: Only the project's owner (project_owner_only)
summary: Only a project's owner can stop, mark done, park, unpark or reopen it, change its issue, settle its issue to confirm, or attach or detach an issue on one of its stages.
audience: operator
tags: [error, projects, project issue, project actions, update_project, project_owner_only]
appliesTo: ">=0.12.0"
---

# project_owner_only

`project_owner_only` (HTTP 403). Returned by `update_project` and the **Project** buttons on a document page (Stop, Mark done, Park, Change date, Unpark, Reopen project), by `resolve_project_issue`, and by **Attach to issue** / **Detach** (`attach_issue` / `detach_issue`) on a set or document that is a project's stage, when you can read the stage's documents but the project is not yours. A project, and its issue, are its owner's to change: the person who handed the work to the router, or anyone acting for the Team that owns it.

Ask the project's owner to make the change. Write access to a stage's documents is not enough.

Someone who cannot read any of the stage's documents gets [`work_not_found`](work-not-found.md) instead, so the project is not revealed.

See [Projects](../projects.md#project-issue).
