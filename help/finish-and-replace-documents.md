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
    keep going,
    redo,
    redo from a stage,
    build a stage again,
    brief changed,
    project_running,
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
group: Documents and review
---

# Finish and replace documents

Not every document needs a decision. Working material the next stage reads (research notes, an outline, a draft a builder works from) can be **finished**, and a document a newer one supersedes (QA round 2 by round 3) can be **replaced**. Both close the document without a verdict and tell the set's review router once.

## Finish

| Tool                          | Who                               | Does                                                                                          |
| ----------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------- |
| `finish_document` (MCP)       | The person who owns the document  | `documentId`, optional `note` (stored redacted). The document becomes **Finished by author**. |
| `doc_finish` (native agent)   | The agent that wrote the document | The same, for an agent's own draft.                                                           |
| **Mark finished** on the page | The owner                         | A confirm step with an optional note.                                                         |

On a document with a review router (its own, its set's, or its writer's), finishing is how it goes to that router: the Review tab's draft card says "Marking it finished sends it on. Then the next step is chosen." and offers **Finish and send on** as its primary button, with starting a review beside it. The page's top bar shows the same button beside the review status, so it is visible without opening the Review tab; it opens the finish step, headed **Finish and send on**, which says first what starts: "This sends this document on: the next step is chosen for it (for example an agent starts work on it). You'll see it under Your projects in progress.", then "Usually next in this loop: Directions." when its router declares a later stage (a pointer, never a promise); it never says that nothing waits on it, since its router takes it (an optional note, then the same button again to confirm). `finish_document`'s description says the same. Afterwards the card says "Sent to the team." and "Choosing what starts next…", then what the router did, as it arrives: "<router> started <agent>." or "<router> started no agent."; a refused start shows only why it was not routed.

A brief (a document outside any set and plan, with a router) reads its hand-off as a state, the same on the page, the work index and `get_document`'s `state.label`: **Sent on** (earlier wording: **Handed to <router>**) with "Choosing what starts next…" until the router starts an agent, then "Sent to the team.", and "Sent to the team · Directions started." once that agent has written the first stage. Its card has no "Nothing waits on it" and no Submit once it is sent on, even after nothing started from it: to have it reviewed, **Take it back** to a draft first (while no agent has started), or **Send on again** (earlier wording: **Hand again**, **Hand to <router> again**). Its badge's tooltip (on its page and its row on the work index) is that same sentence, what the hand-off did, never Finished's "Its author closed it. It didn't go through review."; `list_work` gives it as the document's `stateDetail`, and **Your projects in progress** says it too. If nothing starts from it (the router's run started no agent, or the hand-off was refused), the brief reads **Nothing started**, in amber, with one sentence giving the reason and what to do ("Nothing started: no next stage was chosen. See the run in Routing details, add what it needs to the brief, then send it on again."), and asks its owner, on the card and on **Waiting for me** (the reasons are in [Nothing started after a hand-off](errors/handoff-started-nothing.md)). **See what happened** (earlier wording: **See what <router> did**, **See what the team did**) opens the Routing details, and **Send on again** finishes it again so the router is told again (`finish_document` with `handAgain: true`; only the person who owns it, and only after such a run, else `document_finish_refused` with `not_needed`). `get_document` gives the hand-off as `handoff` (`routerRunId`, `startedSetId`, `nothing`, `canHandAgain`, `canTakeBack`, `canStopWork`, `canAddToBrief`). Once the project it started has ended, the brief reads the project page's own end: **Done** ("It started the Directions. The project is done: nothing more starts from it."), **Stopped** ("… The project was stopped: …") or **Ended · 1 done, 1 stopped** ("… The project has ended: …"), like every other page of that project, with no **Add to the brief** and no too-late line. The feature it starts is named after the brief and has it as its first stage (see [The work index](work-index.md)).

### Take a brief back

Until its router starts an agent, the person who owns a finished brief can **Take it back**: on its Review tab (under "Taking it back makes it a draft again: <router> does not start anything from this finish.") and on its row under **Your projects in progress** on **Waiting for me**. `finish_document` with `takeBack: true` does the same, and `get_document`'s `handoff.canTakeBack` says when it applies. Taking it back:

