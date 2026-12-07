---
id: finish-and-replace-documents
title: Finish and replace documents (doc_finish, finish_document, replaces, replace_document)
summary: Close working material without review with doc_finish or finish_document, and retire older documents with replaces on doc_create and doc_publish_version, or replace_document. Who may, and what is refused.
audience: operator
tags:
  [
    finish,
    hand to router again,
    see what router did,
    take back,
    take it back,
    undo finish,
    stop the work,
    too_late,
    start over,
    keep it running,
    project_running,
    finishProject,
    brief,
    finished,
    doc_finish,
    finish_document,
    replace,
    replaced,
    replaces,
    replace_document,
    document_finish_refused,
    document_replace_refused,
    Done,
    comments on a replaced document,
  ]
appliesTo: ">=0.12.0"
---

# Finish and replace documents

Not every document needs a decision. Working material the next stage reads (research notes, an outline, a draft a builder works from) can be **finished**, and a document a newer one supersedes (QA round 2 by round 3) can be **replaced**. Both close the document without a verdict and tell the set's review router once.

## Finish

| Tool                          | Who                               | Does                                                                                          |
| ----------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------- |
| `finish_document` (MCP)       | The person who owns the document  | `documentId`, optional `note` (stored redacted). The document becomes **Finished by author**. |
| `doc_finish` (native agent)   | The agent that wrote the document | The same, for an agent's own draft.                                                           |
| **Mark finished** on the page | The owner                         | A confirm step with an optional note.                                                         |

On a document with a review router (its own, its set's, or its writer's), finishing is how it goes to that router: the Review tab's draft card says "Marking it finished hands it to <router>, which decides what starts next." and offers **Finish and hand to <router>** as its primary button, with starting a review beside it. The page's top bar shows the same button beside the review status, so it is visible without opening the Review tab; it opens the finish step, headed **Finish and hand to <router>**, which says first what starts: "This hands this document to <router>, which decides what happens next (for example starting an agent to work on it). You'll see it under Your projects in progress.", then "Usually next in this loop: Directions." when its router declares a later stage (a pointer, never a promise); it never says that nothing waits on it, since its router takes it (an optional note, then the same button again to confirm). `finish_document`'s description says the same. Afterwards the card says "Handed to <router>." and "<router> is deciding what starts next…", then what the router did, as it arrives: "<router> started <agent>." or "<router> started nothing."; a refused start shows only why it was not routed.

A brief (a document outside any set and plan, with a router) reads its hand-off as a state, the same on the page, the work index and `get_document`'s `state.label`: **Handed to <router>** with "<router> is deciding what starts next…" until the router starts an agent, then "<router> started <agent>.", and **Started Directions** ("<router> started the Directions.") once that agent has written the first stage. Its card has no "Nothing waits on it" and no Submit once it is handed to its router, even after the router started nothing: to have it reviewed, **Take it back** to a draft first (while no agent has started), or **Hand to <router> again**. Its badge's tooltip (on its page and its row on the work index) is that same sentence, what the hand-off did, never Finished's "Its author closed it. It didn't go through review."; `list_work` gives it as the document's `stateDetail`, and **Your projects in progress** says it too. If the router's run ends having started no agent, the brief reads "<router> ran and started no agent." and asks its owner, on the card and on **Waiting for me**. The card (and `get_document`'s `reviewText`, for the owner) adds "Nothing is being written from this brief. See what <router> did to learn why, then hand it again, or add what it needs to the brief first.": **See what <router> did** opens the Routing log, and **Hand to <router> again** finishes it again so the router is told again (`finish_document` with `handAgain: true`; only the person who owns it, and only after such a run, else `document_finish_refused` with `not_needed`). `get_document` gives the hand-off as `handoff` (`routerRunId`, `startedSetId`, `nothing`, `canHandAgain`, `canTakeBack`, `canStopWork`, `canAddToBrief`). Once the project it started has ended, the brief reads **Done** ("It started the Directions. The project is done: nothing more starts from it.") like every other page of that project, with no **Add to the brief** and no too-late line. The feature it starts is named after the brief and has it as its first stage (see [The work index](work-index.md)).

### Take a brief back

