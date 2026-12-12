---
type: invariant
title: Secret entry replicas must share token verification
description: A shared outcome database cannot complete a secret-entry round trip when replicas use independent signing keys.
tags: [mcp, secrets, configuration]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-15T11:18:44.473Z }
sources:
  - id: key
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/mcp/server.ts#L190-L204
  - id: codec
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/mcp/server.ts#L249-L253
  - id: outcome
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/mcp/tools/secret-elicitation.ts#L224-L237
wardby:
  schema: 1
  roles: [builder, reviewer]
  affects: ["src/mcp/server.ts", "src/mcp/tools/secret-elicitation*"]
  citations:
    - id: key
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [190, 204]
      symbol: loadRequestStateKey
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:6502ef82e2be065bb64899c2862879a27be05b55dba5212fc8423d1ee32315ae
    - id: codec
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [249, 253]
      symbol: buildMcpServer
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:8be814ca25ca7e7a039296ef79f1dc8371ff51608974a40bfd072329d2b696e9
    - id: outcome
      repo: github:wardby/wardby
      path: src/mcp/tools/secret-elicitation.ts
      lines: [224, 237]
      symbol: recordOutcome
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:689f7d95af7c2d0e45c0685656a21dd949e25bb9d463606cc2962a7c31abddae
  confidence: high
---

Secret entry can mint a link, accept the browser submission, and poll the result on different HTTP replicas. Outcomes are stored in Postgres, but request-state verification still requires the same signing key on those replicas: `REQUEST_STATE_KEY` when set, otherwise a key each HTTP replica derives from the `SECRET_APP_KEY` they share (a stdio server keeps a random key of its own).[^key][^codec][^outcome]

**What to do:** preserve both shared verification and shared outcome storage when scaling this flow. Database sharing alone leaves browser links unverifiable on another replica. [Secrets and tools](../tool-secrets.md) already describes browser entry; this concept records the replica contract.

[^key]: src/mcp/server.ts, lines 190-204.

[^codec]: src/mcp/server.ts, lines 249-253.

[^outcome]: src/mcp/tools/secret-elicitation.ts, lines 224-237.
