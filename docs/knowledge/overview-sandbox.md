---
type: overview
title: Native tool and worker isolation
description: QuickJS evaluates user tools while a run-bound gateway retains privileged effects and native worker authority.
tags: [sandbox, native, isolation]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-07T06:08:58.930Z }
sources:
  - id: tool
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/sandbox/user-tool.ts#L27-L61
  - id: composition
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/native-worker/composition.ts#L64-L118
  - id: worker
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/native-worker/worker.ts#L61-L136
  - id: gateway
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/native-worker/gateway-server.ts#L233-L262
  - id: model
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/native-worker/gateway-server.ts#L388-L415
  - id: template
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/native-worker/substrate-launcher.ts#L265-L271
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
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:dc6fb8fa98e5a110f9259449eb2e35f97c55e60029b24c4852a4f7930be34ef7
    - id: composition
      repo: github:wardby/wardby
      path: src/native-worker/composition.ts
      lines: [64, 118]
      symbol: buildNativeSandboxExecutor
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:33c49c9d2c1e927c8ccd5a75f3a8ed20e1c5f8a49841d2ab31df665eafff5c59
    - id: worker
      repo: github:wardby/wardby
      path: src/native-worker/worker.ts
      lines: [61, 136]
      symbol: runNativeWorker
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:f06d235dd8b0c424d194aa710c929e0763480b85b88d46c89dce4fd5f3cc027e
    - id: gateway
      repo: github:wardby/wardby
      path: src/native-worker/gateway-server.ts
      lines: [233, 262]
      symbol: handle
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:347c18452775c924cbb29e850136f37fb31a8f3fe7fec7f5fb89e39f6e2eee4c
    - id: model
      repo: github:wardby/wardby
      path: src/native-worker/gateway-server.ts
      lines: [388, 415]
      symbol: streamModel
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:7a59b6675e59a90fc1577addc0665e19a7ff241fd49b0d55b4d892fec856de46
    - id: template
      repo: github:wardby/wardby
      path: src/native-worker/substrate-launcher.ts
      lines: [265, 271]
      symbol: SubstrateNativeWorkerLauncher.ensure
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:767601faa9a306320f42e2d42ce8652334a7c027e7229e65f921433a3295d622
  confidence: high
---

Native isolation has two layers: user tool bodies execute in QuickJS, and sandbox-mode native agents run their turn loop in a separate worker. The same user-tool function validates arguments and evaluates tool code against an explicitly supplied privileged host.[^tool]

An isolated native run proceeds through these steps:

1. Composition selects Docker, Kubernetes or Substrate. Warm-capable launchers can use a single-use pool; Substrate uses its template and golden snapshot path.[^template]
2. The executor establishes a run-bound gateway session and delivers worker input through the launcher's isolation and delivery gates.
3. The worker drives NativeEngine with model calls and privileged tool effects represented as gateway requests. User tools stay in local QuickJS; built-ins are served remotely. Delegations poll durable progress with the same call ID so another gateway replica can resume the wait.
4. The gateway validates request shape, run identity and current drivability before serving operations; model calls are restricted to the run's model. Results return to [core settlement](overview-core.md), whose authoritative accounting comes from the trusted side.[^composition][^worker][^gateway][^model]

The area owns worker protocol, sandbox bridges and launch lifecycle. Session, call and warm-worker ledgers live in [Prisma](overview-prisma.md). [Provider adapters](overview-providers.md) remain on the trusted side; [deployment](overview-deploy.md) supplies the network and container boundary. [Coding workers](overview-coding.md) use a separate execution protocol.

**What to do:** preserve [warm input publication](warm-input-publication.md) and the [private/shared datastore boundary](private-datastore-shared-boundary.md) behind privileged effects. Read [durable delegation admission](durable-delegation-admission.md) before changing gateway retries. See [native sandbox](../native-sandbox.md) for configuration and isolation guarantees.

[^tool]: src/sandbox/user-tool.ts, lines 27-61.

[^composition]: src/native-worker/composition.ts, lines 64-118.

[^worker]: src/native-worker/worker.ts, lines 61-136.

[^gateway]: src/native-worker/gateway-server.ts, lines 233-262.

[^model]: src/native-worker/gateway-server.ts, lines 388-415.

[^template]: src/native-worker/substrate-launcher.ts, lines 265-271.
