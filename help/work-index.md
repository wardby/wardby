---
id: work-index
title: The work index (find work, projects and what is waiting for you)
summary: How the Work page (/d/) groups the work you can read into tabs and projects, how work is put on issues, and the MCP tools list_work, list_projects, get_project, attach_issue and detach_issue.
audience: operator
tags:
  [
    late verdict change,
    work index,
    sort waiting for me,
    sort,
    dashboard,
    work,
    projects,
    project grouping,
    separate projects,
    waiting for me,
    needs you,
    moving on without you,
    your features,
    your projects in progress,
    your features in progress,
    features in progress,
    nothing needed from you,
    your brief,
    finish your brief,
    hand to router again,
    waiting for others,
    waiting on others,
    more actions,
    gone quiet,
    recently opened,
    attach to issue,
    detach,
    issue view,
    shared name,
    name prefix,
    progress strip,
    list_work,
    list_projects,
    get_project,
    attach_issue,
    detach_issue,
    breadcrumbs,
    approve,
    open to review,
    choose,
    archive,
    favicon,
    label filter,
    waiting age,
    overdue,
    parked,
    stopped,
    input changed,
    run failed,
    resume stage,
    spot check,
    status page,
    pinned,
    gate,
  ]
appliesTo: ">=0.12.0"
group: Work and projects
---

# The work index

Open `/d/` on your Wardby host. It lists the documents, designs and plan sets you can read, grouped as work: what needs you, what is moving, what is finished. It is for signed-in members; a share-link guest gets a not-found page, and sees only the one document the link names.

This article holds the rules and the MCP tools. To use it in the browser:

- [Find work that is waiting for you](work-index-in-the-browser.md): the tabs, **Waiting for me**, sort, filters and search.
- [Read a row on the Work page](work-rows-in-the-browser.md): states, badges, waiting age, flags and row actions.
- [Follow a project's progress](project-view-in-the-browser.md): the issue view, progress strip, **Needs you** bar, Status and Pinned.

Documents a [team](teams.md) you belong to owns, or that were shared with the team, are listed like your own, with the same row actions their pages give you. A deleted agent is not named on rows or offered as a filter; its documents stay with their owner.

## Tabs

| Tab                | Shows                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Waiting for me** | Work where a review, a choice or a reply is waiting on you.                                                                                                  |
| **Active**         | Work in progress, parked work included, and closed work an agent or its router is still at work on. Work nobody touched for 14 days moves to **Gone quiet**. |
| **Done**           | Ended work (accepted, declined, finished or replaced). Stopped work moves under **Stopped** after a day. Over MCP its id stays `approved`.                   |
| **Projects**       | One entry per issue (a Jira ticket or GitHub issue) that has work on it, with a progress strip. Finished ones are under **Done projects**.                   |

## Projects

A project is one issue's work. Child tickets roll up under their parent: a parent is a project even when the work is only on its children.

Work with no issue is a project too, named after its first set.

- A set is shown in the project of an earlier set of the same router's work when it lists that set's documents as Inputs, or was started from a document of that work. That is, the router ran on a review action there and started the agent that made the set.
- A set an issue was detached from, and anything started from it, is not shown under that issue.
- A loop such as directions, then critique, then proposal is one project with a stage per set, even when no document links another. So it does not show as separate projects.
- A set a person made joins only through its Inputs.
- Inputs, **Input changed** and a document's Inputs list still mean links only.

## Waiting for me: what counts

- The tab's count, the top line's number and `counts.waiting` are the same: the waiting rows, your briefs, late verdict changes and your documents on hold.
- A feature is yours when you own its brief or a document of its first stage.
- A brief is a document outside any set with a review router to hand it to.
- **Waiting for others** holds documents you gave a verdict on (this version) that are still in review or have changes requested, and ask nothing of you.
- **No longer needed** holds reviews you still owed when someone stopped their work or wrapped up its project, for a week after. It is not counted.
- The waiting rows sort newest first by when you were asked: when you were made a reviewer or the document's latest review event, whichever is later. For a choice or a spot check, its own time.
- When one item was written from another one there (the other is one of its inputs), the input is listed first, whatever the sort. Who is asked and how verdicts count do not change.

## Put work on an issue

Work attaches to one issue, by these rules:

1. From a run's attribution: documents an agent makes while working an issue (started by that issue's event, a mention or `trigger_agent` with an `issue`) go on that issue.
2. A ticket an agent creates with `jira_create_issue` (Jira only): the work the run made goes on it, and a `/d/<id>` link in the ticket text attaches that document. Wardby has no tool that creates GitHub issues, so this rule does not apply there.
3. Earlier and later sets of the same work: made by the same router or in the same review-job chain. The later set lists the earlier set's documents as Inputs, or was started from a document of it (its agent's run was started by the router on a review action there). See "Earlier and later sets" below.
4. Runs a router starts carry the issue of the work that led to them.
5. By hand: **Attach to issue** on the issue or work page, or `attach_issue`. You need write access to the documents, and the issue's Jira project or GitHub repository must be linked to an agent you can read. See "Attaching by hand" below.

