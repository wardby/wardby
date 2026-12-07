---
id: errors/work-parked
title: Work is parked, stopped or completed (work_parked)
summary: A person parked or stopped the set or issue, so a router start, a run on the issue (a tracker event, trigger_agent with issue, a webhook with wardbyIssue, or a review, mention or fix round on a linked pull request) or an agent's write into it was refused until a person unparks it (or reopens stopped work).
audience: operator
tags:
  [
    error,
    park_work,
    stop_work,
    reopen_work,
    trigger_agent,
    webhook,
    wardbyIssue,
    work_parked,
    work_reason_required,
    work_reason_too_long,
  ]
appliesTo: ">=0.12.0"
---

# work_parked

`work_parked` (HTTP 409). The set, or the issue it is linked to, is parked, stopped or marked done (completed). A router start for a review action is recorded on its job with this outcome, and a native agent's `doc_create`, `doc_publish_version`, `doc_finish`, `doc_set_label`, `doc_submit_for_review`, `doc_reply_to_thread`, `doc_resolve_thread`, `doc_recommend_gate`, `doc_accept_gate`, `doc_set_gate_tier` or `doc_pin` on the set's documents returns it, as does closing the set as a stage (`doc_close_stage`, or a person's `close_stage`) (so does a document outside a set that is on a parked issue). A person's `force_approve_document`, `reject_document` and `submit_for_review` (including a change of reviewers) on such a document are refused with it, and the page offers none of them there. `resume_stage` is refused with it too, and so is `trigger_agent` with an `issue` that is parked or stopped. A webhook whose `wardbyIssue` names such an issue answers `409` with `{"error": "work_parked"}` and starts no run. A tracker issue event (a Jira trigger) on such an issue starts no run; on a pull request linked to it, a review's check fails with **Review not started: the work is parked**, an `@mention` is answered that no run started, and a review-fix round is skipped without being counted. A plan ticket build for a plan whose issue is parked posts "Plan N: ticket t did not start (`work_parked`)" and stops the chain. The agent should stop and not retry: only a person can unpark (or reopen) the work, with `reopen_work` or **Unpark** on the web.

`park_work` and `stop_work` themselves return [`work_reason_required`](work-reason-required.md) (400) without a reason and [`work_reason_too_long`](work-reason-too-long.md) (400) over 500 characters.

See [Park and stop work](../park-and-stop-work.md).
