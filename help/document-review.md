---
id: document-review
title: Review and approve documents and designs - states, reviewers, force approve, lock and wait_for_review
summary: Submit a document or design for review by named people or comment-link guests, collect approvals, force approve with a note, lock approved versions, and make an agent session wait for approval.
audience: operator
tags:
  [
    documents,
    designs,
    review,
    approve,
    reviewers,
    inputs,
    set inputs,
    add reviewers,
    start review,
    comment link,
    submit_for_review,
    review_document,
    change my verdict,
    reopen preview,
    what does reopen do,
    wait_for_review,
    force approve,
    reviewNote,
    publish_version,
  ]
appliesTo: ">=0.10.0"
---

# Review and approve documents

A whole [document](documents.md) or [design](designs.md) has a review state. Comment threads keep their own states (open, resolved, outdated; open and outdated threads take replies); the review state is about the document as a whole.

## States

| State             | Meaning                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| Draft             | New and existing documents. Not in review.                                                      |
| In review         | Submitted; waiting for the reviewers' verdicts on the current version.                          |
| Changes requested | A reviewer requested changes on the current version.                                            |
| Approved          | Every reviewer approved the current version, or the owner or final approver forced it. Locked.  |
| Rejected          | A document of a plan that was turned down (see [Reject](#reject)). Locked, and out of the plan. |
| Archived          | Set aside by the owner. Locked. Unarchive returns it to the state it had before.                |

Only verdicts on the **current version** count, so publishing a new version while the document is in review or has changes requested recomputes the state: earlier verdicts show as "on an older version" and nobody has approved yet (changes requested on v3 becomes in review on v4). `publish_version` and a native agent's `doc_publish_version` say so: for a document in review or with changes requested, the result always has `reviewNote`. When the publish made verdicts stop counting it names them, for example "1 approval and 1 change request on v3 no longer count: v4 needs review again."; when nobody approved or asked for changes on the version before (nobody had reviewed it yet, or the only verdicts were on an older version) it says "Nobody has approved or asked for changes on v3 yet: v4 needs review." (a dry run: "v4 would need review.") When the publish is a review action that goes to a [review router](route-work-from-reviews.md) set for the document, the note ends "The review router is told about it." (the router may still skip it, for example a repeat or an action over its start limit). It gives counts and version numbers only, never names or notes. A draft gets no `reviewNote`. The first version published after changes were requested is recorded as the review event **revised** ("published a revision"); later versions in the same round record no event. A version an agent publishes while the document is in review is recorded as **updated** ("published a new version in review"), so a review router can start the next step of a fix round; a person's edits in review record no event. Submitting for review again with the same reviewers, final approver and no note changes nothing and records no event.

## Roles

- **Reviewers**: the people the owner names: members with access to the document, or guests of this document's comment share links who gave a name. Naming a member gives them comment access if they lack it. The owner is a reviewer only if listed.
- **Owner**: submits, changes the reviewer list, names the final approver, archives, and can always force approve.
- **Final approver** (optional, one person): can force approve; gives verdicts only if also listed as a reviewer.
- **Writers** (write access) reopen an approved document for review: that creates a new version, a copy of the approved one, and puts it in review. Anyone else, a guest included, is told in the Review tab to ask someone who can edit it.

Reviewers act only with live access: a member needs at least comment access, and a guest needs a comment share link that is not revoked or expired. A reviewer who loses access cannot act; they stay listed until the owner removes them, and a force approval covers them.

## Approving

A reviewer approves or requests changes on the version the page shows; the buttons name it (**Approve vN**, **Request changes on vN**). The note box is labelled above it, "Your note (optional): sent with your verdict". **Approve vN** is one click and sends the note box's text with it. **Request changes on vN** with text typed in the note box (and not yet saved: never the saved note of an earlier approval) sends that text as the reason at once. With an empty box it records nothing yet: it opens "What needs to change? (the author and the next agent will read it)" in place, a box that grows to show the whole reason, and the request is recorded only on **Send request for changes** (**Cancel** or Escape goes back to **Request changes on vN**; the reason is optional). A note saved after a choice's approval keeps its "Chose <option>" start. The **Approve** button on a Work row stays one click, without a note. The page follows new versions live, so a version published while it is open is shown in place and the verdicts move to it. When the reviewer's last verdict was on an older version vM, the Review tab also offers **Show changes since vM**: it opens History on the current version with what changed since vM (on a design, the boards changed since vM are marked "changed"), and **Done** returns to the page.

When the page cannot show a newer version in place (it holds unsaved edits, or a save conflict), it says "vN was published while you were reviewing vM" and offers a **Review vN** button instead of the verdicts; it shows what changed since vM. If a newer version is published just before a verdict reaches the server, the verdict is refused (`document_version_conflict`): the page says so, keeps the typed note, shows what changed and names the new version on the buttons.

A requested reviewer whose access is comment sees **Reviewer** in the page's top bar (where an editor sees the save state), not **Comment only**, while the document is in review or has changes requested: they can give a verdict. A locked document (approved, rejected or archived) reads **Read only: approved** (or rejected, archived) for everyone. A reviewer is offered only the verdict they have not already given on the current version. With no verdict yet, they see **Approve vN** and **Request changes on vN**, and short quiet lines under them on what each does, one line each: "Approve: you're fine with this version." and "Request changes: your note goes to the author." (on a routed document "…and to <router>."). Someone who may reject the document (a set's document: its owner, final approver or a named member reviewer) reads "Reject: takes this document out of its set; it stays as a read-only record until someone reopens it." once, under **Options** beside **Reject**. In the Reviewers list a reviewer who has not given a verdict yet reads **No verdict yet**. On a routed document the lines end with "When every reviewer has given a verdict, <router> decides what comes next: it may ask the author to revise or carry the points into the next stage." `review_document`'s description says the same. After approving, the Review tab's card reads **Your review** with "You approved vN", the reviewers who have not given a verdict on this version yet ("Waiting for …"), or, once everyone has, who requested changes ("Every reviewer has given a verdict. … requested changes."), and only **Request changes on vN**; after requesting changes, "You requested changes on vN", that a new version comes back to them, and only **Approve vN**. On a document with a [review router](route-work-from-reviews.md), while other reviewers still owe a verdict, it says instead who it waits for and what happens then, without naming what the router will start: "Changes requested by you. Waiting for Sam and Priya. When every reviewer has given a verdict, feature-router decides what comes next." Once your verdict on the current version is in, the note box under it reads "Add a note to your approval" (or "…to your change request") with **Save note** (greyed out while the box holds the saved note, empty included, so there is nothing to save): saving puts the note on that verdict ("Note saved"), shown under Reviewers and on the verdict in History; while the box holds text you have not saved, it says "Not saved", and the text stays there until you save it or give the other verdict, which takes it as its note. Giving the same verdict again (for example `review_document` with `approve` twice) records no event and starts no review router: without a note it changes nothing, with a note it sets that verdict's note (an empty note clears it). A router that has already acted on the verdict is not run again for the note; the next one it runs for the document reads it. A note added after the router started does not reach the document it started: the page says so, marks the note "added after <document> was started" under Reviewers, and that document lists it as a late note, where its owner can send it on (help article `late-notes`). On a routed document, the router starts only once every reviewer has given a verdict, about a minute after the last one, so the last reviewer can still add or change a note ("You're the last reviewer. <router> starts in about a minute: add or change your note before then."). Before that, when your approval would be the last verdict owed, **Approve vN** does not record on click: it opens "You're the last reviewer" in place ("Your approval hands this to <router>. Add anything it should know first."), with the note box and anything you typed, **Approve and hand to <router>** (the note may be empty) and **Cancel**; everyone else's Approve stays one click; see [Route work from reviews](route-work-from-reviews.md#verdicts-wait-for-every-reviewer). After a reopen, reviewers give their verdict again on the new version.

A named reviewer can also request changes on a document every reviewer approved: the Review tab offers only **Request changes on vN** (no Approve). It moves the document to Changes requested and unlocks it, so a new version can be published. A force approval is final: reviewers are offered no verdict on it, `review_document` is refused with `document_review_state_invalid`, and a writer reopens the document for review.

**Force approve**: while the document is in review or has changes requested, the owner or the final approver approves the current version over missing verdicts and requested changes. A note is required, and the history records who was overridden.

### Change my verdict

To change your verdict, give the other one on the same version: after approving, **Request changes on vN** (or `review_document` with `request_changes` and the same `versionNumber`); after requesting changes, **Approve vN** (or `approve`). The newer verdict replaces yours, with its own note; your earlier verdict stays in History. To change only the note, save a new one under your verdict (or give the same verdict again with `note`). On a routed document a verdict changed before the router starts moves its start a minute later; after it started, the change is a new verdict the router hears about. A verdict cannot be changed on a force approved document, and a verdict on an older version counts for nothing until you give one on the current version.

## Reject

A document of a set, a [plan](plan-documents.md) or a set made by a native agent (`doc_create` with `set`), can be **rejected** instead of approved, for example a design option nobody chose. The owner, the final approver or a named member reviewer chooses **Reject** in the Review tab (or calls `reject_document`) and gives a note, such as "Option B was chosen". The document becomes Rejected:

- It is read-only, like an approved document. Comments stay open.
- It leaves the set: it no longer counts toward the set's approval, and a plan's builder never gets it. The rail still lists it, struck through, as "Rejected", under **Out of the plan** (**Out of the set** for a native agent's set).
- Rejecting the last document the set was waiting for approves the set, the same as an approval does (for a plan with `onApproved: "build"`, ticket 1 starts).
- A later planner run does not change a plan's rejected document or bring it back.

### Choose this option

When a plan offers alternatives, such as `option-a/`, `option-b/` and `option-c/`, **Choose this option** on the chosen option's Review tab does the approve and the rejects in one step. It lists the plan's other documents that are still undecided or approved, with the ones named like the chosen option ticked (`option-b/` and `option-c/` beside `option-a/`) and anything else, such as shared screens, unticked. Untick or tick any of them, add a note if you like, and confirm: the chosen option gets your approval (you must be one of its reviewers; an already approved option stays as it is) and each ticked document is rejected, both with the note "Chose option-a/" followed by your note. Your note is kept with the chosen option too, so the agents that read it next and a review router see it. A sentence under the list says exactly what confirming does, and whether the plan is then ready to build. Everything happens together or not at all: if one document can't be rejected (you can't see it, or it isn't in this plan), nothing changes. Agents use `choose_plan_option`.

You can also start from the plan: each set of options in the plan rail has its own **Pick** button (**Pick an option**, or **Pick a layout** for `layout-a/`, `layout-b/`). It asks "Which layout should be built?", lists that set's alternatives (the planner names them `<set>-<letter>-<slug>`; shared parts such as `screens/` are not offered, and other sets are untouched), and then shows the same step for the one you pick. After confirming, the rail says what was rejected and what the plan still waits for. Each set's button is shown while at least two of its alternatives are still open.

### Sets made by native agents

A native agent's documents can form a **set**: one piece of work, such as a concept, its epic, wireframes and stories. An agent starts one with `doc_create` `set` (a name), and anything it or another agent makes while working on a document of the set joins it (see [Documents from native agents](native-agent-documents.md)). Each document of the set is reviewed on its own: approving the epic approves only the epic.

Inside a set, documents with option labels of one family (`wireframes-a`, `wireframes-b`; labels with no family, such as `go` and `stop`, are one group) are **alternatives** to choose between, as a plan's options are. Every page of the set shows the same rail, titled by the set's name ("Coffee Shop Loyalty · 2 of 5 documents approved"; once the set has an outcome other than every document approved, the outcome as its Work row shows it, such as "Closed · 4 of 4 done" or "Finished"): each group of alternatives with its own **Pick** button (**Pick wireframes**, asking "Which wireframes should be kept?"), and the set's other documents under **Documents**. **Choose this option** on an alternative's Review tab rejects only the other alternatives of its group, never the set's other documents ([`document_choice_not_alternative`](errors/document-choice-not-alternative.md) otherwise). There is nothing to build: after a choice the page says, for example, "You chose wireframes-b. Rejected: wireframes-a.", plus what still waits for approval. A rejected alternative is listed under **Out of the set**.

Under the set's documents, **Inputs** lists what the set's work was based on: the documents outside the set that its open documents link to by page path (`[Brief](/d/<id>)` in Markdown, or a board's `href`), with their review state. Only inputs you can read are listed (a share-link guest sees none), at most 20. A document of the set is never one of its inputs, even after it leaves the set (a rejected alternative the concept page still links stays under **Out of the set**). Inputs are never counted toward the set's approval, never offered by **Pick**, and never block it: they are not members. They are worked out from each document's current version, so removing a link removes the input. An input opened from the rail, or from a link to it in a set document's text, keeps the set's rail: the input is marked under **Inputs**, and the rail is read-only there (no **Pick**, and approving the input approves only the input). The page's address carries the set as `?set=<id>`; on a document the set does not link, or for someone who cannot read the set, it shows no rail.

When you can approve a document of a set while others in it are not approved yet, the Review tab says so under **Approve**, for example "Not approved yet in this set: Wireframes (Draft). Approving approves only this document."

The top bar shows the review status beside the title; clicking it opens the Review tab. The Review tab starts with what to do next (give your review, or on a plan option choose it), then the plan and management actions you may use. Choose, Reject, Force approve, editing reviewers, Reopen and Archive each ask you to confirm first, so no single click reopens, rejects or archives anything. After a choice, the page says what it rejected and what the plan still waits for.

A writer reopens a rejected document for review to bring it back into its set: like reopening an approved one, it starts a new version and every reviewer gives their verdict again. A plan's own `plan.md`, and a document that is not part of a plan or a set, cannot be rejected ([`document_reject_not_plan_document`](errors/document-reject-not-plan-document.md)).

## Finished, replaced and the loop's marks on the page

Besides the verdicts, the Review tab offers (only where the server allows it). The owner's are under **Owner actions**: the everyday ones first (Edit reviewers, Mark finished, Mark replaced by…, Reopen for review), then **Force approve**, **Archive** and **Make this set a gate** last, each with one line on what it does.

- **Mark finished** (the owner, on a draft outside a gate, a plan and a status page): a confirm step with an optional note, then the document is **Finished by author**. Nothing waits on it and it is not locked; publishing a new version puts it back to **Working**. On a document with a review router, finishing hands it to the router: the draft card says so and leads with **Finish and hand to <router>** (also a button in the top bar; the finish step is headed and confirmed with the same name), and the finished card shows what the router started (see [Route work from reviews](route-work-from-reviews.md)).
- **Mark replaced by…**: pick a newer document of the same set, or paste a document link or id; the document becomes **Closed · Replaced by** that document, with a link. Reopen brings it back.
- **Input changed** (the chip, with **Dismiss flag** in its popover's footer: see the help article `resume-stage`) and **Run failed** are shown above the actions.
- **Label** (a picker of the labels the document's router declares that fit its state) and, for the person who owns the set, the gate's **tier** (1 to 5, or people only), under Loop; **Make this set a gate** / **Remove the gate** is the last of the owner actions.

The banner and badge read **Working**, **Waiting**, **Closed · Accepted**, **Closed · Declined** (or **Not chosen**), **Finished by author**, **Closed · Replaced by …** (**Carried into …** after a stage close) or **Archived**, then the label (`Finished by author — QA: Fail`). On a document with a review router the label counts verdicts instead: **In review · 1 of 3 verdicts in**, then **In review · all verdicts in**, and the Review tab's panel says in one sentence who is still owed and what starts then (the full table is in the `document-states` help article). The pill, the banner, the set rail, Work rows and `get_document`'s `State:` line always show the same label. A gate an agent closed reads **Closed · Accepted by agent <name>** (its level and the gate's tier are the badge's tooltip), never as a person's approval, and the History lists the evidence it was decided on.

## The lock

An approved, rejected or archived document takes no new version by any route: the editor, board saves, `publish_version`, restore, and agent edits are refused with [`document_locked`](errors/document-locked.md), and threads cannot be sent to the agent. Comments stay open in every state.

A locked document or design page shows a banner at the top saying why it can't be edited, for example "Approved (v5). It's locked, so it can't be edited or sent to <agent>." (the agent is named only when the document is linked to one). A viewer who can undo the lock gets a button in the banner: **Reopen for review** opens the Review tab's confirm step (nothing is reopened until you confirm), and on an archived document the owner gets **Unarchive**. A named reviewer of an approved document is told that their **Request changes** (on the Review tab) unlocks it. Anyone else is told to ask someone who can edit it to reopen it (for an archived one, to ask its owner to unarchive it). The banner shows from page load and follows the state live. A page that is open when the document is approved, rejected or archived becomes read-only in place, with no reload, and shows the banner; comments still work. Beside **Reopen for review** (in the banner and under **Owner actions**) one line says what it does: "Starts v6, a copy of v5, back in Waiting: earlier verdicts no longer count, so every reviewer gives theirs again.", then "<router> is told at once and decides what starts next." on a document with a review router (or "No agent starts."), and on a replaced document "<newer document> is not changed; this document is just no longer marked as replaced by it." The confirm step that **Reopen for review** opens lists the same, as it applies to this document: the new version and the state it goes to, the reviewers by name who are asked again (or that no reviewer is asked), whether its router is told or no agent starts, what happens to a document that replaced or carried it, and that the current version stays in History. Nothing changes until you press **Reopen**; **Cancel** closes it. `reopen_document` with `preview: true` returns the same lines without reopening anything. To change an approved document, a writer **reopens** it: Reopen for review creates a new version (a copy of the approved one) and puts it in review, with every reviewer waiting again; the approved version stays in History as the approved record. The writer then publishes changes and the reviewers approve again. Open pages move to the new version. Edits not yet saved when the lock lands are kept: while locked the page says so ("Read only: approved · unsaved changes"), and after a reopen they show as "Unsaved changes" and are saved with your next edit, never on a timer. A Markdown page becomes editable again in place; a design page that was opened read-only must be reloaded to edit it. An agent edit that finishes after approval is not applied; its threads get a reply naming the branch that holds it.

## The page and the Viewer

If you still owe a verdict on the current version, the page opens on the **Review** tab (a link that names another tab still wins). Every document and design page shows a banner with the state and the approval count (for example "Waiting · v4 · 1 of 3 reviewers approved"; in a set with a stage label whose work holds an earlier stage, such as a Critique of a Brief, the count names the document by it: "0 of 3 reviewers approved this Critique", on the page and in the get_document card) and a **Review** tab with the reviewers, their verdicts (with each reviewer's comments on the current version as a link, "Left 3 comments on this version", that opens the Comments panel on the threads holding those comments, "Comments by <name> on this version"; past 200 comments it shows the newest 200 and says so, "(the newest 200 of N)"; **Show all** goes back), the history, and the actions you may take: Start review, Edit reviewers, Approve, Request changes, Force approve, Reopen for review, Archive, Unarchive, Mark finished, Mark replaced by…. The Documents tab of the desktop Viewer lists each document's state as a chip.

### Choose the reviewers on the page

**Start review** (on a draft), **Submit for review** (on a finished document: it is reviewed as it is, on its current version, and from then on goes through review: it can't be marked Finished by author again) and **Edit reviewers** (in review or changes requested) open the same picker:

- It lists the members with access to this document and the guests of its live comment links who gave a name ("(guest)"). Type in **Find people** to filter by name.
- For someone without access, **Create comment link** makes a comment share link (default expiry). It is shown once: copy it and send it. **Share** in the top bar makes the same kind of link in one click. After they open it and give a name, **Refresh list** lists them.
- **Submit for review** (or **Save reviewers**) confirms the list; you may also pick a final approver.

## MCP tools

| Tool                     | Who                                                                     | Does                                                                                                                                                                                                                                                                           |
| ------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `submit_for_review`      | owner                                                                   | `reviewers` (principal ids and/or `guest:<id>`, 1 to 50), optional `finalApproverId`, optional `note` (stored redacted on the submit event); draft or finished to in review (a finished one on its current version), or replaces the list while in review or changes requested |
| `review_document`        | a named reviewer                                                        | `verdict` `approve` or `request_changes`, `versionNumber` (required), optional `note`                                                                                                                                                                                          |
| `force_approve_document` | owner or final approver                                                 | `note` required; the result lists `overridden`                                                                                                                                                                                                                                 |
| `reject_document`        | owner, final approver or a named member reviewer                        | a plan document (never `plan.md`) to rejected and out of the plan; `note` required                                                                                                                                                                                             |
| `choose_plan_option`     | a named reviewer of the chosen option, with reject rights on the others | `documentId` (the chosen option), `versionNumber`, `reject` (ids of other documents of the same plan), optional `note`; approves the one and rejects the others in one transaction                                                                                             |
| `reopen_document`        | writers                                                                 | approved or rejected to in review on a new version, a copy of the current one; `currentVersion` in the result is the new version's number                                                                                                                                      |
| `archive_document`       | owner                                                                   | `archived: true` or `false`                                                                                                                                                                                                                                                    |
| `wait_for_review`        | `documents:read`                                                        | waits until the state differs from `state`, someone else comments, or `timeoutSeconds` (default 300, at most 600) passes; returns `changed` and `reason`                                                                                                                       |

`get_document` and `list_documents` include `reviewState`; `get_document` and the review tools also return `superState`, `outcome`, `declinedBy`, `replacedBy` (the newer document's id) and `replacedByCarried` (true when a stage close carried the document into it: **Carried into**, said in `reviewText`), the `inputChanged` and `runFailed` flags (ids and versions only) and, for an agent's close, its level and tier. `get_document` also returns the reviewers, the final approver and the last 20 review events. For a document of a writer's set it also returns `set`: the set's documents you can read (ids, review states and versions; the set's name, stage label and titles as `Set` lines in `reviewText`, and each title by id in `set.titlesText`, wrapped as untrusted tool output), so you can open the other documents of the set. Only the owner gets the ids of people: each reviewer's `ref`, each event's `actorRef`, `finalApproverId`, and `reviewCandidates` (the people and guests that can be named); everyone else gets names and verdicts. Names and review notes come back only in `reviewText`, wrapped as untrusted tool output. Review notes are stored with the linked agent's secret values redacted.

## Make an agent session wait for approval

1. `create_document` with the plan.
2. `submit_for_review` with the reviewers.
3. `create_share_link` (comment) if reviewers have no account, and send them the link; once they have opened it and given a name, they appear in `reviewCandidates`.
4. `wait_for_review` with the state you saw (`in_review`). It returns `changed` (whether the state differs) and `reason`: `state` (the review state changed), `comment` (someone other than you started a thread or replied, including an agent's reply) or `timeout`. On `comment`, read the threads with `list_comment_threads`, reply, and wait again with the same state; on `timeout`, call it again. Many MCP clients give up on a request after 60 seconds, so pass `timeoutSeconds` of 50 or less and loop while `changed` is `false`.
5. On `changes_requested`: read the notes (`get_document`) and threads (`list_comment_threads`), revise with `publish_version` (`baseNumber`: the version you read), reply to or resolve the threads, and wait again.
6. On `approved`: continue, citing the approved version number.

## Errors

- [`document_locked`](errors/document-locked.md) (409): approved, rejected or archived.
- [`document_reject_not_plan_document`](errors/document-reject-not-plan-document.md) (409): Reject on `plan.md`, or on a document that is not part of a plan.
- [`document_review_forbidden`](errors/document-review-forbidden.md) (403): not a reviewer, not the owner or final approver, or a reopen without write access.
- [`document_review_state_invalid`](errors/document-review-state-invalid.md) (409): the action does not fit the current state or its input.
- [`document_version_conflict`](errors/document-version-conflict.md) (409): a newer version was published before the verdict.

## Related

[Documents](documents.md) · [Designs](designs.md) · [Share links](document-share-links.md) · [Comment threads and agents](comment-threads-and-agents.md) · [Plan documents](plan-documents.md) · [Documents from native agents](native-agent-documents.md) · [Route work from reviews](route-work-from-reviews.md) · Document states and outcomes (help article `document-loop-states`) · Finish and replace documents (help article `finish-and-replace-documents`) · Gates and status pages (help article `gates-and-status-pages`) · Agent levels and gate tiers (help article `agent-levels-and-gate-tiers`)

See also Document review states and transitions (help article `document-states`): the state diagram, and who can make each transition.
