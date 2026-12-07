---
type: overview
title: MCP management and authorization
description: Transport identity becomes permission-checked management calls over owned resources and explicit grants.
tags: [mcp, access, auth]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-07T06:06:21.334Z }
sources:
  - id: composition
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/mcp/index.ts#L160-L216
  - id: dispatch
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/mcp/server.ts#L328-L359
  - id: access
    url: https://github.com/wardby/wardby/blob/ea4bf2a14058a6d9a5130a92972b5de93d8489e5/src/mcp/auth/access.ts#L88-L116
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/mcp/**"]
  citations:
    - id: composition
      repo: github:wardby/wardby
      path: src/mcp/index.ts
      lines: [160, 216]
      symbol: localOperatorContext / registerAllTools
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:ec6dd39261afc6ce240a452148a1803ef84ae043d1eb13ddf75e24b5d2eee381
    - id: dispatch
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [328, 359]
      symbol: factory
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:a2576f070bf2928619df6ee8c10a138003f5b156de72fb664f51326e3db47cc7
    - id: access
      repo: github:wardby/wardby
      path: src/mcp/auth/access.ts
      lines: [88, 116]
      symbol: assertAgentAccess / requireAgentAccess
      sha: ea4bf2a14058a6d9a5130a92972b5de93d8489e5
      spanHash: sha256:10ed0ed46854af3af836d0c7f78a1aebbacd2a2592ff2f050676411631817da9
  confidence: high
---

MCP is the management boundary for agents, bindings, budgets, tools, secrets, schedules and run inspection. Its composition root registers the tool modules and supplies provider and database context. Stdio uses a fixed local operator identity; HTTP calls resolve authenticated context at dispatch.[^composition][^dispatch]

A management call proceeds through these steps:

1. The transport establishes identity and the server resolves a request context.
2. The registration wrapper checks the tool's permissions against both token scope tiers and caller roles, then maps database errors before they reach the client.
3. The handler checks resource access separately from permissions. Deleted agents are absent for every caller. Unreadable agents normally return not found; callers allowed admin:view instead receive an explicit no-access error because deployment-wide listings already reveal their existence.
4. Mutations persist definitions and grants; execution requests enter [core dispatch](overview-core.md), while MCP tasks project the run's progress and result.[^dispatch][^access]

The area owns request context, tool registration and task presentation; durable principals, grants and task rows live in [Prisma](overview-prisma.md). Authentication adapters come from [provider seams](overview-providers.md), and transport settings come from [configuration](overview-config.md).

**What to do:** preserve independent permission and resource checks. Read the area's contracts on [transactional authorization](transactional-agent-authorization.md), [schema conversion](mcp-schema-module-boundary.md), [HTTP prompt discovery](mcp-http-prompt-discovery.md), [task cancellation](mcp-cancelled-task-precedence.md) and [secret-entry replicas](secret-entry-replica-contract.md). Operator setup belongs in [identity provider guidance](../getting-started-identity-provider.md).

[^composition]: src/mcp/index.ts, lines 160-216.

[^dispatch]: src/mcp/server.ts, lines 328-359.

[^access]: src/mcp/auth/access.ts, lines 88-116.
