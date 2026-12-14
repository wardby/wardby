---
type: invariant
title: Budget-waiting delegations retain admission slots
description: Releasing the delegation gate during a budget wait must preserve duplicate-child and delegation-limit accounting.
tags: [delegation, concurrency, budgets]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-14T06:04:32.000Z }
sources:
  - id: admission
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/core/runner.ts#L1830-L1850
  - id: wait
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/core/runner.ts#L1854-L1882
  - id: persist
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/core/runner.ts#L1943-L1950
  - id: slots
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/core/delegation-slots.ts#L1-L18
wardby:
  schema: 1
  roles: [builder, reviewer]
  affects: ["src/core/runner.ts", "src/core/serial-gate.ts", "src/core/delegation*", "src/core/dispatch.ts"]
  citations:
    - id: admission
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [1830, 1850]
      symbol: createNativeRunTools
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:163d9d1924d972723ab456acb268223afde3b27d5df97de0cace7a96ee008a19
    - id: wait
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [1854, 1882]
      symbol: createNativeRunTools
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:987d64ecbdc4cb77e19d36333946d57a373a51f22f51dd4964d7cd44803123bc
    - id: persist
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [1943, 1950]
      symbol: onPersisted
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:dbee201f976e3b74fffa64b5812e39c55bf86481e47abba414772f2deeb3c085
    - id: slots
      repo: github:wardby/wardby
      path: src/core/delegation-slots.ts
      lines: [1, 18]
      symbol: delegationSlot / priorDelegationSlots
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:ff82c6409ff23255fc7008f44c8ff041a38b60ed0f50f44d3f8e516b7ea12160
  confidence: high
---

Parallel delegation uses a per-attempt admission gate to keep the prior-child and delegation-limit checks together with child creation. Waiting delegation slots participate in those checks even before they have a persisted run. A slot distinguishes the child and, for coding delegation, its target repository.[^admission][^slots] A budget waiter registers its slot before releasing the gate, then reacquires the gate before removing that registration.[^wait] Coding dispatch releases the gate when the child row is persisted, allowing execution to overlap without overlapping admission.[^persist]

**What to do:** preserve the waiting-child reservation when changing retry or dispatch paths; releasing it early can admit the same child twice or exceed the delegation count. Holding the gate through child execution instead serializes the batch. [Coding-agent setup, budgets](../coding-agent-setup.md) already describes sibling budget waits; this concept records the admission consequence rather than repeating that behavior.

[^admission]: src/core/runner.ts, lines 1830-1850.

[^wait]: src/core/runner.ts, lines 1854-1882.

[^persist]: src/core/runner.ts, lines 1943-1950.

[^slots]: src/core/delegation-slots.ts, lines 1-18.
