---
type: invariant
title: Budget-waiting delegations retain admission slots
description: Releasing the delegation gate during a budget wait must preserve duplicate-child and delegation-limit accounting.
tags: [delegation, concurrency, budgets]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-11-30T06:05:52.673Z }
sources:
  - id: admission
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/core/runner.ts#L1753-L1774
  - id: wait
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/core/runner.ts#L1790-L1806
  - id: persist
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/core/runner.ts#L1867-L1874
wardby:
  schema: 1
  roles: [builder, reviewer]
  affects: ["src/core/runner.ts", "src/core/serial-gate.ts", "src/core/delegation*", "src/core/dispatch.ts"]
  citations:
    - id: admission
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [1753, 1774]
      symbol: createNativeRunTools
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:916793434cf5a05a03162a4e7fce7586217ebd12d4a2c81829865ebd1fdcaf7d
    - id: wait
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [1790, 1806]
      symbol: createNativeRunTools
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:335de7fcdd096053f9ab90344a043a13094533c2c3f6519682e682b272597dcc
    - id: persist
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [1867, 1874]
      symbol: onPersisted
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:dbee201f976e3b74fffa64b5812e39c55bf86481e47abba414772f2deeb3c085
  confidence: high
---

Parallel delegation uses a per-attempt admission gate to keep the prior-child and delegation-limit checks together with child creation. Waiting delegation slots include the child and repository target even before they have a persisted run.[^admission] A budget waiter registers its target slot before releasing the gate, then reacquires the gate before removing that registration.[^wait] Coding dispatch releases the gate when the child row is persisted, allowing execution to overlap without overlapping admission.[^persist]

**What to do:** preserve the waiting-child reservation when changing retry or dispatch paths; releasing it early can admit the same child and repository twice or exceed the delegation count. Holding the gate through child execution instead serializes the batch. [Coding-agent setup, budgets](../coding-agent-setup.md) already describes sibling budget waits; this concept records the admission consequence rather than repeating that behavior.

[^admission]: src/core/runner.ts, lines 1753-1774.

[^wait]: src/core/runner.ts, lines 1790-1806.

[^persist]: src/core/runner.ts, lines 1867-1874.
