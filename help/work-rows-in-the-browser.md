---
id: work-rows-in-the-browser
title: Read a row on the Work page - states, badges, waiting age, flags, and row actions (Approve, Open to review, Choose, Park, Stop, Archive)
summary: What a Work row's state, badges, waiting age and flags mean, and the actions a row offers: Approve, Open to review, Choose…, the ⋯ menu, Park and Stop.
audience: operator
tags:
  [
    work index,
    router decided,
    moved on,
    choosing what starts next,
    work row,
    row actions,
    approve,
    open to review,
    choose,
    more actions,
    attach to issue,
    detach,
    archive,
    waiting age,
    overdue,
    parked,
    stopped,
    input changed,
    run failed,
    resume stage,
    spot check,
    review order,
    browser,
  ]
appliesTo: ">=0.12.0"
group: Work and projects
---

# Read a row on the Work page

Each row on the Work page is a set or a document. Its summary says where the work is, its meta line says who has it, and its actions match what the document's own page would offer you. The rules behind it, and the tools that do the same over MCP, are in [The work index](work-index.md).

## Steps

1. Read the row's summary: the state of the set, with **n of m done** beside it while it is still open.
2. Read the meta line: who has the work, people first.
3. Hover a state, a time or a waiting age to see what it counts, or the exact date.
4. Click the ▸ toggle beside the title to show the set's documents.
5. On a document you review, click **Open to review**, or **Approve vN** to approve without a note.
6. For more, open the **⋯** (More actions) menu at the far right of the row.

## What you'll see

| Row summary                                        | What it means                                                                                                                                            |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Working**                                        | Work in progress.                                                                                                                                        |
| **In review** (**In review · 1 of 2 verdicts in**) | One document in review. When it is the set's only one, the row shows its own line.                                                                       |
| **In review · 3 documents**                        | Several documents in review.                                                                                                                             |
| **Choosing A · B**                                 | Waiting for someone to choose between options.                                                                                                           |
| **Working · changes requested**                    | A reviewer asked for changes. **Waiting · changes requested** while reviewers still owe a verdict or the router has not acted, and no agent works on it. |
| **Done · chose B**, **Done**                       | Ended. **Done · carried into Critique** when its loop carried it on; **Done · nothing accepted** when it went through review and nothing was accepted.   |
| **Parked**, **Stopped**                            | A person holds the work. It has no age and is never overdue.                                                                                             |
| **On hold · input changed · waiting for _owner_**  | An input changed after it was written. Its owner decides; its reviewers are not asked.                                                                   |

A report stage, or documents their author finished, read **Done**. On a routed document whose badge reads **In review · n of m verdicts in**, the row reads the same line, so the row and the badge agree. See [Document review states and transitions](document-states.md).

## If it doesn't work

- **Your approval from a row was not recorded**: a newer version was published first. The row says so and links the document, so you can review what changed. See [document_version_conflict](errors/document-version-conflict.md).
- **Resume stage was refused**: it says why in plain words. Nothing failed any more, it was already started again, a coding run cannot be resumed here, or the run was refused (for example, the budget). It is also refused while the work is parked or stopped ([work_parked](errors/work-parked.md)).
- **Attach to issue was refused**: see [issue_not_tracked](errors/issue-not-tracked.md) and [The work index](work-index.md#put-work-on-an-issue).
- **No Park…, Stop…, Unpark or Reopen**: they show only to someone with write access to one of the set's documents.

## Details

### Row actions

A row offers only what the document's own page would offer you, with the same permission rules.

| Action               | Where                                                                   | Who sees it, and what it does                                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Open to review**   | A document in an expanded row                                           | A current reviewer of it, while it is Waiting or has changes requested (anyone else opens it by its title). It opens the Review tab, and is the primary button, before Approve. |
| **Approve v`n`**     | A document in an expanded row                                           | A reviewer asked on that document who has not approved its current version. It approves version `n` only, without a note (its tooltip: "Approve v`n` without a note").          |
| **Choose…**          | A row that is choosing between options                                  | Someone who may choose there. It opens the first undecided option with the choice step open; nothing is chosen on the index.                                                    |
| **Attach to issue…** | The row's **⋯** (More actions) menu, on a row with no issue             | Someone with write access to the documents. It asks for the issue key in a dialog.                                                                                              |
| **Detach**           | The row's **⋯** menu, on a row attached to an issue                     | Someone with write access to the documents. Shown as a destructive action; it asks first in a dialog.                                                                           |
| **Archive**          | The last item of the row's **⋯** menu, on **Active** and **Gone quiet** | The owner of every document in the row, and not while a document is Waiting or the last run failed. It asks first, in the row; **Escape** or **Cancel** keeps the work.         |

- When yours would be the last verdict owed on a routed document, **Approve v`n`** reads **Approve v`n`…**. It opens the document's "You're the last reviewer" step instead, so your note reaches the router with the approval.
- The **⋯** menu is at the far right of each row. Arrow keys, **Home** and **End** move through it, and **Escape** closes it and returns to the button.
- A live update of the row leaves an open menu open, with focus where it was. A click outside, Tab or choosing an item also closes it.
- **Park…**, **Stop…**, **Unpark** and **Reopen** stay on the row. **Park…** and **Stop…** sit at the row's right end, just before the **⋯**, in the same place on every row; **Choose…** and **Mark done** come before them.

### Links and badges inside a row

- On every tab a row's title is a link to its document: a set's first document asking you, else its first document.
- Inside the row, each document's link leads with its feature: "ux1-order-notes · Critique" (the set's name less a trailing repeat of its stage), or the title alone when it already holds the feature. **Waiting for others** links read the same. A project's own view keeps the plain titles.
- Each document's badge is the same label as its page, from one function (the naming table in [Document review states and transitions](document-states.md)).
- The badges: **In review · 1 of 3 verdicts in** on a routed document; **Being written** (**Being revised** after a send-back; earlier wording **With <agent>**) while an agent writes or revises it; **Working** (**Part of <document>** for a draft whose set has moved on); **Waiting**; **Done · Accepted**.
- Also **Done · Declined** (**Not chosen** when another option was chosen), **Finished by author**, and **Done · Replaced** (**Carried forward** for a stage the loop closed and carried into a later one). Its loop label comes last (`Finished by author · QA: Fail`).
- A [status page](pinned-documents.md) is badged **Status** and is not counted. A gate set shows a lock and its tier.
- **n of m done** counts the documents done out of those counted. It is left out while none is.

