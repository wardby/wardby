---
type: overview
title: Native tool and worker isolation
description: QuickJS evaluates user tools while a run-bound gateway retains privileged effects and native worker authority.
tags: [sandbox, native, isolation]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-11-30T06:05:52.673Z }
sources:
  - id: tool
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/sandbox/user-tool.ts#L27-L61
  - id: composition
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/native-worker/composition.ts#L40-L120
  - id: worker
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/native-worker/worker.ts#L61-L135
  - id: gateway
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/native-worker/gateway-server.ts#L227-L263
  - id: model
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/native-worker/gateway-server.ts#L388-L412
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/sandbox/**", "src/native-worker/**"]
  citations:
    - id: tool
      repo: github:wardby/wardby
      path: src/sandbox/user-tool.ts
      lines: [27, 61]
      symbol: runUserToolCall
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:dc6fb8fa98e5a110f9259449eb2e35f97c55e60029b24c4852a4f7930be34ef7
    - id: composition
      repo: github:wardby/wardby
      path: src/native-worker/composition.ts
      lines: [40, 120]
      symbol: buildNativeSandboxExecutor
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:124c494f8726da5da27a04fcb06864274962bde86b73cdf52dced8f66973bd2a
    - id: worker
      repo: github:wardby/wardby
      path: src/native-worker/worker.ts
      lines: [61, 135]
      symbol: runNativeWorker
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:46d90d3d4948e21169a5e6a743f3709660d23154bc887f65f1dd940c51b09452
    - id: gateway
      repo: github:wardby/wardby
      path: src/native-worker/gateway-server.ts
      lines: [227, 263]
      symbol: handle
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:0e5994bbc6e2e12026864844ca17690227e1879f21fd56ceddf53f177cf711d3
    - id: model
      repo: github:wardby/wardby
      path: src/native-worker/gateway-server.ts
      lines: [388, 412]
      symbol: streamModel
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:bc9e787c043291f9f059177d406e3d6349c4818c0b693426548575e35d6c4242
  confidence: high
---

Native isolation has two layers: user tool bodies execute in QuickJS, and sandbox-mode native agents run their turn loop in a separate worker. The same user-tool function validates arguments and evaluates tool code against an explicitly supplied privileged host.[^tool]

An isolated native run proceeds through these steps:

1. Composition selects the Docker, Kubernetes or Substrate launcher and optionally wraps it with a single-use warm-worker pool.
2. The executor establishes a run-bound gateway session and delivers worker input through the launcher's isolation and delivery gates.
3. The worker drives NativeEngine with model calls and privileged tool effects represented as gateway requests. User tools stay in local QuickJS; built-ins are served remotely.
4. The gateway validates request shape, run identity and current drivability and proven worker network isolation before serving operations; model calls are restricted to the run's model. Results return to [core settlement](overview-core.md), whose authoritative accounting comes from the trusted side.[^composition][^worker][^gateway][^model]

The area owns worker protocol, sandbox bridges and launch lifecycle. Session, call and warm-worker ledgers live in [Prisma](overview-prisma.md). [Provider adapters](overview-providers.md) remain on the trusted side; [deployment](overview-deploy.md) supplies the network and container boundary. [Coding workers](overview-coding.md) use a separate execution protocol.

**What to do:** preserve [warm input publication](warm-input-publication.md) and the [private/shared datastore boundary](private-datastore-shared-boundary.md) behind privileged effects. See [native sandbox](../native-sandbox.md) for configuration and isolation guarantees.

[^tool]: src/sandbox/user-tool.ts, lines 27-61.

[^composition]: src/native-worker/composition.ts, lines 40-120.

[^worker]: src/native-worker/worker.ts, lines 61-135.

[^gateway]: src/native-worker/gateway-server.ts, lines 227-263.

[^model]: src/native-worker/gateway-server.ts, lines 388-412.
