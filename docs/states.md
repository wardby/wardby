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
    Content: Content
    Content: Not in review
    Option: Option
    Option: Not chosen yet, never reviewed
    Chosen: Chosen
    Chosen: Its stage chose it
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
    Option --> Chosen
    Option --> NotChosen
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
    note right of Content
        A document its stage does not count:
        an older document, a note or a side draft.
        Never reviewed.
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
    class BeingWritten, InReview, Choosing, ChangesAsked, BeingRevised, Approved, Option, Update, KeyOpen open
    class NotChosen, Chosen, MovedOn, ProjectDone, Ended, KeyEnded ended
    class Archived, Content, Parked, KeyOff off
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
| Option        | an option of an options stage before its stage chooses                               |
| Chosen        | the option its options stage chose                                                   |
| Archived      | `archived`; Unarchive returns the document to the state it was in                    |
| Content       | any; the document is in a set whose stage does not count it                          |

Document rules:

| When                                                                            | Then                                                                                                                                                                                                |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Being written or Being revised, with a live run                                 | someone is writing                                                                                                                                                                                  |
| Being written or Being revised, no live run (it ended, or a person is drafting) | the owner has it, and the page says so                                                                                                                                                              |
| a document is revised                                                           | it gets a new version of the same document, never a new document                                                                                                                                    |
| a reviewer changes their mind on an approved document                           | it moves to Changes asked, and later stages get the Update marker                                                                                                                                   |
| a document is archived (from any state)                                         | it is off the board: not an outcome                                                                                                                                                                 |
| a document is rejected                                                          | it goes back for a redo (Changes asked); there is no rejected state                                                                                                                                 |
| the owner wants to drop the work                                                | the owner stops it                                                                                                                                                                                  |
| a document is in a set whose stage does not count it                            | it is Content: never reviewed, and Start review is refused                                                                                                                                          |
| a document is an option of an options stage                                     | it is Option until its stage chooses, then Chosen or Not chosen; while its stage is Choosing its owner may choose it from its own page (Choose this option) or from the overview (Choose an option) |

When a reviewer asks for changes:

| Who                             | What happens                                                        |
| ------------------------------- | ------------------------------------------------------------------- |
| The document                    | goes back for the next version at once; it does not wait for others |
| A reviewer who had not answered | is offered nothing on this version, and reviews the next version    |
| That reviewer's comments        | go to the writer too                                                |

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
    WaitingOnChildren --> MovedOn: the router starts the next stage
    WaitingOnChildren --> LastStageDone: the router starts nothing more
    note right of Ended
        A stage's state is its current document's state;
        Not run, Choosing and Waiting on children are stage-only.
        ↻ Reopen sends an ended stage back to In review.
        Any open stage can be ended by a person.
        Not run → Being written when someone presses
        Run now, or the loop reaches it.
        The router is asked each time a child project finishes.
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

| Shape    | Example          | Counted                      | Not counted                                                                                | Approved when                                               |
| -------- | ---------------- | ---------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| single   | Critique         | the current document         | older documents, notes and side drafts, archived documents                                 | it is approved                                              |
| options  | Directions       | the overview only            | the options (read and compared, never reviewed), notes and side drafts, archived documents | it is approved and an option is chosen                      |
| bundle   | Plan             | every document in the plan   | documents removed from the plan, notes and side drafts, archived documents                 | all are approved                                            |
| children | Wait for tickets | the project's child projects | (no documents)                                                                             | never: the router decides after each child project finishes |

### How a stage gets its state

Checked from the top; the first row that matches gives the state.

| Check | When                                                                    | The stage reads                                                                     |
| ----- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 1     | it has not started, or was skipped                                      | Not run                                                                             |
| 2     | a person stopped it, or marked the project done                         | Ended by a person                                                                   |
| 3     | its counted document is open again (a change of mind, a Reopen)         | that document's state                                                               |
| 4     | the router started the next stage                                       | Moved on                                                                            |
| 5     | the router finished the project (see How a router finishes)             | Last stage done                                                                     |
| 6     | a children stage the router has not moved on from                       | Waiting on children                                                                 |
| 7     | an options stage whose overview is approved and no option is chosen yet | Choosing                                                                            |
| 8     | otherwise: its counted documents                                        | the worst of them: Being written, Being revised, Changes asked, In review, Approved |

### Stage-only states

