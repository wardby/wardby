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
    state line,
    naming table,
    verdicts in,
    In review,
    Carried into,
    With agent,
    Part of,
    Moved on,
    Sent back,
    Usually next in this loop,
    Completed,
    Finished,
    no longer needed,
    On hold,
    rewriting,
    Stopped,
    No one is asked any more,
  ]
appliesTo: ">=0.12.0"
group: Documents and review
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

| State (`reviewState`) | Badge                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `draft`               | Working (Part of _the document in review_ when its set has moved on)                                                   |
| `in_review`           | Waiting (In review · _n_ of _m_ verdicts in on a routed document)                                                      |
| `changes_requested`   | Working · changes requested (In review · _n_ of _m_ verdicts in while a routed round is open; With _agent_ · revising) |
| `approved`            | Done · Accepted (Done · Accepted by agent _name_ when an agent closed a gate)                                          |
| `rejected`            | Done · Declined (Not chosen when another option was chosen)                                                            |
| `finished`            | Finished by author                                                                                                     |
| `replaced`            | Done · Replaced by _the newer document_ (Carried into _it_ after a stage close; Carried forward in lists)              |
| `archived`            | Archived                                                                                                               |

A loop label is shown after the badge ("Finished by author · QA: Fail"), except on stopped or done work: a draft of a stopped stage reads **Stopped**, never "Stopped · carried into critique".

A finished brief whose project has ended reads the project's end (**Done**, or **Ended · 1 done, 1 stopped**) on its own page and on the Inputs chip of every stage written from it, never "Handed off · _stage_ started".

A document in review whose input changed after it was written is **On hold** until its owner rewrites it or sends it to review as is: see [On hold](hold-and-rerun.md).