### What the router last decided

Under a routed set's row, one line says what its router last decided, in the same words as the document's Routing log and from what the run did:

- **Moved on: the Critique is being written.** while the agent the router started writes the next stage, then **Moved on: the Critique is written.** once it has.
- **Sent back: a new version is being written.**
- **Sent on.** when the router started an agent that has written nothing yet (earlier wording: **Sent to the team.**).
- **_router_ starts in about a minute.** in the minute after the last verdict, as the document's Review panel says, then **Choosing what starts next…** while its run is going. Never while a document of the set is on hold, which waits on its owner.
- **Last stage: the project is done. Nothing else will ask you.** when the router started nothing after the loop's last stage, the same words as the document's Routing log.
- **Nothing started after this.** only once that run has ended. It is left out while reviewers still owe a verdict: the row names them.
- **Last stage: the project is done. Nothing else will ask you.** on the last stage of the router's loop.
- **Stopped by <person>.** when a person stopped the work: never said as the router's decision.

The line is about the work and the people. Which agent the router started is in the document's Routing details.

- Once the work is stopped or marked done, the line says who ended it (**Stopped by _name_.**, **Marked done by _name_.**), as the document's Routing log does.
- While the router has started the stage's own writer, which has not written yet, the line, the working strip and the Routing log all say it was sent back, never that the next stage is being written.
- Once the work is stopped or marked done, the line never says the router is deciding, even while its stopped run is still ending: nothing more starts from it.
- Once the router has started an agent, the working line and the document's Routing log both name that agent's stage, even while the router's own run is still ending: neither goes back to "Choosing what starts next…".

### Waiting age

- **Waiting · 3 days** is the age, in working days, of the row's oldest Waiting document, on a row that is itself Waiting (or Choosing).
- On any other row it names the documents it counts, for example **1 waiting · 3 days** on a Working set with one document in review.
- A row past its router's `waitingThresholdDays` is highlighted. Parked and stopped work has no age and is never overdue.
- Under a day the age is left out: the row's last-change time (`1m`) is its one time.
- Hover a state (**In review**, **In review · 2 documents**) to see what it counts, for example "1 in review" or "1 of 2 done · 1 in review".
- Hover any relative time (`16m`, `1d`, a waiting age) to see the exact date and time, in your own locale and time zone. A waiting age's hover gives the date the wait started.
- Relative times keep up while the page is open: `just now` becomes `2m` without a reload, on Work and on document pages. So do "started 3 min ago" in lines such as "loop-critic is writing the next stage", and a row's waiting age when the page stays open past midnight.

### Who has the work

- The meta line leads with who has the work, people first: **Waiting for _owner_ and _reviewer A_** (or **Waiting for _owner_ to choose**), and **Waiting for you** when it waits on you.
- Lists of names read "Waiting for you, _reviewer C_ and _reviewer B_" and "Waiting for _owner_ and _reviewer A_" on every surface.
- **With pm-writer** while its author works on it. When another agent is actually working on it now, such as the critic the router started, it names that one.
- After a send-back: **With pm-writer · changes requested by _reviewer A_**, naming the reviewer who asked.
- The row's own agent is named once, quietly, at the end (**by pm-writer**). So a send-back to it reads **Changes requested by _reviewer A_ · … · by pm-writer**.
- A gate an agent closed reads **Done · Accepted by agent <name>**. Hover or focus the badge for its level and the gate's tier.
- Parked and stopped work waits on no one.

