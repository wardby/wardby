---
type: invariant
title: Private datastore wrappers must reject shared methods
description: Prefix restrictions on private keys cannot authorize the provider shared-store methods.
tags: [datastores, capabilities, isolation]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-11-30T06:05:52.673Z }
sources:
  - id: deny
    url: https://github.com/wardby/wardby/blob/f4ac917fb05fd1118053462c98379c51289fed46/src/providers/datastore/scoped.ts#L33-L52
  - id: wiring
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/core/user-tool-host.ts#L80-L97
  - id: shared
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/core/datastores.ts#L123-L155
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
      lines: [80, 97]
      symbol: userToolHost
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:b6a8e526a572ef63014fdf7b54c54b3df1ed1daa832455b729841380fce2a6f2
    - id: shared
      repo: github:wardby/wardby
      path: src/core/datastores.ts
      lines: [123, 155]
      symbol: scopeSharedDatastoreAccessor
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:508ad8dbaa811b4528d626431b84eda9dd6fe5a2929ffc6005106c9b2eb23703
  confidence: high
---

Private and shared datastore operations originate from the same provider interface but pass through different authorization wrappers. The shared user-tool host gives native and coding tool calls a private prefix-scoped datastore and a separately scoped shared accessor; forwarding shared methods through the private wrapper would bypass the shared accessor's bound-name and prefix checks.[^wiring][^shared]

The private wrapper therefore rejects every shared method, including reads, even though those methods are unreachable through its current call sites. This prevents a future wiring change from silently inheriting the unscoped provider's shared-store authority.[^deny]

**What to do:** retain the rejecting shared methods when extending the provider interface. Construct shared access through its dedicated accessor instead of treating private key prefixes as a grant on shared stores. The [native capabilities guide](../../help/native-capabilities.md) describes attachment scope; this concept records the consequence at the provider boundary. See [native isolation](overview-sandbox.md) and [providers](overview-providers.md).

[^deny]: src/providers/datastore/scoped.ts, lines 33-52.

[^wiring]: src/core/user-tool-host.ts, lines 80-97.

[^shared]: src/core/datastores.ts, lines 123-155.
