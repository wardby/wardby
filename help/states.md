---
id: states
title: What each state means (Being written, In review, Changes asked, Option, Chosen, Content and the rest)
summary: The states a document, a stage and a project can be in, and what each one says on the page, the Work board, Projects and MCP. Being written and Being revised mean a run is writing it only while one is live; Changes asked goes back for the next version at once; an option reads Option until the owner chooses, then Chosen or Not chosen; Content is a document its stage does not count and is never reviewed; Waiting on children is a children stage waiting for its child projects. Markers (Run failed, Update, Parked, Issue to confirm) sit on open states.
audience: operator
tags:
  [
    states,
    state model,
    being written,
    being revised,
    in review,
    changes asked,
    approved,
    approved without waiting,
    choosing,
    not chosen,
    not run,
    waiting on children,
    moved on,
    last stage done,
    ended,
    archived,
    run failed,
    update marker,
    being updated,
    parked,
    issue to confirm,
    nobody is writing,
    rejected,
    state words,
  ]
appliesTo: ">=0.12.0"
---

# What each state means

Every surface (the document page, the Work board, Projects, Done and MCP) shows the same state for the same work. The
full model, with diagrams, the words on every surface and the actions offered in each state, is in
[docs/states.md](../docs/states.md).

## Document and stage states

| State                  | Means                                                                                                                                                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Not run                | A stage in the router's list that has not started. **Run now** starts it.                                                                                                                                                         |
| Being written          | Version 1 is being drafted. "… is writing v1" shows only while a run is live.                                                                                                                                                     |
| In review              | Waiting for verdicts: "1 of 3 approved", and who still owes one.                                                                                                                                                                  |
| Changes asked          | A reviewer asked for changes. It goes back for the next version at once.                                                                                                                                                          |
| Being revised          | The next version is being drafted. "… is writing v2 for Priya's changes and 3 comments" while a run is live.                                                                                                                      |
| Choosing               | An options stage: the overview is approved, and the owner picks one option.                                                                                                                                                       |
| Waiting on children    | A children stage: waiting for its child projects, for example "2 of 3 done".                                                                                                                                                      |
| Approved               | Approved; the router is picking the next step. A forced approval says who skipped whom.                                                                                                                                           |
| Approved, no project   | A set in no project is approved: "Approved · no next step"; nothing is offered but Change my verdict.                                                                                                                             |
| Moved on               | Done; the next stage has started.                                                                                                                                                                                                 |
| Last stage done        | Done; the project is done.                                                                                                                                                                                                        |
| Ended by a person      | Someone stopped the stage or marked the project done.                                                                                                                                                                             |
| Option, not chosen yet | An option of an options stage before the owner chooses. Only the overview is reviewed. Once the stage is Choosing, the owner picks one with **Choose an option** on the overview, or **Choose this option** on the option's page. |
| Chosen                 | The option the owner chose.                                                                                                                                                                                                       |
| Not chosen             | An option that lost the choice. **Choose this instead** changes the pick.                                                                                                                                                         |
| Content, not in review | A document its stage does not count: an older draft, a note or a side document. It is never reviewed, and sending it for review is refused.                                                                                       |
| Archived               | Off the board. **Unarchive** brings it back to the state it was in.                                                                                                                                                               |

When Being written or Being revised has no live run (the run ended, or a person is drafting), the page says "Nobody is
writing it now", and the work is with the owner: send it for review, or start a run.

There is no rejected state. A rejected document goes back for a redo and reads Changes asked; to drop the work, **Stop**.

## Markers

Markers sit on an open state; they are not states of their own.

- **Run failed:** the newest run failed. **Retry**, or **Stop**.
- **Update:** an earlier stage changed. "Update incoming from …", then "Being updated from …" while the agent applies
  it, or **Not needed**.
- **Parked:** the owner parked the project until a date. It leaves Waiting for me and starts nothing.
- **Issue to confirm:** the set's issue and the project's differ, for example "Issue to confirm: JIRA-9 or JIRA-123".

Related: [Projects](projects.md), [A router's stage list](router-stage-list.md), [Document review](document-review.md).
