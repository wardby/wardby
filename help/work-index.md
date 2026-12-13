---
id: work-index
title: The work index (find work, projects and what is waiting for you)
summary: The /d/ page lists the documents, designs and sets you can read as work to do, with tabs Waiting for me, Active, Approved and Projects, filters and search by issue key, row actions (Approve, Open to review, Choose…, Archive), a project view with stage chips, a state line per row, an agent-working marker, and Attach to issue or Detach. list_work, list_projects, get_project, attach_issue, detach_issue and resolve_project_issue do the same over MCP.
audience: operator
tags:
  [
    work index,
    dashboard,
    work,
    projects,
    waiting for me,
    gone quiet,
    recently opened,
    attach to issue,
    link and attach,
    detach,
    issue view,
    progress strip,
    loose sets,
    list_work,
    list_projects,
    get_project,
    attach_issue,
    detach_issue,
    resolve_project_issue,
    breadcrumbs,
    approve,
    open to review,
    choose,
    archive,
    favicon,
    row state,
    state line,
    who has it,
  ]
appliesTo: ">=0.12.0"
---

# The work index

Open `/d/` on your Wardby host. It lists the documents, designs and plan sets you can read, grouped as work: what needs you, what is moving, what is finished. It is for signed-in members; a share-link guest gets a not-found page, and sees only the one document the link names.

Documents a [team](teams.md) you belong to owns, or that were shared with the team, are listed like your own, with the same row actions their pages give you. A deleted agent is not named on rows or offered as a filter; its documents stay with their owner.

## Tabs

The tabs come in two groups: **Documents** (Waiting for me, Active, Approved) and **Projects**. On a phone the groups stack. Each tab shows its count; the Projects count is filled on every tab, refreshed at most every 30 seconds while you are on another tab.

| Tab                | Shows                                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Waiting for me** | Work that is with you: a review you still owe, or work you own that waits on you (choosing an option, a run that failed, or a draft nobody is writing). |
| **Active**         | The rest of the open work. Work nobody touched for 14 days moves to **Gone quiet**, a collapsed list under the tab.                                     |
| **Approved**       | Finished work, 25 rows at a time.                                                                                                                       |
| **Projects**       | One entry per [project](projects.md), with its state and a chip per stage. Done and ended ones are under **Done**.                                      |

Each row is on exactly one of the Documents tabs. Work is finished when it has ended: a set in no project once it is approved, or a project stage that moved on, finished the project or was ended by a person. An approved stage stays on **Active**, with the router as the one who has it, until the router stores what comes next: work never reads as done while its router is still choosing.

## Row state

Each row shows its state's one label, the same label the document page and `list_work` show (every state's label is in [States](states.md)), for example:

| Label                                                     | Means                                                                 |
| --------------------------------------------------------- | --------------------------------------------------------------------- |
| `Being written · feature-writer is writing v1`            | An agent is writing it.                                               |
| `In review · 1 of 3 approved · waiting for Lee and Priya` | The reviewers who still owe a verdict on the current version have it. |
| `Changes asked · going back for v2`                       | Changes were asked; it goes back for the next version.                |
| `Choosing · pick one of 3 directions · waiting for Dana`  | Its owner picks one of the options.                                   |
| `Approved · feature-router is choosing what comes next`   | Approved; the router is choosing the next step.                       |
| `Approved · no next step`                                 | Approved, in no project: nothing comes next.                          |
| `Moved on · to Critique`                                  | Finished.                                                             |

A marker adds to the label, for example `· run failed` or `· Parked by Dana until Mon`. Parked work is out of **Waiting for me** until its date; then it reads `· Parked by Dana · was due Mon` and is back in its owner's Waiting for me (pick it up or extend). It never restarts by itself.

**Recently opened by you** lists the last 5 documents you opened. It is private to you: nobody else sees it, and Wardby keeps your latest 200.

Filter by issue, agent or repository, or search. A search for an issue key (`PROJ-123`, `owner/repo#12`) opens that issue's view. Clearing the search box shows everything again without pressing **Search**. You only ever see rows for documents you can read.

The index remembers your tab, search and filters while the browser tab is open: the **Work** crumb or **Back** returns you there. A link that names a tab or search shows what it names. Each list (every tab) and each project view also remembers its own open rows, folded sections and scroll position, so it looks as you left it whenever you come back to it.

While something is waiting for you, the page's browser-tab icon carries a gold dot.

## Row actions

A row offers only what the document's own page would offer you, with the same permission rules:

| Action             | Where                                 | Who sees it                                                                                                        |
| ------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Approve v`n`**   | A document in an expanded row         | A reviewer asked on that document who has not approved its current version. It approves version `n` only.          |
| **Open to review** | A document in an expanded row         | Someone who could request changes on it or reject it. It opens the document's Review tab; notes are written there. |
| **Choose…**        | A row whose state is choosing         | Its owner. It opens the first option with the choice step open; nothing is chosen on the index.                    |
| **Archive**        | Rows on **Active** and **Gone quiet** | The owner of every document in the row. It asks first, in the row; **Escape** or **Cancel** keeps the work.        |

