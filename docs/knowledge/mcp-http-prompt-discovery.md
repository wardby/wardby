---
type: pitfall
title: HTTP prompt discovery cannot use per-call identity
description: The HTTP factory exposes everyone-readable agent prompts rather than the authenticated caller’s full agent set.
tags: [mcp, access, discovery]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-15T11:18:44.473Z }
sources:
  - id: context
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/mcp/server.ts#L261-L291
  - id: prompts
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/mcp/server.ts#L385-L419
wardby:
  schema: 1
  roles: [builder, reviewer]
  affects: ["src/mcp/server.ts", "src/mcp/transport/**"]
  citations:
    - id: context
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [261, 291]
      symbol: resolveCtx
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:1afa92a101660dd09e103816b7dbc8be324e532e33177e8ded9fc7c9801df5dd
    - id: prompts
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [385, 419]
      symbol: factory
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:975d41c46c7d4a33aec4e55af4f8ef6df9b02534d14fbd72484bedd973efd05a
  confidence: high
---

HTTP identity is resolved from each dispatched call, after the server factory builds the prompt list. The factory therefore registers only agents granted at least read to everyone; stdio can use its already established fixed context. Failure to build this optional list does not prevent tool registration.[^context][^prompts]

**What to do:** do not treat a missing HTTP prompt as proof that the caller lacks agent access, or widen the factory’s query to all agents. Caller-specific discovery needs request identity before prompt registration.

[^context]: src/mcp/server.ts, lines 261-291.

[^prompts]: src/mcp/server.ts, lines 385-419.
