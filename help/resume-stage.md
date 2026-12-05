---
id: resume-stage
title: Flags and Resume stage - Input changed, Run failed and resume_stage
summary: Input changed marks a document whose inputs were edited after it was published (clear_input_change clears it); Run failed marks a set whose latest run ended badly; resume_stage and the Resume stage button start that stage again. Coding runs cannot be resumed yet.
audience: operator
tags:
  [
    input changed,
    clear_input_change,
    run failed,
    resume stage,
    resume_stage,
    flags,
    resume_nothing_failed,
    resume_in_progress,
    resume_coding_unsupported,
    work index,
  ]
appliesTo: ">=0.12.0"
---

# Flags and Resume stage

Two flags tell a person that a document may not be safe to approve as it stands. They show on the work index, the project page and the document's Review tab, and are in `list_work`, `get_document` and the viewer API as ids, versions and a status only.

## Input changed

A document links to other documents as its inputs. When one of them is edited after the document was published, the document shows **Input changed**.

- Publishing a new version clears it (an agent clears it this way).
- A person with `write` access clears it without a new version, after checking the document still holds: **Clear** on the page, or `clear_input_change` (`documentId`). It returns when an input is edited again. Agents cannot clear it.
- A gate set's stop signals include it: see [Agent levels and gate tiers](agent-levels-and-gate-tiers.md).

## Run failed

**Run failed** marks a set whose latest run failed, was lost, ran out of budget, was cancelled or was refused.

## Resume stage

**Resume stage** (the button on the row) and `resume_stage` (`setId`; scope `runs:trigger`) start the same agent again with the failed run's task and exactly the document access it had, started by you. You need read access to the set's documents and execute access on that agent. Only people resume. A routed run counts against its decision's start limit (`review_route_limit`).

Refusals:

- [`resume_nothing_failed`](errors/resume-nothing-failed.md): nothing failed any more.
- [`resume_in_progress`](errors/resume-in-progress.md): it was already started again.
- [`resume_coding_unsupported`](errors/resume-coding-unsupported.md): coding runs cannot be resumed yet; start that agent again from its own page.
- [`work_parked`](errors/work-parked.md): the work is parked or stopped.
- [`run_refused`](errors/run-refused.md): the new run was refused, for example for budget; [`run_failed`](errors/run-failed.md): it failed straight away.
- [`resume_not_available`](errors/resume-not-available.md) (the web button only): the server has no run starter.

Related: [The work index](work-index.md) · [Document states and outcomes](document-loop-states.md) · [Route work from reviews](route-work-from-reviews.md)
