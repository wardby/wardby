---
id: router-stage-list
title: A router's stage list (stages, Start at, options stages)
summary: Give a router an ordered stage list with create_agent or update_agent stages (label, shape, optional, match). The router's task carries the list, a set whose name matches an entry (its match, such as *-prototype, else its label) becomes that stage, request_work startAt starts the work at a later stage, the Projects strip shows stages not run yet, and an options stage has an overview reviewed and one option chosen (create_document partOf, choose_plan_option).
audience: operator
tags:
  [
    router,
    stages,
    stage list,
    router stages,
    create_agent stages,
    update_agent stages,
    startAt,
    start at a stage,
    request_work startAt,
    not run,
    stage shape,
    single,
    options stage,
    bundle,
    children,
    children stage,
    wait for tickets,
    child projects,
    waiting_on_children,
    optional stage,
    match,
    stage match,
    set name,
    feature loop,
    router off,
    partOf,
    overview,
    choose option,
    agent_stages_invalid,
    project_stage_unknown,
    document_part_of_invalid,
  ]
appliesTo: ">=0.12.0"
---

# A router's stage list

A router can have an ordered **stage list**: the stages its work goes through, for example Directions, Critique, Plan. With a list, a project's stages follow it: the router is told the list, each set its work makes becomes one of the stages (matched by name), a person can start the work at a later stage, and the Projects strip shows the stages not run yet. Without a list, the router decides freely and only the stages it started are shown. How a router closes the project is its finish setting: see [How a router finishes a project](router-finish.md).

## Set the list

`create_agent` or `update_agent` with `stages` (owner only, routers only):

```json
{
  "stages": [
    { "label": "Directions", "shape": "options" },
    { "label": "Critique", "shape": "single" },
    { "label": "Plan", "shape": "bundle" },
    { "label": "Wait for tickets", "shape": "children", "optional": true }
  ]
}
```

