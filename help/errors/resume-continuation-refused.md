---
id: errors/resume-continuation-refused
title: A coding run's branch cannot be continued (resume_continuation_refused)
summary: Resume stage would continue the failed coding run's branch, but this agent may not continue it (for example, the agent's owner changed); nothing was started.
audience: operator
tags: [error, resume stage, resume_stage, resume_continuation_refused, coding agent, continuation]
appliesTo: ">=0.12.0"
---

# resume_continuation_refused

`resume_continuation_refused` (HTTP 409). Resume stage continues a failed coding run on its branch when the run, or the run it continued, opened a pull request or pushed a branch. Here the branch exists, but the agent may not continue it: for example, the first run on the branch was made by an agent with a different owner, or its repository is no longer one this agent works in. Nothing was started and nothing was spent. The refusal never names the run or the repository.

Start the coding agent again from its own page, or with `trigger_agent` (without `continuePriorRun`) to open a new branch. The codes `trigger_agent` gives for the same checks are in [Continuation refused](continuation-refused.md).

Related: [Flags and Resume stage](../resume-stage.md) · [Continue a coding run](../continue-coding-run.md)