- cancels the routing of that finish when the router has not been started yet (nothing waiting to start, or waiting for its work's router slot), so the router never runs for it;
- stops the router's run when it is already going but has started no agent, under the same rule as `stop_run` (you can see the run and have execute on the router); when you may not stop it, the take-back is refused;
- returns the brief to a **draft** you can edit, with a **took back the finish** event in its History.

It is refused with `document_finish_refused` and `too_late` once the router has started an agent, or while the router is being started at that very moment. Then the card says "Too late to take back: the next stage is already being written." and offers **Stop the work…** instead (`finish_document` with `stopWork: true`; `handoff.canStopWork`): it stops the runs the router started, each only when `stop_run` would let you stop it, then the router's run, when `stop_run` would let you stop that. Stopping the router's run also stops anything it started that is still going, as `stop_run` on it does. The card says how many runs were stopped, and how many are still going because you may not stop them. The brief stays finished, and its history keeps the hand-off. Once the first stage is written, the card says "Too late: the next stage is already being written." (the same line is in `review_document`'s and `get_document`'s `reviewText`). **Stop the work…** stays while the router's run or a run it started is still going; after that you stop the work from the project instead (see [Park and stop work](park-and-stop-work.md)). The too-late line shows whenever Take it back is gone, until you press **Dismiss**; a dismissed line stays away after a reload, in this browser, until the brief is finished again. If nothing arrives within about a minute, the card says "No outcome yet; reload to check." One alternative of a set is finished with its group: while another alternative of the group is still Working or Waiting, its finish is not handed to the router, **Mark finished** stays under **Owner actions**, and the Review tab says the router gets it with the rest of its group once the other alternatives are finished. When the last of them is finished, each alternative finished before it says "Sent to the team with the rest of its group." and what the router did with the group. A draft whose set has moved on (another document of the set has an open review round: in review, or changes requested and not yet revised; or another alternative of its group was finished and handed the group to the router after the draft's current version) reads "Part of <that document>" and its Review tab says "Nothing is being worked on it now.". While that other document's review round is open it is not offered **Finish and send on** (finishing would start the router mid-review; **Mark finished** stays under **Owner actions**); in the routed-group case it keeps the button only when finishing it would hand it to the router (see [Document states](document-states.md)). Without a router the Review tab is as before.

### Add to the brief after it is too late

Once it is too late to take it back, the brief's Review tab also offers **Add to the brief** to the person who owns it. The button puts the cursor at the end of the brief. There is no separate action: your edit is the brief's next version, which makes it a draft (Working) again. The page shows the draft as soon as the edit is saved, without a reload, and the new version has a Finish button in the card and the top bar, as the first did. While the project still runs it reads **Finish v<n>…** and opens the choice below (keeping going hands nothing to the router); otherwise it reads **Finish and hand to <router>**.

While the project the brief started is still running (a first stage that is not stopped or done, parked ones included, or an agent its router started that is still going), finishing a new version never starts a second project beside it. The line beside **Add to the brief** says so: "The project is at <stage>, written from v<n> of this brief. To add to it, edit the brief: when you finish the new version, you choose to keep going, redo from a stage, or start over from it." (a stage that never links the brief is named by the version its finish handed on; "The work already started is still running from this brief." before any stage is written.) Its draft's Review tab says the same, and **Finish v<n>** first says the same stage and version ("The project is at Critique, written from v1 of this brief."). Then it asks you to choose:

