---
type: overview
title: Native tool and worker isolation
description: QuickJS evaluates user tools while a run-bound gateway retains privileged effects and native worker authority.
tags: [sandbox, native, isolation]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-14T06:04:32.000Z }
sources:
  - id: tool
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/sandbox/user-tool.ts#L27-L61
  - id: composition
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/native-worker/composition.ts#L40-L130
  - id: worker
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/native-worker/worker.ts#L61-L139
  - id: gateway
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/native-worker/gateway-server.ts#L235-L262
  - id: model
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/native-worker/gateway-server.ts#L397-L413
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
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:dc6fb8fa98e5a110f9259449eb2e35f97c55e60029b24c4852a4f7930be34ef7
    - id: composition
      repo: github:wardby/wardby
      path: src/native-worker/composition.ts
      lines: [40, 130]
      symbol: buildNativeSandboxExecutor
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:0d71d4061f0cf6ef35b7f48127001af6ed6f6283589be41f80e25dbb5ecdc0e4
    - id: worker
      repo: github:wardby/wardby
      path: src/native-worker/worker.ts
      lines: [61, 139]
      symbol: runNativeWorker
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:a9acb94bb4d2c5c7e3ccf6e08f694236bc7ad151eb893382b154656524e212e3
    - id: gateway
      repo: github:wardby/wardby
      path: src/native-worker/gateway-server.ts
      lines: [235, 262]
      symbol: handle
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:21beb97fc800ec944bbcce2c9d1748ad43e55112aa7a088e309140db86d03302
    - id: model
      repo: github:wardby/wardby
      path: src/native-worker/gateway-server.ts
      lines: [397, 413]
      symbol: streamModel
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:343c69c8763f9ff86269eee00650a9ed624fae3e9a70e244c3a781402565a32c
  confidence: high
---

Native isolation has two layers: user tool bodies execute in QuickJS, and sandbox-mode native agents run their turn loop in a separate worker. The same user-tool function validates arguments and evaluates tool code against an explicitly supplied privileged host.[^tool]

An isolated native run proceeds through these steps:

1. Composition selects the Docker, Kubernetes or Substrate launcher and wraps warm-capable launchers in a single-use worker pool. Low-power mode refuses a nonzero warm pool.
2. The executor establishes a run-bound gateway session and delivers worker input through the launcher's isolation and delivery gates.
3. The worker drives NativeEngine with model calls and privileged tool effects represented as gateway requests. User tools stay in local QuickJS; built-ins are served remotely.
4. The gateway validates request shape, run identity and current drivability before serving operations; model calls are restricted to the run's model. Results return to [core settlement](overview-core.md), whose authoritative accounting comes from the trusted side.[^composition][^worker][^gateway][^model]

The area owns worker protocol, sandbox bridges and launch lifecycle. Session, call and warm-worker ledgers live in [Prisma](overview-prisma.md). [Provider adapters](overview-providers.md) remain on the trusted side; [deployment](overview-deploy.md) supplies the network and container boundary. [Coding workers](overview-coding.md) use a separate execution protocol.

**What to do:** preserve [warm input publication](warm-input-publication.md) and the [private/shared datastore boundary](private-datastore-shared-boundary.md) behind privileged effects. See [native sandbox](../native-sandbox.md) for configuration and isolation guarantees.

[^tool]: src/sandbox/user-tool.ts, lines 27-61.

[^composition]: src/native-worker/composition.ts, lines 40-130.

[^worker]: src/native-worker/worker.ts, lines 61-139.

[^gateway]: src/native-worker/gateway-server.ts, lines 235-262.

[^model]: src/native-worker/gateway-server.ts, lines 397-413.
