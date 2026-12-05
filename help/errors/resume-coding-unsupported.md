---
id: errors/resume-coding-unsupported
title: A coding run cannot be resumed here (resume_coding_unsupported)
summary: The failed coding run stopped before its coding run was created, so there is nothing to start it again from; start the agent again from its own page.
audience: operator
tags: [error, resume stage, resume_stage, resume_coding_unsupported, coding agent]
appliesTo: ">=0.12.0"
---

# resume_coding_unsupported

`resume_coding_unsupported` (HTTP 409). The failed run belonged to a coding agent, but it stopped before its coding run was created (for example, it was refused or failed at dispatch). Wardby has no record of its repositories, base branch or task, so Resume stage cannot start it again. A coding run made by an older Wardby version, which did not record its task, is refused the same way. Nothing was started.

Start the coding agent again from its own page, or with `trigger_agent` or `send_threads_to_agent`.

Coding runs that did start are resumed: see [Flags and Resume stage](../resume-stage.md).
