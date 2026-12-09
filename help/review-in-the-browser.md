---
id: review-in-the-browser
title: Approve or request changes in the browser - the Review tab, verdict buttons, notes and changing your verdict
summary: Open the Review tab, approve or request changes on the version shown, add a note, and change your verdict while you still can.
audience: operator
tags:
  [
    documents,
    designs,
    review,
    review tab,
    approve,
    request changes,
    change my verdict,
    your note,
    save note,
    last reviewer,
    show changes since,
    reviewers list,
    your next step,
    browser,
  ]
appliesTo: ">=0.10.0"
group: Documents and review
---

# Approve or request changes on a document

This is the reviewer's side, in the browser. What the review states mean, and the tools that do the same over MCP, are in [Review and approve documents](document-review.md). The owner's side is in [Run a review of your document](manage-a-review-in-the-browser.md).

## Steps

1. Open the document or design. If you still owe a verdict, it opens on the **Review** tab; otherwise click the review status beside the title.
2. Read the version shown. The buttons name it: **Approve vN** and **Request changes on vN**.
3. If you like, type a note in the box labelled "Your note (optional): sent with your verdict".
4. Click **Approve vN**. It is one click, and sends the note box's text with it.
5. Or click **Request changes on vN**. With an empty note box it asks "What needs to change? (the author and the next agent will read it)"; click **Send request for changes**.
6. To add or change your note afterwards, edit it under your verdict and click **Save note**.
7. To change your verdict, give the other one on the same version.

## What you'll see

| On the page                                     | What it means                                                                                                                     |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **Reviewer** in the top bar                     | You are a requested reviewer with comment access, and the document is in review or has changes requested: you can give a verdict. |
| **Waiting · 1 of 3 approved**                   | In review. The count is approvals on the current version.                                                                         |
| **In review · 0 of 3 verdicts in**              | In review, on a document with a review router: it counts verdicts, not approvals.                                                 |
| **In review · changes requested by _name_**     | Every verdict is in on a routed document and one asked for changes. It never reads "all verdicts in".                             |
| **Your review**: "You approved vN"              | Your approval counts. Only **Request changes on vN** is offered.                                                                  |
| **Your review**: "You requested changes on vN"  | A new version comes back to you. Only **Approve vN** is offered.                                                                  |
| **Read only: approved** (or rejected, archived) | The document is locked, for everyone.                                                                                             |
| **Stopped**, with a grey dot                    | The work was stopped. Nothing waits on a verdict.                                                                                 |

## If it doesn't work

- **"vN was published while you were reviewing vM"**: the page could not show the newer version in place (it holds unsaved edits, or a save conflict). It shows what changed since vM; click **Review vN**.
- **Your verdict was refused because a newer version came first**: [document_version_conflict](errors/document-version-conflict.md). The page says so, keeps your typed note, shows what changed and names the new version on the buttons.
- **No verdict buttons on a force-approved document**: a force approval is final. A writer reopens the document for review. See [document_review_state_invalid](errors/document-review-state-invalid.md).
- **You can't act as a reviewer**: you need live access, either comment access or a comment share link that is not revoked or expired. See [document_review_forbidden](errors/document-review-forbidden.md).
- **No buttons on parked, stopped or done work**: nothing is waiting on a verdict (error `work_parked`). A stopped document says who stopped it and why ("Stopped by _name_: _reason_. No one is asked any more.") and its banner links **Reopen project**.
- **The document is locked**: see [document_locked](errors/document-locked.md) and "Request changes on an approved document" below.
- **A line in place of the verdict buttons, about an input that changed**: the document is on hold, and its owner decides first. See the help article _On hold_.

## Details

### Your note

- **Approve vN** sends the note box's text with the approval.
- **Request changes on vN** with text in the box sends that text as the reason at once. That means text typed and not yet saved, never the saved note of an earlier approval.
- With an empty box, it records nothing yet. It opens the "What needs to change?" box in place, which grows to show the whole reason. The reason is optional. **Cancel** or Escape goes back to **Request changes on vN**.
- Once your verdict on the current version is in, the box reads "Add a note to your approval" (or "…to your change request"), with **Save note**.
- **Save note** is greyed out while the box holds the saved note (an empty one included), since there is nothing to save. Saving says "Note saved".
- The saved note is shown under Reviewers and on the verdict in History.
- Text you have not saved shows "Not saved". It stays in the box until you save it, or give the other verdict, which takes it as its note.
- A note saved after a choice's approval keeps its "Chose <option>" start.
- The **Approve** button on a Work row stays one click, without a note.

