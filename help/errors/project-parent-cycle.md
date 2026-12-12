---
id: errors/project-parent-cycle
title: A project cannot be its own ancestor (project_parent_cycle)
summary: update_project was given a parent that is the project itself or one of its own child projects (at any depth). Nothing changed.
audience: operator
tags: [error, projects, parent project, child projects, update_project, project_parent_cycle]
appliesTo: ">=0.12.0"
---

# project_parent_cycle

`project_parent_cycle` (HTTP 409). Returned by `update_project` with `parent` when the project you named as the parent is the project itself, or a project below it: its child, its child's child, and so on. A parent above its own child would make a loop, so Wardby refuses it. Nothing changed.

To move a project under one of its children, first clear the child's parent (`update_project` with `projectId: "<childId>"` and `parent: null`), then set the parent you want.

Wardby never makes a loop on its own either: when a project gets its issue, a parent found from that issue that would make a loop is left unset.

See [Projects](../projects.md#parent-and-child-projects).
