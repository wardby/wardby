---
id: errors/coding-mcp-unreachable
title: A coding run failed because its MCP tools could not be reached
summary: A coding run with MCP or native tools failed with coding_failure_mcp_unreachable because the coding proxy's /mcp route never answered at startup, or Claude Code reported the wardby_mcp server as not connected.
audience: operator
tags: [error, mcp, coding-agents, coding_failure_mcp_unreachable, coding_mcp_unreachable, wardby_mcp]
appliesTo: ">=0.11.4"
---

# A coding run failed because its MCP tools could not be reached

## What happened

The run's error starts with `coding_failure_mcp_unreachable` (failure category
`mcp_unreachable`; the worker's code is `coding_mcp_unreachable`). The run has
MCP tools: tools from an attached [remote MCP server](../mcp-servers.md), or,
for Claude Code, attached native tools. A coding agent reaches all of them
through the `wardby_mcp` server: the coding proxy's `/mcp` route, which forwards
to the native gateway (`wardby-native-gateway`).

Before the agent starts, the worker sends `/mcp` an MCP `initialize`. It retries
a temporary failure (no connection, a timeout, `502`, `503`, `504`) for about a
minute. The run failed because one of these happened:

- `/mcp` still did not answer after the last retry, or answered with another
  error, such as `401` or `403`.
- Claude Code started, but reported the `wardby_mcp` server as not connected.

The run stops here rather than start without the tools its prompt describes. A
model without them tends to guess a tool name, and the proxy then refuses the
run's next request.

## What to do

1. **Run it again.** A short gap in reaching the native gateway (a rollout or
   a restart of the gateway, the proxy or the control plane) is the usual
   cause, and nothing was changed. If the failure keeps happening, go on.
2. **Read the worker's log** for `mcp_preflight_failed` lines. Each one has
   the attempt number and an outcome: `network` or `timeout` (the proxy could
   not be reached), `status_502` (the proxy could not reach the gateway),
   `status_503` (no gateway configured, or not ready), `status_401` (the run's
   MCP token was refused), or `invalid_answer`. A Claude Code run that got past
   that check logs `mcp_server_not_connected` with each Wardby server's status.
3. **Read the proxy's log** for `coding proxy mcp request` lines at `warn`.
   Their `reason` says why the gateway was not reached: `gateway_unreachable`,
   `gateway_timeout` or `gateway_response_too_large`.
4. **Check the native gateway.** It must be running and ready, and the proxy
   must have `WARDBY_MCP_GATEWAY_URL` set to its address. See
   [Remote MCP servers](../mcp-servers.md) and
   [`mcp_unavailable`](mcp-unavailable.md).
5. **If the gateway is replaced often**, as during a series of deployments,
   runs that start meanwhile may fail this way. Let the rollout finish, or keep
   at least one ready gateway replica through it.

## Related

- [`coding_failure_mcp_gateway_unavailable`](coding-mcp-gateway-unavailable.md):
  in low-power mode, the gateway did not wake before launch.
- [`coding_failure_proxy_refused`](coding-proxy-refused.md): the proxy refused
  one of the run's requests.
