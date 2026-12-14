---
type: overview
title: Run admission and execution
description: Dispatch persists admitted work before executors drive native or coding runs and recovery settles orphans.
tags: [execution, budgets, scheduling]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-14T06:04:32.000Z }
sources:
  - id: schedule
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/core/scheduler.ts#L64-L96
  - id: dispatch
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/core/dispatch.ts#L1387-L1425
  - id: engine
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/core/engine-native.ts#L225-L268
  - id: finish
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/core/runner.ts#L743-L760
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/core/**"]
  citations:
    - id: schedule
      repo: github:wardby/wardby
      path: src/core/scheduler.ts
      lines: [64, 96]
      symbol: claimDueRun
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:6e3361c5dd51972e7c2c0073c79948db1a6574b017e508256b993d91b55f4c96
    - id: dispatch
      repo: github:wardby/wardby
      path: src/core/dispatch.ts
      lines: [1387, 1425]
      symbol: dispatchRun
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:c3ffb8ae27eb0f946ea7c5aa09bbade425228a6cf181c1f475685d7d42d6dba3
    - id: engine
      repo: github:wardby/wardby
      path: src/core/engine-native.ts
      lines: [225, 268]
      symbol: NativeEngine.run
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:5d5bd089865505b21520c09d4828fb35e0fddca8c9dc708677491f593347c42d
    - id: finish
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [743, 760]
      symbol: finishRunClaimed
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:258b0ccb1bf328fef95a5e459858eb3f02ecc3d600f6ff4a7aae562a6416936c
  confidence: high
---

Core coordinates admission, run state, native execution, budgets, delegation and event-driven work. The scheduler uses the same dispatch path as other triggers; its due-window update participates in run creation.[^schedule][^dispatch]

A run proceeds through these steps:

1. A schedule, management call or event selects an agent and calls dispatch. Dispatch reads external declarations before persistence, then re-reads the live agent inside the transaction. Project-bound work also locks and checks the project remains open before persistence.
2. Dispatch records the run and execution snapshot. Coding admission resolves its reservation and profile; the native runner loads its effective execution context.
3. The executor routes work to a native engine, isolated native worker or coding job. The native engine estimates input with tool definitions, checks budget before a model call, streams usage and invokes attached tools.
4. Completion conditionally changes an active run and reads back the persisted result. Reconciliation handles abandoned managed executions and downstream status cleanup.[^dispatch][^engine][^finish]

Core orchestrates Run, delegation edges, budget reservations and integration state in [Prisma](overview-prisma.md). It receives [provider interfaces](overview-providers.md), exposes operations through [MCP](overview-mcp.md), and hands isolated execution to [native isolation](overview-sandbox.md) or [coding workers](overview-coding.md). See [runtime architecture](../architecture-runtime.md) for the process model.

**What to do:** consult [schedule claims](schedule-claim-transaction.md), [delegation admission](delegation-admission-slots.md), [terminal-state ownership](terminal-run-first-writer.md) and [pricing races](run-pricing-first-writer.md) before changing admission or resume paths.

[^schedule]: src/core/scheduler.ts, lines 64-96.

[^dispatch]: src/core/dispatch.ts, lines 1387-1425.

[^engine]: src/core/engine-native.ts, lines 225-268.

[^finish]: src/core/runner.ts, lines 743-760.