| State               | Starts when                                                           | Ends when                                                                                                                                     | If it is stuck                                                               |
| ------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Not run             | the stage is in the router's list and has not started, or was skipped | Run now, or the loop reaches it: Being written                                                                                                | —                                                                            |
| Choosing            | an options stage's overview is approved                               | the owner chooses an option: Approved, and the other options read Not chosen; or Ask for new options: the overview goes back to Changes asked | changing the pick reopens the choice                                         |
| Waiting on children | a children stage is added: one child project per ticket               | the router, asked each time a child project finishes, starts the next stage or starts nothing more                                            | the stuck child project is ended, or the owner marks the parent project done |

### How a router finishes

A router's finish is a setting of the router: implicit (the default) or explicit.

| Router's finish | Its run after an approval starts nothing, and it does not say the work is done   | It says the work is done (project_done) |
| --------------- | -------------------------------------------------------------------------------- | --------------------------------------- |
| implicit        | Last stage done                                                                  | Last stage done                         |
| explicit        | the stage stays Approved, waiting on the router's reason; the project stays open | Last stage done                         |

The router saying where things stand:

| The router                                                   | Then                                                            |
| ------------------------------------------------------------ | --------------------------------------------------------------- |
| says the work is done while the newest stage is approved     | the project is done, and its history shows the router's reason  |
| says the work is done while the newest stage is not approved | refused: project_done_not_approved                              |
| says what it is waiting on (project_waiting)                 | the stage reads Approved, waiting on that reason                |
| stays, waiting on a reason                                   | the project's history shows when, the router, and the reason    |
| stays without saying why                                     | the stage reads Approved, waiting on the router, with no reason |

Leaving the wait:

| When                                       | Then                                                                                    |
| ------------------------------------------ | --------------------------------------------------------------------------------------- |
| a review action happens on the stage's set | it routes to the router as before; the router moves on, stays, or says the work is done |
| the owner marks the project done           | the project is ended, as Mark done always does                                          |

## Markers

Markers sit on open states. They are not states of their own.

| Marker           | On                           | Means                                                                                                                                                    |
| ---------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run failed       | Being written, Being revised | the newest run on the current document failed                                                                                                            |
| Update           | later stages                 | an earlier stage changed: incoming until the earlier stage's new version is approved, then being updated while an agent applies it, or marked Not needed |
| Parked           | the project and its stages   | the owner parked the project, until a date                                                                                                               |
| Issue to confirm | a set that joined a project  | the set's issue and the project's issue differ                                                                                                           |

The Update marker, step by step:

| Step                   | The earlier stage (Directions)                          | The later stage (Critique) shows                                     |
| ---------------------- | ------------------------------------------------------- | -------------------------------------------------------------------- |
| 1                      | changes: a change of mind, a Reopen, or a changed input | · Update incoming from Directions v2                                 |
| 2                      | is being redone                                         | · Update incoming (its agent may keep writing)                       |
| 3                      | its new version is approved                             | the router starts an agent on it: · Being updated from Directions v2 |
| 4                      | —                                                       | the agent finishes, and the notice goes away                         |
| any time before step 3 | —                                                       | Dana says Not needed: the notice goes away, and nothing is redone    |

What puts the Update marker on later stages (it is the one mechanism for all of these):

| An earlier stage has                   | Update |
| -------------------------------------- | ------ |
| a change of mind                       | yes    |
| a Reopen                               | yes    |
| a re-chosen option                     | yes    |
| a skipped stage run                    | yes    |
| a changed trigger                      | yes    |
| any of these, but the text is the same | no     |

Parked work:

| While parked          | What happens                                                      |
| --------------------- | ----------------------------------------------------------------- |
| Its state             | stays as it was                                                   |
| Waiting for me        | it leaves it                                                      |
| Agents and the router | start nothing on it                                               |
| On its date           | it returns to the owner's Waiting for me ("pick it up or extend") |
| By itself             | it never restarts                                                 |

## Telling who has it

Who is told:

| When                                                  | Who is told                                          |
| ----------------------------------------------------- | ---------------------------------------------------- |
| a person joins Has it (their Waiting for me)          | that person, by the `waiting_for_me` event           |
| the owner joins Has it, and a team owns the project   | each member of the owning team                       |
| Has it is an agent, the router or nobody              | nobody                                               |
| a reviewer gives their verdict on the current version | nobody: they leave Has it                            |
| a new version is sent for review                      | each reviewer who owes a verdict on it, told again   |
| a parked project's date passes                        | the owner (Parked, date passed)                      |
| a set's issue and the project's issue differ          | the owner (Issue to confirm)                         |
| the same person, document version and state again     | nobody: one message each                             |
| the person turned the event off                       | nobody; a subscription for one document still counts |

