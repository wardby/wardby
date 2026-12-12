# States

This is the state model for work handed to a router: the states a document, a stage and a project can be in, the
words every surface shows for each state, and the actions offered in it. Every surface (the document page, the Work
board, Projects, Done and MCP) reads these states from one place, so they always agree.

How a review is started, and how verdicts are counted, is in [Documents: Review states](documents.md#review-states).
How a project starts and what its stages are is in the [Projects help article](../help/projects.md) and the
[router stage list](../help/router-stage-list.md).

## Three facts

Every state answers three questions, and every surface gives the same answers:

- **Done:** is this finished?
- **Has it:** who is the work waiting on: an agent, the reviewers, the router, the owner, or nobody?
- **Working:** is a run writing something right now?

## Document states

A document's review lifecycle, from the loop's start to its ending. Moved on, Project done and Ended by a person are
outcomes (endings), not open states.

```mermaid
stateDiagram-v2
    LoopStarts: Loop starts
    LoopStarts: Brief, document, request
    BeingWritten: Being written
    BeingWritten: Agent writes the draft
    InReview: In review
    InReview: Waiting for verdicts
    Choosing: Choosing
    Choosing: Pick one option
    NotChosen: Not chosen
    NotChosen: Another option won
    ChangesAsked: Changes asked
    ChangesAsked: Goes back for v2
    BeingRevised: Being revised
    BeingRevised: Agent writes v2
    Approved: Approved
    Approved: Router picks next step
    MovedOn: Moved on
    MovedOn: Next stage started
    ProjectDone: Project done
    ProjectDone: Last stage approved
    Ended: Ended by a person
    Ended: Stop or Mark done
    Archived: Archived
    Archived: Out of the flow
    LoopStarts --> BeingWritten
    BeingWritten --> InReview
    InReview --> Choosing
    Choosing --> NotChosen
    Choosing --> Approved
    InReview --> ChangesAsked
    ChangesAsked --> BeingRevised
    BeingRevised --> InReview
    InReview --> Approved
    Approved --> ChangesAsked: reviewer changes mind
    Approved --> MovedOn
    Approved --> ProjectDone
    Approved --> BeingWritten: next stage starts, a new document
    note right of Ended
        ↻ Reopen sends a done stage back to In review.
        Any open state can be ended by a person.
        Change of mind, Reopen, or a changed input
        put an Update marker on later stages.
    end note
    note right of Archived
        ⇄ From any state. Unarchive returns it
        to the state it was in.
    end note
    state "Markers on open states (not states of their own)" as Markers {
        RunFailed: Run failed · writing
        Parked: Parked · until a date
        Update: Update · later stage
    }
    state "Legend" as Legend {
        KeyOpen: Open
        KeyEnded: Ended (an outcome)
        KeyOff: Off the board (not an outcome)
    }
    classDef open fill:#EEEDFE,stroke:#534AB7,color:#26215C
    classDef ended fill:#E1F5EE,stroke:#0F6E56,color:#04342C
    classDef off fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A
    classDef start fill:#FFFFFF,stroke:#5F5E5A,color:#2C2C2A,stroke-dasharray:4 3
    classDef failed fill:#FAEEDA,stroke:#854F0B,color:#412402
    class BeingWritten, InReview, Choosing, ChangesAsked, BeingRevised, Approved, Update, KeyOpen open
    class NotChosen, MovedOn, ProjectDone, Ended, KeyEnded ended
    class Archived, Parked, KeyOff off
    class LoopStarts start
    class RunFailed failed
```

| State         | Stored as                                                                            |
| ------------- | ------------------------------------------------------------------------------------ |
| Being written | `draft` at version 1                                                                 |
| In review     | `in_review`                                                                          |
| Changes asked | `changes_requested` with no live run; also a stored `rejected` that is not an option |
| Being revised | `draft` at version 2 or later, or `changes_requested` with a live run                |
| Approved      | `approved`                                                                           |
| Not chosen    | an option of an options stage whose stage chose another option                       |
| Archived      | `archived`; Unarchive returns the document to the state it was in                    |

- Being written and Being revised say someone is writing only while a run is live. With no live run (the run ended,
  or a person is drafting), the work is with the owner, and the page says so.
- A revision is a new version of the same document, never a new document.
- When a reviewer asks for changes while others still owe a verdict, the round stays open: the document goes back for
  the next version once every reviewer has answered, so the next version gets all the notes.
- A reviewer who changes their mind on an approved document moves it to Changes asked, and later stages get the
  Update marker.
- A document can be archived from any state. Archived is off the board: it is not an outcome.
- There is no separate rejected state. A rejected document goes back for a redo (Changes asked); to drop the work,
  the owner stops it.

## Stage states

A stage's state is its current document's state, with three states only a stage has: **Not run**, **Choosing** and
**Waiting on children**, and three endings.

```mermaid
stateDiagram-v2
    NotRun: Not run
    NotRun: Before the start stage
    BeingWritten: Being written
    BeingWritten: Current doc in progress
    BeingRevised: Being revised
    BeingRevised: Agent writes v2
    InReview: In review
    InReview: Waiting for verdicts
    Choosing: Choosing
    Choosing: Stage only, pick one
    ChangesAsked: Changes asked
    ChangesAsked: Goes back for v2
    Approved: Approved
    Approved: Router picks next step
    WaitingOnChildren: Waiting on children
    WaitingOnChildren: Stage only, child projects
    Ended: Ended by a person
    Ended: Stop or Mark done
    MovedOn: Moved on
    MovedOn: Next stage started
    LastStageDone: Last stage done
    LastStageDone: Project is done
    NotRun --> BeingWritten
    BeingWritten --> InReview
    InReview --> Choosing
    Choosing --> Approved
    InReview --> ChangesAsked
    ChangesAsked --> BeingRevised
    BeingRevised --> InReview
    InReview --> Approved
    Approved --> ChangesAsked: reviewer changes mind
    Approved --> MovedOn
    Approved --> LastStageDone
    [*] --> WaitingOnChildren: children stage
    WaitingOnChildren --> MovedOn: every child project done or ended
    WaitingOnChildren --> LastStageDone: every child project done or ended
    note right of Ended
        A stage's state is its current document's state;
        Not run, Choosing and Waiting on children are stage-only.
        ↻ Reopen sends an ended stage back to In review.
        Any open stage can be ended by a person.
        Not run → Being written when someone presses
        Run now, or the loop reaches it.
    end note
    state "Markers on open stages" as Markers {
        RunFailed: Run failed · writing
        Update: Update · earlier stage changed
        Parked: Parked · from the project
    }
    state "Legend" as Legend {
        KeyOpen: Open
        KeyEnded: Ended
        KeyNotStarted: Not started
    }
    classDef open fill:#EEEDFE,stroke:#534AB7,color:#26215C
    classDef ended fill:#E1F5EE,stroke:#0F6E56,color:#04342C
    classDef off fill:#F1EFE8,stroke:#5F5E5A,color:#2C2C2A,stroke-dasharray:4 3
    classDef notstarted fill:#FFFFFF,stroke:#5F5E5A,color:#2C2C2A,stroke-dasharray:4 3
    classDef failed fill:#FAEEDA,stroke:#854F0B,color:#412402
    class BeingWritten, BeingRevised, InReview, Choosing, ChangesAsked, Approved, WaitingOnChildren, Update, KeyOpen open
    class Ended, MovedOn, LastStageDone, KeyEnded ended
    class NotRun, KeyNotStarted notstarted
    class Parked off
    class RunFailed failed
```

### Shapes and what counts

| Shape    | Example          | Counted                      | Not counted                                                                                | Approved when                          |
| -------- | ---------------- | ---------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------- |
| single   | Critique         | the current document         | older documents, notes and side drafts, archived documents                                 | it is approved                         |
| options  | Directions       | the overview only            | the options (read and compared, never reviewed), notes and side drafts, archived documents | it is approved and an option is chosen |
| bundle   | Plan             | every document in the plan   | documents removed from the plan, notes and side drafts, archived documents                 | all are approved                       |
| children | Wait for tickets | the project's child projects | (no documents)                                                                             | all are done or ended                  |

### How a stage gets its state

Checked from the top; the first row that matches gives the state.

| Check | When                                                                    | The stage reads                                                                     |
| ----- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 1     | it has not started, or was skipped                                      | Not run                                                                             |
| 2     | a person stopped it, or marked the project done                         | Ended by a person                                                                   |
| 3     | its counted document is open again (a change of mind, a Reopen)         | that document's state                                                               |
| 4     | the router started the next stage                                       | Moved on                                                                            |
| 5     | the router started nothing more                                         | Last stage done                                                                     |
| 6     | a children stage whose child projects are not all done or ended         | Waiting on children                                                                 |
| 7     | an options stage whose overview is approved and no option is chosen yet | Choosing                                                                            |
| 8     | otherwise: its counted documents                                        | the worst of them: Being written, Being revised, Changes asked, In review, Approved |

### Stage-only states

| State               | Starts when                                                           | Ends when                                                                                                                                     | If it is stuck                                                               |
| ------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Not run             | the stage is in the router's list and has not started, or was skipped | Run now, or the loop reaches it: Being written                                                                                                | —                                                                            |
| Choosing            | an options stage's overview is approved                               | the owner chooses an option: Approved, and the other options read Not chosen; or Ask for new options: the overview goes back to Changes asked | changing the pick reopens the choice                                         |
| Waiting on children | a children stage is added: one child project per ticket               | every child project is done or ended                                                                                                          | the stuck child project is ended, or the owner marks the parent project done |

## Markers

Markers sit on open states. They are not states of their own.

| Marker           | On                           | Means                                                                        |
| ---------------- | ---------------------------- | ---------------------------------------------------------------------------- |
| Run failed       | Being written, Being revised | the newest run on the current document failed                                |
| Update           | later stages                 | an earlier stage changed: incoming, then being updated, or marked Not needed |
| Parked           | the project and its stages   | the owner parked the project, until a date                                   |
| Issue to confirm | a set that joined a project  | the set's issue and the project's issue differ                               |

Update is the one mechanism for a change of mind, a Reopen, a re-chosen option, running a skipped stage, and a
changed trigger. If the text did not change, there is no update.

Parked work keeps its state, leaves Waiting for me, and no agent or router starts on it. On its date it returns to the
owner's Waiting for me ("pick it up or extend"); it never restarts by itself.

## Project states

| State  | When                                                     |
| ------ | -------------------------------------------------------- |
| Open   | any stage is open, including a stage waiting on children |
| Parked | the owner parked it, until a date                        |
| Done   | the last stage is Last stage done                        |
| Ended  | a person stopped it or marked it done                    |

Reopen returns a done or ended project to open, with its history kept. Issue status in Jira or Linear never changes a
project's state. A parent project's state does not depend on its child projects, except through a children stage; its
page shows how many child projects are done.

## Words per state

What each surface shows. Names are examples: feature-writer is the writing agent, feature-router the router, Dana the
owner, and Lee and Priya reviewers. "Has it" names whoever the work is waiting on.

| State                          | Code                  | Done | Has it         | Working | Document page                                                                                      | Work card                                       | Projects strip          |
| ------------------------------ | --------------------- | ---- | -------------- | ------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ----------------------- |
| Not run                        | `not_run`             | no   | nobody         | no      | (no document yet)                                                                                  | Critique · not run                              | ○ Critique              |
| Being written                  | `being_written`       | no   | agent          | yes     | Being written / feature-writer is writing v1                                                       | Directions · being written · feature-writer     | Directions · writing    |
| Being written, no live run     | `being_written`       | no   | owner          | no      | Being written / Nobody is writing it now. Send it for review, or start a run.                      | Directions · being written · nobody writing     | Directions · not sent   |
| In review                      | `in_review`           | no   | reviewers      | no      | In review · 1 of 3 approved / Waiting for Lee and Priya                                            | Directions · in review · waiting for Lee, Priya | Directions · in review  |
| Changes asked, others owe      | `changes_asked`       | no   | reviewers left | no      | Changes asked / Priya asked for changes. Goes back for v2 once Lee answers.                        | Directions · changes asked · waiting for Lee    | Directions · changes    |
| Changes asked, nobody left     | `changes_asked`       | no   | router         | no      | Changes asked / Priya asked for changes. Goes back for v2.                                         | Directions · changes asked · going back for v2  | Directions · changes    |
| Being revised                  | `being_revised`       | no   | agent          | yes     | Being revised · v2 / feature-writer is writing v2 from 3 comments                                  | Directions · being revised · feature-writer     | Directions · revising   |
| Being revised, no live run     | `being_revised`       | no   | owner          | no      | Being revised · v2 / Nobody is writing it now. Send it for review, or start a run.                 | Directions · being revised · nobody writing     | Directions · not sent   |
| Choosing                       | `choosing`            | no   | owner          | no      | Choosing / Pick one of 3 directions                                                                | Directions · choosing · waiting for Dana        | Directions · choosing   |
| Waiting on children            | `waiting_on_children` | no   | nobody         | no      | Waiting on children · 2 of 3 done                                                                  | Wait for tickets · 2 of 3 done                  | Waiting on 1 ticket     |
| Approved                       | `approved`            | no   | router         | yes     | Approved · picking next step / feature-router is choosing what comes next                          | Directions · approved · feature-router choosing | Directions ✓ · next…    |
| Approved without waiting       | `approved`            | no   | router         | yes     | Approved without waiting by Dana (Lee, Priya skipped) / feature-router is choosing what comes next | Directions · approved · feature-router choosing | Directions ✓ · next…    |
| Moved on                       | `moved_on`            | yes  | nobody         | no      | Approved · moved on to Critique →                                                                  | Done: Directions · moved on to Critique         | Directions ✓ → Critique |
| Last stage done                | `last_stage_done`     | yes  | nobody         | no      | Approved · project done                                                                            | Done: Plan · project done                       | Done                    |
| Ended by a person, stopped     | `ended`               | yes  | nobody         | no      | Ended · stopped by Dana / the reason, if one was given                                             | Done: Critique · stopped by Dana                | Ended                   |
| Ended by a person, marked done | `ended`               | yes  | nobody         | no      | Ended · project marked done by Dana                                                                | Done: Critique · project marked done by Dana    | Ended                   |
| Not chosen                     | `not_chosen`          | yes  | nobody         | no      | Not chosen · B was picked                                                                          | (under its overview)                            | —                       |
| Archived                       | `archived`            | —    | nobody         | no      | Archived / Unarchive to bring it back                                                              | (hidden)                                        | —                       |

Markers add to the words of the state they sit on:

| Marker           | Code             | Has it | Working | Document page                                       | Work card                                    | Projects strip    |
| ---------------- | ---------------- | ------ | ------- | --------------------------------------------------- | -------------------------------------------- | ----------------- |
| Run failed       | `run_failed`     | owner  | no      | + run failed / The last run failed. Retry, or stop. | … · run failed                               | … · failed        |
| Update incoming  | `update`         | agent  | no      | + Update incoming from Directions v2                | … · update incoming                          | … · update        |
| Being updated    | `update`         | agent  | yes     | + Being updated from Directions v2                  | … · being updated                            | … · update        |
| Parked           | `parked`         | nobody | no      | + Parked by Dana · until Mon                        | … · parked until Mon (out of Waiting for me) | Parked            |
| Issue to confirm | `issue_conflict` | owner  | —       | + Issue to confirm: JIRA-9 or JIRA-123              | … · issue to confirm                         | … · confirm issue |

Project states:

| State  | Code     | Projects strip  |
| ------ | -------- | --------------- |
| Open   | `open`   | stage chips     |
| Parked | `parked` | Parked          |
| Done   | `done`   | Done            |
| Ended  | `ended`  | Ended · by Dana |

## Actions per state

Only the actions a viewer may use are offered.

| State               | Reviewer is offered                                                                                    | Owner is offered                              | Never offered                               |
| ------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------- | ------------------------------------------- |
| Not run             | —                                                                                                      | Run now                                       | anything about reviews                      |
| Being written       | —                                                                                                      | Stop                                          | Approve, Request changes                    |
| In review           | Approve · Request changes; the final approver: Approve without waiting                                 | Change reviewers · Stop                       | Reopen                                      |
| Changes asked       | Reviewers left: Approve · Request changes; the asker: Change my verdict, until the next version starts | Stop                                          | Approve for the asker                       |
| Being revised       | —                                                                                                      | Stop                                          | Approve, Request changes on the old version |
| Choosing            | —                                                                                                      | Choose an option · Ask for new options · Stop | Archive any option                          |
| Waiting on children | —                                                                                                      | Stop                                          | anything about reviews                      |
| Approved            | Change my verdict                                                                                      | Stop (the router is choosing)                 | Request changes, "ask someone to reopen"    |
| Moved on            | Change my verdict (the next stage gets an update)                                                      | Reopen                                        | Request changes                             |
| Last stage done     | —                                                                                                      | Reopen                                        | Change my verdict                           |
| Ended by a person   | —                                                                                                      | Reopen                                        | any review action                           |
| Not chosen          | —                                                                                                      | Choose this instead                           | any review action                           |
| Archived            | —                                                                                                      | Unarchive                                     | Make current, Choose                        |
| + Run failed        | —                                                                                                      | Retry · Stop                                  | —                                           |
| + Update incoming   | —                                                                                                      | Not needed                                    | —                                           |
| + Parked            | — (out of Waiting for me)                                                                              | Unpark · Change date                          | Run now, Retry                              |
| + Issue to confirm  | —                                                                                                      | Use JIRA-123 · Switch project to JIRA-9       | —                                           |
| Project open        | —                                                                                                      | Park · Stop · Mark done · Attach issue        | Reopen                                      |
| Project parked      | —                                                                                                      | Unpark · Stop · Mark done                     | Park                                        |
| Project done, ended | —                                                                                                      | Reopen                                        | Park, Stop, Mark done                       |

Always available where allowed: comment, read history, and archive a document that no stage counts.
