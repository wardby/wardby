---
id: router-finish
title: How a router finishes a project (routerFinish, project_done, project_waiting)
summary: By default a project is done when its router's run after an approval starts nothing. A router with routerFinish explicit closes a project only with its project_done tool; when it starts nothing, the stage stays approved and shows what it is waiting on (project_waiting), and the next review action brings the work back to it. Reopening a done project asks its router again.
audience: operator
tags:
  [
    router,
    routerFinish,
    explicit finish,
    implicit finish,
    project_done,
    project_waiting,
    waiting on,
    project done,
    last stage done,
    reopen project,
    create_agent routerFinish,
    update_agent routerFinish,
    project_done_not_approved,
    router_finish_not_explicit,
    project_not_waiting_stage,
    agent_router_finish_invalid,
  ]
appliesTo: ">=0.12.0"
---

# How a router finishes a project

A project ends when its router has nothing more to start. How Wardby decides that is the router's **finish** setting, `routerFinish` on `create_agent` or `update_agent` (owner only, routers only):

| `routerFinish`       | When the router's run after an approval starts nothing                                                                                     | When the router calls `project_done` |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| `implicit` (default) | the project is done: the stage reads **Last stage done · project done**                                                                    | the project is done                  |
| `explicit`           | the project stays open: the stage stays approved and reads **Approved · waiting on: <reason>**, and its owner has it in **Waiting for me** | the project is done                  |

Use `explicit` when a router may have to wait before the next stage can start: a field the next stage needs is empty, an open question blocks it, an input is not shared yet, or the next agent refuses to start. With `implicit`, each of these closes the project.

Setting `explicit` on an agent that is not a router is refused with [`agent_router_finish_invalid`](errors/agent-router-finish-invalid.md).

## The router's tools

Every native router has `project_done`; a router whose finish is `explicit` also has `project_waiting`. Both take `reason`, at most 500 characters, which people read in the project's history; it is redacted against the secret values of the project's agents before it is stored.

| Tool              | What it does                                                                                                                                                                                                                         | Refused with                                                                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `project_done`    | The newest stage reads **Last stage done** and the project is **Done**. The history shows "said the work is done" with the reason.                                                                                                   | [`project_done_not_approved`](errors/project-done-not-approved.md) when the newest stage is not approved; `project_not_open`; `document_review_forbidden` for any agent but the project's router |
| `project_waiting` | Keeps the reason for this run. When the run ends having started nothing, the stage reads **Approved · waiting on: <reason>** and the history shows "is waiting before the next stage" with the reason. Calling it again replaces it. | [`router_finish_not_explicit`](errors/router-finish-not-explicit.md); [`project_not_waiting_stage`](errors/project-not-waiting-stage.md); `project_not_open`                                     |

A run of an `explicit` router that starts nothing and calls neither tool leaves the stage reading **Approved · waiting on <router> · no reason given**. Its Projects chip adds `· Waiting on`.

Give the router's prompt a line such as: "When every stage is finished, call project_done. When you cannot start the next stage yet, call project_waiting with what is missing, one item per requirement."

## Leaving the wait

| When                                                                                     | Then                                                                             |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| a review action happens on the stage's set (a new version, a verdict, reviewers changed) | the router is told, as before; it moves on, waits again, or calls `project_done` |
| the owner marks the project done                                                         | the project is ended, as **Mark project done** always does                       |

## Reopening a done project

Reopening a done project (**Reopen project…**, or `update_project` with `action: "reopen"`) routes the review actions held while it was closed. When there were none, its router is asked again what comes next: a "reopened the project" review action is routed on the last stage's document, with your optional note (`reason`, at most 500 characters) as its note. Use it when the router decided the work was done and it was not.

See [Projects](projects.md) and [A router's stage list](router-stage-list.md). The state model is in `docs/states.md`, "How a router finishes".