What the message shows, by state:

| State                          | Message                                                                                                                     | Link           |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | -------------- |
| In review                      | Directions · Feature brief · In review · 1 of 3 approved · waiting for Lee and Priya                                        | Open to review |
| Choosing                       | Directions · Feature brief · Choosing · pick one of 3 directions · waiting for Dana                                         | Choose…        |
| Being written, no live run     | Directions · Feature brief · Being written · nobody is writing                                                              | Open           |
| + Run failed                   | Directions · Feature brief · Being written · nobody is writing · run failed                                                 | Open           |
| Being revised, no live run     | Directions · Feature brief · Being revised · v2 · nobody is writing                                                         | Open           |
| Approved, waiting on a reason  | Directions · Feature brief · Approved · waiting on: target user is empty                                                    | Open           |
| Approved, waiting on no reason | Directions · Feature brief · Approved · waiting on feature-router · no reason given                                         | Open           |
| + Parked, date passed          | Directions · Feature brief · In review · 1 of 3 approved · waiting for Lee and Priya · Parked by Dana · was due Mon         | Open           |
| + Issue to confirm             | Directions · Feature brief · In review · 1 of 3 approved · waiting for Lee and Priya · Issue to confirm: JIRA-9 or JIRA-123 | Open           |

## Project states

| State  | When                                                     |
| ------ | -------------------------------------------------------- |
| Open   | any stage is open, including a stage waiting on children |
| Parked | the owner parked it, until a date                        |
| Done   | the last stage is Last stage done                        |
| Ended  | a person stopped it or marked it done                    |

Project rules:

| When                                                           | Then                                                                              |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| the owner reopens a done or ended project                      | it is open again, with its history kept                                           |
| the owner reopens a done project and no review action was held | the router is asked again what comes next, with the owner's note if one was given |
| the issue's status changes in Jira or Linear                   | the project's state does not change                                               |
| a child project changes state                                  | the parent's state does not change, except through a children stage               |
| someone opens a parent project's page                          | it shows how many child projects are done                                         |

## Words per state

One label per state, the same on every surface:

| Surface        | Shows                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------- |
| Document page  | the label, and a detail line under it that adds information, never a new name                           |
| Work card      | the label                                                                                               |
| MCP            | the label and the state's code                                                                          |
| Projects strip | the stage's name and the state's name                                                                   |
| Side bar card  | a document's full name, then its label; In review counts that document's own reviewers                  |
| Notification   | the stage's name, the document's full name, then its label, and the Work card's lead button as the link |

Names in the tables are examples:

| Name           | Is                |
| -------------- | ----------------- |
| feature-writer | the writing agent |
| feature-router | the router        |
| Dana           | the owner         |
| Lee, Priya     | reviewers         |

