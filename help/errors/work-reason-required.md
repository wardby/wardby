---
id: errors/work-reason-required
title: A park or stop needs a reason (work_reason_required)
summary: park_work, stop_work or the Park and Stop dialogs were sent without a reason (HTTP 400).
audience: operator
tags: [error, park_work, stop_work, work_reason_required, work state]
appliesTo: ">=0.12.0"
---

# work_reason_required

`work_reason_required` (HTTP 400). Parking or stopping work needs a `reason`, so everyone who meets the work later can see why. Give one of 1 to 500 characters. Reopening needs none.

Related: [Park and stop work](../park-and-stop-work.md) · [work_reason_too_long](work-reason-too-long.md) · [work_parked](work-parked.md)
