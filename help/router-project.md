---
id: router-project
title: A router that answers without a project (routerProject none)
summary: By default every hand-off to a router makes a project. A router with routerProject none makes none: request_work, review actions and its own runs still start it, the sets its work writes stay loose, and the person who asked with request_work can read them.
audience: operator
tags:
  [
    router,
    routerProject,
    no project,
    one-step router,
    request_work,
    question router,
    loose sets,
    create_agent routerProject,
    update_agent routerProject,
    agent_router_project_invalid,
    project_stage_unknown,
  ]
appliesTo: ">=0.12.0"
---

# A router that answers without a project

Every hand-off to a router makes a [project](projects.md): a `request_work` start, a router's own run, and the first routed review action on work with no project yet. That suits a loop with stages. For a router whose whole job is one answer (a question in plain words, checked for scope, answered by one report), a project per question only adds a stage list, a history and a Done state to one document and one review.

The router's owner turns this off with `routerProject` on `create_agent` or `update_agent` (owner only, routers only):

| `routerProject`         | A hand-off to the router                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `per_request` (default) | makes a project, as described in [Projects](projects.md)                                                                                        |
| `none`                  | makes no project: the router starts as before, the sets its run tree writes stay loose sets, and no later review action on them makes a project |

With `none`:

- **`request_work` is unchanged.** The router is still listed and still decides who works, so its scope check, budgets and memory apply before any agent starts.
- **Review actions still go to the router.** An approval, a change request or a comment on the work routes to it as on any loose set; it just never becomes a project stage.
- **The person who asked can read the answer.** Sets that the router's run tree writes for a `request_work` request, and documents it writes in no set, are readable by the person who made the request, and appear in their `list_documents`. A later router run started by a review action on such a set passes the same person on to the sets it writes. It is read access only; the documents stay owned by the agent's owner, and nobody else gains access. It is recorded when the work is written, so the person keeps it even if they later lose access to the router; deleting the documents ends it.
- **No stages.** The router's stage list, if it has one, is not sent in its task, and `request_work` `startAt` is refused with [`project_stage_unknown`](errors/project-stage-unknown.md).

Setting `none` on an agent that is not a router is refused with [`agent_router_project_invalid`](errors/agent-router-project-invalid.md). Turning `router` off sets `routerProject` back to `per_request`.

The setting is explicit on purpose: a router with no stage list is not a one-step router, since many routers that take several steps have no list.
