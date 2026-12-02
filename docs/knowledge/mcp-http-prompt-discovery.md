---
type: pitfall
title: HTTP prompt discovery cannot use per-call identity
description: The HTTP factory exposes everyone-readable agent prompts rather than the authenticated caller’s full agent set.
tags: [mcp, access, discovery]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-15T11:18:44.473Z }
sources:
  - id: context
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/mcp/server.ts#L246-L273
  - id: prompts
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/mcp/server.ts#L340-L372
wardby:
  schema: 1
  roles: [builder, reviewer]
  affects: ["src/mcp/server.ts", "src/mcp/transport/**"]
  citations:
    - id: context
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [246, 273]
      symbol: resolveCtx
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:7fbdcef3d7e6398c1a2176326b4637d28667db62cce19d14b503b57c6f4ad5d4
    - id: prompts
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [340, 372]
      symbol: factory
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:e2b7273522836d35f55b7bf068062a488b1eae0cd47520d35a67f89acd0f731f
  confidence: high
---

HTTP identity is resolved from each dispatched call, after the server factory builds the prompt list. The factory therefore registers only agents granted at least read to everyone; stdio can use its already established fixed context. Failure to build this optional list does not prevent tool registration.[^context][^prompts]

**What to do:** do not treat a missing HTTP prompt as proof that the caller lacks agent access, or widen the factory’s query to all agents. Caller-specific discovery needs request identity before prompt registration.

[^context]: src/mcp/server.ts, lines 246-273.

[^prompts]: src/mcp/server.ts, lines 340-372.
