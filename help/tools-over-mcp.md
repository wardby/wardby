---
id: tools-over-mcp
title: Call Wardby tools from your own MCP client
summary: A tool's owner exposes it with expose_tool; anyone with use on the tool lists it with list_exposed_tools and calls it with call_exposed_tool from Claude Code, claude.ai or Claude Desktop. The call runs in Wardby's sandbox with the owner's secrets and hosts, with no agent, model or budget.
audience: operator
tags:
  [
    tools over mcp,
    exposed tools,
    expose_tool,
    acceptRequirements,
    unexpose_tool,
    list_exposed_tools,
    call_exposed_tool,
    request_work,
    grant_access,
    tool_not_exposed,
    tool_call_busy,
    exposed_tool_failed,
    secret_check_unavailable,
  ]
appliesTo: ">=0.12.0"
---

# Call Wardby tools from your own MCP client

A Wardby tool normally runs only inside agent runs. When its owner **exposes** it, people can call
it directly from their own MCP session (Claude Code, claude.ai, Claude Desktop). Their own
assistant does the reasoning, and Wardby keeps the secrets, network access and logs. A call runs
no agent and no model, so no agent budget is spent: only the tool's own sandboxed call.

Use it for quick, interactive lookups, such as code search or a knowledge base behind a secret or
an internal host, where starting an agent run for every question would be slow and costly.

## Expose a tool (the tool's owner)

```json
{
  "toolId": "<tool id>",
  "allowedSecrets": ["SEARCH_API_KEY"],
  "allowedHosts": ["search.internal.example.com"]
}
```

- Only the tool's owner can call `expose_tool` (`tools:write`), and only for a tool with an owner.
  A tool with no owner can't be exposed. A public tool that has an owner can: everyone who holds `use` on it
  (an everyone grant included) can then call it with the secrets and hosts its owner granted.
- `allowedSecrets` are **secret names**: secrets the owner owns, or [org secrets](org-secrets.md).
  Another owner's private secret and a host provider's webhook secret are refused. A
  [brokered secret](brokered-secrets.md) can only be sent with `fetch`, never read.
- `allowedHosts` works as on `attach_tool`: `fetch` reaches only these hosts.
- An exposed tool has no datastore.
- `acceptRequirements: true` grants what the tool declares in `requires` (see the `tool-requirements`
  article), so you don't list its secrets and hosts by hand. It works as on `attach_tool`: each
  declared secret must be your own or org-wide, or the call is refused with 409 naming each one and
  nothing changes. The result's `granted` lists what was granted. Declared datastore prefixes aren't
  granted, because an exposed tool has no datastore; the result warns when there are any. The grant
  follows the declaration: narrowing `requires` takes effect at once, and widening it grants nothing
  new until you call `expose_tool` with `acceptRequirements` again.
- Calling `expose_tool` again changes the settings. If the tool has changed owner since it was
  exposed, every field you don't pass is reset to empty, and the earlier owner's accepted
  requirements are dropped, so state each one you want.
- `enabled: false` pauses it: every call is refused and the settings are kept. `unexpose_tool`
  removes the exposure.

**Exposing doesn't make a tool read-only.** Anyone who can call it can make it do whatever its
code does with the secrets and hosts you granted. Expose only tools whose effects you're happy for
those people to trigger.

## Who can call it

Everyone with `use` on the tool. Grant it with `grant_access` to people, teams or everyone, as for
attaching. The owner can always call it. `read` access isn't enough.

A change takes effect on the next call: lowering or revoking `use`, pausing, unexposing,
`update_tool` or `restore_tool_version` (calls always run the tool's current code; see
[Tool version history and rollback](tool-versions.md) to undo a bad change), or changing a secret's value. If the
tool changes owner, its secret and host grants stop working until the new owner runs
`expose_tool` again.

## Call it (anyone with use)

1. `list_exposed_tools` (`agents:read`) returns each tool you can call: `toolId`, `name`,
   `description` and `inputSchema`. Your own tools also show `enabled` and the granted secrets and
   hosts, even while paused.
2. `call_exposed_tool` (`runs:trigger`) with `toolId` and `arguments` matching the
   `inputSchema`. The result is the tool's own result text. An error the tool returns comes back
   as `{"error", "message"}`.

`request_work` also suggests exposed tools: when your request fits a tool's name or description,
its answer includes `tools` next to `routers`. For a question one of those tools can answer, call
it directly instead of starting a router. A request fits when it shares words with the tool's name
or description; common words such as "the", "which" or "how" don't count, so describe what the
tool does in specific words.

## How a call runs

- In the same QuickJS sandbox as a run, under the tool's own time limit (`timeoutMs`, capped by
  `WARDBY_TOOL_MAX_TIMEOUT_MS`).
- Before the tool runs, Wardby reads every value of the granted secrets. It then removes those
  values, in every encoded form, from the result and from any error before returning them. If the
  secrets can't be read, the tool doesn't run and the call returns `secret_check_unavailable`.
- Each call writes one log line on the server: the caller, the tool, the outcome, the duration
  and the sizes of the arguments and result. It never logs the arguments, the result or a secret.
- Each person can have at most 4 calls running at once on a server. A fifth is refused with
  [`tool_call_busy`](errors/tool-call-busy.md).

## Errors

| Code                                                    | Meaning                                                       |
| ------------------------------------------------------- | ------------------------------------------------------------- |
| [`tool_not_exposed`](errors/tool-not-exposed.md)        | The tool isn't exposed, or its owner paused it.               |
| [`tool_call_busy`](errors/tool-call-busy.md)            | You already have 4 exposed-tool calls running.                |
| [`exposed_tool_failed`](errors/exposed-tool-failed.md)  | The call failed inside Wardby; no detail is returned.         |
| [`secret_check_unavailable`](errors/secret-in-value.md) | The secrets couldn't be read to redact the result; try again. |

See also [Connect a client to Wardby](mcp.md) and [Brokered secrets](brokered-secrets.md).