### The lines under the buttons

- You are offered only the verdict you have not already given on the current version.
- With no verdict yet, one short line each: "Approve: you're fine with this version." and "Request changes: your note goes to the author." On a routed document the second ends "…and on to the next step."
- On a routed document the lines end "When every reviewer has given a verdict, the next step is chosen. A request for changes sends this back for a new version."
- On a draft option of a set (which the loop may still carry with its group), the line is "When every reviewer has given a verdict, the next step is chosen." No send-back is promised.
- Someone who may reject the document reads, once, under **Options** beside **Reject**: "Reject: takes this document out of its set; it stays as a read-only record until someone reopens it." See [Choose between options in a set](choose-an-option-in-the-browser.md).
- In a set with other documents not approved yet, under **Approve**: "Not approved yet in this set: Wireframes (Draft). Approving approves only this document."

### After you give a verdict

- After approving, the card reads **Your review** with "You approved vN". It names the reviewers who have not given a verdict on this version yet ("Waiting for …"). Once everyone has, it says who requested changes ("Every reviewer has given a verdict. … requested changes.").
- After requesting changes, it reads "You requested changes on vN", and says a new version comes back to you.
- On a routed document, while others still owe a verdict, it says who it waits for, without naming what the router will start: "Changes requested by you. Waiting for _reviewer A_ and _reviewer B_. When every reviewer has given a verdict, the next step is chosen."

### When you are the last reviewer on a routed document

