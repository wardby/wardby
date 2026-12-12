---
id: errors/project-issue-taken
title: Issue already on another project (project_issue_taken)
summary: A project has one issue and an issue one project; the issue you asked for already belongs to another project.
audience: operator
tags: [error, projects, project_issue_taken]
appliesTo: ">=0.12.0"
---

# project_issue_taken

`project_issue_taken` (HTTP 409). Returned by **Switch project to `KEY`** on a stage's issue to confirm, by `resolve_project_issue` with `use: "set"`, and by **Attach to issue** / `attach_issue` on a project's stage, when another project already has that issue. Each issue belongs to at most one project, so nothing changed.

What to do:

- Keep this project's issue instead (**Use `KEY`**, or `resolve_project_issue` with `use: "project"`).
- Or take the issue off the other project first (**Detach** on one of its stages, by that project's owner), then try again.
- `get_project` with the issue (`issue: "jira:PROJ-9"`) shows which project has it, when you can see it.

See [Projects](../projects.md#project-issue).
