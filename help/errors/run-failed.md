---
id: errors/run-failed
title: The resumed run failed straight away (run_failed)
summary: Resume stage started the agent again, but the new run failed before it began its work (HTTP 502). Look at the run, fix the cause, and resume again.
audience: operator
tags: [error, resume stage, resume_stage, run_failed, run failed]
appliesTo: ">=0.12.0"
---

# run_failed

`run_failed` (HTTP 502). **Resume stage** (or `resume_stage`) created the new run, but it ended as failed at once, for example because its model, a secret or a tool was unavailable. Open the run from the agent's page (`get_run`), fix the cause, and resume again; the set keeps its **Run failed** flag meanwhile. A run that was never started because of a limit or budget is [`run_refused`](run-refused.md) instead.

Related: [Flags and Resume stage](../resume-stage.md) · [Debugging agent runs](../troubleshooting/debugging-agent-runs.md)
