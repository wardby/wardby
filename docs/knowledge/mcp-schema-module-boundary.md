---
type: decision
title: MCP schemas cross the SDK boundary as JSON
description: Using the SDK schema converter avoids incompatible Zod instances at tool registration.
tags: [mcp, schemas, providers]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-10-15T11:18:44.473Z }
sources:
  - id: schema
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/mcp/server.ts#L75-L89
  - id: registration
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/mcp/server.ts#L328-L339
wardby:
  schema: 1
  roles: [builder, reviewer]
  affects: ["src/mcp/server.ts", "src/mcp/tools/**"]
  citations:
    - id: schema
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [75, 89]
      symbol: ToolSpec
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:5cc6356a1714c56954888cbe0bafd8c99c3b5178902d1444f0d581404445433d
    - id: registration
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [328, 339]
      symbol: factory
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:7951dd8c04ab1e503b00b7fe8ff8d4ab5686dc219295ecc870f43e5ebf58bea0
  confidence: high
---

The SDK bundles its own Zod module instance, so matching the package version does not make application Zod shapes compatible with its registration overload. Tool specs carry JSON Schema and registration converts it with the SDK’s own `fromJsonSchema`.[^schema][^registration]

**What to do:** keep schemas crossing this seam as plain JSON; replacing the converter with an application Zod shape can break registration even without a version mismatch.

[^schema]: src/mcp/server.ts, lines 75-89.

[^registration]: src/mcp/server.ts, lines 328-339.
