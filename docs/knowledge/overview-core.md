---
type: overview
title: Run admission and execution
description: Dispatch persists admitted work before executors drive native or coding runs and recovery settles orphans.
tags: [execution, budgets, scheduling]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-17T08:22:13.475Z }
sources:
  - id: schedule
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/core/scheduler.ts#L63-L94
  - id: dispatch
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/core/dispatch.ts#L1375-L1410
  - id: engine
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/core/engine-native.ts#L224-L268
  - id: finish
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/core/runner.ts#L715-L732
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/core/**"]
  citations:
    - id: schedule
      repo: github:wardby/wardby
      path: src/core/scheduler.ts
      lines: [63, 94]
      symbol: claimDueRun
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:cb605177c8f132eec33ee4249b74fe88025fa721fe467f9c6a7557cfb06ff73b
    - id: dispatch
      repo: github:wardby/wardby
      path: src/core/dispatch.ts
      lines: [1375, 1410]
      symbol: dispatchRun
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:b4836679c56d995870819010c2e0fd8227fbdf6e4db911a75e96af7411ce01b9
    - id: engine
      repo: github:wardby/wardby
      path: src/core/engine-native.ts
      lines: [224, 268]
      symbol: NativeEngine.run
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:40d7f0cb9658c91d70a9f89e278ec98455a3c765239b4e9cf33abd84e7d0c3c2
    - id: finish
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [715, 732]
      symbol: finishRunClaimed
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:258b0ccb1bf328fef95a5e459858eb3f02ecc3d600f6ff4a7aae562a6416936c
  confidence: high
---

Core coordinates admission, run state, native execution, budgets, delegation and event-driven work. The scheduler uses the same dispatch path as other triggers; its due-window update participates in run creation.[^schedule][^dispatch]

A run proceeds through these steps:

1. A schedule, management call or event selects an agent and calls dispatch. Dispatch reads external declarations before persistence, then re-reads the agent inside the transaction.
2. Dispatch records the run and execution snapshot. Coding admission resolves its reservation and profile; the native runner loads its effective execution context.
3. The executor routes work to a native engine, isolated native worker or coding job. The native engine estimates input with tool definitions, checks budget before a model call, streams usage and invokes attached tools.
4. Completion conditionally changes an active run and reads back the persisted result. Reconciliation handles abandoned managed executions and downstream status cleanup.[^dispatch][^engine][^finish]

Core orchestrates Run, delegation edges, budget reservations and integration state in [Prisma](overview-prisma.md). It receives [provider interfaces](overview-providers.md), exposes operations through [MCP](overview-mcp.md), and hands isolated execution to [native isolation](overview-sandbox.md) or [coding workers](overview-coding.md). See [runtime architecture](../architecture-runtime.md) for the process model.

**What to do:** consult [schedule claims](schedule-claim-transaction.md), [delegation admission](delegation-admission-slots.md), [terminal-state ownership](terminal-run-first-writer.md) and [pricing races](run-pricing-first-writer.md) before changing admission or resume paths.

[^schedule]: src/core/scheduler.ts, lines 63-94.

[^dispatch]: src/core/dispatch.ts, lines 1375-1410.

[^engine]: src/core/engine-native.ts, lines 224-268.

[^finish]: src/core/runner.ts, lines 715-732.
