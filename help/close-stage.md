---
id: close-stage
title: Close a stage the loop moved past (doc_close_stage, close_stage)
summary: A router closes every open document of a set its loop has moved past with doc_close_stage, replaced by a later stage's document or declined; a person does the same with close_stage. Who may, what stays as it is, every refusal, and how to undo it.
audience: operator
tags:
  [
    close stage,
    stage close,
    moved on,
    move on,
    doc_close_stage,
    close_stage,
    stage_close_refused,
    replaced,
    declined,
    pivot,
    router,
    stuck set,
    changes requested,
    force,
    reviewer unavailable,
    carried,
    change verdict,
    late verdict change,
  ]
appliesTo: ">=0.12.0"
group: Work and projects
---

# Close a stage the loop moved past

A loop moves through stages, one set per stage: a brief, then directions, then a critique, then a proposal. When the router starts the next stage, the last one's documents often stay open: an overview with changes requested that were really input for the next agent, and draft alternatives nobody will revise. On the work index that set stays on **Active** as "Working · changes requested" even though nobody will act on it.

A **stage close** says the loop has moved on. One call closes every open document of the set:

| `outcome`  | Each open document becomes                                                             | Use it when                                                                    |
| ---------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `replaced` | **Carried into** _a document of another set of the same loop_ (the stage carrying on). | A later stage builds on this one: the critique carries the directions forward. |
| `declined` | **Done · Declined**.                                                                   | A pivot: nothing builds on this stage, and the loop goes another way.          |

Open means **draft**, **changes requested** and **in review**. Documents already closed (approved, finished, declined, replaced) and archived ones keep their state, label and history. A stage close is the only way a draft becomes declined.

## Who may close a stage

| Tool                            | Who                                                                                                                                                                                             | Arguments                                                                    |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `doc_close_stage` (native tool) | The set's router, in its **own** run (not an agent it started), with `documentTools` access `write`. Only sets of its own loop: the router that routes the set's review actions is this router. | `set` (id, or name as `doc_list` shows it), `outcome`, `by`, `label`, `note` |
| `close_stage` (MCP)             | A person with write access to every open document of the set (scope `documents:write`).                                                                                                         | `setId`, `outcome`, `byDocumentId`, `label`, `note`, `force`                 |

- `by` / `byDocumentId`: required for `replaced`, not allowed for `declined`. A document in **another** set whose router is the same router, not itself replaced, declined or archived, and not a status page.
- `set` by name is looked up only among the router's own sets, so a set of another loop with the same name is never reached. When several of the router's sets share the name, the call asks for the set's id (`invalid_arguments`, field `set`).
- `label` (optional): a Done [loop label](loop-labels.md) the router declares whose outcome fits (Replaced for `replaced`, Declined for `declined`), set on every document closed. An undeclared label is `label_unknown`, one that does not fit is `label_mismatch`; then nothing changes.
- `note` (optional): the reason, stored with each document's event, redacted against the secret values of each document's agent and of the router.

The result lists `closed` (the ids closed) and the `reviewState` they now have (`replaced` or `rejected`). A set with nothing open changes nothing and returns an empty `closed`, so calling it again is safe, even when the `by` document has closed since.

## A document under review

A stage close never cuts a review short. A document with **changes requested** closes only when every one of its reviewers has given a verdict on its **current** version; a verdict on an older version does not count. Changes requested by one reviewer while another has not spoken yet is still a review in progress. A document **in review** never closes as replaced or declined: once every reviewer has a verdict on its current version it is approved or has changes requested, and with force it is approved. Otherwise the whole call is refused with `review_pending` and nothing changes: wait for the reviewers, ask them to decide, or [close with force](#close-when-a-reviewer-is-unavailable) when one is unavailable. Drafts have no review going on, so they always close.

A request for changes is never carried forward: while the set's reviewed document (the one that is not a draft option) has a request for changes, `replaced` is refused with `changes_requested`. It goes back to its author for a new version. `declined` still closes it, and a person's **Force approve** (`force_approve_document`, see [Reviewing documents](document-review.md)), or `close_stage` with `force` and a note, overrides the request. A request for changes on a draft option counts for that option alone.

## Close when a reviewer is unavailable

Sometimes a reviewer is away and the loop must move on anyway. A person can close the stage with `close_stage` and `force: true`, plus a `note` saying why (without one the call is `invalid_arguments`, field `note`):

- Each document that would otherwise refuse with `review_pending` is **force-approved** in the same call, exactly as `force_approve_document` does: a `force_approved` event with your note, the reviewers who had not approved the current version recorded as overridden, and the document **Done · Accepted**. It is approved, not replaced or declined.
- The set's other open documents close as replaced or declined, as asked.
- You must own each of those documents or be its final approver. If you can't force any one of them, the whole call is refused with `document_review_forbidden` and nothing changes.
- Only people can force: `doc_close_stage` has no `force`, and an agent never force-approves.
- The result lists `approved` (the ids force-approved) beside `closed`. Review hooks run once for the whole call.

```json
{
  "setId": "<set id>",
  "outcome": "declined",
  "force": true,
  "note": "Reviewer away until next month; the loop moved on."
}
```

Reopen for review takes a force-approved document back, as any approved one.

## Declined is not a judgement

A declined stage close says the loop went another way, not that the work was poor. Its events are recorded as a stage close, so [agent levels](agent-levels-and-gate-tiers.md) skip them, and read with `declinedBy` null; the documents read **Done · Declined**: it never counts as a person's decline, and an agent that recommended accepting such a document is not marked down for it.

## What happens next

- One `replaced` or `rejected` event per document, by the router (or the person), with the note. A `rejected` event from a stage close is recorded as one, so agent levels skip it; it reads `declinedBy` null.
- The router's own close does not start the router again: it made the decision. A person's close is routed once, as "stage closed" on the set.
- The work index: the set leaves **Active** for **Done**, and **Waiting for me** drops it.
- Open pages of those documents lock in place, as on any close.
- Open comments on the closed documents stay where they are. The document built on them lists them under **Comments on inputs** in its Comments panel, where its owner or a writer sends them to its agent, and the closed document's Comments panel says so: see [Comments on a document's inputs](input-comments.md).