Every surface shows one label, written by one function: the page's header
pill and banner, the set rail, the Inputs rail, the Work rows, the project
strip and pins, the choose step, the MCP App cards, `list_work` and
`get_project` (each document's `stateLabel`, given in `titlesText` because it
can hold a title or an agent's name) and `get_document` / `review_document`
(the `State:` line in `reviewText`). The review panel adds one sentence from the
same function. The naming table:

| Situation                                                       | Label                                                                   | Sentence                                                                                                       |
| --------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Routed, some verdicts owed                                      | In review · 1 of 3 verdicts in                                          | _reviewer C_ asked for changes. Waiting for _reviewer B_. Nothing starts until all three have given a verdict. |
| Routed, every verdict in, settle window                         | In review · all verdicts in                                             | _router_ starts in about a minute.                                                                             |
| Routed, every verdict in, router deciding                       | In review · all verdicts in                                             | Choosing what starts next…                                                                                     |
| Routed, every verdict in, one asked for changes                 | In review · changes requested by _name_                                 | _router_ starts in about a minute. (then Choosing what starts next…)                                           |
| Routed, the router started the next stage's agent               | In review · all verdicts in                                             | loop-critic is writing the Critique · started 2 min ago.                                                       |
| Sent back by the router, its agent revising                     | With loop-explorer · revising                                           | loop-explorer is working · started 1 min ago.                                                                  |
| A draft an agent is writing                                     | With _agent_                                                            | _agent_ is working · started _n_ min ago.                                                                      |
| Stage closed and carried                                        | Carried into Critique                                                   | Its points continue in the Critique. This document will not be revised.                                        |
| A draft beside the document its set is reviewed through         | Part of Directions overview                                             | Reviewed through Directions overview.                                                                          |
| A finished brief handed to its router                           | Handed to _router_                                                      | Choosing what starts next…                                                                                     |
| The brief's router started an agent                             | Handed to _router_                                                      | _router_ started loop-explorer.                                                                                |
| The brief once its first stage started                          | Started Directions                                                      | _router_ started the Directions.                                                                               |
| The brief once the project it started has ended                 | The project page's end: Done, Stopped, or Ended · _n_ done, _m_ stopped | It started the Directions. The project is done (or was stopped, or has ended): nothing more starts from it.    |
| The brief's router ran and started no agent                     | Handed to _router_                                                      | _router_ ran and started no agent.                                                                             |
| In review, an input changed after it was written                | On hold · input changed                                                 | On hold: Directions overview changed after this was written (v2 → v3).                                         |
| On hold, its agent rewriting it                                 | With loop-critic · rewriting                                            | loop-critic is rewriting this from Directions overview v3 · started 2 min ago.                                 |
| Work a person marked done (Mark project done, a finished stage) | Done                                                                    | Wrapped up by _name_. No one is asked any more.                                                                |
| Work a person stopped                                           | Stopped                                                                 | Stopped by _name_: _reason_. No one is asked any more.                                                         |
| Either, while the document's review was still open              | Finished, or Stopped                                                    | No one is asked any more: open reviews are no longer needed.                                                   |
| Nothing happening, the router declares a later stage            | (the state's own label)                                                 | Usually next in this loop: Critique.                                                                           |

"With _agent_" is only ever on the document that agent is writing or
revising: the reviewed document keeps "In review · all verdicts in" while the
next stage's agent writes the next document. "Working" means an agent's run or
the author's own work is in progress; "changes requested" is a state only when
someone is expected to revise (an unrouted document, or after the router sends
it back and nobody works on it yet). Lists that cannot name the later stage
read "Carried forward". Unrouted documents keep their own labels ("Waiting",
"Working · changes requested"). Without a router a send-back is the author's at
once.

A draft whose set has moved on is not being worked: when another document of
its set has an open review round (it is in review, or changes were requested on
it and that round is not decided yet: a reviewer still owes a verdict on its
current version, or its router has not acted on the last verdict; one in review
is named first), or, once that round is over, a document of its set that was
accepted or carried on (a draft, not an alternative), or another
alternative of its own group (`option-a`, `option-b`, …) was finished and
handed the group to its router after the draft's current version, the draft
reads "Part of <that document's title>" (the set's name when the viewer
cannot read that document, or when it was a finish) instead of "Working". A
draft a run is still writing (its run is pending or running), one in a set an
agent is working on now, or one reworked since the group was handed on, stays
"Working". A router choosing what starts next is not working on the draft: until
it starts an agent, the draft keeps reading "Part of …", never "Working". Its page, the set's rail, Work rows, `get_document`'s `reviewText`
and `list_work` (`partOf`, in `titlesText`) say the same, and its Review tab
says "Nothing is being worked on it now." (**Start review** stays for its
owner only when that document is not in review). While that other document's
review round is open, the draft is reviewed through it: its page offers no
**Start review**, no **Finish and hand to <router>** (finishing it would start
the router in the middle of that review) and no **Mark finished**, and the
`get_document` card offers no **Submit for review**. In the routed-group case, **Finish and hand to <router>** stays only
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
| in_review                                                         | Agent closes a gate                              | approved                      | An agent at or above the gate's tier                                                         | Gate sets only. Shown as Done · Accepted by agent _name_.                                                                                                                                                                                                                                                                                                        |
| in_review, changes_requested, approved                            | Decline (Reject)                                 | rejected                      | The owner, or a named member reviewer or the final approver with comment access              | Only a document of a set, never a plan's `plan.md`. Choosing another option declines its alternatives (Not chosen).                                                                                                                                                                                                                                              |
| approved, rejected, replaced                                      | Reopen                                           | in_review                     | A person with write access                                                                   | Starts a new version, a copy of the current one. A rejected document goes back into its plan; a replaced one loses its link to the newer document.                                                                                                                                                                                                               |
| draft, changes_requested, finished, approved, rejected            | Replace (`replaces`)                             | replaced                      | An agent with write on it, through its own newer document's `replaces`                       | The newer document is in the same set or by the same agent. Never a plan's document or a status page.                                                                                                                                                                                                                                                            |
| draft, changes_requested, in_review, finished, approved, rejected | Mark replaced by…                                | replaced                      | A person with write access                                                                   | As for an agent; only a person replaces a document in review.                                                                                                                                                                                                                                                                                                    |
| draft, changes_requested                                          | Close a stage (`close_stage`, `doc_close_stage`) | replaced or rejected          | The set's router in its own run, or a person with write on every open document of the set    | Every open document of a set at once: replaced by a document of a later stage of the same loop, or declined. The only way a draft becomes rejected. Changes requested only when every reviewer has a verdict on the current version; in review needs every verdict, or `force`. A declined stage close never counts against an agent's level. See `close-stage`. |
| any but archived                                                  | Archive                                          | archived                      | The owner                                                                                    | Remembers the state it had.                                                                                                                                                                                                                                                                                                                                      |
| archived                                                          | Unarchive                                        | the state it had (else draft) | The owner                                                                                    |                                                                                                                                                                                                                                                                                                                                                                  |

A status page always stays a draft (Working): it is never submitted, finished or replaced.

Related: [Review and approve documents](document-review.md) · [Document states and outcomes](document-loop-states.md) · [Finish and replace documents](finish-and-replace-documents.md) · [Close a stage the loop moved past](close-stage.md) · [Work index](work-index.md)
