---
type: overview
title: Run admission and execution
description: Dispatch persists admitted work before executors drive native or coding runs and recovery settles orphans.
tags: [execution, budgets, scheduling]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-07T06:07:16.578Z }
sources:
  - id: schedule
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/scheduler.ts#L64-L95
  - id: dispatch
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/dispatch.ts#L1378-L1415
  - id: engine
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/engine-native.ts#L223-L260
  - id: finish
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/runner.ts#L734-L741
  - id: durable
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/runner.ts#L2498-L2518
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/core/**"]
  citations:
    - id: schedule
      repo: github:wardby/wardby
      path: src/core/scheduler.ts
      lines: [64, 95]
      symbol: claimDueRun
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:cb605177c8f132eec33ee4249b74fe88025fa721fe467f9c6a7557cfb06ff73b
    - id: dispatch
      repo: github:wardby/wardby
      path: src/core/dispatch.ts
      lines: [1378, 1415]
      symbol: dispatchRun
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:24db960e1cfa075d099eb74057d0e3fe182803fccf04d96d3b38ff54441e0aa8
    - id: engine
      repo: github:wardby/wardby
      path: src/core/engine-native.ts
      lines: [223, 260]
      symbol: NativeEngine.run
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:b990a0474ecceffd7c55ab69775dcf4066d0057a8d4e131c4d9ce3960e312f16
    - id: finish
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [734, 741]
      symbol: finishRunClaimed
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:1e03e70d33a94e9077cd47327969c18f8d4783a07404c1feb5c4e82ce074606e
    - id: durable
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [2498, 2518]
      symbol: durableDelegate
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:095ee27d580bf13ca17c344a9d4c8cbcc4736f548891e9db7a0f12f9b9904a47
  confidence: high
---

Core coordinates admission, run state, native execution, budgets, delegation and event-driven work. The scheduler uses the same dispatch path as other triggers; its due-window update participates in run creation.[^schedule][^dispatch]

A run proceeds through these steps:

1. A schedule, management call or event selects an agent and calls dispatch. Dispatch reads external declarations before persistence, then re-reads the agent inside the transaction.
2. Dispatch records the run and execution snapshot. Coding admission resolves its reservation and profile; the native runner loads its effective execution context.
3. The executor routes work to a native engine, isolated native worker or coding job. The native engine estimates input with tool definitions, checks budget before a model call, streams usage and invokes attached tools.
4. In-process delegation gates live in the attempt; gateway delegation keeps progress in a ledger and dispatches managed children under a transaction lock.[^durable] Completion conditionally changes an active run and reads back the persisted result. Reconciliation handles abandoned managed executions and downstream status cleanup.[^dispatch][^engine][^finish]

Core orchestrates Run, delegation edges, budget reservations and integration state in [Prisma](overview-prisma.md). It receives [provider interfaces](overview-providers.md), exposes operations through [MCP](overview-mcp.md), and hands isolated execution to [native isolation](overview-sandbox.md) or [coding workers](overview-coding.md). See [runtime architecture](../architecture-runtime.md) for the process model.

**What to do:** consult [schedule claims](schedule-claim-transaction.md), [delegation admission](delegation-admission-slots.md), [durable delegation](durable-delegation-admission.md), [terminal-state ownership](terminal-run-first-writer.md) and [pricing races](run-pricing-first-writer.md) before changing admission or resume paths.

[^schedule]: src/core/scheduler.ts, lines 64-95.

[^dispatch]: src/core/dispatch.ts, lines 1378-1415.

[^engine]: src/core/engine-native.ts, lines 223-260.

[^finish]: src/core/runner.ts, lines 734-741.

[^durable]: src/core/runner.ts, lines 2498-2518.