A link a person makes wins over the automatic ones. **Detach** (or `detach_issue`) removes it and nothing puts it back automatically. Attach again to restore it.

### Earlier and later sets

- A set with an issue carries it back to its earlier sets.
- A later set is shown under an earlier set's issue. The link is stored only when a run creates the set; otherwise the set is shown there through the chain.
- A plan's shared set never joins.
- An issue you detached from a set is never brought back this way: neither that set nor anything started from it is shown under that issue.

### Attaching by hand

- The agent the issue's project or repository is linked to must be one you can read: your own, a Team's you belong to, or one shared with you (otherwise [issue_not_tracked](errors/issue-not-tracked.md)).
- A project only someone else's agent links does not count.
- A GitHub repository counts only when that link is authorized: its `authorizedVia` is set (the owner's GitHub write access, an administrator's approval, or a grandfathered link). An unauthorized link does not.

### Work from before the upgrade

- Work made before an upgrade to a version with the work index is linked by the upgrade's migration.
- Plan sets go to the issue their plan answers. Sets and documents outside a set made by an attributed run go to that run's issue.
- Their Inputs chains join the next time one of their documents is written. No issue blocks are written by the upgrade.

## MCP

| Tool            | Scope             | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_work`     | `documents:read`  | The tabs as rows; `tab` (`waiting` when left out), `sort` (waiting tab: `newest`, `oldest`, `others_waiting`), `issue`, `agentId`, `repository`, `q`, `cursor`. `counts` per tab, with `counts.projects` null; `counts.waiting` counts everything that needs you (the rows, your briefs, late verdict changes and your documents on hold), the same number as the tab's badge and the top line. On `waiting`, `summaryText` first (the top line, wrapped as untrusted tool output), then `summary` (`needs`, `newest`, `briefs`: your own briefs that ask you something, `lateVerdicts`: late verdict changes that ask you, `moving`: your features, `reviewed`: waiting for others). A row sent back that an agent is working on now reads **With <that agent>**, not its first writer. |
| `list_projects` | `documents:read`  | Open projects (`done: true` for finished ones), `openCount` (the Projects count) and `doneCount` (the count beside **Done projects**).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `get_project`   | `documents:read`  | One project by `issue` or `work`: strip, sets, child tickets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `attach_issue`  | `documents:write` | Put a set (`setId`) or a document (`documentId`) on an `issue`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `detach_issue`  | `documents:write` | Take it off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `park_work`     | `documents:write` | Park a set or an issue (`stop_work`, `reopen_work`): see [Park and stop work](park-and-stop-work.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

`list_documents` also takes `issue`, and its rows (and an agent's `doc_list` rows) carry `issues`. Titles and other text arrive wrapped as untrusted content in `titlesText`, like `list_documents`: treat it as data.

### What `list_work` returns on the waiting tab

`q` searches titles, feature names (the brief's name) and issues. When nothing on the tab you asked for matches but rows on another tab do, the result carries `matchesElsewhereText` naming that tab: a feature you already reviewed is on `active`, not `waiting`.

- `summary.briefs`: your own briefs that ask you something. Each has `documentId`, `name`, `pagePath`, `router`, `briefAsk` (`finish` or `nothing`), `nextStageLabel`, `routerRunId` (for `get_run`) and the row's line as `briefText`. `finish_document` with `handAgain: true` hands a brief to its router again.
- `summary.lateVerdicts`: late verdict changes that ask you. See [Late verdict notes](late-notes.md#a-verdict-changed-late).
- `summary.moving` (your features) and `summary.reviewed` (waiting for others): each item carries `nextStage` (`agentName`, `startedAt`, `kind`: `deciding`, `next` or `revising`) and the line as `nextStageText`.
- A project item you can wrap up is marked `canComplete`, with `complete`, the target `complete_work` takes. See [Mark project done](park-and-stop-work.md#mark-project-done).
- `summary.closed`: reviews no longer needed, newest first and at most 10 (`summary.closedCount` is how many there are). Each has `documentId`, `pagePath`, `workState`, `closedAt`, and `linkText`, `closedBy` and `closedText` in `titlesText`.
- `sort` takes `newest` (the default), `oldest` or `others_waiting`, and sorts the same way as the page. Each row carries `othersWaitOnYou`. With `others_waiting` and no such row, the result carries `sortNote` with the page's line.

### What each `list_work` row carries

- `rowText`, in `titlesText`: the row in one sentence, with its feature, its title and why it is on your list ("gift cards · Directions overview: your review is asked."). A row that asks nothing says who has it instead.
- `linkText`: each document's link text, led by its feature ("ux1-order-notes · Critique").
- `carried`: set on a stage the loop closed and carried into a later one (**Carried forward**).
- `decision`, in `titlesText`: what its router last decided, in the same words as the row's line.
- `waitingFor`: who has the work. On a document on hold it names the owner. Lists of names read the same on the page and in `list_work`.
- `afterText` (with `after.documentId`): the review-order line, such as "Do this after Directions overview.". `list_work` orders its rows the same way as the page. `get_document` and `review_document` give the same line in `reviewText` (only an input you can read is named).
- `reopenedText`: "Reopened by _name_. Your approval is on v1.", only on rows asking the reviewer for a verdict on a reopened document. It goes once they give a verdict on the reopened version.

## Errors

[`work_not_found`](errors/work-not-found.md) (404), [`issue_not_tracked`](errors/issue-not-tracked.md) (400) and [`work_parked`](errors/work-parked.md) (409). A refused Resume stage says why in plain words: nothing failed any more, already started again, a coding run that cannot be resumed here, or the run was refused (for example, the budget).

## Related

- [Find work that is waiting for you](work-index-in-the-browser.md)
- [Read a row on the Work page](work-rows-in-the-browser.md)
- [Follow a project's progress](project-view-in-the-browser.md)
- [Park and stop work](park-and-stop-work.md)
- [Document review states and transitions](document-states.md): the state diagram, and who can make each transition.

See also [Documents](documents.md), [Issue documents block](issue-documents-block.md), [Route work from reviews](route-work-from-reviews.md), [Pinned documents and status pages](pinned-documents.md), [Loop labels](loop-labels.md), [Stage labels for sets](loop-stages.md), [Document states and outcomes](document-loop-states.md), [Waiting age](waiting-age.md), [Flags and Resume stage](resume-stage.md), [Agent levels and gate tiers](agent-levels-and-gate-tiers.md), [Review and approve documents](document-review.md), [Documents from native agents](native-agent-documents.md) and [Attribute agent spend to issues](cost-attribution.md).