## Refusals

Refused with [`stage_close_refused`](errors/stage-close-refused.md) (HTTP 409) and one reason: `not_router_set`, `plan`, `status_page`, `person_document`, `review_pending`, `changes_requested` or `by_invalid`. Parked or stopped work is refused with [`work_parked`](errors/work-parked.md): closing waits until a person unparks or reopens it. A person without write on an open document gets `document_access_denied`; one who can read none of the set's documents gets `document_not_found`. Every refusal leaves the set as it was.

## Undo

**Reopen for review** (`reopen_document`) on any closed document takes it back, as for any replaced or declined document: a new version, the link to the replacing document cleared, back in review.

## A worked example

A feature loop runs brief → directions → critique → proposal. The router's owner declares a closed label for the hand-off on the router (`update_agent` `loopLabels`):

```json
[{ "name": "Taken forward", "superState": "closed", "outcome": "replaced" }]
```

The directions set holds an overview on which every reviewer has spoken, some requesting changes (their points are meant for the critic), and three draft alternatives. When the critic's run returns the critique document, the router closes the directions stage in its own run:

```json
{
  "set": "checkout-directions",
  "outcome": "replaced",
  "by": "<the critique's document id>",
  "label": "Taken forward",
  "note": "The critique takes the reviewers' points forward."
}
```

The overview and the three drafts read **Carried into Critique — Taken forward** (the title is a link), and their page says "This stage is closed; its points were carried into Critique." (the lock banner too; the save state reads "Read only: carried forward", and History "feature-router carried v1 into Critique"); lists that do not name the later document, such as the Work rows and the Critique's **Inputs** rail, read **Carried forward**; the set moves to **Done**. A reviewer of a carried document can still change their verdict on it: see [Changing your verdict on a carried stage](#changing-your-verdict-on-a-carried-stage).

If the loop later pivots away from a direction entirely, the router closes that stage with `"outcome": "declined"` and no `by`, optionally with a declined label such as "Not taken forward".

A router's prompt can say when to do this, for example: "When you start the critic, wait for its critique, then close the directions set with doc_close_stage, replaced by the critique."

## Finish, replace or close a stage?

- **Finish** (`doc_finish`): the author closes its own draft that was never reviewed. See [Finish and replace documents](finish-and-replace-documents.md).
- **Replace** (`replaces`, `replace_document`): a newer document of the same set or by the same agent supersedes older ones (QA round 2 by round 3).
- **Close a stage**: the router (or a person) closes a whole set the loop moved past, whatever its documents' authors, including drafts and documents with changes requested.

Related: [Document review states and transitions](document-states.md) · [Route work from reviews](route-work-from-reviews.md) · [Stage labels for sets](loop-stages.md) · [Loop labels](loop-labels.md) · [Document states and outcomes](document-loop-states.md)

## Changing your verdict on a carried stage

A named reviewer of a document whose stage was carried on can still change their verdict on its current version: on the Review tab under **Your review**, or with `review_document`. The change is recorded and shown in its Reviewers list and History; the document stays **Carried into …**, and its router is not started again. The documents written from it list the change as a late verdict change under **Comments on inputs**, and a change to request changes after an approval puts them on hold until their owner rewrites them or sends them to review as is (see [Hold and rerun](hold-and-rerun.md)). A document closed by a real replacement (**Done · Replaced by**) takes no verdict.
