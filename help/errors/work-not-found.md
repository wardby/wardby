---
id: errors/work-not-found
title: Work not found (work_not_found)
summary: The issue or set has no work you can read, or Wardby has no record of that issue.
audience: operator
tags: [error, work index, get_project, detach_issue, work_not_found]
appliesTo: ">=0.12.0"
---

# work_not_found

`work_not_found` (HTTP 404). Returned by `get_project`, the issue view and **Show on issue** when you can read none of the issue's or set's documents, or Wardby has never recorded the issue. The two cases look the same on purpose: an issue is not yours to see unless you can read some of its work.

`detach_issue` returns it only when Wardby has never recorded the issue. It checks your write access to the set or document first, so a target you cannot write gets an access error instead, recorded issue or not. Detaching an issue that is recorded but not on the target succeeds and changes nothing.

Check the `issue` ref (`jira:PROJ-123`, `github:owner/repo#12`) or set id, and your access to the documents. `list_work` shows what you can reach.

See [The work index](../work-index.md). An address that is no page at all shows **Page not found** instead: see [not_found](not-found.md).
