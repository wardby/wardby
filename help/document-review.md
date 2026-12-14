---
id: document-review
title: Review and approve documents and designs - states, reviewers, force approve, lock and wait_for_review
summary: Submit a document or design for review by named people or comment-link guests, collect approvals, force approve with a note, lock approved versions, and make an agent session wait for approval.
audience: operator
tags:
  [
    documents,
    request changes,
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
    wait_for_review,
    force approve,
    approve without waiting,
    change my verdict,
    stage,
    reviewNote,
    publish_version,
    archive,
    unarchive,
    archive_document,
    archiveBlocked,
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
- **Owner**: submits, changes the reviewer list, names the final approver, archives, and can force approve a document in no set.
- **Final approver** (optional, one person): can force approve; gives verdicts only if also listed as a reviewer.
- **Writers** (write access) reopen an approved document in no set for review (in a set, see [Documents in a set](#documents-in-a-set)): that creates a new version, a copy of the approved one, and puts it in review. Anyone else, a guest included, is told in the Review tab to ask someone who can edit it.

Reviewers act only with live access: a member needs at least comment access, and a guest needs a comment share link that is not revoked or expired. A reviewer who loses access cannot act; they stay listed until the owner removes them, and a force approval covers them.

## Approving

A reviewer approves or requests changes on the version the page shows; the buttons name it (**Approve vN**, **Request changes on vN…**). Approve takes an optional note. Request changes asks for the reason first: **Request changes on vN…** opens a step with a required **What needs to change** box (a note already typed starts it), and its **Request changes** button stays off until a reason is typed. The writer gets the reason with the comments. **Change my verdict** (its tooltip names the verdict it gives, for example "Change my verdict: request changes on vN…") asks the same way. The page follows new versions live, so a version published while it is open is shown in place and the verdicts move to it. When the reviewer's last verdict was on an older version vM, the Review tab also offers **Show changes since vM**: it opens History on the current version with what changed since vM (on a design, the boards changed since vM are marked "changed"), and **Done** returns to the page.

When the page cannot show a newer version in place (it holds unsaved edits, or a save conflict), it says "vN was published while you were reviewing vM" and offers a **Review vN** button instead of the verdicts; it shows what changed since vM. If a newer version is published just before a verdict reaches the server, the verdict is refused (`document_version_conflict`): the page says so, keeps the typed note, shows what changed and names the new version on the buttons.

A reviewer is offered only the verdict they have not already given on the current version. With no verdict yet, they see **Approve vN** and **Request changes on vN…**. After approving, they see "You approved vN" and only **Request changes on vN…**; after requesting changes, "You requested changes on vN" and only **Approve vN**. Giving the same verdict again (for example `review_document` with `approve` twice) changes nothing: no event is recorded and a new note sent with it is not stored. After a reopen, reviewers give their verdict again on the new version.

A named reviewer can also request changes on a document every reviewer approved: the Review tab offers only **Request changes on vN…** (no Approve). It moves the document to Changes requested and unlocks it, so a new version can be published. A force approval is final: reviewers are offered no verdict on it, `review_document` is refused with `document_review_state_invalid`, and a writer reopens the document for review.

**Force approve**: while the document is in review or has changes requested, the owner or the final approver approves the current version over missing verdicts and requested changes. A note is required, and the history records who was overridden.

## Documents in a set

A document in a set (a plan, an option set, or a stage of a project) follows its stage. The banner shows the stage's one label, for example "In review · 1 of 2 approved · waiting for Lee", "Approved · feature-router is choosing what comes next", or "Moved on · to Critique". Markers such as a failed run or a parked project add to the label; a detail line may follow.

A document in no set shows the same label as its Work card, for example "In review · 1 of 3 approved · waiting for Lee", "Approved · no next step", or "Approved without waiting by Dana (Lee skipped) · no next step". Its actions are its own: the rest of this section applies to documents in a set.

The actions follow the stage, and the server refuses any action the page does not offer (`document_review_state_invalid`):

- A reviewer who already gave a verdict is offered **Change my verdict**: one button that gives the other verdict. On an approved document they are never offered a fresh Request changes, and nobody is told to ask someone to reopen it. Changing an approval after the stage moved on puts the document back to Changes requested.
- When a reviewer asks for changes, the document goes back for the next version at once: the router has it, a reviewer who had not answered is offered nothing on this version and reviews the next one, and only the reviewer who asked may change their verdict until the next version starts.
- **Approve without waiting** is force approve in a set. Only the final approver may use it, while the document is in review. The owner does not force approve a document in a set: name the owner as final approver if they should be able to. Afterwards the stage reads "Approved without waiting by Dana (Priya skipped)", naming who approved and the reviewers who had not answered.
- **Reopen for review** is the owner's, once the stage is done: moved on, the project's last stage, or ended by a person. A set outside any project is done once approved. A rejected document comes back the same way.
- While a new version is being written, or after a person ended the stage, reviewers are offered no verdict.

A document in no set keeps the rules above.

## Archive

The owner archives a document from the Review tab (**Archive**, then confirm) or with `archive_document`. An archived document is locked and leaves the document lists and the work index's other views (a set's row no longer lists it); the work index's **Archived** view lists it, with **Unarchive** for its owner. Comments stay open. If it was out for review, its reviewers no longer owe a verdict: it leaves their **Waiting for me**, and their verdicts and the review history stay. An archived document cannot be chosen: unarchive it first.

**Unarchive** (on the Review tab, the locked banner, or the work index's **Archived** view) is always allowed and returns the document to the state it had before, reviewers included.

In a project, a stage keeps the documents it needs. Archive is refused with `document_archive_blocked` (HTTP 409) for:

- **the stage's current document**: the one document a single stage counts, or an options stage's overview (a set handed to a router, which is reviewed document by document, has no one current document, so its documents archive as outside projects);
- **the chosen option** of an options stage;
- **an option while choosing**: any option, while the overview is approved and no option is chosen yet.

Everything else can be archived, such as an option that was not chosen or an earlier draft. The Review tab shows **Archive** disabled with the reason, `get_document` returns `archiveBlocked` (`current`, `chosen` or `choosing`), and the work index offers no Archive on the row. Outside projects (a set of its own, or a document in no set) every document you own can be archived.

## Reject

A document of a set, a [plan](plan-documents.md) or a set made by a native agent (`doc_create` with `set`), can be **rejected** instead of approved, for example a design option nobody chose. The owner, the final approver or a named member reviewer chooses **Reject** in the Review tab (or calls `reject_document`) and gives a note, such as "Option B was chosen". The document becomes Rejected:

- A plan document or an option is read-only, like an approved document. Comments stay open.
- A plan document or an option leaves the set: it no longer counts toward the set's approval, and a plan's builder never gets it. The page's **Parts of this feature** (help article `parts-of-this-feature`, Wardby 0.12.0 and later) list still shows it, struck through and last, as "Rejected".
- Rejecting the last document the set was waiting for approves the set, the same as an approval does (for a plan with `onApproved: "build"`, ticket 1 starts).
- A later planner run does not change a plan's rejected document or bring it back.
- Any other rejected document (a stage's single document, say) stays in its set and goes back for a redo: its stage reads **Changes asked**, and its writer writes the next version into it, which goes back to review.

### Choose this option

When a plan offers alternatives, such as `option-a/`, `option-b/` and `option-c/`, **Choose this option** on the chosen option's Review tab does the approve and the rejects in one step. It lists the plan's other documents that are still undecided or approved, with the ones named like the chosen option ticked (`option-b/` and `option-c/` beside `option-a/`) and anything else, such as shared screens, unticked. Untick or tick any of them, add a note if you like, and confirm: the chosen option gets your approval (you must be one of its reviewers; an already approved option stays as it is) and each ticked document is rejected, both with the note "Chose option-a/" followed by your note. Your note is kept with the chosen option too, so the agents that read it next and a review router see it. A sentence under the list says exactly what confirming does, and whether the plan is then ready to build. Everything happens together or not at all: if one document can't be rejected (you can't see it, or it isn't in this plan), nothing changes. Agents use `choose_plan_option`.

You can also start from the plan: each set of options in the page's **Parts of this feature** list has its own **Pick** button (**Pick an option**, or **Pick a layout** for `layout-a/`, `layout-b/`). It asks "Which layout should be built?", lists that set's alternatives (the planner names them `<set>-<letter>-<slug>`; shared parts such as `screens/` are not offered, and other sets are untouched), and then shows the same step for the one you pick. After confirming, the list says what was rejected and what the plan still waits for. Each set's button is shown while at least two of its alternatives are still open.

### Sets made by native agents

A native agent's documents can form a **set**: one piece of work, such as a concept, its epic, wireframes and stories. An agent starts one with `doc_create` `set` (a name), and anything it or another agent makes while working on a document of the set joins it (see [Documents from native agents](native-agent-documents.md)). Each document of the set is reviewed on its own: approving the epic approves only the epic. A person makes or joins a set from an MCP client with `create_document` `set` or `add_to_set`, and takes a document out with `remove_from_set` (help article `document-sets`); everything below applies to those sets too.

Inside a set, documents with option labels of one family (`wireframes-a`, `wireframes-b`; labels with no family, such as `go` and `stop`, are one group) are **alternatives** to choose between, as a plan's options are. Every page of the set shows the same list, headed by the set's name and "2 of 5 approved": each group of alternatives with its own **Pick** button (**Pick wireframes**, asking "Which wireframes should be kept?"), and the set's other documents under **Other documents**. **Choose this option** on an alternative's Review tab rejects only the other alternatives of its group, never the set's other documents ([`document_choice_not_alternative`](errors/document-choice-not-alternative.md) otherwise). There is nothing to build: after a choice the page says, for example, "You chose wireframes-b. Rejected: wireframes-a.", plus what still waits for approval. A rejected alternative stays listed, struck through, last. On a router's options stage the choice works differently: reviewers approve the overview, the project's owner then chooses one option with `choose_plan_option`, the choice is stored on the stage and nothing is rejected (search help for "router stage list" (article `router-stage-list`, Wardby 0.12.0 and later)).

Under the set's documents, **Inputs · not counted** lists what the set's work was based on: the documents outside the set that its open documents link to by page path (`[Brief](/d/<id>)` in Markdown, or a board's `href`), with their review state. Only inputs you can read are listed (a share-link guest sees none), at most 20. A document of the set is never one of its inputs, even after it leaves the set (a rejected alternative the concept page still links stays in the set's list, struck through). Inputs are never counted toward the set's approval, never offered by **Pick**, and never block it: they are not members. They are worked out from each document's current version, so removing a link removes the input. An input opened from the list, or from a link to it in a set document's text, keeps the set's list: the input is marked under **Inputs · not counted**, and the list is read-only there (no **Pick**, and approving the input approves only the input). The page's address carries the set as `?set=<id>`; on a document the set does not link, or for someone who cannot read the set, it shows no list.

When you can approve a document of a set while others in it are not approved yet, the Review tab says so under **Approve**, for example "Not approved yet in this set: Wireframes (Being written). Approving approves only this document." Each document's state uses the same words as everywhere else: Being written, Being revised, In review, Changes asked, Approved, Option, Chosen, Not chosen, Content, Archived, or Removed for one taken out of a plan.

The top bar shows the review status beside the title; clicking it opens the Review tab. A page opens on Review when you owe a verdict on the current version, or when you own it and changes were asked or the writer's run failed (an address with `?tab=review` always does); otherwise it opens on its usual tab. The Review tab runs in this order:

1. What to do next, while it waits on you: give your review, or on a plan option choose it. The card has one filled button (for example **Approve v3**); the other verdict is outlined. **ⓘ What each does** folds an explanation of the buttons. Once your verdict on the current version is given and it waits on someone else, the card says **Waiting** with who it waits for (the same people as Waiting for me), then your verdict and **Change my verdict**.
2. The state's words.
3. **Reviewers**: those who still owe a verdict on this version first, then the rest. Five show; **Show all** lists everyone.
4. **History**, then **Routing**.
5. The other actions you may use: Plan, **Owner actions** and Manage. Owner actions puts the project's everyday actions (**Park…**, **Unpark**, **Change date…**, **Reopen project**) on one row and the ones that end the project (**Mark project done…**, and **Stop…** in red) on the next, each with its icon beside its words, with its own **ⓘ What each does**.

Your browser remembers whether each **ⓘ What each does** is open. Choose, Reject, Force approve, editing reviewers, Reopen, Archive, Park, Mark project done and Stop each ask you to confirm first, so no single click reopens, rejects, archives or ends anything. After a choice, the page says what it rejected and what the plan still waits for.

A writer reopens a rejected document for review to bring it back into its set: like reopening an approved one, it starts a new version and every reviewer gives their verdict again. A plan's own `plan.md`, and a document that is not part of a plan or a set, cannot be rejected ([`document_reject_not_plan_document`](errors/document-reject-not-plan-document.md)).

## The lock

An approved, rejected or archived document takes no new version by any route: the editor, board saves, `publish_version`, restore, and agent edits are refused with [`document_locked`](errors/document-locked.md), and threads cannot be sent to the agent. Comments stay open in every state.

A locked document or design page shows a banner at the top saying why it can't be edited, for example "Approved (v5). It's locked, so it can't be edited or sent to <agent>." (the agent is named only when the document is linked to one). A viewer who can undo the lock gets a button in the banner: **Reopen for review** opens the Review tab's confirm step (nothing is reopened until you confirm), and on an archived document the owner gets **Unarchive**. Anyone else is told to ask someone who can edit it to reopen it (for an archived one, to ask its owner to unarchive it). The banner shows from page load and follows the state live. A page that is open when the document is approved, rejected or archived becomes read-only in place, with no reload, and shows the banner; comments still work. To change an approved document, a writer **reopens** it: Reopen for review creates a new version (a copy of the approved one) and puts it in review, with every reviewer waiting again; the approved version stays in History as the approved record. The writer then publishes changes and the reviewers approve again. Open pages move to the new version. Edits not yet saved when the lock lands are kept: while locked the page says so ("Read only: approved · unsaved changes"), and after a reopen they show as "Unsaved changes" and are saved with your next edit, never on a timer. A Markdown page becomes editable again in place; a design page that was opened read-only must be reloaded to edit it. An agent edit that finishes after approval is not applied; its threads get a reply naming the branch that holds it.

**Read only** is a separate switch: it keeps people from editing a document on its page while agents still publish, and it never changes the review state. See Read-only documents (help article `read-only-documents`).

## The page and the Viewer

Every document and design page shows a banner with the state and the approval count (for example "In review · 1 of 3 approved · waiting for Lee") and a **Review** tab with the reviewers, their verdicts, the history, and the actions you may take: Start review, Edit reviewers, Approve, Request changes, Force approve, Reopen for review, Archive, Unarchive. The Documents tab of the desktop Viewer lists each document's state as a chip.

### Choose the reviewers on the page

**Start review** (on a draft) and **Edit reviewers** (in review or changes requested) open the same picker:

- It lists the members with access to this document and the guests of its live comment links who gave a name ("(guest)"). Type in **Find people** to filter by name.
- For someone without access, **Create comment link** makes a comment share link (default expiry). It is shown once: copy it and send it. **Share** in the top bar makes the same kind of link in one click. After they open it and give a name, **Refresh list** lists them.
- **Submit for review** (or **Save reviewers**) confirms the list; you may also pick a final approver.

## MCP tools

| Tool                     | Who                                                                     | Does                                                                                                                                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `submit_for_review`      | owner                                                                   | `reviewers` (principal ids and/or `guest:<id>`, 1 to 50), optional `finalApproverId`, optional `note` (stored redacted on the submit event); draft to in review, or replaces the list while in review or changes requested |
| `review_document`        | a named reviewer                                                        | `verdict` `approve` or `request_changes`, `versionNumber` (required), `note` (optional for `approve`, required for `request_changes`)                                                                                      |
| `force_approve_document` | owner or final approver                                                 | `note` required; the result lists `overridden`                                                                                                                                                                             |
| `reject_document`        | owner, final approver or a named member reviewer                        | a plan document (never `plan.md`) to rejected and out of the plan; `note` required                                                                                                                                         |
| `choose_plan_option`     | a named reviewer of the chosen option, with reject rights on the others | `documentId` (the chosen option), `versionNumber`, `reject` (ids of other documents of the same plan), optional `note`; approves the one and rejects the others in one transaction                                         |
| `reopen_document`        | writers                                                                 | approved or rejected to in review on a new version, a copy of the current one; `currentVersion` in the result is the new version's number                                                                                  |
| `archive_document`       | owner                                                                   | `archived: true` or `false`                                                                                                                                                                                                |
| `wait_for_review`        | `documents:read`                                                        | waits until the state differs from `state`, someone else comments, or `timeoutSeconds` (default 300, at most 600) passes; returns `changed` and `reason`                                                                   |

`get_document` and `list_documents` include `reviewState`; `get_document` also returns the reviewers, the final approver and the last 20 review events. Only the owner gets the ids of people: each reviewer's `ref`, each event's `actorRef`, `finalApproverId`, and `reviewCandidates` (the people and guests that can be named); everyone else gets names and verdicts. Names and review notes come back only in `reviewText`, wrapped as untrusted tool output. Review notes are stored with the linked agent's secret values redacted.

## Make an agent session wait for approval

1. `create_document` with the plan.
2. `submit_for_review` with the reviewers.
3. `create_share_link` (comment) if reviewers have no account, and send them the link; once they have opened it and given a name, they appear in `reviewCandidates`.
4. `wait_for_review` with the state you saw (`in_review`). It returns `changed` (whether the state differs) and `reason`: `state` (the review state changed), `comment` (someone other than you started a thread or replied, including an agent's reply) or `timeout`. On `comment`, read the threads with `list_comment_threads`, reply, and wait again with the same state; on `timeout`, call it again. Many MCP clients give up on a request after 60 seconds, so pass `timeoutSeconds` of 50 or less and loop while `changed` is `false`.
5. On `changes_requested`: read the notes (`get_document`) and threads (`list_comment_threads`), revise with `publish_version` (`baseNumber`: the version you read), reply to or resolve the threads, and wait again.
6. On `approved`: continue, citing the approved version number.

## Errors

- `document_archive_blocked` (409): a project's stage still needs the document (its current document, the chosen option, or an option while choosing); help article `errors/document-archive-blocked`.
- [`document_locked`](errors/document-locked.md) (409): approved, rejected or archived.
- [`document_reject_not_plan_document`](errors/document-reject-not-plan-document.md) (409): Reject on `plan.md`, or on a document that is not part of a plan.
- [`document_review_forbidden`](errors/document-review-forbidden.md) (403): not a reviewer, not the owner or final approver, or a reopen without write access.
- [`document_review_state_invalid`](errors/document-review-state-invalid.md) (409): the action does not fit the current state or its input.
- [`document_version_conflict`](errors/document-version-conflict.md) (409): a newer version was published before the verdict.

## Related

[Documents](documents.md) · [Designs](designs.md) · [Share links](document-share-links.md) · [Comment threads and agents](comment-threads-and-agents.md) · [Plan documents](plan-documents.md) · [Documents from native agents](native-agent-documents.md) · [Route work from reviews](route-work-from-reviews.md)
