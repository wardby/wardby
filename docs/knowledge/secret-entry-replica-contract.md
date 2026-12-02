---
type: invariant
title: Secret entry replicas must share token verification
description: A shared outcome database cannot complete a secret-entry round trip when replicas use independent signing keys.
tags: [mcp, secrets, configuration]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-15T11:18:44.473Z }
sources:
  - id: key
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/mcp/server.ts#L175-L189
  - id: codec
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/mcp/server.ts#L222-L237
  - id: outcome
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/mcp/tools/secret-elicitation.ts#L224-L238
wardby:
  schema: 1
  roles: [builder, reviewer]
  affects: ["src/mcp/server.ts", "src/mcp/tools/secret-elicitation*"]
  citations:
    - id: key
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [175, 189]
      symbol: loadRequestStateKey
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:6502ef82e2be065bb64899c2862879a27be05b55dba5212fc8423d1ee32315ae
    - id: codec
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [222, 237]
      symbol: buildMcpServer
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:26b0f3227ab9f9ee361a12fe7fc9bc0ba89f8f10dd2bb6de146723c6b206a969
    - id: outcome
      repo: github:wardby/wardby
      path: src/mcp/tools/secret-elicitation.ts
      lines: [224, 238]
      symbol: recordOutcome
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:b4c9620a8aa22cfbcec6862cd57f02a8ff743c42e96a8fb1b8873aff3ca0103c
  confidence: high
---

Secret entry can mint a link, accept the browser submission, and poll the result on different HTTP replicas. Outcomes are stored in Postgres, but request-state verification still requires the same signing key on those replicas: `REQUEST_STATE_KEY` when set, otherwise a key each HTTP replica derives from the `SECRET_APP_KEY` they share (a stdio server keeps a random key of its own).[^key][^codec][^outcome]

**What to do:** preserve both shared verification and shared outcome storage when scaling this flow. Database sharing alone leaves browser links unverifiable on another replica. [Secrets and tools](../tool-secrets.md) already describes browser entry; this concept records the replica contract.

[^key]: src/mcp/server.ts, lines 175-189.

[^codec]: src/mcp/server.ts, lines 222-237.

[^outcome]: src/mcp/tools/secret-elicitation.ts, lines 224-238.
