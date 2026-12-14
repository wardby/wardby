---
id: errors/stage-exists
title: A stage that is already started in the project (stage_exists)
summary: A router's delegate_to_* stage, or a set an agent makes inside a project, named a stage of the project that already has a set or that another run is starting. A stage starts once per project; nothing was started or made.
audience: operator
tags:
  [
    error,
    projects,
    router,
    stage list,
    stages,
    delegate_to,
    doc_create,
    parallel router runs,
    duplicate stage,
    stage_exists,
  ]
appliesTo: ">=0.12.0"
---

# stage_exists

`stage_exists` is a tool result an agent gets inside a project whose router has a stage list. A stage starts once per project, even when several router runs of the project run at the same time:

| Returned by                                                                  | When                                                                                        | Nothing was                  |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------- |
| A router's `delegate_to_<agent>` with `stage`                                | the stage already has a set in the project, or another router run of the project claimed it | started: no sub-agent run    |
| `doc_create` with a `set` named after a stage list entry, in a project's run | the stage already has a set in the project, or another run of the project is starting it    | made: no set and no document |

The result names the stage (`stage`), its set when it has one (`setId`, `setName`), and the run that made that set or holds the stage (`runId`). Ids and labels only.

What to do:

- A router: the stage was already started. Do not start it again; to revise it, delegate the revision without `stage`, so the agent works in the stage's existing set.
- An agent writing documents: the stage's documents belong in its existing set. Stop, or work on that set's documents.
- A person: look at the project (`get_project`) to see the stage and the run working on it. If that run is stuck, stop it; once a run holding a stage ends without making it, the stage can be started again.

See [A router's stage list](../router-stage-list.md#a-stage-starts-once).
