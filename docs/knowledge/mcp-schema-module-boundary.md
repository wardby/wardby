---
type: decision
title: MCP schemas cross the SDK boundary as JSON
description: Using the SDK schema converter avoids incompatible Zod instances at tool registration.
tags: [mcp, schemas, providers]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-15T11:18:44.473Z }
sources:
  - id: schema
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/mcp/server.ts#L75-L85
  - id: registration
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/mcp/server.ts#L327-L335
wardby:
  schema: 1
  roles: [builder, reviewer]
  affects: ["src/mcp/server.ts", "src/mcp/tools/**"]
  citations:
    - id: schema
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [75, 85]
      symbol: ToolSpec
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:bac668c827f34c5a3c952226092c734f54e2c50d0f66ac55a3c15a369b4cfb1b
    - id: registration
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [327, 335]
      symbol: factory
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:810c1a4424544fb914ce524bb2c74fcb45d0f733274acc2be69de41e6f3b9bfb
  confidence: high
---

The SDK bundles its own Zod module instance, so matching the package version does not make application Zod shapes compatible with its registration overload. Tool specs carry JSON Schema and registration converts it with the SDK’s own `fromJsonSchema`.[^schema][^registration]

**What to do:** keep schemas crossing this seam as plain JSON; replacing the converter with an application Zod shape can break registration even without a version mismatch.

[^schema]: src/mcp/server.ts, lines 75-85.

[^registration]: src/mcp/server.ts, lines 327-335.
