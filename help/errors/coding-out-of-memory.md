---
id: errors/coding-out-of-memory
title: Coding run killed for running out of memory
summary: A coding run failed with coding_failure_out_of_memory because the platform killed one of its containers (the agent or the Claude Code tool runner) for running out of memory; give the agent more with codingProfile.memoryMb.
audience: operator
tags:
  [
    error,
    coding-agents,
    coding_failure_out_of_memory,
    out_of_memory,
    coding_out_of_memory_agent,
    coding_out_of_memory_tool_runner,
    OOMKilled,
    memory,
    memoryMb,
    CODING_MEMORY_MB,
    CODING_MAX_MEMORY_MB,
  ]
appliesTo: ">=0.12.0"
---

# Coding run killed for running out of memory

The run's error starts with `coding_failure_out_of_memory` (failure category
`out_of_memory`). The platform killed one of the run's containers because it
used more memory than it had, usually while the agent ran a build, a linter or
a test suite.

The control plane logs one `coding.out_of_memory` line for the run, with:

- `container`: `agent` (a Codex run's only container, or Claude Code itself) or
  `tool_runner` (where a Claude Code run's commands run);
- `containerMemoryMb`: the memory that container had;
- `podMemoryMb`: the run's whole pod;
- `setting`: what to raise.

The worker's diagnostic is `coding_out_of_memory_agent` or
`coding_out_of_memory_tool_runner`.

## Fix it

1. Give the agent a larger pod: `update_agent` with
   `{ "id": "<agent id>", "codingProfile": { "memoryMb": 6144 } }`. In a Claude
   Code run, the commands get everything above Claude Code's 1024 MiB, so this
   raises their memory by the same amount. See
   [Memory and CPUs for a coding agent's runs](../coding-pod-resources.md).
2. If that is refused, the operator raises `CODING_MAX_MEMORY_MB`
   ([`coding_resources_exceed_limit`](coding-resources-exceed-limit.md)).
3. Or have the run use less: run tests in band or with fewer workers, or a
   smaller part of the suite.

`get_run` shows the run's `resources`, the size it ran with.

## When the run says something else

A run is filed under this code only when the platform itself reports the kill
(Kubernetes' `OOMKilled` reason, Docker's `OOMKilled` flag). Docker on some
cgroup v2 hosts doesn't set its flag, and the Substrate launcher doesn't report
why a sandbox stopped, so there a run killed for memory still fails with a
generic code such as `coding_failure_executor`. A command that exits with 137
(killed) or 134 (`Aborted`, a Node.js heap limit) in a debug trace points to
the same problem.

What one command running out of memory does depends on the platform:

- **Kubernetes** (1.28 and later, on cgroup v2 nodes, which includes GKE): the
  kubelet kills every process in the container when any one of them runs out
  of memory, unless the cluster turns on the kubelet's `singleProcessOOMKill`
  setting. A test command that runs out of memory in a Codex run's worker ends
  the whole run with this code. In a Claude Code run the tool runner, where
  commands run, is killed and the run is named for it.
- **Docker**: only the process that ran out of memory is killed. The agent sees
  the command fail (exit 137) and may try again or work around it. Docker still
  flags the container, so if the worker later fails for another reason and
  writes its own diagnostic, the run keeps that code instead, and the debug
  trace shows the killed command.
