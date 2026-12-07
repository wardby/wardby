---
type: invariant
title: Budget-waiting delegations retain admission slots
description: Releasing the delegation gate during a budget wait must preserve duplicate-child and delegation-limit accounting.
tags: [delegation, concurrency, budgets]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-07T06:06:21.334Z }
sources:
  - id: admission
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/runner.ts#L1788-L1804
  - id: wait
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/runner.ts#L1812-L1836
  - id: persist
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/runner.ts#L1898-L1906
wardby:
  schema: 1
  roles: [builder, reviewer]
  affects: ["src/core/runner.ts", "src/core/serial-gate.ts", "src/core/delegation*", "src/core/dispatch.ts"]
  citations:
    - id: admission
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [1788, 1804]
      symbol: createNativeRunTools
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:b405e47c168a4ddc5ed6aefe2916c59ed664fe931f8336c55eed55a2bd9a5d53
    - id: wait
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [1812, 1836]
      symbol: createNativeRunTools
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:6e58fc8e80f7d958e5327c90e095d43def2deb0995b370f30e2cb5a437a5f145
    - id: persist
      repo: github:wardby/wardby
      path: src/core/runner.ts
      lines: [1898, 1906]
      symbol: onPersisted
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:2db26870eb87882356e49746dd355ccdec6670ca60d51edf5d9234314a741523
  confidence: high
---

In-process parallel delegation uses a per-attempt admission gate to keep the prior-child and delegation-limit checks together with child creation. Waiting child-and-repository slots participate in those checks even before they have a persisted run.[^admission] A budget waiter registers its slot before releasing the gate, then reacquires the gate before removing that registration.[^wait] Coding dispatch releases the gate when the child row is persisted, allowing execution to overlap without overlapping admission.[^persist]

**What to do:** preserve the waiting-child reservation when changing retry or dispatch paths; releasing it early can admit the same child twice or exceed the delegation count. Holding the gate through child execution instead serializes the batch. Sandboxed parents instead use [durable delegation admission](durable-delegation-admission.md). [Coding-agent setup, budgets](../coding-agent-setup.md) already describes sibling budget waits; this concept records the admission consequence rather than repeating that behavior.

[^admission]: src/core/runner.ts, lines 1788-1804.

[^wait]: src/core/runner.ts, lines 1812-1836.

[^persist]: src/core/runner.ts, lines 1898-1906.