Until its router starts an agent, the person who owns a finished brief can **Take it back**: on its Review tab (under "Taking it back makes it a draft again: <router> does not start anything from this finish.") and on its row under **Your projects in progress** on **Waiting for me**. `finish_document` with `takeBack: true` does the same, and `get_document`'s `handoff.canTakeBack` says when it applies. Taking it back:

- cancels the routing of that finish when the router has not been started yet (nothing waiting to start, or waiting for its work's router slot), so the router never runs for it;
- stops the router's run when it is already going but has started no agent, under the same rule as `stop_run` (you can see the run and have execute on the router); when you may not stop it, the take-back is refused;
- returns the brief to a **draft** you can edit, with a **took back the finish** event in its History.

It is refused with `document_finish_refused` and `too_late` once the router has started an agent, or while the router is being started at that very moment. Then the card says "Too late to take back: <agent> is already working." and offers **Stop the work…** instead (`finish_document` with `stopWork: true`; `handoff.canStopWork`): it stops the runs the router started, each only when `stop_run` would let you stop it, then the router's run, when `stop_run` would let you stop that. Stopping the router's run also stops anything it started that is still going, as `stop_run` on it does. The card says how many runs were stopped, and how many are still going because you may not stop them. The brief stays finished, and its history keeps the hand-off. Once the first stage is written, the card says "Too late: <router> already started <agent>." (the same line is in `review_document`'s and `get_document`'s `reviewText`), and you stop the work from the project instead (see [Park and stop work](park-and-stop-work.md)). If nothing arrives within about a minute, the card says "No outcome yet; reload to check." One alternative of a set is finished with its group: while another alternative of the group is still Working or Waiting, its finish is not handed to the router, **Mark finished** stays under **Owner actions**, and the Review tab says the router gets it with the rest of its group once the other alternatives are finished. When the last of them is finished, each alternative finished before it says "Handed to <router> with the rest of its group." and what the router did with the group. A draft whose set has moved on (another document of the set has an open review round: in review, or changes requested and not yet revised; or another alternative of its group was finished and handed the group to the router after the draft's current version) reads "Part of <that document>" and its Review tab says "Nothing is being worked on it now.". While that other document's review round is open it is not offered **Finish and hand to <router>** (finishing would start the router mid-review; **Mark finished** stays under **Owner actions**); in the routed-group case it keeps the button only when finishing it would hand it to the router (see [Document states](document-states.md)). Without a router the Review tab is as before.

### Add to the brief after it is too late

Once it is too late to take it back, the brief's Review tab also offers **Add to the brief** to the person who owns it. The button puts the cursor at the end of the brief. There is no separate action: your edit is the brief's next version, which makes it a draft (Working) again.

While the project the brief started is still running (a first stage that is not stopped or done, parked ones included, or an agent its router started that is still going), finishing a new version never starts a second project beside it. The line beside **Add to the brief** says so: "<stage> is still running from this brief. To add to it, edit the brief: when you finish the new version, you choose to stop <stage> and start over from it, or keep <stage> running." Its draft's Review tab says the same, and **Finish v<n>** asks you first:

- **Stop it and start over from v<n>**: every stage of that project is stopped (its documents read **Stopped**, with the reason "Started over from a new version of its brief"), and so are its runs still going, each only when `stop_run` would let you stop it. Then v<n> is handed to the router as a first finish: it starts the loop again from the new version, told what it already started.
- **Keep it running**: the finish is recorded and nothing new starts. The finished brief's card says "Kept the earlier work running: nothing new started from this version." and the brief keeps its earlier hand-off.

When you keep it and the edit lands on the work (its first stage's reviewed document, its overview rather than a draft option, is still a draft, in review or has changes requested; before any stage exists, while the agent the router started is still writing), that stage goes on hold for the new version (an agent's document written later from the old version is held when it is submitted). A stage counts as written from the brief when the router started it from the brief, whether or not its text links the brief. On the held stage, its owner chooses:

- **Redo the <stage> from v<n>**: its agent rewrites the stage from the new version, and every later stage built on it, approved ones included, closes as **replaced** by it. The confirm says so: "Every later stage built on it closes as replaced: the loop builds them again once it is approved." Only the owner's Redo does this; another writer's rewrite, or a plain send of comments, rewrites the stage alone.
- **Keep the <stage>**: Review as is. The stage and everything after it stay as they are.

Once that project ended (every first stage stopped or done, and no agent of its router still going), nothing asks: "To add to the brief, edit it: your edit makes v<n+1> and puts it back to Working. <agent> started from v<n>; your edit does not reach it or stop it. Finish v<n+1> to hand it to <router> again: it is told what it already started and decides what happens next." Finishing it hands the new version to the router, whose run is told which agents its earlier runs on the brief started.

Over MCP: `get_document`'s `handoff.canAddToBrief`, the same lines in `reviewText`, and on the draft `finishProject` (the running project's first stage) and `finishHeldBy` (the stage that goes on hold), then `publish_version`. A person's `finish_document` on such a draft must say what happens: `then: "start_over"` (returns `runsStopped` and `runsNotStopped`) or `then: "keep"`; without it, it is refused with `document_finish_refused` and `project_running`. An agent's finish keeps the project. On the held stage, `hold.brief`, and `send_threads_to_agent` with `rewrite: true` (Redo) or `clear_input_change` (Keep).

Only a **draft** can be finished. A finished document is not locked: a new version published by its author (a run of the document's own agent) or its owner makes it a draft (Working) again; a new version from anyone else with write access leaves it finished. A [report's](report-documents.md) own run publishes its new version finished, and the Review tab of a report's document says so. An agent cannot finish a document in a gate set or one ever submitted for review, a plan's documents are never finished (a [report's](report-documents.md) are: they are published finished, and the owner can finish one again after editing it), and a status page never is. Refusals carry a reason: [`document_finish_refused`](errors/document-finish-refused.md).

A finished document (other than a brief handed to its router, above) can be **submitted for review** as it is: whoever may submit a draft (its owner with `submit_for_review` or **Submit for review** on its Review tab, or an agent with write through `doc_submit_for_review`) sends it from Finished to Waiting. Its current version is reviewed, with no new version, the event is the usual **submitted**, and the reviewers and the review router are told as for a draft. From then on it goes through review like any submitted document and can't be marked **Finished by author** again. A report's document can be sent for review this way too; its set is still never built from.

## Replace

- `replaces` on `doc_create` and on `doc_publish_version` (an array of document ids): the new or updated document replaces those, in the same call. At most 20.
- `replace_document` (MCP, people): `documentIds` and `byDocumentId`. Unlike an agent, a person may replace a document that is in review.
- **Mark replaced by…** on the Review tab: pick a newer document of the set or paste a link.

Each replaced document becomes **Done · Replaced**, read-only, and links to the newer one. The documents must be in the same set as the replacing one, or written by the same agent, and the caller must be able to write them. Comments stay where they are: a replaced document is locked, so a comment on it is not sent to an agent. Its **Comments** panel says once "This document was replaced by <title>. Comment there: comments here stay on this document and are not sent to anyone working on it.", with a link, and `list_comment_threads` returns `replacedBy` and the same line, both only when you can read the newer document. A stage the loop carried into a later stage says instead "This stage was carried into <title>. While it links here, open comments on this document, new ones too, are listed there under Comments on inputs, where its owner or a writer can send them to its agent." (see [Comments on a document's inputs](input-comments.md)). `reopen_document` takes a replaced document back. If any is refused, nothing is replaced: `replace_document` and **Mark replaced by…** return [`document_replace_refused`](errors/document-replace-refused.md). With `replaces` the document or version is stored first and the call does not fail: its result carries `replaceRefused` with the reason (`scope`, `state`, `plan`, `self` or `status_page`) and nothing is replaced.

Both are refused with [`work_parked`](errors/work-parked.md) when an agent acts on parked work.

## Finish, replace or close a stage?

- **Finish** a draft its own author closes without review.
- **Replace** older documents of the same set, or by the same agent, with a newer one.
- **Close a stage** when the loop has moved past a whole set: its router (`doc_close_stage`) or a person (`close_stage`) closes every open document of it at once, replaced by a later stage's document or declined, drafts and documents with changes requested included. See [Close a stage the loop moved past](close-stage.md).

Related: [Close a stage the loop moved past](close-stage.md) · [Report documents](report-documents.md) · [Document states and outcomes](document-loop-states.md) · [Native agents and documents](native-agent-documents.md) · [Review and approve documents](document-review.md)

See also [Document review states and transitions](document-states.md): the state diagram, and who can make each transition.
