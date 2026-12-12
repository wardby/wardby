---
id: errors/project-parent-not-found
title: Parent project not found (project_parent_not_found)
summary: update_project was given a parent project that does not exist or that you do not own. Nothing changed.
audience: operator
tags: [error, projects, parent project, child projects, update_project, project_parent_not_found]
appliesTo: ">=0.12.0"
---

# project_parent_not_found

`project_parent_not_found` (HTTP 404). Returned by `update_project` with `parent` when the project id you gave as the parent does not exist, or is not yours to use. You can only put a project under a project you own (or one owned by a Team you act for). Wardby gives the same answer in both cases, so it never tells you whether someone else's project exists. Nothing changed.

Check the id with `list_projects` or `get_project`. To put your project under someone else's, ask that project's owner to set it: they need to own both projects, or act for the Team that does.

See [Projects](../projects.md#parent-and-child-projects).
