---
id: document-states
title: Document review states and transitions - state diagram
summary: Every review state a document or design can be in (draft, in review, changes requested, approved, rejected, finished, replaced, archived), its badge, and each transition between them with who can make it, as a state diagram and a table.
audience: operator
tags:
  [
    state diagram,
    states,
    document states,
    review states,
    transitions,
    submit,
    approve,
    decline,
    changes requested,
    reopen,
    archive,
    unarchive,
    replaced,
    finished,
    stage close,
    Finished by author,
    badge,
    reviewState,
  ]
appliesTo: ">=0.12.0"
---

# Document review states and transitions

A document or design is always in one review state (`reviewState`). The
diagram shows how it moves; the tables give each state's badge and, for every
transition, who can make it.

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> in_review: submit
    finished --> in_review: submit (as it is)
    draft --> finished: finish
    finished --> draft: author or owner publishes
    in_review --> changes_requested: request changes
    approved --> changes_requested: request changes
    changes_requested --> in_review: new version
    in_review --> approved: all approve, force approve, agent closes gate
    changes_requested --> approved: all approve, force approve
    in_review --> rejected: decline
    changes_requested --> rejected: decline, stage close
    approved --> rejected: decline
    approved --> in_review: reopen
    rejected --> in_review: reopen
    replaced --> in_review: reopen
    draft --> replaced: replace, stage close
    changes_requested --> replaced: replace, stage close
    in_review --> replaced: replace (person)
    finished --> replaced: replace
    approved --> replaced: replace
    rejected --> replaced: replace
    draft --> rejected: stage close (declined)
    archived --> [*]
    note right of archived
        Archive: from any state, owner only.
        Unarchive: back to the state it had, else draft.
    end note
