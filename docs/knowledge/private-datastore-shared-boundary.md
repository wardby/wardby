---
type: invariant
title: Private datastore wrappers must reject shared methods
description: Prefix restrictions on private keys cannot authorize the provider shared-store methods.
tags: [datastores, capabilities, isolation]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-07T06:06:21.334Z }
sources:
  - id: deny
    url: https://github.com/wardby/wardby/blob/f4ac917fb05fd1118053462c98379c51289fed46/src/providers/datastore/scoped.ts#L33-L52
  - id: wiring
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/user-tool-host.ts#L116-L132
  - id: shared
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/core/datastores.ts#L132-L160
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects:
    [
      "src/providers/datastore/scoped.ts",
      "src/core/datastores.ts",
      "src/core/runner.ts",
      "src/core/user-tool-host.ts",
      "src/sandbox/**",
    ]
  citations:
    - id: deny
      repo: github:wardby/wardby
      path: src/providers/datastore/scoped.ts
      lines: [33, 52]
      symbol: scopeDatastore shared methods
      sha: f4ac917fb05fd1118053462c98379c51289fed46
      spanHash: sha256:ab019d2d34268011795717728e7d3a3f37b0e9c106c6f515b935abd4e94a8760
    - id: wiring
      repo: github:wardby/wardby
      path: src/core/user-tool-host.ts
      lines: [116, 132]
      symbol: userToolHost
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:0f80c035a357c578329f9566d5f2569ad44e19a7702eaf1dcbd3d2d494534afe
    - id: shared
      repo: github:wardby/wardby
      path: src/core/datastores.ts
      lines: [132, 160]
      symbol: scopeSharedDatastoreAccessor
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:32cb56985f64b5209908a918a9e45161b44009aeedffcbada92f28196e7a840d
  confidence: high
---

Private and shared datastore operations originate from the same provider interface but pass through different authorization wrappers. The shared user-tool host factory gives a tool a private prefix-scoped datastore and a separately scoped shared accessor; forwarding shared methods through the private wrapper would bypass the shared accessor's bound-name and prefix checks.[^wiring][^shared]

The private wrapper therefore rejects every shared method, including reads, even though those methods are unreachable through its current call sites. This prevents a future wiring change from silently inheriting the unscoped provider's shared-store authority.[^deny]

**What to do:** retain the rejecting shared methods when extending the provider interface. Construct shared access through its dedicated accessor instead of treating private key prefixes as a grant on shared stores. The [native capabilities guide](../../help/native-capabilities.md) describes attachment scope; this concept records the consequence at the provider boundary. See [native isolation](overview-sandbox.md) and [providers](overview-providers.md).

[^deny]: src/providers/datastore/scoped.ts, lines 33-52.

[^wiring]: src/core/user-tool-host.ts, lines 116-132.

[^shared]: src/core/datastores.ts, lines 132-160.
