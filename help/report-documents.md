---
id: report-documents
title: Report documents (planDocument review none)
summary: A coding agent that produces knowledge (a code search, an architecture map, an audit) publishes it as report documents with planDocument review "none" (reportDocument): published Finished by author, never reviewed, never built from, optionally pinned to the issue.
audience: operator
tags:
  [
    report,
    reports,
    report documents,
    reportDocument,
    report mode,
    review none,
    planDocument,
    finished,
    pin,
  ]
appliesTo: ">=0.12.0"
group: Documents and review
---

# Report documents

A coding agent whose output is knowledge rather than code (a deep code search,
an architecture map, an audit, an upgrade impact study) can publish it as
**report documents**. Set report mode on its plan setting:

```json
{ "codingProfile": { "planDocument": { "store": "wardby", "review": "none" } } }
```

A report is published like a plan (same folder, layout, numbering and versions
on a rerun), but every document is **Finished by author**: nobody is asked to
review it, it never shows in a Waiting list, and no builder builds from it.
Add `pin: true` to pin its `plan.md` to the issue's project page.

The full rules, the refusals (`plan_settings_invalid`) and what changes when the
setting changes are in
[Plan documents: report mode](plan-documents.md#report-mode-review-none).

To combine findings from several sources, a native lead can delegate the search
to a coding agent and then write and finish its own document: see
[Agent recipes](agent-recipes.md).

Related: [Plan documents](plan-documents.md) · [Finish and replace documents](finish-and-replace-documents.md) · [Pinned documents](work-index.md)
