---
id: errors/resume-in-progress
title: A resume is already under way (resume_in_progress)
summary: A person already started the failed stage again with the same task, and that run is still pending or running.
audience: operator
tags: [error, resume stage, resume_stage, resume_in_progress, run failed]
appliesTo: ">=0.12.0"
---

# resume_in_progress

`resume_in_progress` (HTTP 409). The failed stage was already started again (a second click, or another person) and the new run has not ended. Wait for it: if it fails too, **Run failed** shows again and **Resume stage** works once it has ended.

Related: [Flags and Resume stage](../resume-stage.md) · [resume_nothing_failed](resume-nothing-failed.md)
