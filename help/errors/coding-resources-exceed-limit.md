---
id: errors/coding-resources-exceed-limit
title: Coding pod memory or CPUs larger than the deployment allows
summary: create_agent and update_agent refuse codingProfile.memoryMb above CODING_MAX_MEMORY_MB and cpus above CODING_MAX_CPUS; an agent already saved above a lowered ceiling fails at run start with coding_resources_exceed_limit.
audience: operator
tags:
  [
    error,
    coding-agents,
    coding_resources_exceed_limit,
    memoryMb,
    cpus,
    memory,
    CODING_MAX_MEMORY_MB,
    CODING_MAX_CPUS,
    create_agent,
    update_agent,
  ]
appliesTo: ">=0.12.0"
---

# Coding pod memory or CPUs larger than the deployment allows

An agent's `codingProfile.memoryMb` is above the deployment's
`CODING_MAX_MEMORY_MB`, or its `cpus` above `CODING_MAX_CPUS`. When the
operator hasn't set them, the ceilings are the deployment's own
`CODING_MEMORY_MB` (2048 MiB by default) and `CODING_CPUS` (1 by default), so
no agent can ask for a larger pod until the operator raises them.

`create_agent` refuses such a size, and `update_agent` refuses it when it sets
a number or makes the agent a coding agent. The error names the size asked
for, the ceiling, and the setting to raise. A size exactly at the ceiling is
allowed; `null` uses the deployment default.

An agent saved before the operator lowered a ceiling can still be edited, but
its runs fail before a worker starts, at no cost, with
`coding_resources_exceed_limit` (on the run record as
`coding_failure_preflight:<id>`).

Fix it one of two ways:

1. Lower the agent's size with `update_agent`:
   `{ "id": "<agent id>", "codingProfile": { "memoryMb": 2048, "cpus": 1 } }`,
   or `null` for the deployment default.
2. Or raise `CODING_MAX_MEMORY_MB` (an integer from 128 to 65536) or
   `CODING_MAX_CPUS` (a number from 0.1 to 32) on the control plane and restart
   it. Neither may be below the deployment's own size. On GKE, deploy with
   `CODING_MAX_MEMORY_MB=8192 CODING_MAX_CPUS=4 deploy/gke/up.sh`; with the Helm
   chart, set `codingRuns.maxMemoryMb` and `codingRuns.maxCpus`.

See [Memory and CPUs for a coding agent's runs](../coding-pod-resources.md).