- **Keep going** (the default): the stage running now continues as it is, and the stages after it read v<n> when they are written. Reviews already given still count. Nothing new starts, no stage goes on hold, and you are not asked again. The finished brief's card says "Kept the earlier work running: nothing new started from this version." and the brief keeps its earlier hand-off.
- **Redo from** a stage, then **Redo from this stage**: pick one of the stages so far (the stage running now is picked first). The stages before it are kept, with the reviews given on them. The stage you picked and every stage after it are stopped (their documents read **Stopped**, with the reason "Built again from a new version of its brief"), and so are their runs still going, each only when `stop_run` would let you stop it. Then the router of the stage before is asked again, told that the brief has a new version, so it starts the stage you picked again from v<n>, and it is reviewed again. Reviews given on the stages that are built again no longer count. The line under the picker says what is kept and what is built again. The finished brief's card says "Building <stage> again from this version; the stages before it were kept." The line beside **Add to the brief** says "<stage> is being built again from this version of the brief.", and the stopped stage's page says "This stage was stopped so it can be built again from a new version of the brief. The new one will be its own document; this one can't be edited.", with a link to the new copy once it is written. Its state line ends "It is being built again from a new version of its brief: work on the new <stage> instead." (never "Reopen it from Projects"), its **Routing** section says "Stopped so it can be built again from a new version of its brief." with **Open the new <title>** (or "The new one is being written." before that), and it shows no **Input changed** flag, on its page or its row: the new copy is the one written against the new inputs. Once the new copy is written, the stopped stage stays stopped: its row on the project page links **Open the new <title>** instead of **Reopen**, and reopening it over MCP is refused with [work_rebuilt](errors/work-rebuilt.md) (reopening the whole project leaves it stopped). The brief's state reads "Handed off · building <stage> again" until then, and "Handed off · <stage> built again" after; its History says "finished v<n> and asked for <stage> to be built again", and its **Routing** log lists the router's run on the stage before ("Redo from <stage> with v<n> of this brief: <router> was asked to build it again.", then what it decided) when you can read that stage. The brief's **Next** never names the stopped stage: it names the stage before until the new copy exists. On Projects, the stopped stage reads **Being built again**, with the router and agent working on it beside it, and **Built again** once the new copy is written. The new copy's Review tab says "Built again from v<n> of its brief, in place of an earlier copy that was stopped." with **Open the earlier <title>**. Over MCP, `get_document` carries `rebuiltInto` on the stopped copy and `rebuiltFrom` (its `documentId` and the brief `version`) on the new one, with the same lines in `reviewText`. The router is told which stage to build again, its set and the agent that wrote it, and that the stages before it stay as they are. Redo from the first stage keeps nothing, and reviews given so far no longer count: it is the same as starting over. With only one stage so far, Redo is not offered.
- **Start over with v<n>** (shown in red, never the default): every stage of that project is stopped, approved ones too (their documents read **Stopped**, with the reason "Started over from a new version of its brief"), and so are its runs still going, each only when `stop_run` would let you stop it. Then v<n> is handed to the router as a first finish: it starts the loop again from the new version, told what it already started. Reviews already given no longer count.
- **Cancel**: nothing is finished, and the brief stays a draft.

While the project runs, the choice is recorded with the finish (a finish with nothing running records none): History reads "finished v<n> and kept the earlier work running" (or "and asked for <stage> to be built again", or "and started over from it"), and `get_document`'s events carry it as `then`.

The question names the stage running now (the Critique once the project reached it), and so do the line beside **Add to the brief** and the draft's Review tab. A brief's new version never puts a stage on hold by itself, while you edit it or after: this choice is the one decision.

Once that project ended (every first stage stopped or done, and no agent of its router still going), nothing asks: "To add to the brief, edit it: your edit makes v<n+1> and puts it back to Working. The work already started from v<n>; your edit does not reach it or stop it. Finish v<n+1> to send it on again: the team is told what already started, and the next step is chosen." Finishing it hands the new version to the router, whose run is told which agents its earlier runs on the brief started.

Over MCP: `get_document`'s `handoff.canAddToBrief`, the same lines in `reviewText`, and on the draft `finishProject` (the stage running now), then `publish_version`. On the draft, `finishStages` lists the stages so far, first to current, each with `setId`, `label` and `briefVersion` (the brief version it was written from, or null). A person's `finish_document` on such a draft must say what happens: `then: "keep"`, `then: "redo"` with `redoFrom` (a `setId` from `finishStages`), or `then: "start_over"`. Redo and start over return `runsStopped` and `runsNotStopped`. Without `then`, it is refused with `document_finish_refused` and `project_running`; a `redoFrom` that is not one of its stages is refused with `stage`. An agent's finish keeps the project. The router asked again by a redo sees a **brief_changed** action on the stage before, naming the brief and its new version.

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