| Field      | Meaning                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `label`    | The stage's name, 1 to 60 characters, unique ignoring case.                                                                     |
| `shape`    | How the stage is reviewed (below).                                                                                              |
| `optional` | `true`: the stage is added only when the router chooses it (for example after it created tickets).                              |
| `match`    | Optional: the set name the entry matches, when it differs from the label ([below](#match-sets-by-a-name-other-than-the-label)). |

1 to 20 entries. `stages: null` clears the list. Turning `router` off keeps the list: it does nothing while the agent is not a router, and turning `router` back on uses it again. While `router` is off the list can be cleared but not changed. `get_agent` and `list_agents` show it. A list that does not fit, or a list on an agent that is not a router, is refused with [`agent_stages_invalid`](errors/agent-stages-invalid.md). There is no web form for the list yet: set it over MCP.

| Shape      | What is reviewed                                                  | The stage is approved when                        |
| ---------- | ----------------------------------------------------------------- | ------------------------------------------------- |
| `single`   | The stage's current document.                                     | It is approved.                                   |
| `options`  | An overview; its options are read and compared, not reviewed.     | The overview is approved and an option is chosen. |
| `bundle`   | Every document of the set (a plan's documents still in the plan). | All are approved.                                 |
| `children` | The project's child projects.                                     | All are done or ended.                            |

## Match sets by a name other than the label

By default an entry matches a set named after its label. When one router runs the same loop for many pieces of work, its sets are usually named per piece (`expense-hub-concepts`, `expense-hub-prototype`), so they can be told apart in `doc_list`. Give those entries a `match`:

```json
{
  "stages": [
    { "label": "Concepts", "match": "*-concepts", "shape": "options" },
    { "label": "Epic", "match": "*-epic", "shape": "bundle" },
    { "label": "Prototype", "match": "*-prototype", "shape": "bundle" }
  ]
}
```

- `match` is an exact set name, or `*` followed by the end of the name (`*-prototype` matches any set whose name ends in `-prototype`), ignoring case. 1 to 120 characters; only one `*`, and only at the start.
- An entry with `match` matches by it, and a set named after its label alone does not match it. An entry without `match` matches by its label, as before.
- The stage still takes the entry's label, so the strip reads `Prototype · In review`, not the set's full name.
- No two entries may be able to match the same set name, counting labels of entries without `match`: `*-epic` and `*-big-epic` together, or `*-epic` beside an entry labelled `Final-epic`, are refused with [`agent_stages_invalid`](errors/agent-stages-invalid.md).
- `startAt` and a delegation's `stage` still name the entry by its label.

## Which stage a set becomes

Each set the router's work makes (or the set handed to it) becomes a stage of the project:

1. The list entry the set's name matches: its `match`, else its label (ignoring case). Name a stage's set to fit it.
2. Otherwise the next entry after the last stage the project has, skipping optional entries.
3. A set that comes past the end of the list gets no stage: it stays a loose set (still reviewed, not on the project).
4. A set that matches an entry already started is not made: see [A stage starts once](#a-stage-starts-once).

The stage takes the entry's label and shape. A plan set takes the entry's label but is always a bundle, since plan documents are never an overview and options.

A set or document that a project's run makes and that becomes no stage (for example a set past the end of the list) is still part of that project: its review actions route to the project's router, never to a new project.

## A stage starts once

Router runs of one project can run at the same time (review actions on different stages' sets each start one), so two of them can both decide the same stage is next. Wardby makes sure a stage starts only once per project:

| When                                                                                           | What happens                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A router's `delegate_to_<agent>` call passes `stage` (a label on its list)                     | The stage is claimed for the router's run just before the sub-agent starts, after every other check, so a delegation refused for another reason claims nothing. Refused with [`stage_exists`](errors/stage-exists.md) when it is taken. |
| A run working for the project makes a set whose name matches a list entry (`doc_create` `set`) | The stage is claimed for that run before the set is made. Refused with `stage_exists` when it is taken, and no set or document is made.                                                                                                 |
| The stage already has a set in the project                                                     | It is taken, for every run (the run tree that started it included). The refusal names the set and the run that made it.                                                                                                                 |
| Another run of the project holds the claim and has not ended                                   | It is taken. The refusal names that run. The sub-agent that run delegated to is never refused by its own router's claim.                                                                                                                |
| The run holding the claim ended without making the stage                                       | The next run may claim it.                                                                                                                                                                                                              |
| `stage` is not on the project's router's list                                                  | Refused with [`project_stage_unknown`](errors/project-stage-unknown.md); nothing starts.                                                                                                                                                |
| The delegating agent has no stage list of its own                                              | `stage` is refused with `project_stage_unknown`; only a router with a list is offered it.                                                                                                                                               |

Revisions publish new versions into the stage's existing set, so they never claim anything. The `stage` argument is offered only to a router with a stage list; leave it out for a revision or any work that starts no stage.

## What the router is told

The router's task lists the stages in order with their shapes, which are started, the current one, which were not run and each entry's `match`, then: name a stage's set to fit its `match`, or after its label when it has none; you cannot add a stage that is not on the list; pass the label as `stage` when delegating the work that starts a stage, and do not start a stage again when that is refused with `stage_exists`. A request from `request_work` carries the same lines after the request.

## Start at a later stage

`request_work` with `router` and `startAt` (a label on that router's list, ignoring case) starts the work at that stage: the project stores it, and the first set the router's work makes becomes that stage whatever it is called. A label that is not on the list, or a router with no list, is refused with [`project_stage_unknown`](errors/project-stage-unknown.md) and nothing starts.

## Not run on the strip

On the Projects strip (`list_projects`, `get_project`), list entries the project has no stage for show as Not run (`Critique · Not run`, code `not_run`, no `stageId`): the entries before the start stage, entries passed over between stages, and the entries after the last stage while the project is open or parked. Optional entries show only once started, and nothing past the list is shown. When none of the project's stages is on the list (it started before the list was set), the list adds nothing.

## Children stages

A `children` entry is a loop that waits for its tickets: a stage with no set of its own, counting the project's [child projects](projects.md#parent-and-child-projects). It is added when all of these hold:

- it is the entry right after the project's last stage;
- that stage is approved;
- the project has at least one child project (a non-optional `children` entry is added when reached even with none).

Wardby checks when a review action on the project routes to its router, and when a child project gets the project as its parent (from the child's issue, or by hand with `update_project` `parent`). The stage before it then reads **moved on** to it.

On the strip it reads `Wait for tickets · Waiting on children` (code `waiting_on_children`; the project stays `open`), and the stage line `Wait for tickets · 1 of 3 done`. It keeps reading Waiting on children, even once every child project is done or ended, until the router starts the next stage (it reads moved on) or starts nothing more after the last child project finished (last stage done, and the project is done). Each time a child project finishes (done, marked done or stopped), the parent's router is asked what comes next: its task says, for example, "Child project <id> is done: 1 of 2 done." It starts once the parent's previous router run has ended, and not while the parent is parked, done or ended. A stuck child is ended, or the parent is marked done.

## Options stages

On an `options` stage the writer writes an overview and one document per option, each pointing at the overview:

- `create_document` with `set` and `partOf` (the overview's id), or a native agent's `doc_create` with `partOf`. The overview must be in the same set, not itself an option, and not archived; otherwise [`document_part_of_invalid`](errors/document-part-of-invalid.md) and nothing is created.
- Reviewers review the overview only. Once it is approved the stage reads **Choosing**, and the project's owner picks one option with `choose_plan_option`, or on the page with **Choose an option** on the overview's Review tab (also opened by **Pick an option…** in the stage list), which opens a page comparing the options side by side or one at a time (a document option shows its opening paragraph, a design option a preview of its first board), or **Choose this option** on an option's page. Either asks first and takes an optional note: the choice is stored on the stage, the other options read **Not chosen**, and nothing is rejected (`reject` is ignored). The router is told the option was chosen.
- Choosing is refused with [`document_review_state_invalid`](errors/document-review-state-invalid.md) unless the stage is Choosing and you own the project (an archived option cannot be chosen: unarchive it first), and with [`document_choice_not_alternative`](errors/document-choice-not-alternative.md) for a document that is not an option of the overview. To change the pick after the work moved on, reopen the overview first.

A set that is not an options stage (a loose set, or another shape) keeps the choice that rejects the other alternatives of its group.

## Related

[Projects](projects.md) · [Route work from reviews](route-work-from-reviews.md) · [Document sets](document-sets.md)
