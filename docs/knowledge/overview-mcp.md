---
type: overview
title: MCP management and authorization
description: Transport identity becomes scoped management calls over owned resources and explicit grants.
tags: [mcp, access, auth]
status: stable
generated: { by: wardby-architect/gpt-6.1-sol, at: 2026-12-14T06:04:32.000Z }
sources:
  - id: composition
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/mcp/index.ts#L165-L195
  - id: dispatch
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/mcp/server.ts#L327-L362
  - id: access
    url: https://github.com/wardby/wardby/blob/10b165955e67c0caba55f2e0ba547ee99a8216cb/src/mcp/auth/access.ts#L104-L140
wardby:
  schema: 1
  roles: [planner, builder, reviewer]
  affects: ["src/mcp/**"]
  citations:
    - id: composition
      repo: github:wardby/wardby
      path: src/mcp/index.ts
      lines: [165, 195]
      symbol: localOperatorContext / registerAllTools
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:96fab9dced34df4f2cd32e091c2ead6b3de35aa96ad1a37f22a2894048fa2e84
    - id: dispatch
      repo: github:wardby/wardby
      path: src/mcp/server.ts
      lines: [327, 362]
      symbol: factory
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:7f77b1888e0319ad8d03e87d42164c814bcd21efa7f1dbe08ee9d4472d755764
    - id: access
      repo: github:wardby/wardby
      path: src/mcp/auth/access.ts
      lines: [104, 140]
      symbol: assertAgentAccess / requireAgentAccess
      sha: 10b165955e67c0caba55f2e0ba547ee99a8216cb
      spanHash: sha256:41a32a0a7657427e607f63217c8a44033116245f5e899a42e7761fc79a35bd56
  confidence: high
---

MCP is the management boundary for agents, bindings, budgets, tools, secrets, schedules and run inspection. Its composition root registers the tool modules and supplies provider and database context. Stdio uses a fixed local operator identity; HTTP calls resolve authenticated context at dispatch.[^composition][^dispatch]

A management call proceeds through these steps:

1. The transport establishes identity and the server resolves a request context.
2. The registration wrapper checks the tool's permissions against token scope tiers and roles, then maps database errors before they reach the client.
3. The handler checks resource access separately from scopes. Agent access hides unreadable resources from ordinary callers; callers with admin:view receive an explicit denial for live agents visible in deployment-wide listings. Soft-deleted agents remain absent for every caller.
4. Mutations persist definitions and grants; execution requests enter [core dispatch](overview-core.md), while MCP tasks project the run's progress and result.[^dispatch][^access]

The area owns request context, tool registration and task presentation; durable principals, grants and task rows live in [Prisma](overview-prisma.md). Authentication adapters come from [provider seams](overview-providers.md), and transport settings come from [configuration](overview-config.md).

**What to do:** preserve independent scope and resource checks. Read the area's contracts on [transactional authorization](transactional-agent-authorization.md), [schema conversion](mcp-schema-module-boundary.md), [HTTP prompt discovery](mcp-http-prompt-discovery.md), [task cancellation](mcp-cancelled-task-precedence.md) and [secret-entry replicas](secret-entry-replica-contract.md). Operator setup belongs in [identity provider guidance](../getting-started-identity-provider.md).

[^composition]: src/mcp/index.ts, lines 165-195.

[^dispatch]: src/mcp/server.ts, lines 327-362.

[^access]: src/mcp/auth/access.ts, lines 104-140.
