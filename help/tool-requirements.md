---
id: tool-requirements
title: Tools that declare requirements
summary: A tool declares the secrets, hosts and datastore prefixes it needs (requires) and a probe call; the agent owner attaches it with attach_tool acceptRequirements and the health check runs the probe.
audience: operator
tags:
  [
    requires,
    probe,
    acceptRequirements,
    attach_tool,
    create_tool,
    update_tool,
    tool package,
    shared tool,
    org-wide secret,
    tool health,
  ]
appliesTo: ">=0.11.4"
group: Tools and integrations
---

# Tools that declare requirements

A tool's owner declares what it needs so consumers do not work out secrets or
hosts themselves.

**Declare** with `create_tool` or `update_tool` (`null` clears each):

- `requires`: `{ "secrets": ["YOUR_API_KEY"], "hosts": ["api.example.com"], "datastorePrefixes": ["your-tool/"] }`.
  At most 20 per list. Hosts are bare hostnames: `*`, patterns, URLs and ports
  are refused. Shared datastores cannot be declared.
- `probe`: `{ "args": { "action": "version" } }`, one read-only call of the tool's
  own code; the arguments must satisfy `paramsZod`.

**Attach** as the agent's owner: `attach_tool { agentId, toolId, acceptRequirements: true }`.
It grants exactly the declared set to the attachment, binds the declared secrets
to the agent and returns `granted`. Each declared secret must be the owner's own
or org-wide; otherwise the call fails with 409 naming each one and attaches
nothing. A non-owner gets 403.

**Exposing to MCP clients**: the tool's owner can do the same on `expose_tool`
with `acceptRequirements: true` (secrets and hosts only; an exposed tool has no
datastore). Search help for "tools over MCP" (Wardby 0.12.0 and later).

**After that**: rotating a secret or updating the tool with the same `requires`
needs no action. Widening `requires` grants only what was accepted until the
owner attaches with `acceptRequirements` again; narrowing takes effect at once.
Declare a brokered org-wide secret so consumers never hold the value (see
`brokered-secrets`, `org-secrets`).

**Health**: a tool with a `probe` is Healthy only while that call succeeds; see
`tool-health` for the codes.

Full guide: [`docs/tool-secrets.md`](../docs/tool-secrets.md).
