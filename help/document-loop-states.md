---
id: document-loop-states
title: Document states and outcomes - Working, Waiting, Done and Archived
summary: Every document, design and set shows one of four states (Working, Waiting, Done, Archived); Done has an outcome (Accepted, Declined or Not chosen, Finished, Replaced). Loop labels sit on top. How each state is reached and where it shows.
audience: operator
tags:
  [
    states,
    super state,
    superState,
    outcome,
    working,
    waiting,
    closed,
    archived,
    accepted,
    declined,
    not chosen,
    finished,
    replaced,
    review state,
    loop,
    list_work,
    viewer api,
  ]
appliesTo: ">=0.12.0"
group: Documents and review
---

# Document states and outcomes

Documents move through a review loop, and every page, work-index row, MCP result and tracker block names where a document stands in the same four words.

| State        | Outcome      | Reached when                                                                                                                                                                                                                            |
| ------------ | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Working**  |              | The document is a draft, has changes requested, or is a status page (which always shows as Working).                                                                                                                                    |
| **Waiting**  |              | It was submitted and reviewers' verdicts on the current version are awaited.                                                                                                                                                            |
| **Done**     | **Accepted** | Approved: every reviewer approved, a person force approved, or an agent closed a tiered gate (see below).                                                                                                                               |
| **Done**     | **Declined** | Rejected by a person. When another option was chosen instead it reads **Not chosen**.                                                                                                                                                   |
| **Done**     | **Finished** | Marked finished without review: working material the next stage reads. Its badge reads **Finished by author** (hover: "Its author closed it. It didn't go through review."). See [Finish and replace](finish-and-replace-documents.md). |
| **Done**     | **Replaced** | A newer document replaced it, with a link to that document.                                                                                                                                                                             |
| **Archived** |              | Set aside by its owner. Unarchive returns the state it had.                                                                                                                                                                             |

The older review-state names (`draft`, `in_review`, `changes_requested`, `approved`, `rejected`, `finished`, `replaced`, `archived`) still exist and are what `reviewState` carries. The new fields are `superState` (`working`, `waiting`, `closed`, `archived`) and `outcome` (`accepted`, `declined`, `finished`, `replaced`, or `null`), and for a rejected document `declinedBy` (`person` or `choice`). They are on `get_document`, `list_documents`, `list_work`, the review tools and the [viewer API](../docs/viewer-api.md).

## Labels sit on top

A loop label is a short name such as "QA: Fail" tied to a state, shown after it (`Finished by author · QA: Fail`). It never changes behaviour. See [Loop labels](loop-labels.md).

## Sets, strips and rows

A set's row reads its documents together (**In review**, **In review · 2 documents**, **Working**, **Done · chose B**, **Done**) with **n of m done**, counting Done documents (left out while none is). Status pages are not counted. A set can also be **Parked** or **Stopped** by a person ([Park and stop work](park-and-stop-work.md)), and a Waiting document shows its age ([Flags and Resume stage](resume-stage.md) · [Waiting age](waiting-age.md)).

## Closing a gate

In a gate set a person decides each document. A router's owner may let agents close a gate of a given kind and tier once the agent has earned a level: the document is then **Done · Accepted by agent <name>** (its level and the gate's tier are the badge's tooltip), never a person's approval, with its evidence in History. See [Gates and status pages](gates-and-status-pages.md) and [Agent levels and gate tiers](agent-levels-and-gate-tiers.md).

## Moving between states

- When its author (a run of the document's own agent) or its owner publishes a new version of a finished document, it becomes a draft (Working) again; anyone else's new version leaves it finished; reopening applies to approved, rejected and replaced documents.
- Reopen (`reopen_document`) brings an approved, rejected or replaced document back to review as a new version.
- Archiving does not change the outcome; it is a separate state.

Related: [Review and approve documents](document-review.md) · [The work index](work-index.md) · [Route work from reviews](route-work-from-reviews.md) · [Documents](documents.md)

See also [Document review states and transitions](document-states.md): the state diagram, and who can make each transition.
