---
id: manage-a-review-in-the-browser
title: Run a review in the browser - start review, choose reviewers, owner actions, force approve, reopen and the locked banner
summary: Start a review of your document or design, pick its reviewers, follow it to an outcome, and reopen or archive it, from the Review tab.
audience: operator
tags:
  [
    documents,
    designs,
    review,
    start review,
    submit for review,
    add reviewers,
    edit reviewers,
    comment link,
    owner actions,
    force approve,
    mark finished,
    mark replaced,
    reopen for review,
    unarchive,
    locked banner,
    explanations,
    info button,
    what it does,
    browser,
  ]
appliesTo: ">=0.10.0"
group: Documents and review
---

# Run a review of your document

This is the owner's side, in the browser. What the states mean, and the tools that do the same over MCP, are in [Review and approve documents](document-review.md). A reviewer's side is in [Approve or request changes on a document](review-in-the-browser.md).

## Steps

1. Open the document or design and its **Review** tab. On a draft, click **Start review**; on a finished document, **Submit for review**.
2. In the picker, tick the reviewers. Type in **Find people** to filter by name.
3. For someone without access, click **Create comment link**, copy the link and send it. Once they open it and give a name, click **Refresh list**.
4. If you like, pick a final approver. Then click **Submit for review**.
5. Follow the verdicts under **Reviewers**. To change who is asked, click **Edit reviewers**.
6. To approve over missing verdicts, click **Force approve** and write a note.
7. To change an approved document, click **Reopen for review**, then **Reopen**.

## What you'll see

The banner and the badge read one of these, then any loop label (`Finished by author · QA: Fail`):

| Label                                   | What it means                                                                                                  |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Working**                             | A draft: not in review. Publishing a new version of a finished document puts it back here.                     |
| **Waiting**                             | In review: waiting for the reviewers' verdicts.                                                                |
| **In review · 1 of 3 verdicts in**      | In review, on a document with a review router. It counts verdicts, then reads **In review · all verdicts in**. |
| **Approved**                            | Approved; its reviewers can still change their verdicts until the next stage starts.                           |
| **Done · Accepted**                     | Approved, and locked.                                                                                          |
| **Done · Declined** (or **Not chosen**) | Rejected, and out of its set. **Not chosen** when another option was chosen.                                   |
| **Finished by author**                  | You marked it finished. Nothing waits on it.                                                                   |
| **Done · Replaced by …**                | Closed as replaced by a newer document. After a stage close, **Carried into …**.                               |
| **Archived**                            | Set aside by you, and locked.                                                                                  |

On a routed document, the Review tab's panel also says in one sentence who is still owed and what starts then. The full table is in the help article _Document review states and transitions_.

## If it doesn't work

- **No Start review, reviewer edits, Force approve or Reject**: the work is parked, stopped or done, so nothing is waiting on a verdict. See the error article for `work_parked`.
- **A button you expected is missing**: the Review tab offers an action only where the server allows it. See [document_review_forbidden](errors/document-review-forbidden.md) and [document_review_state_invalid](errors/document-review-state-invalid.md).
- **Edits are refused on an approved, rejected or archived document**: it is locked. See [document_locked](errors/document-locked.md) and "The locked banner" below.
- **The document is on hold**: an input changed after it was written. Use **Rewrite it** or **Review as is**. See the help article _On hold_.

## Details

### The reviewer picker

- **Start review** (on a draft), **Submit for review** (on a finished document) and **Edit reviewers** (in review or changes requested) open the same picker.
- A finished document is reviewed as it is, on its current version. From then on it goes through review: it can't be marked Finished by author again.
- It lists the members with access to this document, and the guests of its live comment links who gave a name ("(guest)").
- **Create comment link** makes a comment share link with the default expiry. It is shown once: copy it and send it.
- **Share** in the top bar makes the same kind of link in one click.
- **Submit for review** (or **Save reviewers**) confirms the list. You may also pick a final approver.

### Owner actions

- The owner's actions are under **Owner actions**. The everyday ones come first, as one row of buttons (Edit reviewers, Mark finished, Mark replaced by…), each with its own **ⓘ**.
- Then come **Reopen for review**, **Force approve**, **Archive** and **Make this set a gate**, each with its own **ⓘ** for one line on what it does.
- Choose, Reject, Force approve, editing reviewers, Reopen and Archive each ask you to confirm first. No single click reopens, rejects or archives anything.
- Parking work, which only sets it aside, is on the Work page's rows.

### What each owner action says