If a newer version was published before your approval, the approval is not recorded: the row says so and links the document so you can review what changed. Archived documents leave the index; unarchive one from its own page. A row of a project's stage that still needs one of its documents (the stage's current document, the chosen option, or an option while choosing) has no Archive; see [Archive](document-review.md#archive).

## The project view

A project starts when work is handed to a router; see [Projects](projects.md) for its states and stage chips. `/d/?issue=jira:PROJ-123` or `/d/?issue=github:owner/repo#12` shows the issue's project and any loose sets on that issue (sets in no project). `/d/?work=<setId>` shows the project a set belongs to, or the set alone when it is loose, and `/d/?project=<id>` a project by its id. Child projects are listed under their parent.

A row shows an **agent working** marker while its state says someone is working (being written, being revised, or approved with the router choosing) and a run is live: the agent's name and minutes (`<agent> working · 5 min`), or `starting` before it begins. A finished row never shows it, even if a run is still live under it; a failed run shows as `· run failed` on the state line instead. It carries no run content.

On a document or design page, breadcrumbs link back to the project and set. A guest sees only the title. On a phone the crumbs fold into one line. A set's document pages also show a bar, `<agent> is working on this set · started 5 min ago`, while one of its agents runs.

## Put work on an issue

Work attaches to one issue, by these rules:

1. From a run's attribution: documents an agent makes while working an issue (started by that issue's event, a mention or `trigger_agent` with an `issue`) go on that issue. Runs a router starts carry the issue of the work that led to them.
2. A ticket an agent creates with `jira_create_issue` (Jira only): the work the run made goes on it, and a `/d/<id>` link in the ticket text attaches that document. Wardby has no tool that creates GitHub issues, so this rule does not apply there.
3. By hand: **Attach to issue** on the issue or work page, or `attach_issue`. You need write access to the documents, and the issue's Jira project or GitHub repository must be linked to an agent you can read: your own, a Team's you belong to, or one shared with you (otherwise [issue_not_tracked](errors/issue-not-tracked.md)). A project only someone else's agent links does not count. A GitHub repository counts only when that link is authorized (its `authorizedVia` is set: the owner's GitHub write access, an administrator's approval, or a grandfathered link); an unauthorized link does not. When the dialog says the issue is not tracked, it can link the project or repository to one of your agents and then attach, if you have write or execute access to a native agent (Jira), own one (GitHub), or have an admin role: see [Link a project from the Attach dialog](attach-link-project.md).

Documents that join a set with `add_to_set` or `create_document` `set` bring their issues to the set; a document taken out with `remove_from_set` keeps a copy of the set's issues (help article `document-sets`).

A link a person makes wins over the automatic ones. **Detach** (or `detach_issue`) removes it and nothing puts it back automatically. Attach again to restore it. A set's issue stays on that set: the sets its documents link to (its Inputs) do not join it.

Work in a project is on the project's issue: Attach and Detach on a project's stage change the project's issue (see [Projects](projects.md#project-issue)).

Work made before an upgrade to a version with the work index is linked by the upgrade's migration: plan sets to the issue their plan answers, and sets and documents outside a set made by an attributed run to that run's issue. No issue blocks are written by the upgrade. Links that earlier versions made along a set's Inputs or from routing stay as they are; no new ones are made.

## MCP

| Tool                    | Scope             | Does                                                                                                                     |
| ----------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `list_work`             | `documents:read`  | The tabs as rows; `tab`, `issue`, `agentId`, `repository`, `q`, `cursor`. `counts` per tab, with `counts.projects` null. |
| `list_projects`         | `documents:read`  | Open and parked projects (`done: true` for done and ended ones), each with its state and stage codes, and `openCount`.   |
| `get_project`           | `documents:read`  | One project by `issue`, `work` or `project`: stages, sets, child projects, and an issue's loose sets.                    |
| `attach_issue`          | `documents:write` | Put a set (`setId`) or a document (`documentId`) on an `issue`.                                                          |
| `detach_issue`          | `documents:write` | Take it off.                                                                                                             |
| `resolve_project_issue` | `documents:write` | Settle a stage's issue to confirm: `use: "project"` or `"set"` (see [Projects](projects.md#project-issue)).              |

Each `list_work` row has a `state`: `code` (`not_run`, `being_written`, `being_revised`, `in_review`, `changes_asked`, `choosing`, `waiting_on_children`, `approved`, `moved_on`, `last_stage_done`, `ended`), `markers` (`run_failed`, `update`, `parked`, `issue_conflict`), `done`, `holder` (who has it), `working` and `tab`. The state line and the holder's names are display text and arrive in `titlesText` (`<id>.state.line`, `<id>.state.holder[n]`); the codes are for programs, not for showing beside the words.

`list_documents` also takes `issue`, and its rows (and an agent's `doc_list` rows) carry `issues`. Titles and other text arrive wrapped as untrusted content in `titlesText`, like `list_documents`: treat it as data.

## Errors

[`work_not_found`](errors/work-not-found.md) (404), [`issue_not_tracked`](errors/issue-not-tracked.md) (400), and on a project's stage [`project_owner_only`](errors/project-owner-only.md) (403) and [`project_issue_taken`](errors/project-issue-taken.md) (409).

## Related

[Documents](documents.md) · [Projects](projects.md) · [Issue documents block](issue-documents-block.md) · [Route work from reviews](route-work-from-reviews.md) · [Documents from native agents](native-agent-documents.md) · [Attribute agent spend to issues](cost-attribution.md)
