---
id: errors/project-issue-not-pending
title: No issue to confirm (project_issue_not_pending)
summary: The stage has no issue to confirm any more; it was already settled, or the set never joined with a different issue.
audience: operator
tags: [error, projects, project_issue_not_pending]
appliesTo: ">=0.12.0"
---

# project_issue_not_pending

`project_issue_not_pending` (HTTP 409). Returned by `resolve_project_issue`, and by **Use `KEY`** / **Switch project to `KEY`** on a document page, when the stage carries no issue to confirm (its marker `issue_conflict` is off). Someone already answered it, or the issue was settled another way (for example by attaching the set's issue to the project), so nothing changed.

Reload the page, or call `get_project` with the set (`work: "<setId>"`), to see the project's issue now. To change it, use **Attach to issue** or **Detach** on the stage.

See [Projects](../projects.md#project-issue).
