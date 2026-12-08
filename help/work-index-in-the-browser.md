---
id: work-index-in-the-browser
title: Find work waiting for you on the Work page - tabs, Waiting for me, sort, filters and search
summary: Open Work to see what needs you, what is moving and what is finished. Sort what is waiting for you, filter by issue or label, and search.
audience: operator
tags:
  [
    work index,
    work page,
    waiting for me,
    needs you,
    your briefs,
    your projects in progress,
    nothing needed from you,
    waiting for others,
    no longer needed,
    gone quiet,
    sort waiting for me,
    newest first,
    oldest first,
    others waiting on you first,
    filters,
    search,
    recently opened,
    favicon,
    browser,
  ]
appliesTo: ">=0.12.0"
group: Work and projects
---

# Find work that is waiting for you

The Work page lists the documents, designs and plan sets you can read, as work: what needs you, what is moving, what is finished. The rules behind it, and the tools that do the same over MCP, are in [The work index](work-index.md).

## Steps

1. Open `/d/` on your Wardby host. It opens on **Waiting for me** when that has anything to show, else on **Active**.
2. Read the top line: how many things need you, and the newest of them.
3. Click a row's title to open its document, or **Open to review** to go straight to its Review tab.
4. To change the order of the waiting rows, use **Sort: Newest first ▾** at the right of the top line.
5. To narrow the list, filter by issue, agent, repository or **Label**, or type in the search box.
6. Look on **Active**, **Done** and **Projects** for the rest of your work.

## What you'll see

| Tab or section                | What it holds                                                                                                  |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Waiting for me**            | Work where a review, a choice or a reply is waiting on you.                                                    |
| **Active**                    | Work in progress, parked work included, and closed work an agent or router is still at work on.                |
| **Gone quiet**                | Under **Active**, folded: work nobody touched for 14 days.                                                     |
| **Done**                      | Ended work (accepted, declined, finished or replaced), 25 rows at a time. Work marked done reads **Finished**. |
| **Stopped**                   | Under **Done**: stopped work, after its first day on the list.                                                 |
| **Projects**                  | One entry per issue that has work on it, with a progress strip. Finished ones are under **Done projects**.     |
| **Your projects in progress** | On Waiting for me, with **Nothing needed from you**: your features that are moving and need nothing from you.  |
| **Waiting for others**        | On Waiting for me: documents you gave a verdict on that still wait for other reviewers.                        |

## If it doesn't work

- **A share-link guest gets a not-found page**: the Work page is for signed-in members. A guest sees only the one document the link names.
- **A row you expected is missing**: you only ever see rows for documents you can read. Archived documents leave the index; unarchive one from its own page.
- **A project or issue can't be found**: see [work_not_found](errors/work-not-found.md).
- **An action on parked work is refused**: see [work_parked](errors/work-parked.md).

## Details

### The tabs

- The tabs come in two groups: **Documents** (Waiting for me, Active, Done) and **Projects**. Clicking a group's caption opens its first tab.
- Each tab shows its count. The Projects count is filled on every tab, refreshed at most every 30 seconds while you are on another tab.
- On a phone the groups stack, a project's strip scrolls sideways instead of wrapping, and a row's actions take their own line, with the **⋯** menu at its right end.
- The index opens on **Waiting for me** when it has anything to show: work waiting on you, or a row in one of its quieter sections. Otherwise it opens on **Active**. A link that names a tab, or the tab the browser tab remembers, wins.

### What Active and Done hold

