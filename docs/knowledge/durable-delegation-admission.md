---
type: invariant
title: Gateway delegation must survive the dispatch gap
description: Persisted call intent and child adoption bridge separate child creation and gateway progress writes.
tags: [delegation, recovery, native]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-07T06:08:58.931Z }
sources:
  - id: poll
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/native-worker/worker.ts#L121-L129
  - id: adopt
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/runner.ts#L2559-L2569
  - id: intent
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/runner.ts#L2637-L2643
  - id: admit
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/runner.ts#L2670-L2679
  - id: ledger
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/native-worker/ledger.ts#L306-L345
  - id: managed
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/runner.ts#L2644-L2679
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects:
    - "src/core/runner.ts"
    - "src/core/delegation-child.ts"
    - "src/native-worker/**"
  citations:
    - id: poll
      repo: github:wardby/wardby
      path: src/native-worker/worker.ts
      lines: [121, 129]
      symbol: runNativeWorker.runSandboxTool
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:dee1898235660a5d6fab16fb914ce4e08750639c95a3846a58fa858225e2489f
    - id: adopt
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [2559, 2569]
      symbol: durableDelegate
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:fb7e924936365978ab0f472bc9274d02b907e8b52eee6e399c97db0455af26c1
    - id: intent
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [2637, 2643]
      symbol: durableDelegate
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:9b3f9326380793326741da3aea41341c626a8f8668e8efc62d0c4fc406467e32
    - id: admit
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [2670, 2679]
      symbol: durableDelegate.beforePersist
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:3931aa114c98e72c3154db064b8e71fdcec0ac36cb08a67a50d9c4dc67927c2f
    - id: ledger
      repo: github:wardby/wardby
      path: src/native-worker/ledger.ts
      lines: [306, 345]
      symbol: PrismaGatewayLedger.setDelegation / waitingDelegations
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:1a3aac7008cfa85395cd36fcc1a4324baaec70b91f944951c7f41c5b5f291902
    - id: managed
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [2644, 2679]
      symbol: durableDelegate
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:979a8d2d2efe74fcdfcc8d7b99871edb684d52fdcffb54ba3ebcab815f40d144
  confidence: high
---

The [native sandbox guide](../native-sandbox.md) describes retrying calls against stateless gateways. The additional persistence contract is that a delegation spans two writes: dispatch commits the child before the gateway can record its run ID. The worker must poll a pending built-in with the same call ID; a new ID would identify different work.[^poll]

Before dispatch, the gateway records which child the call intends to start. If it resumes without a recorded child run ID, it looks for the child created under that parent and call ID, then records the adopted ID. Removing either the intent or adoption step leaves a crash window where existing work can be mistaken for a duplicate or dispatched again.[^intent][^adopt]

Admission uses a parent-scoped transaction advisory lock and repeats the limit check inside the child creation transaction. Waiting-budget slots live in the gateway ledger, so another replica sees their reservations. The in-process [admission gate](delegation-admission-slots.md) alone cannot provide this boundary.[^admit][^ledger]

**What to do:** preserve call IDs, pre-dispatch intent, child adoption and transactional admission together. Keep native children on the managed executor path for gateway delegation; an inline child would die with the serving process.[^managed] See [core execution](overview-core.md) and [native isolation](overview-sandbox.md).

[^poll]: src/native-worker/worker.ts, lines 121-129.

[^adopt]: src/core/runner.ts, lines 2559-2569.

[^intent]: src/core/runner.ts, lines 2637-2643.

[^admit]: src/core/runner.ts, lines 2670-2679.

[^ledger]: src/native-worker/ledger.ts, lines 306-345.

[^managed]: src/core/runner.ts, lines 2644-2679.
