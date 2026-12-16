---
id: errors/agent-router-project-invalid
title: Only a router can make no project (agent_router_project_invalid)
summary: create_agent or update_agent refused routerProject none on an agent that is not a router.
audience: operator
tags: [error, router, routerProject, create_agent, update_agent, agent_router_project_invalid]
appliesTo: ">=0.12.0"
---

# agent_router_project_invalid

`agent_router_project_invalid` (HTTP 400). Returned by `create_agent` and `update_agent` when `routerProject` is `none` on an agent that is not a router. Set `router: true` in the same call or before. Nothing was changed.

See [A router that answers without a project](../router-project.md).
