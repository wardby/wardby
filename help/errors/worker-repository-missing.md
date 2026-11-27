---
id: errors/worker-repository-missing
title: An extra repository was not mounted in the worker (worker_repository_missing)
summary: A Gemini CLI run with several repositories stopped because one of its extra repositories was not mounted at /repos/<name>.
audience: operator
tags: [error, worker_repository_missing, job_worker_repository_missing, gemini-cli, repositories, multi-repository]
appliesTo: ">=0.11.0"
---

# An extra repository was not mounted in the worker

`worker_repository_missing` (failure category `workspace`) means a Gemini CLI
run with extra repositories did not find one of them at `/repos/<name>` before
starting the CLI. The Gemini CLI treats each extra repository as a folder it may
work in and cannot start without it, so the run stops instead of leaving that
repository out.

## What to do

1. Run the agent again: a launcher that failed to prepare one repository is
   usually transient.
2. If it repeats, check the launcher's log for the run (the workspace
   preparation step) and that the control plane and worker images are the same
   Wardby release.

See [Several repositories in one coding run](../multi-repository-runs.md).