| State                                      | Code                  | Done | Has it    | Working | Label (document page and Work card)                                                                | Detail line (document page only)           | Projects strip                         |
| ------------------------------------------ | --------------------- | ---- | --------- | ------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------- |
| Not run                                    | `not_run`             | no   | nobody    | no      | Not run                                                                                            | —                                          | Critique · Not run                     |
| Being written                              | `being_written`       | no   | agent     | yes     | Being written · feature-writer is writing v1                                                       | —                                          | Directions · Being written             |
| Being written, no live run                 | `being_written`       | no   | owner     | no      | Being written · nobody is writing                                                                  | Send it for review, or start a run.        | Directions · Being written             |
| In review                                  | `in_review`           | no   | reviewers | no      | In review · 1 of 3 approved · waiting for Lee and Priya                                            | —                                          | Directions · In review                 |
| Changes asked                              | `changes_asked`       | no   | router    | no      | Changes asked · going back for v2                                                                  | Priya asked for changes. Goes back for v2. | Directions · Changes asked             |
| Being revised                              | `being_revised`       | no   | agent     | yes     | Being revised · feature-writer is writing v2 for Priya's changes and 3 comments                    | —                                          | Directions · Being revised             |
| Being revised, no live run                 | `being_revised`       | no   | owner     | no      | Being revised · v2 · nobody is writing                                                             | Send it for review, or start a run.        | Directions · Being revised             |
| Choosing                                   | `choosing`            | no   | owner     | no      | Choosing · pick one of 3 directions · waiting for Dana                                             | —                                          | Directions · Choosing                  |
| Waiting on children                        | `waiting_on_children` | no   | nobody    | no      | Waiting on children · 2 of 3 done                                                                  | —                                          | Wait for tickets · Waiting on children |
| Approved                                   | `approved`            | no   | router    | yes     | Approved · feature-router is choosing what comes next                                              | —                                          | Directions · Approved                  |
| Approved without waiting                   | `approved`            | no   | router    | yes     | Approved without waiting by Dana (Lee, Priya skipped) · feature-router is choosing what comes next | —                                          | Directions · Approved                  |
| Approved, waiting on a reason              | `approved`            | no   | owner     | no      | Approved · waiting on: target user is empty                                                        | —                                          | Directions · Approved · Waiting on     |
| Approved, waiting on no reason             | `approved`            | no   | owner     | no      | Approved · waiting on feature-router · no reason given                                             | —                                          | Directions · Approved · Waiting on     |
| Approved, not in a project                 | `approved`            | yes  | nobody    | no      | Approved · no next step                                                                            | —                                          | —                                      |
| Approved without waiting, not in a project | `approved`            | yes  | nobody    | no      | Approved without waiting by Dana (Lee, Priya skipped) · no next step                               | —                                          | —                                      |
| Moved on                                   | `moved_on`            | yes  | nobody    | no      | Moved on · to Critique                                                                             | —                                          | Directions · Moved on                  |
| Last stage done                            | `last_stage_done`     | yes  | nobody    | no      | Last stage done · project done                                                                     | —                                          | Plan · Last stage done                 |
| Ended by a person, stopped                 | `ended`               | yes  | nobody    | no      | Ended · stopped by Dana                                                                            | the reason, if one was given               | Critique · Ended                       |
| Ended by a person, marked done             | `ended`               | yes  | nobody    | no      | Ended · project marked done by Dana                                                                | —                                          | Critique · Ended                       |
| Option, not chosen yet                     | `option`              | no   | nobody    | no      | Option · not chosen yet                                                                            | —                                          | —                                      |
| Chosen                                     | `chosen`              | yes  | nobody    | no      | Chosen                                                                                             | —                                          | —                                      |
| Not chosen                                 | `not_chosen`          | yes  | nobody    | no      | Not chosen · B was picked                                                                          | —                                          | —                                      |
| Archived                                   | `archived`            | —    | nobody    | no      | Archived                                                                                           | Unarchive to bring it back                 | —                                      |
| Content, not in review                     | `content`             | —    | nobody    | no      | Content · not in review                                                                            | —                                          | —                                      |

Off the board:

| State      | Where it shows                                |
| ---------- | --------------------------------------------- |
| Option     | under its overview, not as its own card       |
| Chosen     | under its overview, not as its own card       |
| Not chosen | under its overview, not as its own card       |
| Archived   | on the Work board's Archived tab only         |
| Content    | with its set's documents, not as its own card |

The Being revised label, by who asked and the open comment threads on the previous version:

| Asked for changes | Open comment threads | Label                                                                           |
| ----------------- | -------------------- | ------------------------------------------------------------------------------- |
| Priya             | 3                    | Being revised · feature-writer is writing v2 for Priya's changes and 3 comments |
| Priya             | 1                    | Being revised · feature-writer is writing v2 for Priya's changes and 1 comment  |
| Priya             | 0                    | Being revised · feature-writer is writing v2 for Priya's changes                |
| Priya and Lee     | 0                    | Being revised · feature-writer is writing v2 for Priya's and Lee's changes      |

Markers, added to the label and the strip of the state they sit on:

