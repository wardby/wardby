---
id: errors/project-parent-not-found
title: Parent project not found (project_parent_not_found)
summary: update_project was given a parent project that does not exist, that you do not own, or that has a different owner from the child. Nothing changed.
audience: operator
tags: [error, projects, parent project, child projects, project_parent_not_found]
appliesTo: ">=0.12.0"
---

# project_parent_not_found

`project_parent_not_found` (HTTP 404). Returned by `update_project` with `parent` when the project id you gave as the parent does not exist, is not yours to use, or has a different owner from the project you are moving. A parent must have the same owner as its child: a parent's page shows its child projects' states to everyone who can see it. So a project you own cannot go under a Team's project, even one you act for, or the other way round. Wardby gives the same answer in every case, so it never tells you whether someone else's project exists. Nothing changed.

Check the id with `list_projects` or `get_project`. Pick a parent with the same owner as the project you are moving.

See [Projects](../projects.md#parent-and-child-projects).
