---
id: coding-pod-resources
title: Memory and CPUs for a coding agent's runs
summary: Give one coding agent's runs more memory or CPUs with codingProfile.memoryMb and cpus, up to the operator's CODING_MAX_MEMORY_MB and CODING_MAX_CPUS; get_run shows what a run got, and a run killed for memory fails with coding_failure_out_of_memory.
audience: operator
tags:
  [
    coding-agents,
    memoryMb,
    cpus,
    memory,
    cpu,
    pod size,
    resources,
    CODING_MEMORY_MB,
    CODING_CPUS,
    CODING_MAX_MEMORY_MB,
    CODING_MAX_CPUS,
    out-of-memory,
    OOMKilled,
    update_agent,
    get_run,
  ]
appliesTo: ">=0.12.0"
group: Coding runs
---

# Memory and CPUs for a coding agent's runs

Every coding run's pod gets the deployment's `CODING_MEMORY_MB` (2048 MiB by
default) and `CODING_CPUS` (1 by default). An agent whose repository needs more,
for example a large test suite, can ask for more without raising it for every
other agent.

## Set it on an agent

`create_agent` and `update_agent` take two coding-profile settings:

| Setting    | Meaning                                                                             |
| ---------- | ----------------------------------------------------------------------------------- |
| `memoryMb` | Memory for each run's pod, in MiB (512-65536). `null` uses `CODING_MEMORY_MB`.      |
| `cpus`     | CPUs for each run's pod, to two decimal places (0.5-32). `null` uses `CODING_CPUS`. |

```json
{ "id": "<agent id>", "codingProfile": { "memoryMb": 6144, "cpus": 2 } }
```

A run keeps the sizes it was dispatched with; a later edit applies to the next
run. Changing either one removes the agent's kept warm rounds, as a disk change
does ([Warm rounds](substrate-warm-rounds.md)).

## The operator's ceilings

The operator caps what any agent may ask for with `CODING_MAX_MEMORY_MB` and
`CODING_MAX_CPUS` on the control plane. Each defaults to the deployment's own
`CODING_MEMORY_MB` / `CODING_CPUS`, so until an operator raises them no agent
can ask for a larger pod. `create_agent` and `update_agent` refuse a size above
a ceiling and name the setting to raise; see
[`coding_resources_exceed_limit`](errors/coding-resources-exceed-limit.md).

Larger pods cost more where the platform bills by what a pod requests (GKE
Autopilot, for example), and fewer of them fit in a namespace quota or a node.
On Autopilot the control plane raises a pod's CPUs if its memory needs more to
fit the platform's memory-per-CPU range.

## How a Claude Code run splits the pod

In a Codex run the agent and its commands share the pod. In a Claude Code run,
Claude Code itself keeps at most 1024 MiB and 0.5 CPU, and the tool runner,
where every command (installs, builds, tests) runs, gets the rest. So on a
2048 MiB pod the commands get about 1 GiB; with `memoryMb: 4096` they get about
3 GiB.

Below 1536 MiB Claude Code gets less than its 1024 MiB, because the tool runner
always keeps a floor: a third of the pod, between 128 and 512 MiB. At the
smallest size, `memoryMb: 512`, Claude Code is left about 340 MiB. Give a
Claude Code agent at least 1536 MiB so Claude Code keeps its full share.

## See what a run got

`get_run` shows a coding run's `resources`: its `memoryMb`, `cpus` and
`diskMb`. A run with no size of its own shows the deployment's current default.

## A run killed for memory

When the platform reports that one of a run's containers was killed for running
out of memory, the run fails with `coding_failure_out_of_memory:<id>`. See
[`coding_failure_out_of_memory`](errors/coding-out-of-memory.md).

See also [Troubleshoot coding workers](troubleshooting/coding-workers.md).