- The router starts only once every reviewer has given a verdict, about a minute after the last one. The last reviewer can still add or change a note: "You're the last reviewer. The next step starts in about a minute: add or change your note before then."
- Before that, when your approval would be the last verdict owed, the button reads **Approve: the next stage starts**. It records in one click, with the note box's text.
- A line above it says "You're the last reviewer. Your approval sends this on. Add anything the next step should know first. Requesting changes sends it on too: it comes back for a new version."
- A request for changes in time reads "Sent back: <author> is asked for a new version."
- A stage carried forward shows no verdict buttons. See [Route work from reviews](route-work-from-reviews.md#verdicts-wait-for-every-reviewer).

### Change your verdict

- Give the other verdict on the same version: after approving, **Request changes on vN**; after requesting changes, **Approve vN**. The newer verdict replaces yours, with its own note. Your earlier verdict stays in History.
- One line under your verdict says how long you can still change it: "You can change this until the next stage starts." on a routed document.
- In a set without a router it reads "…until its owner starts the next stage."; outside any set, "You can change this: give the other verdict on this version."
- Once the next stage has started the line is gone, and a change is a late one (below). After a force approval it reads "It can no longer change: the document was force-approved."

### Late notes and late changes

- A note added after the router started does not reach the document it started. The page says so, and marks the note "added after <document> was started" under Reviewers. That document lists it as a late note, which its owner can send on.
- A verdict changed after that is recorded too, but the document already started does not see it. The verdict buttons say so before the change.
- Reviewers then marks it "changed after <document> was started: it does not see the change". It is listed and sent on as a late note, with the owners asked on Waiting for me. See the help article _Late verdict notes_.

### Request changes on an approved document

- A named reviewer can request changes on a document every reviewer approved. The Review tab offers only **Request changes on vN** (no Approve). It moves the document to Changes requested and unlocks it.
- The locked banner gives a named reviewer a **Request changes** button: "Accepted (v5) and locked. **Request changes** to unlock it, or ask someone who can edit it to reopen it."
- The button opens the Review tab's Request changes step. Nothing is recorded until you send it.

### New versions while you review

- The page follows new versions live. A version published while it is open is shown in place, and the verdicts move to it.
- When your last verdict was on an older version vM, the Review tab offers **Show changes since vM**. It opens History on the current version, with what changed since vM. On a design, the boards changed since vM are marked "changed". **Done** returns to the page.
- **vN is new: show what changed** shows under the banner when someone else (an agent included) published a version since your last visit. **show what changed** opens History with the changes from the version you last saw. It is a link: open it in a new tab or share it, and the page opens on that same compare (`?tab=history&compare=1-3`). Versions you published yourself do not count.
- After a reopen, reviewers give their verdict again on the new version.

### Where the page opens

- The page opens on the Review tab for a reviewer whose verdict is live. That is one who still owes a verdict on the current version, or gave one they can still change.
- "Can still change" means on a document in review or sent back, or on an approved one their **Request changes** unlocks while its router's minute runs.
- It also opens on Review after something went wrong or came back, for whoever may act on it: a hand-off that started nothing, a run that failed on it, or a document sent back to its author. A link to its Routing log (`#rv-routing`, from **See what … did** on Work) opens Review there too.
- Everyone else lands on Comments. A link that names a tab (`?tab=history`) wins. With nothing open on Comments but some resolved threads, it says "Nothing open · 1 resolved" with **Show**.

### The Review tab

- It starts with what to do next: give your review, or on a plan option choose it. Then come the plan and management actions you may use.
- **Reviewers** sits right under **Your next step**, above the owner's actions and History.
- In **Your next step**, with no verdict on the current version: "Reopened by <name>. Your approval is on v3." (or "Your request for changes is on v3.") after a reopen; else your last verdict here ("You approved v3."); else a link to your verdict on one of its inputs ("You approved v2 of <input>").
- The same pointer sits under your **No verdict yet** row in Reviewers.

### The Reviewers list

- People still to give a verdict on the current version come first (no verdict yet, or one on an older version that no longer counts). Then those who requested changes, then those who approved.
- A line under the heading counts every verdict on the current version, for example "3 approved · 1 changes requested · 3 waiting".
- A reviewer with no verdict reads **No verdict yet** (**No verdict** once the work is stopped or done, since none is coming).
- More than five shows the first five and **Show all N reviewers**, which opens the rest in place. **Show fewer** folds it again; it stays open while the page updates live.
- A long note shows its first two lines and **more** (**less** closes it).
- Each reviewer's comments on the current version are a link, such as "Left 3 comments on this version". It opens the Comments panel on those threads, "Comments by <name> on this version".
- Past 200 comments it shows the newest 200 and says so, "(the newest 200 of N)". **Show all** goes back.

### The top bar

- The status pill shows the state and the approval count, for example "Waiting · 1 of 3 approved". The version is the badge beside the title. Clicking the status opens the Review tab.
- In a narrow window the pill drops its last parts first, so it never cuts a word in half and the state itself always shows.
- The full line, such as "Waiting · v4 · 1 of 3 reviewers approved", shows on hover and in the Review tab.
- In a set with a stage label whose work holds an earlier stage, such as a Critique of a Brief, the count names the document by it: "0 of 3 reviewers approved this Critique".
- The review state always shows in full ("In review · 0 of 3 verdicts in", "Stopped"), with a grey dot for stopped work; the title gives way first.
- A requested reviewer with comment access sees **Reviewer** where an editor sees the save state, not **Comment only**, while the document is in review or has changes requested.
- A locked document reads **Read only: approved** (or rejected, archived) for everyone.
- **Based on: <brief>** shows in the status row under the top bar when the document's work started from a brief you can read. The brief is also listed first under **Inputs** in the set rail.
- **Moved on to <title> →** (earlier wording: **Next: <title>**) shows in the status row under the top bar, in full (a long name wraps, never cut), when its points went on to a later stage you can read. It links the stage right after it (the one it was carried into, else the first written from it), and stays after a Reopen and after the work has ended, so you can still go on to the next piece. Only with no next stage (an ended brief, the last stage) does the row say the end instead: "Done: nothing more starts from it." (or "Stopped: …", "Ended: …"). A stage stopped by a redo says neither: its lock banner says it is being built again.
- On a brief, **Moved on to <title> →** links the stage its project is at now (the first stage it started, followed to the newest), and updates live. While an agent is still writing a stage, it names nothing in it until a document goes to review. It never links a stopped stage, and once the project has ended (done, stopped or both) a brief shows the end phrase in its place.
- Your initials at the right end open the account menu: who is signed in, and **Sign out**.

### Help on the page

- **Help** sits at the end of the top bar's page actions, and beside the state on the Review tab. It opens the matching help article (from the Review tab, [Review and approve documents](document-review.md)) in a new browser tab.
- Every article is at `/web/help/<id>` on your Wardby address. It needs no sign-in, and shows only the help that ships with this release.
- **Help** in a help page's top line opens `/web/help/`: every article in groups, with a search box.
- `/web/help/errors/` lists every error code's article. An address under `/web/help/` that is no article shows the help's "not found" page, with the search box. Any other address that is no page shows **Page not found** (error code `not_found`).

### In the desktop Viewer

The Documents tab of the desktop Viewer lists each document's state as a chip.

## Related

- [Review and approve documents](document-review.md)
- [Run a review of your document](manage-a-review-in-the-browser.md)
- [Choose between options in a set](choose-an-option-in-the-browser.md)
- [Route work from reviews](route-work-from-reviews.md)
- [Documents](documents.md)