### After a send-back, with reviewers still owing a verdict

- A reviewer who still owes a verdict is still asked. The row stays in their **Waiting for me** and reads **Waiting for your review**.
- Its line says what the others gave: **_reviewer A_ approved · _reviewer C_ requested changes · you're the last reviewer**, or **· waiting for you, _reviewer D_ and _reviewer B_**.
- With a review router, which acts once every verdict is in, the row waits on those reviewers rather than its author: **Waiting for _reviewer A_ and _reviewer B_ · changes requested by _reviewer C_**.
- To _reviewer C_ it reads **Changes requested by you. Waiting for _reviewer A_ and _reviewer B_. When every reviewer has given a verdict, the next step is chosen.**

### On hold

- A document [on hold](hold-and-rerun.md) waits on its owner, not its reviewers (they are not asked): **On hold · input changed · waiting for _owner_** (**· waiting for you** when it is yours).
- It reads the same on the Projects tab and a feature's row.
- A feature with a document of yours on hold is in your list, never under **Your projects in progress**.
- While its agent rewrites it, the row waits on that agent, **Being rewritten**, as the document's badge says. The feature is back under **Your projects in progress** until the run ends.

### Review order

- When one item in **Waiting for me** was written from another one there (the other is one of its inputs), the input is listed first, whatever the sort.
- The later one says **Do this after Directions overview.**, a link to the input.
- Its review panel says the same above the verdict buttons while you still owe a verdict, whenever one of its inputs is still in review, even one you do not review yourself. Only an input you can read is named.
- Only the order and that line change: who is asked and how verdicts count do not.

### Reopened

- A document back in your **Waiting for me** because a person reopened it says so under the row while it asks for your verdict: **Reopened by _name_. Your approval is on v1.**
- The second sentence shows only when you approved an earlier version. The owner and other readers do not get the line, and it goes once you give a verdict on the reopened version.

### Park, stop and done

- **Parked** and **Stopped** rows show the reason.
- A set parked through its issue reads **Parked with PROJ-1**, with the reason, until more work is linked to the issue. A set linked to the issue later, and a document outside a set, show no reason.
- **Park…** (a pause icon and its label) and **Stop…** (a stop icon and its label) each have a tooltip that says what it does, and ask why, in at most 500 characters.
- They, **Unpark** and **Reopen** are for people only. They show only to someone with write access to one of the set's documents; a reviewer with comment access sees none of them.
- Parked work stays in **Active**. **Unpark** (a play icon) lets it run again.
- **Stop…** also stops the runs still going on the work. The dialog says how many, and how many you cannot stop are still running. It moves the work to the **Done** tab (listed with the rest for a day, then under **Stopped**). **Reopen** brings it back.
- **Mark done** (a set's row) ends a set where nothing waits on anyone.
- **Mark project done** (the project view, its Projects row, and its card under Your projects in progress) wraps up the whole project, whatever is still open in it. Finished stages read **Done**, and stages still open read **Stopped**.
- See [Mark project done](park-and-stop-work.md#mark-project-done) and [Park, stop and complete work](park-and-stop-work.md).

### Input changed

- **Input changed** marks a document whose inputs were edited after it was published. It is an amber chip with the number of changed inputs (**Input changed · 2**).
- Click or tap it, or press Enter or Space on it (on a document or a set row), to see which inputs changed: from which version to which, who published them and when. Inputs you cannot read are only counted.
- On a document, the popover ends with **Dismiss flag** (people with write access). It hides the flag without publishing a new version, and comes back if an input changes again.
- A set's popover says to dismiss it on each document instead. See [Flags and Resume stage](resume-stage.md).

### Run failed and spot checks

- **Run failed** marks a set whose latest run ended badly.
- **Resume stage** (people who can execute that agent) starts the same agent again, with the same task and document access. A coding run continues its branch, or starts fresh from what it was started with: see [Flags and Resume stage](resume-stage.md).
- **Spot check** appears under Waiting for me when an agent closed a gate and a person is to look. **Agree** marks it OK. **Reopen** reopens the document, which counts against the agent's record.

## Related

- [The work index](work-index.md)
- [Find work that is waiting for you](work-index-in-the-browser.md)
- [Follow a project's progress](project-view-in-the-browser.md)
- [Park, stop and complete work](park-and-stop-work.md)
- [Flags and Resume stage](resume-stage.md)
