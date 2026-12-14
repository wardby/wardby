---
type: invariant
title: Schedule deduplication belongs to the transaction
description: A scheduler lease cannot replace the atomic schedule-window claim and run creation.
tags: [scheduling, concurrency]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-15T10:22:57.651Z }
sources:
  - id: claim
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/core/scheduler.ts#L64-L96
  - id: lock
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/core/dispatch.ts#L1387-L1416
wardby:
  schema: 1
  roles: [builder, reviewer, planner]
  affects: ["src/core/scheduler.ts", "src/core/dispatch.ts"]
  citations:
    - id: claim
      repo: github:wardby/wardby
      path: src/core/scheduler.ts
      lines: [64, 96]
      symbol: claimDueRun
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:6e3361c5dd51972e7c2c0073c79948db1a6574b017e508256b993d91b55f4c96
    - id: lock
      repo: github:wardby/wardby
      path: src/core/dispatch.ts
      lines: [1387, 1416]
      symbol: dispatchRun
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:070a87646a05f4cc196156633734d22d673bb9aeda359d9c1fcb3a2c53106beb
  confidence: high
---

The scheduler rechecks the due window under an agent row lock, advances `lastScheduledAt`, and creates the run in the same dispatch transaction.[^claim][^lock]

**Why:** the lease coordinates ticking processes, but cannot prevent overlapping claims within a process. Moving the schedule advance outside the transaction can consume a window without a run or admit the same window twice. Keep the claim and persistence together.

[^claim]: src/core/scheduler.ts, lines 64-96.

[^lock]: src/core/dispatch.ts, lines 1387-1416.