- **Active** also holds closed work an agent is at work on now: its router deciding what starts next, or the agent it started.
- It also holds work whose router is about to decide (the minute after the last verdict, before its router's run starts), and a finished brief still with its router (until the agent it started writes the first stage). Such work is on Done only once that ends.
- On **Done**, stopped work is listed with the rest for a day after it was stopped, so what you just stopped is in view. Then it moves under **Stopped**.
- On **Projects**, the first line says what it lists and when to use it. **Done projects** is folded shut, with its count.

### Rows on Waiting for me

- Each row leads with your task: **Your review · Checkout UI build notes · 9 days** (or **Your choice**, **Your spot check**), then the set's state.
- The documents that need you come first, always shown, with a **Needs you** tag and an accent on the left. The rest of the set is folded under **N more in this set**.
- The meta line reads **Waiting for you**, the one phrase used for work that waits on you.
- Reading a row's state, label and flags, and its actions: see [Read a row on the Work page](work-rows-in-the-browser.md).

### The top line

- **Waiting for me** starts with one line: how many things need you and the newest of them. For example **2 things need you. Newest: Proposal, 3h.**, or **Nothing needs you right now.**
- Then your projects in progress and the documents you reviewed: **2 of your projects are in progress; 1 document you reviewed is waiting for others.**
- Your own briefs are counted and named first: **2 things need you: your brief to finish and 1 more. Newest: Proposal, 3h.** It reads **your brief to hand again** when its router's run ended having started no agent.
- The tab's count is the same number as the top line's: the waiting rows, your briefs, late verdict changes and your documents on hold. Every item is listed under it.

### What comes after the waiting rows

In this order, the last two shown only when they have rows, newest first, five at a time with **Show all (n)**:

1. Your documents on hold.
2. Your briefs.
3. Late verdict changes.
4. **Your projects in progress**.
5. **Waiting for others**.

**No longer needed** comes last of all.

### Your documents on hold

- A document of yours whose input changed after it was written is [on hold](hold-and-rerun.md): **Critique is on hold: Directions overview changed. Rewrite it, or send it to review as is?**
- It offers **Rewrite it** and **Review as is**, each confirmed in place. Its title opens it.
- It is counted in the top line. A document on hold is not asked of its reviewers.

### Your briefs

- No heading; right after the rows that ask for your review. A brief is a document outside any set with a review router to hand it to.
- A brief you own that is not finished yet reads **Your brief: gift messages on orders · Finish it to start the loop (next: Directions)**, its name opening it.
- The stage named is the one after **Brief** in the router's declared loop (see [Loop stages](loop-stages.md)). Other people's drafts and a set's drafts are never listed.
- A finished brief that started nothing reads **Nothing started** with one sentence: the reason and what to do (see [Nothing started after a hand-off](errors/handoff-started-nothing.md)). Earlier releases read **<router> ran and started no agent**.
- It offers **See what happened** (the brief's Routing details) and **Send on again** (earlier **Hand again**). That finishes it again so the router is told again; it needs the same permission as Finish (the person who owns it).

### Late verdict changes

- No heading; after your briefs. A reviewer of an input changed their verdict after the document written from it was started, so that document does not see it.
- The owner of that document and the owner of the input are asked: **_reviewer B_ changed their verdict to request changes after Critique: gift messages was started**.
- It offers **Send on** to the document's owner, when its agent can be sent to now. Its title opens the document. Each counts in the top line.
- See [Late verdict notes](late-notes.md#a-verdict-changed-late).

### Your projects in progress

- With **Nothing needed from you** beside the heading: your projects (as on the Projects tab) that are in progress and need nothing from you. It used to be called "Moving on without you".
- A feature is yours when you own its brief or a document of its first stage.
- A feature with anything waiting on you is never here: it is in your list above. Neither is one whose work is all parked or stopped.
- Each row shows the feature (a link to its project), its set name, its stages so far (done and current, never the ones still to come), who it is with, **Nothing for you to do**, and **Open <stage>**.
- **Open <stage>** opens the stage's document in review (its overview), not its first draft.
- A project's card also offers **Mark project done**, the same wrap-up as on its project view, whatever is still open in it. See [Mark project done](park-and-stop-work.md#mark-project-done).

### Features named after their brief

- Work started from a brief is named after the brief (its title without "Brief:") everywhere, in place of its sets' names.
- That covers the row's link, a document's breadcrumb (**Work › gift messages on orders · Directions › …**) and the header of an option set's rail (**gift messages on orders · Directions**).
- The name is the same for everyone who sees the work, including reviewers who cannot open the brief itself. They see the name only; the **Based on** link to the brief is for people who can read it.
- Work with no brief is named after its set. A set name written as a slug (`card-on-file-checkout`) shows as words (**card on file checkout**); search finds it by either form, and the tooltip shows the name as stored. Agent tools such as `list_work` and `get_project` give the stored name.
- The brief is its first stage (**Brief**, with its state, such as **Sent on**; earlier wording **Started Directions**).
- A brief you just finished shows up under Your projects in progress at once, before any set exists, with the brief as its only stage.
- Its line reads **Choosing what starts next…** while its router's run is going, then **Sent on.** while the agent the router started writes, and **Sent on · _stage_ started.** once it has written the first stage (earlier wording: **<router> started <agent>.**). The brief's page and Work row say the same.

### While an agent is at work

On a row under Your projects in progress, the row says so in place of who it is with:

- **Choosing what starts next…** while its router decides: the same words as the document's own state line.
- The feature stays there, on Active and among the open projects, until that run ends, even when every stage so far is done. It is never filed under Finished while its router decides, including the minute after the last verdict, before the router's run starts.
- **The next stage is being written · started 3 min ago** once the router has started another agent, until that agent has written the next document. A subagent's work is named by the agent that started it.
- **Being written · started 3 min ago** while the set's own writer revises it.
- Only the agent's name and when it started are said, never what it will produce.
- A stage whose agent stopped and left drafts it never sent for review, with no agent at work on it now, reads **Written but not sent for review: send it or finish it.** for its owner.
- For anyone else it reads **Written but not sent for review · waiting for <owner>**, never **With <agent>**, and its card drops **Nothing for you to do**.

### Waiting for others

- Documents you gave a verdict on (this version) that are still in review or have changes requested, and ask nothing of you.
- Each row shows the document, its set, **You approved vN** or **You requested changes on vN**, and the other reviewers (**_reviewer C_ requested changes · waiting for _reviewer B_**).
- Reviewers who still owe a verdict are named, share-link guests included (**Gwen (guest)**).
- Once every verdict is in on a routed document, and until its router has acted on the last one, it adds **Then the next step is chosen.** In the minute after the last verdict, before the router starts: **The next step starts in about a minute.**
- Then **Usually next in this loop: Critique.** when its router declares a later stage, never on a row that was sent back (a request for changes always brings it back for a new version).
- While an agent is at work on its set (its router deciding, or the agent it started), the row says that instead of the other reviewers' verdicts, in the same words as Your projects in progress.
- It leaves when the document gets an outcome. What the router starts next arrives in your list as usual.

### No longer needed

- Reviews you still owed when someone stopped their work or wrapped up its project (**Mark project done**), for a week after.
- It comes last and starts folded shut, with its count and the line "Reviews whose work was stopped or marked done. Nothing to do."
- Open it to see each row, which links the document and says **Closed by _name_; your review is no longer needed.** Nothing is asked of you and it is not counted.

### Sort Waiting for me

- The waiting rows are **Newest first**: the one that asked you most recently is on top. That is the time the top line's **Newest:** names.
- "When you were asked" is when you were made a reviewer or the document's latest review event, whichever is later. For a choice or a spot check, it is its own time.
- It is not the row's age, which counts the document's whole wait in review. A reviewer added today to a document waiting six days sorts as asked today.
- **Sort: Newest first ▾** also offers **Oldest first** and **Others waiting on you first**.
- **Others waiting on you first** puts first the rows where someone else waits on you: you are the last reviewer who owes a verdict on the document, or the choice is yours. Within each group, newest first.
- When no row has someone else waiting on you, a quiet line under the control says "Nothing is waiting on you from others".
- Your choice is remembered in this browser (its local storage), not on the server. Another browser starts at Newest first.
- A `sort` in the address (`/d/?tab=waiting&sort=oldest`; `newest`, `oldest`, `others_waiting`) wins for that view only, and changes nothing kept.
- The sort changes only the waiting rows. The top line, the tab's count and the two quieter sections stay as they are (newest first).

### Filter and search

- Filter by issue, agent, repository or loop **label**. The Label filter lists the labels set on documents you can read.
- A search matches titles, set names, issue keys and titles, and the feature a set's work is part of (the name of the brief it started from). So searching for a feature finds every stage of it, stopped ones included.
- A search for an issue key (`PROJ-123`, `owner/repo#12`) opens that issue's view.
- On a phone the filters fold behind a **Filters** button, which shows how many are set, such as **Filters (1)**. The search box stays in view.
- Clearing the search box shows everything again without pressing **Search**.

### What the page remembers

- The index remembers your tab, search and filters while the browser tab is open. The **Work** crumb or **Back** returns you there. A link that names a tab or search shows what it names.
- Each list (every tab) and each project view also remembers its own open rows, folded sections and scroll position, so it looks as you left it whenever you come back.
- **Recently opened by you** lists the last 5 documents you opened. A document of work started from a brief reads with its project first (**Gift messages · Critique**), as the Work rows name it. It is private to you: nobody else sees it, and Wardby keeps your latest 200.
- While something is waiting for you, the page's browser-tab icon carries a gold dot.

### Teams and deleted agents

- Documents a [team](teams.md) you belong to owns, or that were shared with the team, are listed like your own, with the same row actions their pages give you.
- A deleted agent is not named on rows or offered as a filter. Its documents stay with their owner.

## Related

- [The work index](work-index.md)
- [Read a row on the Work page](work-rows-in-the-browser.md)
- [Follow a project's progress](project-view-in-the-browser.md)
- [Park, stop and complete work](park-and-stop-work.md)
- [Late verdict notes](late-notes.md)
- [Page not found (not_found)](errors/not-found.md): an address under `/d/` or `/web/` that is no page
