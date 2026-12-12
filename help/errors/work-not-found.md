---
id: errors/work-not-found
title: Work not found (work_not_found)
summary: The issue or set has no work you can read, or Wardby has no record of that issue.
audience: operator
tags: [error, work index, get_project, detach_issue, resolve_project_issue, update_project, work_not_found]
appliesTo: ">=0.12.0"
---

# work_not_found

`work_not_found` (HTTP 404). Returned by `get_project`, the project view and **Show on issue** when you can see neither a project on that issue (or set, or project id) nor any loose set on it, or Wardby has never recorded the issue. You see a project you own, or one whose stage documents you can read. The two cases look the same on purpose: an issue is not yours to see unless you can read some of its work.

`resolve_project_issue`, and `attach_issue` / `detach_issue` on a project's stage, return it when you cannot read any of the stage's documents; `update_project` when you cannot read any of the project's stage documents, or there is no such project (someone who can read them but does not own the project gets [`project_owner_only`](project-owner-only.md)).

`detach_issue` returns it only when Wardby has never recorded the issue. It checks your write access to the set or document first, so a target you cannot write gets an access error instead, recorded issue or not. Detaching an issue that is recorded but not on the target succeeds and changes nothing.

Check the `issue` ref (`jira:PROJ-123`, `github:owner/repo#12`), set id or project id, and your access to the documents. `list_work` shows what you can reach.

See [The work index](../work-index.md) and [Projects](../projects.md).
