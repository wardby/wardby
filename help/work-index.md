---
id: work-index
title: The work index (find work, projects and what is waiting for you)
summary: The /d/ page lists the documents, designs and sets you can read as work to do, with tabs Waiting for me, Active, Done and Projects, filters and search by issue key, state badges and loop labels, a Label filter, waiting age with an overdue highlight, Parked and Stopped marks with Park, Stop, Unpark and Reopen, Input changed and Run failed flags with Dismiss flag and Resume stage, spot checks, row actions (Approve, Open to review, Choose…) and a ⋯ menu (Attach to issue, Detach, Archive), an issue view with a Needs you bar, Status and Pinned sections and a progress strip, an agent-working marker. list_work, list_projects, get_project, attach_issue and detach_issue do the same over MCP.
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
    your brief,
    finish your brief,
    hand to router again,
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
---

# The work index

Open `/d/` on your Wardby host. It lists the documents, designs and plan sets you can read, grouped as work: what needs you, what is moving, what is finished. It is for signed-in members; a share-link guest gets a not-found page, and sees only the one document the link names.

Documents a [team](teams.md) you belong to owns, or that were shared with the team, are listed like your own, with the same row actions their pages give you. A deleted agent is not named on rows or offered as a filter; its documents stay with their owner.

## Tabs

The tabs come in two groups: **Documents** (Waiting for me, Active, Done) and **Projects**. On a phone the groups stack, a project's strip scrolls sideways instead of wrapping, and a row's actions take their own line with the **⋯** menu at its right end. Each tab shows its count; the Projects count is filled on every tab, refreshed at most every 30 seconds while you are on another tab.

| Tab                | Shows                                                                                                                                           |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Waiting for me** | Work where a review, a choice or a reply is waiting on you.                                                                                     |
| **Active**         | Work in progress, parked work included. Work nobody touched for 14 days moves to **Gone quiet**, a collapsed list under the tab.                |
| **Done**           | Closed work (accepted, declined, finished or replaced), 25 rows at a time; stopped work is under **Stopped**. Over MCP its id stays `approved`. |
| **Projects**       | One entry per issue (a Jira ticket or GitHub issue) that has work on it, with a progress strip. Finished ones are under **Finished projects**.  |

The index opens on **Waiting for me** when it has anything to show: work waiting on you, or a row in one of its quieter sections (below). Otherwise it opens on **Active**. A link that names a tab, or the tab the browser tab remembers, wins.

**Project grouping.** Work with no issue is a project too, named after its first set. A set is shown in the project of an earlier set of the same router's work when it lists that set's documents as Inputs or was started from a document of that work (the router ran on a review action there and started the agent that made the set); a set an issue was detached from, and anything started from it, is not shown under that issue. A loop such as directions, then critique, then proposal is one project with a stage per set even when no document links another, so it does not show as separate projects. A set a person made joins only through its Inputs. Inputs, **Input changed** and a document's Inputs list still mean links only.

On **Waiting for me**, each row leads with your task: **Your review · Checkout UI build notes · 9 days** (or **Your choice**, **Your spot check**), then the set's state. The documents that need you come first, always shown, with a **Needs you** tag and an accent on the left; the rest of the set is folded under **N more in this set**. The meta line reads **Waiting for you**, the one phrase used for work that waits on you.

### What needs you, and your features

**Waiting for me** starts with one line: how many things need you and the newest of them (**2 things need you. Newest: Proposal, 3h.**, or **Nothing needs you right now.**), then your features in progress and the documents you reviewed (**2 of your features are in progress; 1 document you reviewed is waiting on others.**). Your own briefs are counted and named first: **2 things need you: your brief to finish and 1 more. Newest: Proposal, 3h.** The count of rows is the tab's count. Under the waiting rows come your briefs, then two quieter sections, shown only when they have rows, newest first, five at a time with **Show all (n)**:

