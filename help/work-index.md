---
id: work-index
title: The work index (find work, projects and what is waiting for you)
summary: The /d/ page lists the documents, designs and sets you can read as work to do. A sidebar picks the view (Waiting for me, Active, Done, Projects, Archived) with counts, a Search or jump to box (Ctrl K) and Recently opened; Active is a board of five lanes, Waiting for me a grouped list with an Order you pick, and every view but Archived has a Cards / List switch. Archived lists archived documents with Unarchive. Cards carry a lead button (Choose… or Open to review) and a ⋯ menu (Approve, Attach to issue, Detach, Archive); clicking a card's body opens a Peek panel with its state, reviewers, documents and actions. list_work, list_projects, get_project, attach_issue, detach_issue and resolve_project_issue do the same over MCP.
audience: operator
tags:
  [
    work index,
    dashboard,
    work,
    projects,
    waiting for me,
    active board,
    lanes,
    your turn,
    waiting for others,
    coming to you,
    others wait on you,
    order,
    sidebar,
    navigation,
    navigation drawer,
    search,
    ctrl k,
    done,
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
    archived,
    archived tab,
    unarchive,
    favicon,
    row state,
    state line,
    who has it,
    peek,
    side panel,
    card details,
    reviewers,
  ]
appliesTo: ">=0.12.0"
---

# The work index

Open `/d/` on your Wardby host. It lists the documents, designs and plan sets you can read, grouped as work: what needs you, what is moving, what is finished. It is for signed-in members; a share-link guest gets a not-found page, and sees only the one document the link names.

Documents a [team](teams.md) you belong to owns, or that were shared with the team, are listed like your own, with the same row actions their pages give you. A deleted agent is not named on rows or offered as a filter; its documents stay with their owner.

## The sidebar and views

The sidebar on the left picks what the page shows; the address keeps it (`?tab=`), so a link opens the same view. Each view shows its count; **Waiting for me**'s count is filled while something waits for you. The Projects count is refreshed at most every 30 seconds while you are on another view. On a phone the sidebar is a bar above the page: the views in a row, and Recently opened in one row that scrolls sideways inside its own box.

On a document or design page, the sidebar is one click away: the button at the left end of the top bar, before **Work**, slides it in from the left. Pick a view, search, or open a recent document from it, and you are taken to the work page (or that document). **Ctrl K** (**⌘ K** on a Mac) opens it with the search box focused; **Escape**, the **✕** or a click beside it closes it. It is there for members only, not for guests on a share link.

| View                           | Shows                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Waiting for me** (`waiting`) | Work that is with you: a review you still owe, or work you own that waits on you (choosing an option, a run that failed, or a draft nobody is writing). A list in groups; see below.                                                                                                                                                      |
| **Active** (`active`)          | A board of five lanes; see below. Work nobody touched for 14 days moves to **Gone quiet**, a collapsed list under the board.                                                                                                                                                                                                              |
| **Done** (`approved`)          | Finished work, 25 rows at a time, more as you scroll.                                                                                                                                                                                                                                                                                     |
| **Projects** (`projects`)      | A table of [projects](projects.md): name, issue key, owner and router, the stages as marks, the current stage, the last change, and the owner's actions (Park…, Unpark, Stop…, and in ⋯ Mark project done… and Reopen project…). A switch shows **Open**, **Parked** or **Done and ended**; a child is listed under its parent, marked ↳. |
| **Archived** (`archived`)      | Archived documents, newest archived first, 25 at a time: the document, its set (**Whole set archived** when every document in it is), when it was archived, and **Unarchive** if you own it. Unarchive puts the document back in the state it was in.                                                                                     |

Work is finished when it has ended: a set in no project once it is approved, or a project stage that moved on, finished the project or was ended by a person. An approved stage stays open, with the router as the one who has it, until the router stores what comes next: work never reads as done while its router is still choosing.

### The Active board

| Lane                   | Holds                                                                                              |
| ---------------------- | -------------------------------------------------------------------------------------------------- |
| **Your turn**          | Everything on your Waiting for me.                                                                 |
| **Waiting for others** | Open work a person other than you has (a reviewer who still owes a verdict, an owner choosing).    |
| **Working**            | Work an agent is writing or revising, or that nobody has yet (a router or agent picks it up next). |
| **Parked**             | Stages of a parked project.                                                                        |
| **Done**               | Work finished in the last 14 days; the count says so.                                              |

The lanes are decided by the state of each piece of work, never by its wording. They sit side by side on a wide screen and stack on a narrow one.

