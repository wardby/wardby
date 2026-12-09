---
id: resume-stage
title: Flags and Resume stage - Input changed, Run failed and resume_stage
summary: Input changed marks a document whose inputs were edited after it was published (clear_input_change clears it); Run failed marks a set whose latest run ended badly; resume_stage and the Resume stage button start that stage again, coding runs included.
audience: operator
tags:
  [
    input changed,
    clear_input_change,
    dismiss flag,
    run failed,
    resume stage,
    resume_stage,
    flags,
    resume_nothing_failed,
    resume_in_progress,
    resume_coding_unsupported,
    resume_continuation_refused,
    coding agent,
    work index,
  ]
appliesTo: ">=0.12.0"
group: Work and projects
---

# Flags and Resume stage

Two flags tell a person that a document may not be safe to approve as it stands. They show on the work index, the project page and the document's Review tab, and are in `list_work`, `get_document` and the viewer API as ids, versions and a status only.

## Input changed

A document links to other documents as its inputs. When one of them is edited after the document was published, the document shows **Input changed**. A document **in review** shows **On hold** instead, with **Review as is** in place of **Dismiss flag**: see [On hold](hold-and-rerun.md).

- On the [work index](work-index.md), an issue's view and the document's own Review tab, **Input changed** is an amber chip with the number of changed inputs (**Input changed · 2**). Click or tap it, or press Enter or Space on it, for **Inputs changed since this was written**, one line per changed input you can read: its title (linked to it), the versions (`v1 → v2`), who published the newer one (a person's name or the agent's) and when (the exact time on hover). Inputs you cannot read are only counted (**1 input you can't read**), with no title, version or author. On a set's row the lines are grouped under each flagged document's title. At most 8 lines are shown, then **and N more**. Escape closes it and returns to the chip; so does a click outside it. Tab moves from the chip through the input links to the popover's footer.
- The author's next publish clears it: a new version written by a run of the document's own agent records the inputs' current versions (this is how an agent clears it). For a document with no agent, the author is its owner: the owner's own save (in the editor, the live copy or over MCP) clears it. Anyone else's save, the live copy's saves credited to someone else, another agent's publish and restoring an earlier version leave it on.
- It shows up on open pages without a reload: when an input gets a new version, an open document page, the work index and the issue view refresh it.
- A person with `write` access clears it without a new version, after checking the document still holds: **Dismiss flag** in the footer of a document's popover, under the line **Hides it without a new version. It comes back if an input changes again.**, or `clear_input_change` (`documentId`). A set's popover has no Dismiss of its own: its footer says **Dismiss it on each document below.** On the document page, someone viewing through a share link sees the flag as a line of text instead. `list_work` rows and their documents carry `inputChangeCount`, the number on the chip. It returns when an input is edited again. Agents cannot clear it.
- A gate set's stop signals include it: see [Agent levels and gate tiers](agent-levels-and-gate-tiers.md).

## Run failed

**Run failed** marks a set whose latest run failed, was lost, ran out of budget, was cancelled or was refused.

## Resume stage

**Resume stage** (the button on the row) and `resume_stage` (`setId`; scope `runs:trigger`) start the same agent again with the failed run's task and exactly the document access it had, started by you. You need read access to the set's documents and execute access on that agent. Only people resume. A routed run counts against its decision's start limit (`review_route_limit`).

### Coding runs

A failed coding run is started again from what it was started with. This works the same on every job launcher (Docker, Kubernetes, Substrate) and for both Codex and Claude Code agents.

- **The run left a branch.** When the run, or the run it continued, opened a pull request or pushed a branch, the new run continues that branch, the same as `trigger_agent`'s `continuePriorRun`. It works in the same repositories, and the pull request is updated in place. See [Continue a coding run](continue-coding-run.md).
- **The run left no branch.** The new run starts fresh with the failed run's request, repositories, base branch and branch name, plan number and ticket, and workflow arguments. The plan instructions are added once, from the plan as it is now. A build starts again only from the plan set it built from.

Either way, the new run keeps the failed run's issue, so it is refused with `work_parked` while that issue is parked or stopped.

Refusals:

- [`resume_nothing_failed`](errors/resume-nothing-failed.md): nothing failed any more.
- [`resume_in_progress`](errors/resume-in-progress.md): it was already started again.
- [`resume_coding_unsupported`](errors/resume-coding-unsupported.md): the coding run stopped before its coding run was created; start that agent again from its own page.
- [`resume_continuation_refused`](errors/resume-continuation-refused.md): the coding run's branch cannot be continued by this agent.
- [`work_parked`](errors/work-parked.md): the work is parked or stopped.
- [`run_refused`](errors/run-refused.md): the new run was refused, for example for budget, or a coding run's repositories or plan were refused; [`run_failed`](errors/run-failed.md): it failed straight away.
- [`resume_not_available`](errors/resume-not-available.md) (the web button only): the server has no run starter.

Related: [Continue a coding run](continue-coding-run.md) · [The work index](work-index.md) · [Document states and outcomes](document-loop-states.md) · [Route work from reviews](route-work-from-reviews.md)
