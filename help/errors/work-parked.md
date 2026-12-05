---
id: errors/work-parked
title: Work is parked or stopped (work_parked)
summary: A person parked or stopped the set or issue, so a router start, a run on the issue (a tracker event or trigger_agent with issue) or an agent's write into it was refused until a person reopens it.
audience: operator
tags: [error, park_work, stop_work, reopen_work, trigger_agent, work_parked, work_reason_required, work_reason_too_long]
appliesTo: ">=0.12.0"
---

# work_parked

`work_parked` (HTTP 409). The set, or the issue it is linked to, is parked or stopped. A router start for a review action is recorded on its job with this outcome, and a native agent's `doc_create`, `doc_publish_version`, `doc_finish`, `doc_set_label`, `doc_submit_for_review`, `doc_reply_to_thread`, `doc_resolve_thread`, `doc_recommend_gate`, `doc_accept_gate`, `doc_set_gate_tier` or `doc_pin` on the set's documents returns it (so does a document outside a set that is on a parked issue). `resume_stage` is refused with it too, and so is `trigger_agent` with an `issue` that is parked or stopped; a tracker issue event (a Jira trigger) on such an issue starts no run. The agent should stop and not retry: only a person can reopen the work, with `reopen_work`.

`park_work` and `stop_work` themselves return [`work_reason_required`](work-reason-required.md) (400) without a reason and [`work_reason_too_long`](work-reason-too-long.md) (400) over 500 characters.

See [Park and stop work](../park-and-stop-work.md).
