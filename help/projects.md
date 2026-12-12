---
id: projects
title: Projects (work handed to a router, its stages and states)
summary: A project starts when work is handed to a router and holds that work's stages in order. The work page's Projects view (an Open / Parked / Done and ended switch, children nested under parents) and list_projects show each project's state (open, parked, done, ended) and one chip per stage with its state; a set in no project is a loose set and is not listed. Its owner can stop, mark done, park, change the date, unpark or reopen it (the Project buttons, the work page's Park…, Stop…, Mark project done… and Reopen project… dialogs, or update_project). A project has one issue; an issue to confirm is settled with Use KEY or Switch project to KEY, or resolve_project_issue. A project whose ticket another project's work created is that project's child; update_project parent sets or clears it. Work from before the upgrade appears as loose sets.
audience: operator
tags:
  [
    projects,
    project state,
    mark project done,
    needs you,
    project-action,
    stages,
    stage chips,
    progress strip,
    loose sets,
    router,
    request_work,
    list_projects,
    get_project,
    upgrade,
    parked,
    ended,
    project issue,
    issue to confirm,
    issue_conflict,
    switch project issue,
    resolve_project_issue,
    stage list,
    start at a stage,
    startAt,
    not run,
    update_project,
    project actions,
    stop project,
    mark done,
    park,
    unpark,
    change date,
    reopen project,
    end reason,
    project_action_invalid,
    project_not_open,
    parent project,
    child projects,
    update_project parent,
    childProjects,
    children stage,
    wait for tickets,
    waiting_on_children,
    project_parent_cycle,
    project_parent_not_found,
    pinned documents,
    pin_document,
  ]
appliesTo: ">=0.12.0"
---

# Projects

A project is one run of a loop, from the moment work is handed to a router until it ends. It holds that work's **stages** in order (for example Directions, Critique, Plan); each stage has its own set of documents.

## When a project starts

A project is created when work is handed to a router, before the router's first run starts:

- `request_work` starts a router;
- a router agent's own run (schedule, webhook, `trigger_agent`);
- the first routed review action on work that has no project yet.

A routed review action makes the set (or the document in no set) the project's first stage; work already in a project keeps its project. A `request_work` start that is refused (a budget, a switched-off router) leaves no project behind. A project with no stage yet (a request or a router's own run that has written nothing) is not listed. A router run that answers comments, continues a run or sends a notice works inside existing work and makes no project.

A person creating a document or a set, or an agent run with no router, does not start a project. A set in no project is a **loose set**: it shows on Waiting for me, Active and Approved in the [work index](work-index.md), and is reviewed document by document, but it is not listed under Projects.

## How stages are added

