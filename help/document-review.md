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
    help link,
    based on,
    what changed,
    inputs,
    set inputs,
    add reviewers,
    start review,
    comment link,
    submit_for_review,
    review_document,
    change my verdict,
    review tab,
    request changes on an approved document,
    unlock,
    reopen preview,
    what does reopen do,
    wait_for_review,
    force approve,
    reviewNote,
    publish_version,
  ]
appliesTo: ">=0.10.0"
group: Documents and review
---

# Review and approve documents

A whole [document](documents.md) or [design](designs.md) has a review state. Comment threads keep their own states (open, resolved, outdated; open and outdated threads take replies); the review state is about the document as a whole.

This article holds the rules and the MCP tools. To do it in the browser:

- [Approve or request changes on a document](review-in-the-browser.md): the reviewer's side.
- [Run a review of your document](manage-a-review-in-the-browser.md): the owner's side, from **Start review** to **Reopen for review**.
- [Choose between options in a set](choose-an-option-in-the-browser.md): **Choose this option**, **Pick** and **Reject**.

## States

| State             | Meaning                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| Draft             | New and existing documents. Not in review.                                                      |
| In review         | Submitted; waiting for the reviewers' verdicts on the current version.                          |
| Changes requested | A reviewer requested changes on the current version.                                            |
| Approved          | Every reviewer approved the current version, or the owner or final approver forced it. Locked.  |
| Rejected          | A document of a plan that was turned down (see [Reject](#reject)). Locked, and out of the plan. |
| Archived          | Set aside by the owner. Locked. Unarchive returns it to the state it had before.                |

## New versions during a review

Only verdicts on the **current version** count. Publishing a new version while the document is in review or has changes requested recomputes the state: earlier verdicts show as "on an older version" and nobody has approved yet. Changes requested on v3 becomes in review on v4.

`publish_version` and a native agent's `doc_publish_version` say so. For a document in review or with changes requested, the result always has `reviewNote`:

- When the publish made verdicts stop counting, it names them, for example "1 approval and 1 change request on v3 no longer count: v4 needs review."
- When nobody approved or asked for changes on the version before (nobody had reviewed it yet, or the only verdicts were on an older version), it says "Nobody has approved or asked for changes on v3 yet: v4 needs review." A dry run says "v4 would need review."
- When the publish is a review action that goes to a [review router](route-work-from-reviews.md) set for the document, the note ends "The review router is told about it." The router may still skip it, for example a repeat or an action over its start limit.
- It gives counts and version numbers only, never names or notes. A draft gets no `reviewNote`.

The review history records these events:

- The first version published after changes were requested is the event **revised** ("published a revision"). Later versions in the same round record no event.
- A version an agent publishes while the document is in review is **updated** ("published a new version in review"), so a review router can start the next step of a fix round. A person's edits in review record no event.
- Submitting for review again with the same reviewers, final approver and no note changes nothing and records no event.

## Roles

- **Reviewers**: the people the owner names: members with access to the document, or guests of this document's comment share links who gave a name. Naming a member gives them comment access if they lack it. The owner is a reviewer only if listed.
- **Owner**: submits, changes the reviewer list, names the final approver, archives, and can always force approve.
- **Final approver** (optional, one person): can force approve; gives verdicts only if also listed as a reviewer.
- **Writers** (write access) reopen an approved document for review: that creates a new version, a copy of the approved one, and puts it in review. Anyone else, a guest included, is told in the Review tab to ask someone who can edit it.

Reviewers act only with live access: a member needs at least comment access, and a guest needs a comment share link that is not revoked or expired. A reviewer who loses access cannot act. They stay listed until the owner removes them, and a force approval covers them.

## Approving

A reviewer approves or requests changes on one version, named by `versionNumber` (in the browser, the buttons name it). A reviewer is offered only the verdict they have not already given on the current version. After a reopen, reviewers give their verdict again on the new version.

- **Same verdict again**: giving the same verdict again (for example `review_document` with `approve` twice) records no event and starts no review router. Without a note it changes nothing. With a note it sets that verdict's note; an empty note clears it.
- **Notes and the router**: a router that has already acted on the verdict is not run again for a note. The next one it runs for the document reads it.
- **Request changes on an approved document**: a named reviewer can request changes on a document every reviewer approved. It moves the document to Changes requested and unlocks it, so a new version can be published.
- **Force approval is final**: reviewers are offered no verdict on it, `review_document` is refused with `document_review_state_invalid`, and a writer reopens the document for review.

### Routed documents

On a document with a [review router](route-work-from-reviews.md), the router starts only once every reviewer has given a verdict, about a minute after the last one. The last reviewer can still add or change a note in that minute.

- A request for changes always sends the document back for a new version. It is never carried into the next stage; only a person's **Force approve** overrides it.
- If the next stage already started from an earlier approval, it waits for its owner, who decides to rewrite it or review it as is.
- Once every verdict is in and one asked for changes, the document reads **In review · changes requested by <name>**, never "all verdicts in".
- A stage carried forward takes no verdicts. See [Route work from reviews](route-work-from-reviews.md#verdicts-wait-for-every-reviewer).
- `review_document`'s description says the same as the lines under the browser's verdict buttons.

### Late notes and late verdict changes

- A note added after the router started does not reach the document it started. That document lists it as a late note, where its owner can send it on. See the help article _Late verdict notes_.
- A verdict changed after that (approve to request changes, or back) is recorded too, but the document already started does not see it either. It is listed and sent on as a late note, with the owners asked on Waiting for me.

### Force approve

While the document is in review or has changes requested, the owner or the final approver approves the current version over missing verdicts and requested changes. A note is required, and the history records who was overridden.

**Parked, stopped or done work** offers no Force approve, no **Start review** or reviewer edits, and no Reject: nothing is waiting on a verdict. `force_approve_document`, `submit_for_review` and `reject_document` are refused with `work_parked`. A stopped document says who stopped it and why ("Stopped by _name_: _reason_. No one is asked any more.") and its banner links **Reopen project**.

### Change my verdict

To change your verdict, give the other one on the same version: after approving, `review_document` with `request_changes` and the same `versionNumber`; after requesting changes, `approve`. In the browser, give the other verdict on the Review tab (see [Approve or request changes on a document](review-in-the-browser.md#change-your-verdict)).

- The newer verdict replaces yours, with its own note. Your earlier verdict stays in History.
- To change only the note, save a new one under your verdict, or give the same verdict again with `note`.
- On a routed document, a verdict changed before the router starts moves its start a minute later. After it started, the change is a new verdict the router hears about.
- A verdict cannot be changed on a force approved document. A verdict on an older version counts for nothing until you give one on the current version.
- How long you can still change it is in `review_document`'s result, in `reviewText`, in the same words as the line under your verdict on the page.

## Reject

A document of a set, a [plan](plan-documents.md) or a set made by a native agent (`doc_create` with `set`), can be **rejected** instead of approved, for example a design option nobody chose.

The owner, the final approver or a named member reviewer chooses **Reject** in the Review tab (or calls `reject_document`) and gives a note, such as "Option B was chosen". The document becomes Rejected:

- It is read-only, like an approved document. Comments stay open.
- While its reviewers can still change their verdicts (the minute before the router starts), an approved stage reads **Approved** on its pill, its card, its Work row and every list, with "Approved · you can change this until the next stage starts." (on the loop's last stage: "… for about a minute."), never locked. Once the router starts, it is locked.
- On an approved document of a routed set, Reject is offered only until the next stage starts. Once the next stage started, it is built on this document: reopen it instead. On the loop's last stage there is no next stage: the approval is final, so the page offers no unlock and no "until the next stage starts" text.
- It leaves the set: it no longer counts toward the set's approval, and a plan's builder never gets it. The rail still lists it, struck through, as "Rejected", under **Out of the plan** (**Out of the set** for a native agent's set).
- Rejecting the last document the set was waiting for approves the set, the same as an approval does (for a plan with `onApproved: "build"`, ticket 1 starts).
- A later planner run does not change a plan's rejected document or bring it back.

A writer reopens a rejected document for review to bring it back into its set: like reopening an approved one, it starts a new version and every reviewer gives their verdict again. A plan's own `plan.md`, and a document that is not part of a plan or a set, cannot be rejected ([`document_reject_not_plan_document`](errors/document-reject-not-plan-document.md)).

In the browser, see [Choose between options in a set](choose-an-option-in-the-browser.md).

### Choose this option

When a plan offers alternatives, such as `option-a/`, `option-b/` and `option-c/`, choosing one does the approve and the rejects in one step. Agents use `choose_plan_option`; people use **Choose this option** or **Pick** (see [Choose between options in a set](choose-an-option-in-the-browser.md)).

- The chosen option gets your approval. You must be one of its reviewers; an already approved option stays as it is.
- Each document you name is rejected. Both carry the note "Chose option-a/" followed by your note.
- Your note is kept with the chosen option too, so the agents that read it next and a review router see it.
- Everything happens together or not at all. If one document can't be rejected (you can't see it, or it isn't in this plan), nothing changes.

### Sets made by native agents

A native agent's documents can form a **set**: one piece of work, such as a concept, its epic, wireframes and stories.

An agent starts one with `doc_create` `set` (a name), and anything it or another agent makes while working on a document of the set joins it (see [Documents from native agents](native-agent-documents.md)). Each document of the set is reviewed on its own: approving the epic approves only the epic.

Inside a set, documents with option labels of one family (`wireframes-a`, `wireframes-b`) are **alternatives** to choose between, as a plan's options are. Labels with no family, such as `go` and `stop`, are one group.

- Choosing an alternative rejects only the other alternatives of its group, never the set's other documents ([`document_choice_not_alternative`](errors/document-choice-not-alternative.md) otherwise).
- There is nothing to build. A rejected alternative is listed under **Out of the set**.

**Inputs** are what the set's work was based on:

- First, the document its review router was asked about when it started the set (a brief, or the stage before), whether or not the set links it.
- Then the documents outside the set that its open documents link to by page path (`[Brief](/d/<id>)` in Markdown, or a board's `href`).
- Only inputs you can read are listed (a share-link guest sees none), at most 20.
- A document of the set is never one of its inputs, even after it leaves the set. A rejected alternative the concept page still links stays under **Out of the set**.
- Inputs are never counted toward the set's approval, never offered by **Pick**, and never block it: they are not members.
- The linked ones are worked out from each document's current version, so removing a link removes that input. The one its router started it from stays.

## Labels on the page and in the tools

The banner and badge read **Working**, **Waiting**, **Done · Accepted**, **Done · Declined** (or **Not chosen**), **Finished by author**, **Done · Replaced by …** (**Carried into …** after a stage close) or **Archived**, then the label (`Finished by author · QA: Fail`).

- On a document with a review router the label counts verdicts instead: **In review · 1 of 3 verdicts in**, then **In review · all verdicts in**. The full table is in the help article _Document review states and transitions_.
- The pill, the banner, the set rail, Work rows and `get_document`'s `State:` line always show the same label.
- A gate an agent closed reads **Done · Accepted by agent <name>**, never as a person's approval, and the History lists the evidence it was decided on.
- **Mark finished** makes a document **Finished by author**; **Mark replaced by…** makes it **Done · Replaced by** a newer document. See the help article _Finish and replace documents_.

## The lock

An approved, rejected or archived document takes no new version by any route: the editor, board saves, `publish_version`, restore, and agent edits are refused with [`document_locked`](errors/document-locked.md), and threads cannot be sent to the agent. Comments stay open in every state.

- To change an approved document, a writer **reopens** it. Reopen for review creates a new version (a copy of the approved one) and puts it in review, with every reviewer waiting again.
- The approved version stays in History as the approved record. The writer then publishes changes and the reviewers approve again.
- Open pages move to the new version.
- An agent edit that finishes after approval is not applied. Its threads get a reply naming the branch that holds it.
- `reopen_document` with `preview: true` returns the same lines as the browser's Reopen confirm step, without reopening anything.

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

### What `get_document` returns

- `get_document` and `list_documents` include `reviewState`.
- `get_document` and the review tools also return `superState`, `outcome`, `declinedBy`, `replacedBy` (the newer document's id) and `replacedByCarried` (true when a stage close carried the document into it: **Carried into**, said in `reviewText`).
- They also return the `inputChanged` and `runFailed` flags (ids and versions only) and, for an agent's close, its level and tier.
- `get_document` also returns the reviewers, the final approver and the last 20 review events.
- For a document of a writer's set it also returns `set`: the set's documents you can read (ids, review states and versions). The set's name, stage label and titles come as `Set` lines in `reviewText`, and each title by id in `set.titlesText`, wrapped as untrusted tool output. So you can open the other documents of the set.
- A document whose work started from a brief you can read also returns `basedOn.documentId`, with a "Based on:" line in `reviewText`.
- In a set with a stage label whose work holds an earlier stage, the count names the document by it ("0 of 3 reviewers approved this Critique"), on the page and in the `get_document` card.
- Only the owner gets the ids of people: each reviewer's `ref`, each event's `actorRef`, `finalApproverId`, and `reviewCandidates` (the people and guests that can be named). Everyone else gets names and verdicts.
- Names and review notes come back only in `reviewText`, wrapped as untrusted tool output. Review notes are stored with the linked agent's secret values redacted.
- When one of its inputs is still in review, `get_document` and `review_document` name it in `reviewText` (only an input you can read is named).

## Make an agent session wait for approval

1. `create_document` with the plan.
2. `submit_for_review` with the reviewers.
3. `create_share_link` (comment) if reviewers have no account, and send them the link; once they have opened it and given a name, they appear in `reviewCandidates`.
4. `wait_for_review` with the state you saw (`in_review`). It returns `changed` (whether the state differs) and `reason`: `state` (the review state changed), `comment` (someone other than you started a thread or replied, including an agent's reply) or `timeout`. On `comment`, read the threads with `list_comment_threads`, reply, and wait again with the same state; on `timeout`, call it again.
5. Many MCP clients give up on a request after 60 seconds, so pass `timeoutSeconds` of 50 or less and loop while `changed` is `false`.
6. On `changes_requested`: read the notes (`get_document`) and threads (`list_comment_threads`), revise with `publish_version` (`baseNumber`: the version you read), reply to or resolve the threads, and wait again.
7. On `approved`: continue, citing the approved version number.

## Errors

- [`document_locked`](errors/document-locked.md) (409): approved, rejected or archived.
- `document_on_hold` (409): on hold, because an input changed after it was written; its owner decides first (see the help article _On hold_).
- [`document_reject_not_plan_document`](errors/document-reject-not-plan-document.md) (409): Reject on `plan.md`, or on a document that is not part of a plan.
- [`document_review_forbidden`](errors/document-review-forbidden.md) (403): not a reviewer, not the owner or final approver, or a reopen without write access.
- [`document_review_state_invalid`](errors/document-review-state-invalid.md) (409): the action does not fit the current state or its input.
- [`document_version_conflict`](errors/document-version-conflict.md) (409): a newer version was published before the verdict.

## Related

- [Approve or request changes on a document](review-in-the-browser.md)
- [Run a review of your document](manage-a-review-in-the-browser.md)
- [Route work from reviews](route-work-from-reviews.md)
- [Choose between options in a set](choose-an-option-in-the-browser.md)
- [Plan documents](plan-documents.md)

See also [Documents](documents.md), [Designs](designs.md), [Share links](document-share-links.md), [Comment threads and agents](comment-threads-and-agents.md), [Documents from native agents](native-agent-documents.md), and the help articles _Document review states and transitions_ (the state diagram, and who can make each transition), _Document states and outcomes_, _Finish and replace documents_, _Gates and status pages_ and _Agent levels and gate tiers_.
