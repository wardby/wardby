---
id: errors/agent-router-finish-invalid
title: An explicit finish is only for a router (agent_router_finish_invalid)
summary: create_agent or update_agent refused routerFinish explicit on an agent that is not a router.
audience: operator
tags: [error, router, routerFinish, create_agent, update_agent, agent_router_finish_invalid]
appliesTo: ">=0.12.0"
---

# agent_router_finish_invalid

`agent_router_finish_invalid` (HTTP 400). Returned by `create_agent` and `update_agent` when `routerFinish` is `explicit` on an agent that is not a router. Set `router: true` in the same call or before. Nothing was changed.

See [How a router finishes a project](../router-finish.md).
