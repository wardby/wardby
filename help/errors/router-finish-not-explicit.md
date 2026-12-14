---
id: errors/router-finish-not-explicit
title: The router's finish is implicit (router_finish_not_explicit)
summary: project_waiting was refused because the router's routerFinish is implicit; its projects finish when a run after an approval starts nothing.
audience: operator
tags: [error, router, project_waiting, routerFinish, router_finish_not_explicit]
appliesTo: ">=0.12.0"
---

# router_finish_not_explicit

A router's `project_waiting` tool returns `router_finish_not_explicit` when the router's `routerFinish` is `implicit` (the default). Such a router's project is done when its run after an approval starts nothing, so it cannot wait. Nothing changed.

The router's owner sets `routerFinish: "explicit"` with `update_agent` so its projects stay open until the router calls `project_done`.

See [How a router finishes a project](../router-finish.md).