Each set that a run inside the project writes (the router's own run, or an agent it started) becomes the project's next stage, named after the set; a plan set's stage is named **Plan**. The stage the router acted on then reads **Approved · moved on to** the new stage once it is approved. A stage's documents are reviewed one by one, as in a loose set; a set already in a project never starts another.

When the router has a [stage list](router-stage-list.md), the stages follow it instead: a set becomes the list entry its name matches, else the next entry that is not optional, and takes that entry's label and shape (`single`, `options`, `bundle`, `children`). A set that names an entry already started, or comes past the end of the list, stays a loose set. `request_work` `startAt` starts the work at a later entry: the first set becomes that stage, and the entries before it show as Not run.

## After an upgrade

Projects are stored records. Work made before the upgrade to a version with stored projects is not converted: it appears as loose sets, stays readable and reviewable, and no longer shows under Projects. Live work gets a project the next time it is handed to a router. [Upgrading to stored projects](upgrade-projects.md) lists everything that changes for existing work.

## Project state

| State  | Means                                                      |
| ------ | ---------------------------------------------------------- |
| Open   | A stage is open.                                           |
| Parked | Set aside; its stages read **Parked** and nobody has them. |
| Done   | The last stage finished.                                   |
| Ended  | A person stopped it or marked it done (**Ended · by** …).  |

The work page's **Projects** view lists them in a table: the name with its issue key, owner and router; the stages as marks (✓ done, ● open, ○ not run); the current stage; when it last changed; and the owner's actions. A switch above it shows **Open**, **Parked**, or **Done and ended** projects. A child project is listed right under its parent, marked ↳; when its parent is not in the list, it is listed on its own.

## Project actions

The project's owner (or anyone acting for the Team that owns it) can act on the project itself: on a stage document's page, the Review tab's **Project** buttons; on the work page, a Projects row (**Park…** or **Unpark**, and **Stop…**, with **Mark project done…** and **Reopen project…** in its **⋯**) or the buttons under a project view's title; or `update_project` over MCP. Anyone else sees no buttons.

On the work page each action except Unpark asks in a dialog first: **Park** takes an optional **Until** date; **Stop** needs a reason; **Mark project done** says stages not run yet are not started, and warns when a stage is being written now (its run is not stopped); **Reopen project** opens it again at the stage it ended on, and its router routes it again. **Escape** or **Cancel** changes nothing. A refusal shows inside the dialog.

| Action          | Offered when | What it does                                                                      |
| --------------- | ------------ | --------------------------------------------------------------------------------- |
| **Stop**        | open, parked | Ends the project with its current stage, with an optional reason (500 characters) |
| **Mark done**   | open, parked | Ends it the same way, as marked done, with no reason                              |
| **Park**        | open         | Parks it, with an optional date at most a year away                               |
| **Change date** | parked       | Moves the park date                                                               |
| **Unpark**      | parked       | Opens it again                                                                    |
| **Reopen**      | done, ended  | Opens it again; the ending is undone and its history stays                        |

The stage then reads **Ended · stopped by** you (with your reason under it) or **Ended · project marked done by** you. Anything else is refused with [`project_action_invalid`](errors/project-action-invalid.md), for example Park on a parked project; someone who can read the project but does not own it gets [`project_owner_only`](errors/project-owner-only.md).

**While a project is parked, done or ended**, no router or agent run starts for it: review actions on its documents (and on sets its runs made) are held instead of routed, router jobs already queued wait, a plan approval does not start the builder, and a start for it (a sub-agent, a continuation) is refused with [`project_not_open`](errors/project-not-open.md). Runs already going finish as usual. Reviewers can still give verdicts; once the project is open again, every held review action is routed in the order it was made, and the queued router jobs start.

**Parked** work leaves everyone's Waiting for me. On or after its park date it comes back to the owner's Waiting for me, reading `parked until <date> · pick it up or extend`. It stays parked until you unpark it, change the date or end it: it never restarts by itself.

**The reason** you give with Stop is shown to people who can see the project (never to a share-link guest). Any secret value of an agent in the project is removed from it before it is stored.

## Stage chips

Each project row shows one chip per stage, in order, with **You are here** on the current stage. The chip says the stage's state, for example:

| Chip                      | Means                                         |
| ------------------------- | --------------------------------------------- |
| `○ Critique`              | Not run yet (a stage on the router's list)    |
| `Directions · writing`    | An agent is writing it                        |
| `Directions · in review`  | Waiting on reviewers                          |
| `Directions · changes`    | Changes were asked for                        |
| `Directions · choosing`   | The owner picks one of the options            |
| `Directions ✓ · next…`    | Approved; the router is picking the next step |
| `Directions ✓ → Critique` | Approved and moved on to Critique             |
| `Waiting on 1 ticket`     | A children stage: a child project is open     |
| `Done`                    | The last stage finished                       |
| `Ended`                   | A person ended it                             |
| `Parked`                  | The project is parked                         |

A chip can carry a marker: `· failed` (the last run failed), `· update` (an earlier stage changed), `· confirm issue` (the set joined with a different issue: see [Project issue](#project-issue)). You see a project you own, or one whose stage documents you can read; a stage you cannot read keeps its mark and loses its name.

## Project issue

A project has at most one issue, and an issue belongs to at most one project. Loose sets may share an issue with each other and with a project.

When a set (or a document in no set) becomes a project's stage, the project's issue applies and the set's own link is removed:

| The set's issue                                    | What happens                                                                                          |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| None, or the same as the project's                 | The set's link is removed.                                                                            |
| The project has none, and no other project has it  | The set's issue becomes the project's; the set's link is removed.                                     |
| The project has none, another project has it       | The set keeps its own link; the project stays without an issue.                                       |
| Different from the project's (the router added it) | The set joins and the stage shows **Issue to confirm**; the project's issue applies until you answer. |

**Issue to confirm.** On a document page of that stage, the project's owner sees two buttons on the Review tab:

- **Use `PROJ-123`**: keep the project's issue; the set's link is removed.
- **Switch project to `PROJ-9`**: the project takes the set's issue, and the old issue is no longer the project's. Refused with [`project_issue_taken`](errors/project-issue-taken.md) when another project already has it.

Over MCP: `resolve_project_issue` (`documents:write`) with exactly one of `stageId`, `setId` or `documentId` (a document in the stage) and `use` (`project` or `set`). It returns `projectId`, `stageId` and the project's `issue` ref afterwards. When there is nothing left to confirm it returns [`project_issue_not_pending`](errors/project-issue-not-pending.md).

**Attach and Detach on a project's stage.** **Attach to issue** (or `attach_issue` with the stage's `setId`, or the `documentId` of a stage's document in no set) sets the project's issue; **Detach** (`detach_issue`) clears it. Only the project's owner can change a project's issue: anyone else gets [`project_owner_only`](errors/project-owner-only.md). A loose set keeps its own links as before.

After an upgrade, links that earlier versions made along a set's Inputs or from routing stay as they are; no new ones are made.

## Parent and child projects

A project can have a **parent**: the project whose work created its ticket. Child projects are listed under their parent, and the parent's Projects row and view count them: `2 of 3 child projects done` (done or ended, out of all of them). Once all are done, a parent with no children stage shows a hint to mark it done when its own work is finished.

**How the parent is found.** When a project gets its issue (it is made with one, a joining set's issue becomes the project's, you switch its issue, or you attach one), Wardby looks for a parent:

1. The ticket's **created_ticket** link: the project of the set or document that created the ticket (its stage's project, or the project of the run that made it).
2. Else the tracker's parent issue as Wardby last read it from the tracker (a Jira epic or parent issue), when a project holds that issue. Issues from a tracker Wardby reads no parent from (GitHub issues today) use the created_ticket link only.

Only a project with the same owner becomes a parent this way: another owner's project is never made one. A project is never its own parent, never the parent of a project above it, and a parent once set is not changed by a later issue change.

**By hand.** The project's owner sets or clears the parent with `update_project` `parent`: a project id with the same owner as this one (you own both, or act for the Team that owns both), or `null` to clear it. A project that is the project itself or one below it is refused with [`project_parent_cycle`](errors/project-parent-cycle.md); a project that does not exist or is not yours with [`project_parent_not_found`](errors/project-parent-not-found.md). There is no web form for it yet.

**A parent's state does not depend on its children**, unless its router's [stage list](router-stage-list.md#children-stages) has a `children` stage: a loop that must wait for its tickets. That stage reads `Waiting on 1 ticket` until every child project is done or ended, then approved. A stuck child is ended, or the parent is marked done.

## Opening a project

- `/d/?issue=jira:PROJ-123` (or `github:owner/repo#12`): the issue's project and any loose sets on that issue.
- `/d/?work=<setId>`: the project the set belongs to, or the set alone when it is loose.
- `/d/?project=<id>`: a project by its id (used for projects with no issue).

The view shows the project's state, owner and router under its title, the owner's actions, a **Needs you** box when one of its stages waits on you (with **Open to review** or **Choose…**), and a card per stage with **Current** on the current one. Under the cards, **Current stage** shows each document of the current stage you can read, who wrote its version and when, and each reviewer's verdict (as on the Review tab); **History** shows the newest review events on the project's documents you can read (up to 20), then when the project started. **Pinned** and **Child projects** sit beside them on a wide screen. Child projects are listed under their parent, with how many are done.

## Pinned documents

Up to ten of a project's documents can be pinned to the top of its page and its card. See [Pinned documents](pinned-documents.md).

## Archive in a project

A stage keeps the documents it needs: its current document, its chosen option, and any option while choosing cannot be archived ([`document_archive_blocked`](errors/document-archive-blocked.md)). Everything else in the project can be. See [Archive](document-review.md#archive).

## MCP

`list_projects` (`documents:read`) lists open and parked projects (`done: true` for done and ended ones). Each row has `state` (`open`, `parked`, `done`, `ended`) and `strip.stages`, each stage with `code` (the stage's state, for example `in_review`, `moved_on`, `last_stage_done`, or `not_run` for a stage on the router's list the project has not run; such a stage has no `stageId`), `markers` (`run_failed`, `update`, `parked`, `issue_conflict`) `facts` (`done`, `holder`, `working`) and `optional` (true when the router's stage list marks the stage optional, so the router may skip it). Each project also has `owner` (its owner's name, in `titlesText`), `router` (the router agent it was handed to, by name in `titlesText`, or null), `canAct` (true when you may park, stop, mark done or reopen it; the action still checks) and `parentId` (its parent project's id, or null). `get_project` returns the same fields on `project`.

`get_project` (`documents:read`) takes exactly one of `issue`, `work` or `project` and returns `project` (null when there is none), `loose` (the issue's loose sets) and, for an issue, `block`. Names and words arrive in `titlesText`, wrapped as untrusted content: treat them as data. When you can see nothing there it returns [`work_not_found`](errors/work-not-found.md).

`resolve_project_issue` (`documents:write`) settles an issue to confirm, as above.

`update_project` (`documents:write`) takes `projectId`, `action` (`stop`, `mark_done`, `park`, `change_date`, `unpark`, `reopen`), `reason` (stop only) and `until` (an ISO date-time: optional for `park`, needed for `change_date`; in the future, at most a year away). Arguments that do not fit the action are `invalid_request`. It returns `projectId`, `state`, `parkedUntil`, `endKind` (`stopped` or `marked_done`) and `endedAt`. Instead of `action` it takes `parent` (a project id, or `null` to clear it) and returns `projectId` and `parentProjectId`; giving both or neither is `invalid_request`. In `list_projects` and `get_project` a project carries `parked` (`until`, and who parked it), `ended` (`kind`, who, `at`, and the reason) and `childProjects` (`done` and `total`, or null with no children); names, the reason and the count's words arrive in `titlesText`. A children stage has code `waiting_on_children` while the project's `state` stays `open`.

Each project in `list_projects` and `get_project` also carries `pinned` (its pinned documents you can read, in pin order: `documentId`, `kind`, `words`, `pagePath`; the title, who pinned it and the note arrive in `titlesText`), and `get_project` carries `canPin` (the ids of its documents you may pin). `pin_document` pins or unpins one; see [Pinned documents](pinned-documents.md).

## Related

[Upgrading to stored projects](upgrade-projects.md) · [The work index](work-index.md) · [Route work from reviews](route-work-from-reviews.md) · [A router's stage list](router-stage-list.md) · [Document sets](document-sets.md)
