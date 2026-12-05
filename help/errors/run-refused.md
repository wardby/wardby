---
id: errors/run-refused
title: The run was refused (run_refused)
summary: Resume stage found the agent unable to start a run, for example because its budget is used up.
audience: operator
tags: [error, resume stage, budget, run_refused]
appliesTo: ">=0.12.0"
---

# The run was refused

`run_refused` (HTTP 409). **Resume stage** asked to start the failed stage's agent again and the run was refused before it began: the agent was deleted, or its budget does not allow a run. Fix the cause (raise the budget, or relink the work to a live agent) and try again. See [The work index](../work-index.md).
