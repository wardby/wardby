---
id: errors/stage-close-refused
title: A stage cannot be closed (stage_close_refused)
summary: doc_close_stage and close_stage refuse a stage close that is not the router's set, a plan's or a status page's, closes a person's document, would cut a review short, would carry forward a document sent back for changes, or names an invalid replacing document. Nothing changes.
audience: operator
tags:
  [
    error,
    stage_close_refused,
    doc_close_stage,
    close_stage,
    close stage,
    not_router_set,
    review_pending,
    changes_requested,
    person_document,
    by_invalid,
  ]
appliesTo: ">=0.12.0"
---

# stage_close_refused

`stage_close_refused` (HTTP 409). A [stage close](../close-stage.md) closes every open document of a set the loop moved past. The call was refused with one reason (`reason` in a native tool's result, after the code in an MCP error), and **nothing** changed:

| Reason              | Meaning                                                                                                                                                             | What to do                                                                                                                                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not_router_set`    | Only the set's own router closes a stage, in its own run, and only a set of its own loop. A set that does not exist answers the same.                               | Close it from the router's own run (not an agent it started), or have a person use `close_stage`. Check the set's id with `doc_list`.                                                                                                                                                                                              |
| `plan`              | A plan's set is never closed as a stage: its approval is a person's decision.                                                                                       | Decide the plan in review, or reject its documents.                                                                                                                                                                                                                                                                                |
| `status_page`       | A status page reports progress: it is never closed as a stage, and never replaces anything.                                                                         | Keep a status page in a set of its own (its owner can archive one that is in the way), or name another document as `by`.                                                                                                                                                                                                           |
| `person_document`   | An open document of the set was written by a person, not an agent of the loop: a stage close never closes a person's work.                                          | Ask its owner to finish, replace or archive it, then close the stage.                                                                                                                                                                                                                                                              |
| `review_pending`    | A document of the set is under review (in review, or changes requested) and not every reviewer has given a verdict on its current version.                          | Wait for the reviewers' verdicts (a verdict on an older version does not count), then close the stage. When a reviewer is unavailable, the document's owner or final approver can close with `close_stage` `force` and a note: see [Close when a reviewer is unavailable](../close-stage.md#close-when-a-reviewer-is-unavailable). |
| `changes_requested` | The set's reviewed document has a request for changes on its current version: it goes back for a new version and is never carried into the next stage (`replaced`). | Ask its author for a new version, or close with `declined`. Only a person overrides it: **Force approve** (`force_approve_document`, see [Reviewing documents](../document-review.md)) the document, or `close_stage` with `force` and a note.                                                                                     |
| `by_invalid`        | `replaced` needs `by` (`byDocumentId`), a document in another set of the same loop that is not replaced, declined or archived; `declined` takes none.               | Name the later stage's document for `replaced`, or leave `by` out for `declined`. A document you cannot read is answered the same.                                                                                                                                                                                                 |

Related errors: [`work_parked`](work-parked.md) (the set or its issue is parked or stopped), `label_unknown` and `label_mismatch` (the `label` is not a declared Done label that fits the outcome; see [Loop labels](../loop-labels.md)).

Related: [Close a stage the loop moved past](../close-stage.md) · [Document review states and transitions](../document-states.md)
