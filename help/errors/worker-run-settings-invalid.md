---
id: errors/worker-run-settings-invalid
title: The worker got a run setting it does not take (worker_run_settings_invalid)
summary: A Claude Code or Gemini CLI run stopped at start because a run setting from the launcher (sub-agents, web tools or command timeout) was not a value the worker accepts.
audience: operator
tags: [error, worker_run_settings_invalid, job_worker_run_settings_invalid, subAgents, gemini-cli, claude-code]
appliesTo: ">=0.11.0"
---

# The worker got a run setting it does not take

`worker_run_settings_invalid` (failure category `preflight`) means the worker
read a run setting from its launcher — `WARDBY_SUB_AGENTS`, `WARDBY_WEB_TOOLS`
or `WARDBY_COMMAND_TIMEOUT_MS`, set from the agent's `codingProfile.subAgents`,
`codingProfile.webTools` and the deployment's `CODING_BASH_DEFAULT_TIMEOUT_MS` —
and the value was not one it accepts. A Gemini CLI worker reads all three; a
Claude Code worker reads `WARDBY_SUB_AGENTS` only. Wardby sets these itself, so
this means the control plane and the worker images are from different releases.

## What to do

Deploy the control plane, coding proxy and worker images from the same Wardby
release (custom `workerImageRef` images included: rebuild them from it).
