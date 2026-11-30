---
type: invariant
title: Secret entry generations must outlive open links
description: Expiring outcome markers too early can let an old browser link reuse a reset generation.
tags: [mcp, secrets, expiry]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-11-30T06:05:52.673Z }
sources:
  - id: mint
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/mcp/tools/secret-elicitation.ts#L187-L221
  - id: submit
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/mcp/tools/secret-elicitation.ts#L251-L273
  - id: ttl
    url: https://github.com/wardby/wardby/blob/8ce5715224621a02fd91ce674426db0df067dca7/src/mcp/server.ts#L234-L237
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/mcp/tools/secret-elicitation.ts", "src/mcp/server.ts"]
  citations:
    - id: mint
      repo: github:wardby/wardby
      path: src/mcp/tools/secret-elicitation.ts
      lines: [187, 221]
      symbol: newCreateLink / clearSecretElicitationOutcome
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:9b177a993ea6f42a42560b7da035c4f5e72a185e9f10adaa028fe4c5b1bc374a
    - id: submit
      repo: github:wardby/wardby
      path: src/mcp/tools/secret-elicitation.ts
      lines: [251, 273]
      symbol: fulfillSecretElicitation
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:c2bce61bf720893fbbec493ec8d1998e4f35e5cc7946c9e11d730ce329afc7c7
    - id: ttl
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [234, 237]
      symbol: requestStateCodec
      sha: 8ce5715224621a02fd91ce674426db0df067dca7
      spanHash: sha256:501fc4d0b5f44bc081fead70dac747e792a3e35fed71f04bb01ebef938b1d314
  confidence: high
---

[Secret entry guidance](../tool-secrets.md#changing-a-secrets-value) already describes rejecting superseded links and replaying a submission without writing again. The additional retention contract is that minting another link extends the existing outcome row's expiry. A link carries that row's generation; a submission or delete advances it, and submission compares the carried generation with the retained one.[^mint][^submit]

Outcome retention must cover signed-link validity, which is ten minutes. If cleanup removes the generation marker while a link based on it can still verify, a later lookup can see no previous generation and accept the stale link. Extending retention when minting keeps the marker alive for the new link's lifetime.[^mint][^ttl]

**What to do:** keep marker retention at least as long as the validity of every link minted from it when changing expiry or cleanup. Preserve the expiry extension even when link creation does not change the secret. This complements [shared replica verification](secret-entry-replica-contract.md).

[^mint]: src/mcp/tools/secret-elicitation.ts, lines 187-221.

[^submit]: src/mcp/tools/secret-elicitation.ts, lines 251-273.

[^ttl]: src/mcp/server.ts, lines 234-237.