| Marker              | Code             | Has it          | Working         | Adds to the label                      | Detail line (document page only)     | Projects strip adds |
| ------------------- | ---------------- | --------------- | --------------- | -------------------------------------- | ------------------------------------ | ------------------- |
| Run failed          | `run_failed`     | owner           | no              | · run failed                           | The last run failed. Retry, or stop. | · Run failed        |
| Update incoming     | `update`         | the state's own | the state's own | · Update incoming from Directions v2   | —                                    | · Update            |
| Being updated       | `update`         | agent           | yes             | · Being updated from Directions v2     | —                                    | · Update            |
| Parked              | `parked`         | nobody          | no              | · Parked by Dana until Mon             | —                                    | · Parked            |
| Parked, date passed | `parked`         | owner           | no              | · Parked by Dana · was due Mon         | —                                    | · Parked            |
| Issue to confirm    | `issue_conflict` | owner           | —               | · Issue to confirm: JIRA-9 or JIRA-123 | —                                    | · Issue to confirm  |

Project states:

| State  | Code     | Projects strip  |
| ------ | -------- | --------------- |
| Open   | `open`   | stage chips     |
| Parked | `parked` | Parked          |
| Done   | `done`   | Done            |
| Ended  | `ended`  | Ended · by Dana |

The Active pill, on each open stage's card on the project page and its chip on the strip, as one viewer sees it:

| Has it                                   | Working | Pill                               |
| ---------------------------------------- | ------- | ---------------------------------- |
| the viewer                               | —       | Active · Needs you                 |
| agent                                    | yes     | Active · feature-writer writing    |
| router                                   | yes     | Active · feature-router choosing   |
| someone else                             | no      | Active · waiting for Lee and Priya |
| nobody, or a stage the viewer can't read | no      | Active                             |
| a stage not run, or done                 | —       | —                                  |

## Actions per state

Only the actions a viewer may use are offered.

| State                                      | Reviewer is offered                                                    | Owner is offered                              | Never offered                                                       |
| ------------------------------------------ | ---------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------- |
| Not run                                    | —                                                                      | Run now                                       | anything about reviews                                              |
| Being written                              | —                                                                      | Stop                                          | Approve, Request changes                                            |
| In review                                  | Approve · Request changes; the final approver: Approve without waiting | Change reviewers · Stop                       | Reopen                                                              |
| Changes asked                              | The asker: Change my verdict, until the next version starts            | Stop                                          | Approve, Request changes on the old version                         |
| Being revised                              | —                                                                      | Stop                                          | Approve, Request changes on the old version                         |
| Choosing                                   | —                                                                      | Choose an option · Ask for new options · Stop | Archive any option                                                  |
| Waiting on children                        | —                                                                      | Stop                                          | anything about reviews                                              |
| Approved                                   | Change my verdict                                                      | Stop (the router is choosing)                 | Request changes, "ask someone to reopen"                            |
| Approved, waiting on a reason              | Change my verdict                                                      | Stop                                          | Request changes                                                     |
| Approved, not in a project                 | Change my verdict                                                      | —                                             | Stop                                                                |
| Approved without waiting, not in a project | Change my verdict                                                      | —                                             | Stop                                                                |
| Moved on                                   | Change my verdict (the next stage gets an update)                      | Reopen                                        | Request changes                                                     |
| Last stage done                            | —                                                                      | Reopen                                        | Change my verdict                                                   |
| Ended by a person                          | —                                                                      | Reopen                                        | any review action                                                   |
| Option, not chosen yet                     | —                                                                      | Choose this option                            | any review action                                                   |
| Chosen                                     | —                                                                      | —                                             | any review action                                                   |
| Not chosen                                 | —                                                                      | Choose this instead                           | any review action                                                   |
| Archived                                   | —                                                                      | Unarchive                                     | Make current, Choose                                                |
| Content, not in review                     | —                                                                      | —                                             | Start review, any review action                                     |
| + Run failed                               | —                                                                      | Retry · Stop                                  | —                                                                   |
| + Update incoming                          | —                                                                      | Not needed                                    | —                                                                   |
| + Parked                                   | — (out of Waiting for me)                                              | Unpark · Change date                          | Run now, Retry                                                      |
| + Issue to confirm                         | —                                                                      | Use JIRA-123 · Switch project to JIRA-9       | —                                                                   |
| Project open                               | —                                                                      | Park · Stop · Mark done · Attach issue        | Reopen                                                              |
| Project parked                             | —                                                                      | Unpark · Stop · Mark done                     | Park                                                                |
| Project done, ended                        | —                                                                      | Reopen                                        | Park, Stop, Mark done, any review action (reopen the project first) |

Always available, where allowed:

| Action                                  |
| --------------------------------------- |
| Comment                                 |
| Read history                            |
| Archive a document that no stage counts |
