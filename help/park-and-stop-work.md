---
id: park-and-stop-work
title: Park and stop work (park_work, stop_work, reopen_work)
summary: A person parks or stops a set, or an issue and every set linked to it, with a reason. Nothing in it counts as Waiting, no router run starts for it and agents cannot write into it until a person reopens it. Refused with work_parked.
audience: operator
tags:
  [
    park_work,
    stop_work,
    reopen_work,
    parked,
    stopped,
    work_parked,
    work_reason_required,
    work state,
    work index,
    router,
  ]
appliesTo: ">=0.12.0"
---

# Park and stop work

Parking and stopping act on **work**, not on one document: a set, or an issue and every set linked to it. They differ only in wording (stopped is for work that ended before it finished); both are reopened the same way.

Only a person parks, stops or reopens work. An agent, a guest or a share-link visitor is refused with `document_review_forbidden`.

## Over MCP

| Tool          | Scope             | Does                                                                                                                   |
| ------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `park_work`   | `documents:write` | Park a set (`setId`) or an issue (`issue`, a ref such as `jira:PROJ-1`). `reason` is required, at most 500 characters. |
| `stop_work`   | `documents:write` | The same, as stopped.                                                                                                  |
| `reopen_work` | `documents:write` | Reopen a set or an issue.                                                                                              |

You need write access to the set (to at least one linked set, for an issue). The reason is stored redacted by exact value against the secret values of the set's agent and its documents' agents, and redacted again each time it is shown, against the agents the set has then (a document from another agent may have joined it). It is text people wrote: `list_work` rows carry `workState` (`parked` or `stopped`) in the structure and the reason in `titlesText`, wrapped as untrusted tool output.

## On the web

On the [work index](work-index.md), each set row has **Park…** and **Stop…** buttons (a pause or stop icon and the label); the issue view has the same for the issue. Hover or focus one for what it does. A parked or stopped set's state reads **Parked** or **Stopped** on its row and its strip stage. Each opens a dialog that asks why (required, 500 characters at most); a parked or stopped row shows the mark and the reason, and **Reopen** undoes it. The issue view shows the issue's reason redacted against the agent of every set and document linked to the issue when you look. A set parked through its issue reads **Parked with PROJ-1** and shows the reason until more work is linked to the issue; a set linked to the issue later, and a document outside a set, show no reason.

## What changes

- The work is left out of **Waiting for me**, and its documents have no waiting age.
- Each affected set records one `parked`, `stopped` or `work_reopened` event on every live document, and the set's router is told **once** per set. The router that is told cannot start more work in the set: it is refused too, except for being told.
- **Refused with `work_parked`** (HTTP 409), wherever new work enters: a router start for a review action (also one that waited in the queue; the job's outcome is `work_parked`); any new run attributed to a parked issue: a tracker issue event, `trigger_agent` with that `issue`, a webhook whose `wardbyIssue` names it (it answers `409 work_parked`), an `@mention` on the issue, and a pull request review, `@mention` run or review-fix round on a pull request linked to the issue (the review check fails with **Review not started: the work is parked**, the mention gets a reply saying so, the fix round is skipped without being counted, and a plan ticket build on a plan whose issue is parked posts "ticket t did not start (`work_parked`)"); `resume_stage`; a native agent's `doc_create` into the set, and `doc_publish_version`, `doc_finish`, `doc_set_label`, `doc_submit_for_review`, `doc_reply_to_thread`, `doc_resolve_thread`, `doc_pin`, `doc_recommend_gate`, `doc_set_gate_tier` and `doc_accept_gate` on a document of the set (also `replaces` of a document in the set), including from a run already going. `request_work` always starts new work and is not checked. Scheduled and webhook runs that name no issue are not checked until they write into the set, and a run already going (with its sub-agents) is not stopped.

## Issues and sets

- Parking an issue parks every set linked to it, except a set a person parked on its own. A set linked to a parked issue later starts parked.
- Reopening an issue reopens only the sets it parked. A set parked on its own stays parked.
- A person reopening a set directly always reopens it.
- A set linked to a parked issue after the park starts parked without a reason of its own. Parking work already in that state changes nothing and routes nothing. A document outside a set that is on a parked issue is parked too. A park, stop or reopen is told to the router on its own, never combined with other queued actions; actions that waited in the queue on parked work are refused.

See [The work index](work-index.md), [Route work from reviews](route-work-from-reviews.md), [work_parked](errors/work-parked.md), [Flags and Resume stage](resume-stage.md) (Resume stage is refused on parked work) and [Agent levels and gate tiers](agent-levels-and-gate-tiers.md) (an agent cannot close a gate on parked work).
