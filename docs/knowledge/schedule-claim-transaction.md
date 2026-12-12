---
type: invariant
title: Schedule deduplication belongs to the transaction
description: A scheduler lease cannot replace the atomic schedule-window claim and run creation.
tags: [scheduling, concurrency]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-15T10:22:57.651Z }
sources:
  - id: claim
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/scheduler.ts#L64-L95
  - id: lock
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/dispatch.ts#L1378-L1395
wardby:
  schema: 1
  roles: [builder, reviewer, planner]
  affects: ["src/core/scheduler.ts", "src/core/dispatch.ts"]
  citations:
    - id: claim
      repo: github:wardby/wardby
      path: src/core/scheduler.ts
      lines: [64, 95]
      symbol: claimDueRun
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:cb605177c8f132eec33ee4249b74fe88025fa721fe467f9c6a7557cfb06ff73b
    - id: lock
      repo: github:wardby/wardby
      path: src/core/dispatch.ts
      lines: [1378, 1395]
      symbol: dispatchRun
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:0a678b5dbddff12c95ecff3316071e39fcbbbc5f224b9ff48f77b53acccf0ca1
  confidence: high
---

The scheduler rechecks the due window under an agent row lock, advances `lastScheduledAt`, and creates the run in the same dispatch transaction.[^claim][^lock]

**Why:** the lease coordinates ticking processes, but cannot prevent overlapping claims within a process. Moving the schedule advance outside the transaction can consume a window without a run or admit the same window twice. Keep the claim and persistence together.

[^claim]: src/core/scheduler.ts, lines 64-95.

[^lock]: src/core/dispatch.ts, lines 1378-1395.