- **Edit reviewers**: "Changes who is asked. People you add are asked for a verdict on the current version; people you remove are not asked any more."
- **Mark replaced by…**: "Closes it as replaced by a newer document: its reviewers are not asked any more and it becomes a read-only record."
- **Force approve**: "Approves the current version now, over the reviewers who have not approved; needs a note. No one else is asked." On a routed document, "Then the next step is chosen." follows.
- **Stop the work…**, on a finished brief whose router already started an agent: "Stops the runs <router> started from this brief that are still going and that you may stop, then <router>'s own run. Nothing starts again by itself; the brief stays finished." See the help article _Finish and replace documents_.

### The ⓘ explanations

- Each button on the Review tab that has an explanation has its own **ⓘ** right after it; the verdict buttons' row has one for all its lines. Press it to show the line under the button; press it again to hide it.
- Every explanation starts folded, the ones for Reject, Force approve, Reopen for review and the router's too. Those weighty actions say their warning as the first line of their confirm step, before anything happens.
- What you open stays open on the next page, in this browser only.
- Lines about the document's situation (you are the last reviewer, a hold, late notes, until when Reject stays) are not explanations: they always show.

### Mark finished and Mark replaced by…

- **Mark finished** is for the owner, on a draft outside a gate, a plan and a status page. A confirm step takes an optional note, then the document is **Finished by author**.
- Nothing waits on a finished document, and it is not locked. Publishing a new version puts it back to **Working**.
- On a document with a review router, finishing hands it to the router. The draft card says so and leads with **Finish and send on**, also a button in the top bar.
- The finish step is headed and confirmed with the same name. The finished card shows what the router started. See [Route work from reviews](route-work-from-reviews.md).
- **Mark replaced by…**: pick a newer document of the same set, or paste a document link or id. The document becomes **Done · Replaced by** that document, with a link. Reopen brings it back.

### Flags, hold and loop controls

- **Input changed** (the chip, with **Dismiss flag** in its popover's footer) and **Run failed** are shown above the actions. See the help article _Flags and Resume stage_.
- On a document in review whose input changed after it was written, **On hold** takes the place of Input changed. Its owner and writers get **Rewrite it** and **Review as is**; its reviewers get a line in place of the verdict buttons. See the help article _On hold_.
- Under Loop: **Label**, a picker of the labels the document's router declares that fit its state. See the help article _Loop labels_.
- For the person who owns the set, also under Loop: the gate's **tier** (1 to 5, or people only). **Make this set a gate** / **Remove the gate** is the last of the owner actions. See the help article _Gates and status pages_.
- A gate an agent closed reads **Done · Accepted by agent <name>**. Its level and the gate's tier are the badge's tooltip. It never reads as a person's approval, and the History lists the evidence it was decided on.

### The locked banner

- A locked document or design page (approved, rejected or archived) shows a banner at the top saying why it can't be edited. For example: "Approved (v5). It's locked, so it can't be edited or sent to <agent>." The agent is named only when the document is linked to one.
- A viewer who can undo the lock gets a button in the banner. **Reopen for review** opens the Review tab's confirm step; nothing is reopened until you confirm.
- On an archived document, the owner gets **Unarchive**.
- A named reviewer of an approved document gets **Request changes**: see [Approve or request changes on a document](review-in-the-browser.md#request-changes-on-an-approved-document).
- Anyone else is told to ask someone who can edit it to reopen it (for an archived one, to ask its owner to unarchive it).
- The banner shows from page load and follows the state live. A page open when the document is approved, rejected or archived becomes read-only in place, with no reload, and shows the banner. Comments still work.

### Reopen for review

Beside **Reopen for review**, in the banner and under **Owner actions**, one line says what it does, in the confirm step's own words:

- "Starts v6, a copy of v5, back in review."
- "Earlier verdicts no longer count: _reviewer A_ and _reviewer B_ are asked again." (or "No reviewer is asked: add reviewers to have it reviewed.")
- "The team is told at once, and the next step is chosen." on a document with a review router (or "No agent starts.").
- On a replaced document: "<newer document> is not changed; this document is just no longer marked as replaced by it."
- On a carried stage: "<later document> is not changed: its work goes on, and this document is no longer marked as carried into it."

The confirm step lists the same lines. It adds "It goes back into its plan." for a declined plan document, and that the current version stays in History. Nothing changes until you press **Reopen**; **Cancel** closes it.

### Unsaved edits and the lock

- Edits not yet saved when the lock lands are kept. While locked the page says so ("Read only: approved · unsaved changes").
- After a reopen they show as "Unsaved changes", and are saved with your next edit, never on a timer.
- A Markdown page becomes editable again in place. A design page that was opened read-only must be reloaded to edit it.

## Related

- [Review and approve documents](document-review.md)
- [Approve or request changes on a document](review-in-the-browser.md)
- [Choose between options in a set](choose-an-option-in-the-browser.md)
- [Share a document by link](document-share-links.md)
- [Route work from reviews](route-work-from-reviews.md)
