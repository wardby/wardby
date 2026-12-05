---
id: errors/resume-coding-unsupported
title: A coding run cannot be resumed here (resume_coding_unsupported)
summary: Resume stage restarts native agents only; a failed coding run's plan sections, repository and base ref are not carried over, so start that agent again from its own page.
audience: operator
tags: [error, resume stage, resume_stage, resume_coding_unsupported, coding agent]
appliesTo: ">=0.12.0"
---

# resume_coding_unsupported

`resume_coding_unsupported` (HTTP 409). The failed run belonged to a coding agent. Resume stage starts the same agent again with the same task and document access, but a coding run also depends on its plan sections, repository and base ref, which are not carried over yet. Start the coding agent again from its own page (or with `trigger_agent` or `send_threads_to_agent`), or continue the run: see [Continue a coding run](../continue-coding-run.md).

Related: [Flags and Resume stage](../resume-stage.md)
