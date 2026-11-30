---
id: errors/work-not-found
title: Work not found (work_not_found)
summary: The issue or set has no work you can read, or Wardby has no record of that issue.
audience: operator
tags: [error, work index, get_project, detach_issue, work_not_found]
appliesTo: ">=0.12.0"
---

# work_not_found

`work_not_found` (HTTP 404). Returned by `get_project`, `detach_issue`, the issue view and **Show on issue** when you can read none of the issue's or set's documents, or Wardby has never recorded the issue. The two cases look the same on purpose: an issue is not yours to see unless you can read some of its work.

Check the `issue` ref (`jira:PROJ-123`, `github:owner/repo#12`) or set id, and your access to the documents. `list_work` shows what you can reach.

See [The work index](../work-index.md).