- **Your briefs** (no heading; right after the rows that ask for your review): a brief is a document outside any set with a review router to hand it to. A brief you own that is not finished yet reads **Your brief: gift messages on orders · Finish it to start the loop (next: Directions)** with **Open**; the stage named is the one after **Brief** in the router's declared loop (see [Loop stages](loop-stages.md)). Other people's drafts and a set's drafts are never listed. A finished brief whose router's run ended having started no agent reads **<router> ran and started no agent** with **See what <router> did** (the brief's Routing log) and **Hand to <router> again**, which finishes it again so the router is told again (the same permission as Finish: the person who owns it). In `list_work` each brief is a `summary.briefs` item: `documentId`, `name`, `pagePath`, `router`, `briefAsk` (`finish` or `nothing`), `nextStageLabel`, `routerRunId` (for `get_run`) and the row's line as `briefText`; `finish_document` with `handAgain: true` hands it again.
- **Late verdict changes** (no heading; after your briefs): a reviewer of an input changed their verdict after the document written from it was started, so that document does not see it. The owner of that document and the owner of the input are asked: **Priya changed their verdict to request changes after Critique: gift messages was started**, with **Send on** (the document's owner, when its agent can be sent to now) and **Open**. Each counts in the top line. In `list_work` they are `summary.lateVerdicts`; see [Late verdict notes](late-notes.md#a-verdict-changed-late).
- **Your features**: your features (projects, as on the Projects tab) that are in progress and need nothing from you. A feature is yours when you own its brief or a document of its first stage. Work started from a brief is named after the brief (its title without "Brief:"), and the brief is its first stage (**Brief**, with its state, such as **Started Directions**). A brief you just finished shows up here at once, before any set exists, with the brief as its only stage and the line **<router> is choosing the first stage.**, then **<agent> is working · started 1 min ago.** while the agent the router started writes. Each row shows the feature (to its project), its set name, its stages so far (done and current, never the ones still to come), who it is with, **Nothing for you to do**, and **Open <stage>**, which opens the stage's document in review (its overview), not its first draft. A feature with anything waiting on you is never here: it is in your list above. Neither is one whose work is all parked or stopped. While an agent is at work on it, the row says so in place of who it is with, in the review panel's words: **feature-router is deciding what comes next** while its router decides, **loop-critic is writing the next stage · started 3 min ago** once the router has started another agent (until that agent has written the next document; a subagent's work is named by the agent that started it), or **pm-writer is working · started 3 min ago** while the set's own writer revises it. Only the agent's name and when it started are said, never what it will produce.
- **Waiting on others**: documents you gave a verdict on (this version) that are still in review or have changes requested, and ask nothing of you. Each row shows the document, its set, **You approved vN** or **You requested changes on vN**, the other reviewers (**Lee requested changes · waiting for Priya**) and, once every verdict is in on a routed document and until its router has acted on the last one, **<router> decides what comes next.** (in the minute after the last verdict, before the router starts: **<router> starts in about a minute.**) Reviewers who still owe a verdict are named, share-link guests included (**Gwen (guest)**). While an agent is at work on its set (its router deciding, or the agent it started), the row says that instead of the other reviewers' verdicts, in the same words as **Your features**. It leaves when the document gets an outcome; what the router starts next arrives in your list as usual. In `list_work`, each such `summary.moving` and `summary.reviewed` item carries `nextStage` (`agentName`, `startedAt`, `kind`: `deciding`, `next` or `revising`) and the line as `nextStageText`.

### Sort Waiting for me

The waiting rows are **Newest first**: the one that asked you most recently is on top, by when you were asked (when you were made a reviewer or the document's latest review event, whichever is later; for a choice or a spot check, its own time). That is the time the top line's **Newest:** names. It is not the row's age, which counts the document's whole wait in review: a reviewer added today to a document waiting six days sorts as asked today. **Sort: Newest first ▾** at the right of the top line also offers **Oldest first** and **Others waiting on you first**: the rows where someone else waits on you come first (you are the last reviewer who owes a verdict on the document, or the choice is yours), newest first within each group; when no row has someone else waiting on you, a quiet line under the control says "Nothing is waiting on you from others". Your choice is remembered in this browser (its local storage), not on the server: another browser starts at Newest first. A `sort` in the address (`/d/?tab=waiting&sort=oldest`; `newest`, `oldest`, `others_waiting`) wins for that view only and changes nothing kept. The sort changes only the waiting rows: the top line, the tab's count and the two quieter sections stay as they are (newest first). `list_work` takes the same `sort` and sorts the same way (newest when left out); each row carries `othersWaitOnYou`, and with `others_waiting` and no such row the result carries `sortNote` with the page's line.

**Recently opened by you** lists the last 5 documents you opened. It is private to you: nobody else sees it, and Wardby keeps your latest 200.

Filter by issue, agent, repository or loop **label** (the Label filter lists the labels set on documents you can read), or search. A search for an issue key (`PROJ-123`, `owner/repo#12`) opens that issue's view. On a phone the filters fold behind a **Filters** button (it shows how many are set, such as **Filters (1)**); the search box stays in view. Clearing the search box shows everything again without pressing **Search**. You only ever see rows for documents you can read.

The index remembers your tab, search and filters while the browser tab is open: the **Work** crumb or **Back** returns you there. A link that names a tab or search shows what it names. Each list (every tab) and each project view also remembers its own open rows, folded sections and scroll position, so it looks as you left it whenever you come back to it.

While something is waiting for you, the page's browser-tab icon carries a gold dot.

## Row actions

A row offers only what the document's own page would offer you, with the same permission rules:

| Action               | Where                                                                   | Who sees it                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Approve v`n`**     | A document in an expanded row                                           | A reviewer asked on that document who has not approved its current version. It approves version `n` only, without a note (its tooltip says so: "Approve v`n` without a note"). When yours would be the last verdict owed on a routed document, it reads **Approve v`n`…** and opens the document's "You're the last reviewer" step instead, so your note reaches the router with the approval. |
| **Open to review**   | A document in an expanded row                                           | Someone who could request changes on it or reject it, while it is Waiting or has changes requested. It opens the Review tab, and is the primary button, before Approve.                                                                                                                                                                                                                        |
| **Choose…**          | A row that is choosing between options                                  | Someone who may choose there. It opens the first undecided option with the choice step open; nothing is chosen on the index.                                                                                                                                                                                                                                                                   |
| **Attach to issue…** | The row's **⋯** (More actions) menu, on a row with no issue             | Someone with write access to the documents. It asks for the issue key in a dialog.                                                                                                                                                                                                                                                                                                             |
| **Detach**           | The row's **⋯** menu, on a row attached to an issue                     | Someone with write access to the documents. Shown as a destructive action; it asks first in a dialog.                                                                                                                                                                                                                                                                                          |
| **Archive**          | The last item of the row's **⋯** menu, on **Active** and **Gone quiet** | The owner of every document in the row, and not while a document is Waiting or the last run failed. It asks first, in the row; **Escape** or **Cancel** keeps the work.                                                                                                                                                                                                                        |

The **⋯** menu is at the far right of each row: arrow keys, **Home** and **End** move through it, and **Escape** closes it and returns to the button. A live update of the row leaves an open menu open, with focus where it was; a click outside, Tab or choosing an item also closes it. **Park…**, **Stop…**, **Unpark** and **Reopen** stay on the row.

If a newer version was published before your approval, the approval is not recorded: the row says so and links the document so you can review what changed. Archived documents leave the index; unarchive one from its own page.

## State, label and flags on a row

A row's summary reads **Working**, **Waiting 1** (one document waits, none closed yet), **Waiting 1 of 2**, **Choosing A · B**, **Working · changes requested** (**Waiting · changes requested** while reviewers still owe a verdict or the router has not acted, and no agent works on it: see [Document states](document-states.md)), **Done · chose B** or **Done** (**Parked** or **Stopped** while a person holds the work), with **n of m done** beside it: the documents Closed out of those counted (left out while none is). Inside the row, each document's link leads with its feature: "ux1-order-notes · Critique" (the set's name less a trailing repeat of its stage), or the title alone when it already holds the feature; **Waiting on others** links read the same, and `list_work` returns that text as `linkText`. A project's own view keeps the plain titles. Each document's badge is the same label as its page, from one function (the naming table in [Document states](document-states.md)): **In review · 1 of 3 verdicts in** on a routed document, **With <agent>** while an agent writes or revises it, **Working** (**Part of <document>** for a draft whose set has moved on, see [Document states](document-states.md)), **Waiting**, **Closed · Accepted**, **Closed · Declined** (**Not chosen** when another option was chosen), **Finished by author**, **Closed · Replaced** (**Carried forward** for a stage the loop closed and carried into a later one; `list_work` marks it `carried`), then its loop label last (`Finished by author — QA: Fail`). A [status page](pinned-documents.md) is badged **Status** and is not counted. A gate set shows a lock and its tier.

- **Waiting · 3 days** is the age, in working days, of the row's oldest Waiting document, on a row that is itself Waiting (or Choosing). On any other row it names the documents it counts, for example **1 waiting · 3 days** on a Working set with one document in review. A row past its router's `waitingThresholdDays` is highlighted. Parked and stopped work has no age and is never overdue. Under a day the age is left out: the row's last-change time (`1m`) is its one time. Hover a counted state (**Waiting 1**, **Waiting 1 of 2**, **Closed 1 of 2**) to see what it counts, for example "1 in review" or "1 of 2 closed · 1 in review".
- Lists of names read "Waiting for you, Lee and Priya" and "Waiting for Dana and Sam" on every surface, the page and `list_work` alike.
- Hover any relative time (`16m`, `1d`, a waiting age) to see the exact date and time in your own locale and time zone; a waiting age's hover gives the date the wait started.
- The row's meta line leads with who has the work, people first: **Waiting for Dana and Sam** (or **Waiting for Dana to choose**), **Waiting for you** when it waits on you, and **With pm-writer** while its author works on it (the agent actually working on it now, when that is another one, such as the critic the router started) (**With pm-writer · changes requested by Sam** after a send-back, naming the reviewer who asked). After a send-back while other reviewers still owe a verdict, a reviewer who owes one is still asked: the row stays in their **Waiting for me**, reads **Waiting for your review**, and its line says what the others gave (**Sam approved · Lee requested changes · you're the last reviewer**, or **· waiting for you, Ada and Priya**). With a review router, which acts once every verdict is in, the row waits on those reviewers rather than its author: **Waiting for Sam and Priya · changes requested by Lee**, and to Lee, **Changes requested by you. Waiting for Sam and Priya. When every reviewer has given a verdict, feature-router decides what comes next.** The row's own agent is named once, quietly, at the end (**by pm-writer**), so a send-back to it reads **Changes requested by Sam · … · by pm-writer**. A gate an agent closed reads **Closed · Accepted by agent <name>**; hover or focus the badge for its level and the gate's tier. Parked and stopped work waits on no one.
- **Parked** and **Stopped** rows show the reason. A set parked through its issue reads **Parked with PROJ-1**, with the reason until more work is linked to the issue; a set linked to the issue later, and a document outside a set, show no reason. The issue view always shows the issue's reason, redacted against the agent of every set and document linked to it. **Park…** (a pause icon and its label) and **Stop…** (a stop icon and its label), each with a tooltip that says what it does, ask why, at most 500 characters; they, **Unpark** and **Reopen** are for people only, and show only to someone with write access to one of the set's documents (a reviewer with comment access sees none of them); the issue view's own Park…, Stop…, Unpark and Reopen show only to someone with write on every set and document linked to the issue, as the server requires. Parked work stays in **Active**, and **Unpark** (a play icon) lets it run again; **Stop…** also stops the runs still going on the work (the dialog says how many, and how many you cannot stop are still running) and moves it to **Stopped** on the **Done** tab, and **Reopen** brings it back. See [Park and stop work](park-and-stop-work.md).
- **Input changed** marks a document whose inputs were edited after it was published; it is an amber chip with the number of changed inputs (**Input changed · 2**). Click or tap it, or press Enter or Space on it (on a document or a set row), to see which inputs changed, from which version to which, who published them and when; inputs you cannot read are only counted. On a document, the popover ends with **Dismiss flag** (people with write access), which hides the flag without publishing a new version; it comes back if an input changes again. A set's popover says to dismiss it on each document instead. See [Flags and Resume stage](resume-stage.md).
- **Run failed** marks a set whose latest run ended badly. **Resume stage** (people who can execute that agent) starts the same agent again with the same task and document access. A coding run continues its branch, or starts fresh from what it was started with: see [Flags and Resume stage](resume-stage.md). It is refused while the work is parked or stopped.
- **Spot check** appears under Waiting for me when an agent closed a gate and a person is to look: **Agree** marks it OK, **Reopen** reopens the document, which counts against the agent's record.

## The issue view

`/d/?issue=jira:PROJ-123` or `/d/?issue=github:owner/repo#12` shows one issue's work: its documents and sets in order, and a **progress strip** with one stage per set (`✓` done, `●` in progress, `◐` partly done, `○` not started, `‖` parked, `■` stopped) and **Current** on the stage the work is at now. Click a stage to scroll to its set and open it. A set whose router gave it a stage label ("Design") is titled and named on the strip by that label, with the set name beside it, and the strip follows the router's stage order; on the other tabs the row reads "<set name> · <stage>", the feature first, the set name without a trailing repeat of the stage and the stage muted ("card-on-file-checkout · Build" for `card-on-file-checkout-build`), its tooltip keeping the full set name. On every tab a row's title is a link to its document (a set's first document asking you, else its first document); the ▸ toggle beside it, named by the full title, shows the set's documents (help article `loop-stages`). Child tickets roll up under their parent: a parent is a project even when the work is only on its children. Work with no issue opens at `/d/?work=<setId>`.

When something on the project needs you, the page opens with a **Needs you** bar: one line per item, such as **Review Checkout UI build notes (Build · 9 days)** or **Run failed in Build → Resume stage**, each a link that scrolls to its set and opens it (at most 5, then "and N more"). On your first visit, the sets with your work and the current stage start open and Done sets start closed; after that the page remembers what you opened.

Then comes a **Status** section, one card per readable status page (its title, then the first 1,200 characters as text without a first line that repeats the title, who wrote it, `v<n>`, `updated <age>` and **Open**), then **Pinned** (each pin's kind icon and title, badge, who pinned it and the note, with a filled, pressed pin at its right end that unpins it). Each document in an expanded row has the same pin button, at its right end, for people with write access: an outline pin (**Pin**), or a filled, pressed pin (**Unpin**) when the document is already pinned. The issue has its own **Park…** / **Stop…** buttons and **Reopen**: parking it parks every set linked to it, and needs write access to every set and document linked to it (see [Park and stop work](park-and-stop-work.md)). See [Pinned documents and status pages](pinned-documents.md).

When several titles on the issue view start with the same words (sets `expense-hub-first-visit-epic` and `expense-hub-first-visit-design`, or a document called "Expense Hub first visit prototype"), the page shows those words once, as a muted **Shared name** line under the **Work** heading, and the rows, Status cards and pins leave them out. Words match ignoring case and the separators space, `-`, `_`, `.`, `:` and `/`; the prefix is at least two words, at least two titles and at least half of all of them must share it, and a title that would be left empty or does not start with it shows in full. The line is left out when the shared words are the page's own title, and the **Needs you** bar drops them too. The full title stays the link's tooltip and accessible name. Only the display changes: the stored names, the index tabs and the MCP tools are untouched.

A row shows an **agent working** marker while a run is live: the agent's name and minutes (`<agent> working · 5 min`), `starting` before it begins, or `the last run failed`. It carries no run content.

On a document or design page, breadcrumbs link back to the project and set. A guest sees only the title. On a phone the crumbs fold into one line. When the crumbs start with the same words, those words are cut from the left of the later crumbs ("…design" under "Expense hub first visit"), so the part that differs shows, and the trail looks the same on every document of the project; a cut crumb keeps that part even when the bar is narrow (never just "…"), **Work** is never shortened, and each crumb's tooltip is its whole name. A set's document pages also show a bar, `<agent> is working on this set · started 5 min ago`, while one of its agents runs.

## Put work on an issue

Work attaches to one issue, by these rules:

1. From a run's attribution: documents an agent makes while working an issue (started by that issue's event, a mention or `trigger_agent` with an `issue`) go on that issue.
2. A ticket an agent creates with `jira_create_issue` (Jira only): the work the run made goes on it, and a `/d/<id>` link in the ticket text attaches that document. Wardby has no tool that creates GitHub issues, so this rule does not apply there.
3. Earlier and later sets of the same work: made by the same router or in the same review-job chain, where the later set lists the earlier set's documents as Inputs or was started from a document of it (its agent's run was started by the router on a review action there). A set with an issue carries it back to its earlier sets. A later set is shown under an earlier set's issue; the link is stored only when a run creates the set, otherwise the set is shown there through the chain. A plan's shared set never joins, and an issue you detached from a set is never brought back this way: neither that set nor anything started from it is shown under that issue.
4. Runs a router starts carry the issue of the work that led to them.
5. By hand: **Attach to issue** on the issue or work page, or `attach_issue`. You need write access to the documents, and the issue's Jira project or GitHub repository must be linked to an agent you can read: your own, a Team's you belong to, or one shared with you (otherwise [issue_not_tracked](errors/issue-not-tracked.md)). A project only someone else's agent links does not count. A GitHub repository counts only when that link is authorized (its `authorizedVia` is set: the owner's GitHub write access, an administrator's approval, or a grandfathered link); an unauthorized link does not.

A link a person makes wins over the automatic ones. **Detach** (or `detach_issue`) removes it and nothing puts it back automatically. Attach again to restore it.

Work made before an upgrade to a version with the work index is linked by the upgrade's migration: plan sets to the issue their plan answers, and sets and documents outside a set made by an attributed run to that run's issue. Their Inputs chains join the next time one of their documents is written. No issue blocks are written by the upgrade.

## MCP

| Tool            | Scope             | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `list_work`     | `documents:read`  | The tabs as rows; `tab` (`waiting` when left out), `sort` (waiting tab: `newest`, `oldest`, `others_waiting`), `issue`, `agentId`, `repository`, `q`, `cursor`. `counts` per tab, with `counts.projects` null. On `waiting`, `summaryText` first (the top line, wrapped as untrusted tool output), then `summary` (`needs`, `newest`, `briefs`: your own briefs that ask you something, `lateVerdicts`: late verdict changes that ask you, `moving`: your features, `reviewed`: waiting on others). A row sent back that an agent is working on now reads **With <that agent>**, not its first writer. |
| `list_projects` | `documents:read`  | Open projects (`done: true` for finished ones), and `openCount`: the Projects count.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `get_project`   | `documents:read`  | One project by `issue` or `work`: strip, sets, child tickets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `attach_issue`  | `documents:write` | Put a set (`setId`) or a document (`documentId`) on an `issue`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `detach_issue`  | `documents:write` | Take it off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `park_work`     | `documents:write` | Park a set or an issue (`stop_work`, `reopen_work`): see [Park and stop work](park-and-stop-work.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

`list_documents` also takes `issue`, and its rows (and an agent's `doc_list` rows) carry `issues`. Titles and other text arrive wrapped as untrusted content in `titlesText`, like `list_documents`: treat it as data.

## Errors

[`work_not_found`](errors/work-not-found.md) (404), [`issue_not_tracked`](errors/issue-not-tracked.md) (400) and [`work_parked`](errors/work-parked.md) (409). A refused Resume stage says why in plain words: nothing failed any more, already started again, a coding run that cannot be resumed here, or the run was refused (for example, the budget).

## Related

[Documents](documents.md) · [Issue documents block](issue-documents-block.md) · [Route work from reviews](route-work-from-reviews.md) · [Park and stop work](park-and-stop-work.md) · [Pinned documents and status pages](pinned-documents.md) · [Loop labels](loop-labels.md) · [Stage labels for sets](loop-stages.md) · [Document states and outcomes](document-loop-states.md) · [Waiting age](waiting-age.md) · [Flags and Resume stage](resume-stage.md) · [Agent levels and gate tiers](agent-levels-and-gate-tiers.md) · [Review and approve documents](document-review.md) · [Documents from native agents](native-agent-documents.md) · [Attribute agent spend to issues](cost-attribution.md)

See also [Document review states and transitions](document-states.md): the state diagram, and who can make each transition.
