---
type: invariant
title: Schedule deduplication belongs to the transaction
description: A scheduler lease cannot replace the atomic schedule-window claim and run creation.
tags: [scheduling, concurrency]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-15T10:22:57.651Z }
sources:
  - id: claim
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/core/scheduler.ts#L63-L94
  - id: lock
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/core/dispatch.ts#L1375-L1391
wardby:
  schema: 1
  roles: [builder, reviewer, planner]
  affects: ["src/core/scheduler.ts", "src/core/dispatch.ts"]
  citations:
    - id: claim
      repo: github:wardby/wardby
      path: src/core/scheduler.ts
      lines: [63, 94]
      symbol: claimDueRun
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:cb605177c8f132eec33ee4249b74fe88025fa721fe467f9c6a7557cfb06ff73b
    - id: lock
      repo: github:wardby/wardby
      path: src/core/dispatch.ts
      lines: [1375, 1391]
      symbol: dispatchRun
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:18f70f5397e9a39d2af522bba07b97f2b28561f160d42cea4fa7ecb8749a7655
  confidence: high
---

The scheduler rechecks the due window under an agent row lock, advances `lastScheduledAt`, and creates the run in the same dispatch transaction.[^claim][^lock]

**Why:** the lease coordinates ticking processes, but cannot prevent overlapping claims within a process. Moving the schedule advance outside the transaction can consume a window without a run or admit the same window twice. Keep the claim and persistence together.

[^claim]: src/core/scheduler.ts, lines 63-94.

[^lock]: src/core/dispatch.ts, lines 1375-1391.