```

Each stored state and the badge people see:

| State (`reviewState`) | Badge                                                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `draft`               | Working (Draft · part of _the document in review_ when its set has moved on)                                                  |
| `in_review`           | Waiting                                                                                                                       |
| `changes_requested`   | Working · changes requested (Waiting · changes requested while nobody works on it)                                            |
| `approved`            | Closed · Accepted (Closed · Accepted by agent _name_ when an agent closed a gate)                                             |
| `rejected`            | Closed · Declined (Not chosen when another option was chosen)                                                                 |
| `finished`            | Finished by author                                                                                                            |
| `replaced`            | Closed · Replaced by _the newer document_ (Closed · Carried into _it_ after a stage close; Closed · Carried forward in lists) |
| `archived`            | Archived                                                                                                                      |

A loop label is shown after the badge ("Finished by author — QA: Fail").

A document sent back (changes requested) reads "Working · changes requested"
only when it is its author's turn. On a document with a review router, while a
reviewer still owes a verdict on the current version, or every verdict is in
but the router has not acted yet (its minute to settle, or a run queued or
starting), and no agent is working on its set, it reads "Waiting · changes
requested" instead: nothing is being worked on it yet. The same words appear in
the page's header, the set bar and rail, the Work rows, project strip and pins,
the choose step, the issue's tracker block, the MCP App cards, `list_work`
(`changesWaiting: true` on the document) and `get_document`
(`changesWaiting: true`, and the line in `reviewText`). Once an
agent works on it, or the router has acted, it reads "Working · changes
requested" again. Without a router a send-back is the author's at once.

A draft whose set has moved on is not being worked: when another document of
its set has an open review round (it is in review, or changes were requested on
it and that round is not decided yet: a reviewer still owes a verdict on its
current version, or its router has not acted on the last verdict; one in review
is named first), or another
alternative of its own group (`option-a`, `option-b`, …) was finished and
handed the group to its router after the draft's current version, the draft
reads "Draft · part of <that document's title>" (the set's name when the viewer
cannot read that document, or when it was a finish) instead of "Working". A
draft a run is still writing (its run is pending or running), one in a set an
agent is working on now, or one reworked since the group was handed on, stays
"Working". Its page, the set's rail, Work rows, `get_document`'s `reviewText`
and `list_work` (`partOf`, in `titlesText`) say the same, and its Review tab
says "Nothing is being worked on it now." (**Start review** stays for its
owner). While that other document's review round is open, the draft's page
offers no **Finish and hand to <router>** (finishing it would start the router
in the middle of that review); **Mark finished** stays under **Owner
actions**. In the routed-group case, **Finish and hand to <router>** stays only
when finishing the draft would hand it to the router (for example, the last
open alternative of its group); otherwise it is not offered. Once the round is
decided (every verdict is in and the router acted, even if it started nothing),
the drafts read **Working** again and **Finish and hand to <router>** is back.

| From                                                              | Action                                           | To                            | Who                                                                                          | Notes                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------- | ------------------------------------------------ | ----------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| draft                                                             | Submit (`submit_for_review`)                     | in_review                     | The owner, or an agent with write (`doc_submit_for_review`) on a document its own owner owns | Needs 1 to 50 reviewers. Never a status page. Recorded as **submitted**.                                                                                                                                                                                                                                                                                         |
| finished                                                          | Submit                                           | in_review                     | As for a draft                                                                               | Its current version is reviewed, with no new version. Recorded as **submitted**. From then on it goes through review and can't be finished again.                                                                                                                                                                                                                |
| in_review, changes_requested                                      | Submit again                                     | recomputed                    | As for a draft                                                                               | Changes the reviewer list or final approver; the same list with no note changes nothing.                                                                                                                                                                                                                                                                         |
| draft                                                             | Finish (`finish_document`, `doc_finish`)         | finished                      | The document's own agent, or the person who owns it                                          | Never a plan's document (a report's may be), never a status page. An agent is also refused in a gate set and once the document was ever submitted. A report publish places its documents here directly.                                                                                                                                                          |
| finished                                                          | A new version                                    | draft                         | Its author (a run of the document's own agent) or its owner                                  | Recorded as **reworked**. A new version from anyone else with write leaves it finished; a report's own run republishes it finished.                                                                                                                                                                                                                              |
| in_review, approved                                               | Request changes                                  | changes_requested             | A named reviewer with comment access                                                         | On the current version. Not on a document a force approval or an agent's gate close decided.                                                                                                                                                                                                                                                                     |
| changes_requested                                                 | A new version                                    | in_review                     | Anyone who can write it                                                                      | Verdicts on older versions stop counting. The first such version is recorded as **revised**.                                                                                                                                                                                                                                                                     |
| in_review, changes_requested                                      | Approve                                          | approved                      | Named reviewers                                                                              | Every reviewer's verdict on the current version is approve.                                                                                                                                                                                                                                                                                                      |
| in_review, changes_requested                                      | Force approve                                    | approved                      | The owner, or the final approver with comment access                                         | Needs a note. Final: reviewers' verdicts no longer change it.                                                                                                                                                                                                                                                                                                    |
| in_review                                                         | Agent closes a gate                              | approved                      | An agent at or above the gate's tier                                                         | Gate sets only. Shown as Closed · Accepted by agent _name_.                                                                                                                                                                                                                                                                                                      |
| in_review, changes_requested, approved                            | Decline (Reject)                                 | rejected                      | The owner, or a named member reviewer or the final approver with comment access              | Only a document of a set, never a plan's `plan.md`. Choosing another option declines its alternatives (Not chosen).                                                                                                                                                                                                                                              |
| approved, rejected, replaced                                      | Reopen                                           | in_review                     | A person with write access                                                                   | Starts a new version, a copy of the current one. A rejected document goes back into its plan; a replaced one loses its link to the newer document.                                                                                                                                                                                                               |
| draft, changes_requested, finished, approved, rejected            | Replace (`replaces`)                             | replaced                      | An agent with write on it, through its own newer document's `replaces`                       | The newer document is in the same set or by the same agent. Never a plan's document or a status page.                                                                                                                                                                                                                                                            |
| draft, changes_requested, in_review, finished, approved, rejected | Mark replaced by…                                | replaced                      | A person with write access                                                                   | As for an agent; only a person replaces a document in review.                                                                                                                                                                                                                                                                                                    |
| draft, changes_requested                                          | Close a stage (`close_stage`, `doc_close_stage`) | replaced or rejected          | The set's router in its own run, or a person with write on every open document of the set    | Every open document of a set at once: replaced by a document of a later stage of the same loop, or declined. The only way a draft becomes rejected. Changes requested only when every reviewer has a verdict on the current version; in review needs every verdict, or `force`. A declined stage close never counts against an agent's level. See `close-stage`. |
| any but archived                                                  | Archive                                          | archived                      | The owner                                                                                    | Remembers the state it had.                                                                                                                                                                                                                                                                                                                                      |
| archived                                                          | Unarchive                                        | the state it had (else draft) | The owner                                                                                    |                                                                                                                                                                                                                                                                                                                                                                  |

A status page always stays a draft (Working): it is never submitted, finished or replaced.

Related: [Review and approve documents](document-review.md) · [Document states and outcomes](document-loop-states.md) · [Finish and replace documents](finish-and-replace-documents.md) · [Close a stage the loop moved past](close-stage.md) · [Work index](work-index.md)