### Waiting for me

A list with the columns Work, What you are asked, State, Waiting and Action, in three groups:

- **Others wait on you**: the next step starts when you act (the stage waits on you alone).
- **Only you**: the rest of what is asked of you.
- **Coming to you**: not counted. A document you review is still being written or revised; it comes to you once it is sent.

**Order** sorts each group by how long it has waited (oldest first, or newest first). Your choice is remembered in this browser.

## Cards or List

Every view but Archived has a **Cards** / **List** switch beside its heading (Archived is always a table). Cards show each item as a card: Waiting for me as a board with a column for what you are asked to do (**Review**, **Choose**, **Send or decide**) and its three groups as rows across them, Active as its five lanes; List shows the same items as rows in a table (Active's lanes become row groups, Projects its table). Waiting for me and Projects start as a list, Active and Done as cards. Each view remembers its own choice in this browser.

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

**Recently opened** (at the bottom of the sidebar) lists the last 5 documents you opened, each as its title and then the feature (set) it belongs to. When space is short the feature is cut, never the title; hover for the full text. It is private to you: nobody else sees it, and Wardby keeps your latest 200.

Search with the sidebar's **Search or jump to…** box: press **Ctrl K** (**⌘ K** on a Mac) to get there from anywhere on the page, type, and press **Enter**. It narrows the view you are on (from Projects or a project page, it searches Active). A search for an issue key (`PROJ-123`, `owner/repo#12`) opens that issue's view. Clearing the box (or **Escape**) shows everything again. Filter by agent or repository with the selects beside the view's heading. You only ever see rows for documents you can read.

The index remembers your view, search and filters while the browser tab is open: the **Work** crumb or **Back** returns you there. A link that names a view or search shows what it names. Each view and each project view also remembers its folded sections and scroll position, and a project view its open rows, so it looks as you left it whenever you come back to it.

While something is waiting for you, the page's browser-tab icon carries a gold dot.

## Cards, rows and their actions

Every card on the board, and every row on Waiting for me and Done, has the same parts in the same places:

- A title, **feature · stage**, linking to the document, with a page or design icon. When the stage has the feature's name, only the feature is shown.
- The state: the same words the document page and `list_work` use, with any markers on their own lines.
- The issue key, linking to the issue's view.
- A live time with the exact date on hover: `waiting 2 days` since you were asked, `started 4 min ago` while an agent works on it, else when it last changed.
- One lead button and the **⋯** menu, always at the end of the last line: the lead never moves with the length of the text, and **⋯** is always last.

A card offers only what the document's own page would offer you, with the same permission rules:

| Action               | Where                                                    | Who sees it                                                                                                        |
| -------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Choose…**          | The lead, where a choice is open                         | Its owner. It opens the first option with the choice step open; nothing is chosen on the index.                    |
| **Open to review**   | The lead, otherwise                                      | Someone who could request changes on it or reject it. It opens the document's Review tab; notes are written there. |
| **Approve v`n`**     | **⋯** on a card; a second button on a Waiting for me row | A reviewer asked on that document who has not approved its current version. It approves version `n` only.          |
| **Attach to issue…** | **⋯**, on work with no issue                             | See [Put work on an issue](#put-work-on-an-issue).                                                                 |
| **Detach**           | **⋯**, on work a person attached                         | As Attach.                                                                                                         |
| **Archive…**         | **⋯**, on open work                                      | The owner of every document in the row. It asks first, in a dialog; **Escape** or **Cancel** keeps the work.       |

The **⋯** menu opens with **Enter**, **Space** or the arrow keys; arrows move, **Escape** closes it and puts focus back on its button. Live updates never move focus or close an open menu.

### Peek at a card

Click anywhere on a card or list row except its title, its buttons and **⋯** to open the **Peek** panel at the right edge of the page, without leaving it. The card is marked selected, and the panel shows:

- a bar with the issue key and **Close peek** (✕);
- the title, linking to the document, and under it the document's version, who wrote it and when (`v3 by planner · 6 days ago`);
- the state label and detail line, the same words as the card, and who has it;
- the reviewers, each with the chip the document's Review tab shows (`Waiting`, `Approved v3`, `Changes requested v2 · older version`); `(you)` marks you. With several documents, each document's reviewers are listed under its title;
- its documents, each with its own state, linking to its page;
- the card's lead button (**Open to review** or **Choose…**) and the same actions as its **⋯** menu (Approve included), with the same permission rules.

The version, writer and reviewers load when the panel opens, and again when the work changes; they cover only the documents you can read.

With the keyboard, press **Tab** to reach a card, **Space** to open the panel (focus moves into it) and **Enter** to open the card's page. **Escape** or **Close peek** closes the panel and puts focus back on the card. Clicking another card shows that one instead. It works the same on Waiting for me, Active and Done, as cards or as a list. It stays open through live updates, and closes when you change view or search, or when the work leaves the view. On a narrow screen it slides over the page.

If a newer version was published before your approval, the approval is not recorded: the row says so and links the document so you can review what changed. An archived document leaves every other view and its set's row: find it on **Archived**, and unarchive it there or from its own page. A row of a project's stage that still needs one of its documents (the stage's current document, the chosen option, or an option while choosing) has no Archive; see [Archive](document-review.md#archive).

## The project view

A project starts when work is handed to a router; see [Projects](projects.md) for its states and stage chips. `/d/?issue=jira:PROJ-123` or `/d/?issue=github:owner/repo#12` shows the issue's project and any loose sets on that issue (sets in no project). `/d/?work=<setId>` shows the project a set belongs to, or the set alone when it is loose, and `/d/?project=<id>` a project by its id. Child projects are listed under their parent.

On the project view, a row shows an **agent working** marker while its state says someone is working (being written, being revised, or approved with the router choosing) and a run is live: the agent's name and minutes (`<agent> working · 5 min`), or `starting` before it begins. On a card the same run shows as its time, `started 5 min ago`. A finished row never shows it, even if a run is still live under it; a failed run shows as `· run failed` on the state line instead. It carries no run content. The project view updates live: a project's state, a stage moving on, a new stage or document, a marker, a pin, and runs starting or finishing all show without a reload. The **Parts of this feature** list beside a document shows the same marker on its stage (help article `parts-of-this-feature`).

On a document or design page, breadcrumbs link back to the project and set. A guest sees only the title. On a phone the crumbs fold into one line. A set's document pages also show a bar while that page's own stage is being worked on: the stage's label, such as `Being revised · <agent> is writing v2 · started 5 min ago`, or the failed-run line after a run fails. Work on a later or child stage does not show on an earlier stage's page.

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

| Tool                    | Scope             | Does                                                                                                                                                                  |
| ----------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_work`             | `documents:read`  | The tabs as rows; `tab`, `issue`, `agentId`, `repository`, `q`, `cursor`. `counts` per tab, with `counts.projects` null and `counts.archived` the archived documents. |
| `list_projects`         | `documents:read`  | Open and parked projects (`done: true` for done and ended ones), each with its state and stage codes, and `openCount`.                                                |
| `get_project`           | `documents:read`  | One project by `issue`, `work` or `project`: stages, sets, child projects, and an issue's loose sets.                                                                 |
| `attach_issue`          | `documents:write` | Put a set (`setId`) or a document (`documentId`) on an `issue`.                                                                                                       |
| `detach_issue`          | `documents:write` | Take it off.                                                                                                                                                          |
| `resolve_project_issue` | `documents:write` | Settle a stage's issue to confirm: `use: "project"` or `"set"` (see [Projects](projects.md#project-issue)).                                                           |

Each `list_work` row has a `state`: `code` (`not_run`, `being_written`, `being_revised`, `in_review`, `changes_asked`, `choosing`, `waiting_on_children`, `approved`, `moved_on`, `last_stage_done`, `ended`), `markers` (`run_failed`, `update`, `parked`, `issue_conflict`), `done`, `holder` (who has it), `working` and `tab`. The state line and the holder's names are display text and arrive in `titlesText` (`<id>.state.line`, `<id>.state.holder[n]`); the codes are for programs, not for showing beside the words.

`list_documents` also takes `issue`, and its rows (and an agent's `doc_list` rows) carry `issues`. Titles and other text arrive wrapped as untrusted content in `titlesText`, like `list_documents`: treat it as data.

## Errors

[`work_not_found`](errors/work-not-found.md) (404), [`issue_not_tracked`](errors/issue-not-tracked.md) (400), and on a project's stage [`project_owner_only`](errors/project-owner-only.md) (403) and [`project_issue_taken`](errors/project-issue-taken.md) (409).

## Related

[Documents](documents.md) · [Projects](projects.md) · [Issue documents block](issue-documents-block.md) · [Route work from reviews](route-work-from-reviews.md) · [Documents from native agents](native-agent-documents.md) · [Attribute agent spend to issues](cost-attribution.md)
