---
id: park-and-stop-work
title: Park, stop and complete work (park_work, stop_work, complete_work, reopen_work)
summary: A person parks or stops a set, or an issue and every set linked to it, with a reason. Nothing in it counts as Waiting, no router run starts for it and agents cannot write into it until a person unparks it (or reopens stopped work). Stop also stops the runs still going on the work and moves it to the Done tab. Mark project done wraps up a whole project, whatever is still open in it (open stages read Stopped, finished ones Done); Mark done ends a finished set. Refused with work_parked.
audience: operator
tags:
  [
    park_work,
    unpark,
    stop_work,
    complete_work,
    mark project done,
    finish project,
    mark done,
    completed,
    finished,
    wrap up,
    no longer needed,
    review no longer needed,
    close the project,
    work_not_done,
    reopen_work,
    reopen project,
    canReopen,
    parked,
    stopped,
    work_parked,
    work_reason_required,
    work state,
    work index,
    router,
  ]
appliesTo: ">=0.12.0"
group: Work and projects
---

# Park, stop and complete work

Parking and stopping act on **work**, not on one document: a set, or an issue and every set linked to it. Both hold the work the same way and are cleared the same way: parked work is **unparked**, stopped work is **reopened**. They differ in two things:

- **Park** pauses the work: it stays in **Active**, and runs already going on it carry on (their writes into the work are refused).
- **Stop** ends the work: it also stops the runs still going on it, and the work leaves **Waiting for me** and **Active** for the **Done** tab (open there for a day, then under its **Stopped** section).
- **Mark project done** wraps up a whole project, and **Mark done** ends a set that is finished: see [Mark project done](#mark-project-done). A finished stage reads **Finished**; a stage still open when its project was marked done reads **Stopped**.

Only a person parks, stops, unparks or reopens work, and only with write access to one of the set's documents (to every set and document linked to an issue). An agent, a guest or a share-link visitor is refused with `document_review_forbidden`. A work row offers **Park…**, **Stop…**, **Unpark** and **Reopen** only to someone who may use them: a reviewer with comment access sees none of them.

## Over MCP

| Tool            | Scope             | Does                                                                                                                                              |
| --------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `park_work`     | `documents:write` | Park a set (`setId`) or an issue (`issue`, a ref such as `jira:PROJ-1`). `reason` is required, at most 500 characters.                            |
| `stop_work`     | `documents:write` | The same, as stopped, and stops the work's runs still going: see [Stop stops runs](#stop-stops-runs).                                             |
| `complete_work` | `documents:write` | Mark a set done, or wrap up an issue or issue-less work (`work`), as Finished: see [Mark project done](#mark-project-done). `reason` is optional. |
| `reopen_work`   | `documents:write` | Unpark a parked set or issue, or reopen a stopped or completed one.                                                                               |

You need write access to the set. For an issue you need write access to every set and every document linked to it, and for a reopen also to the sets the issue parked that were detached since: the issue's state refuses runs and agent writes for all of that work, whoever owns it. If you lack write access on any of them, the whole action is refused with `document_access_denied` (403) and nothing changes; ask their owners for write access, or park your own sets one by one. An issue with nothing linked that you can write answers `work_not_found`. The reason is stored redacted by exact value against the secret values of the set's agent and its documents' agents, and redacted again each time it is shown, against the agents the set has then (a document from another agent may have joined it). It is text people wrote: `list_work` rows carry `workState` (`parked` or `stopped`) in the structure and the reason in `titlesText`, wrapped as untrusted tool output.

## On the web

On the [work index](work-index.md), each set row has **Park…** and **Stop…** buttons (a pause or stop icon and the label); the issue view has the same for the issue. A set's buttons show only to someone with write on one of its documents; the issue's, only to someone with write on every set and document linked to the issue (what the server requires: see [document_access_denied](errors/document-access-denied.md)). Under each is one short line, so the two read as different: **Pauses it: nothing new starts, no one is asked. Unpark to resume.** under Park…, and **Ends it: running agents stop, no one is asked. Reopen to undo.** under Stop… (a reopen restarts none of the stopped runs). Hover or focus one for more. A parked or stopped set's state reads **Parked** or **Stopped** on its row and its strip stage. Each opens a dialog that asks why (required, 500 characters at most). Stop's dialog says what it ends: on the last stage of a project still open, or on an issue, **This ends the project. Reopen project brings it back.**; on a stage with others still open, **It moves to Stopped.** (`list_work` and `get_project` rows carry `stopEndsProject` on the last open stage). After a stop the dialog says what stopping did: **Stopped: no one is asked any more and nothing new starts. No agent was working on it.** when nothing was running, else how many runs were stopped and how many you cannot stop are still running (for example **Stopped: no one is asked any more and nothing new starts. 2 runs stopped; 1 you can't stop is still running, and it can no longer write into this work.**). `stop_work` returns the same words as `stoppedText`; a parked or stopped row shows the mark and the reason. On parked work, **Unpark** (a play icon) undoes it: hover or focus it for what it does. On stopped work, **Reopen** does. The issue view shows the issue's reason redacted against the agent of every set and document linked to the issue when you look. A set parked through its issue reads **Parked with PROJ-1** and shows the reason until more work is linked to the issue; a set linked to the issue later, and a document outside a set, show no reason.

## What changes

- The work is left out of **Waiting for me**, and its documents have no waiting age and are never overdue. Parked work stays in **Active**; stopped work is on the **Done** tab, listed with the rest for a day after it was stopped and then under **Stopped**, and a project whose every set is done or stopped is finished.
- Each affected set records one `parked`, `stopped` or `work_reopened` event on every live document, and the set's router is told **once** per set. The router that is told starts nothing: it cannot start an agent (a delegation is refused with `work_parked`) and cannot write anything, in the set or anywhere else. The same holds for every run below a router run of the work that is still going, for example a writer the router started before the stop: it cannot create a document, a new set included, publish a version or submit anything for review (`work_parked`), so stopped work never starts its next stage by itself.
- A document of parked, stopped or completed work is never **On hold** (see [On hold](hold-and-rerun.md)): it shows no **Rewrite** or **Review as is**, and its owner is not asked about it. Sending its comments to its agent (`send_threads_to_agent`, **Send to _agent_**, the rewrite included) is refused with `work_parked` and starts no run.
- **Refused with `work_parked`** (HTTP 409), wherever new work enters: a router start for a review action (also one that waited in the queue; the job's outcome is `work_parked`); any new run attributed to a parked issue: a tracker issue event, `trigger_agent` with that `issue`, a webhook whose `wardbyIssue` names it (it answers `409 work_parked`), an `@mention` on the issue, and a pull request review, `@mention` run or review-fix round on a pull request linked to the issue (the review check fails with **Review not started: the work is parked**, the mention gets a reply saying so, the fix round is skipped without being counted, and a plan ticket build on a plan whose issue is parked posts "ticket t did not start (`work_parked`)"); `resume_stage`; a native agent's `doc_create` into the set, and `doc_publish_version`, `doc_finish`, `doc_set_label`, `doc_submit_for_review`, `doc_reply_to_thread`, `doc_resolve_thread`, `doc_pin`, `doc_recommend_gate`, `doc_set_gate_tier` and `doc_accept_gate` on a document of the set (also `replaces` of a document in the set), and a stage close of the set (`doc_close_stage`, and a person's `close_stage` too), including from a run already going, and any write by a run routed for the work (a router run of one of its sets, or a run below one), wherever it writes; a sub-agent start (delegation) from such a run; and a send of a document's comments to its agent. `request_work` always starts new work and is not checked. Scheduled and webhook runs that name no issue are not checked until they write into the set. Park does not stop a run already going (with its sub-agents); Stop does, as below.

## Stop stops runs

`stop_work` (and **Stop…** on the web) stops the runs of the work that are still pending or running, the same way `stop_run` does (sub-agents included):

- runs started for the issue (attributed to it, for an issue stop or a set linked to an issue);
- the set's router runs started for review actions;
- runs that were given access to a document of the set.

Only the runs you could stop with `stop_run` are stopped (you can execute its agent, and either you started the run or your execute comes from your own or a Team's grant, not only from a grant to everyone; operators can stop any run); the rest keep running and are counted. The result carries `runsStopped`, `runsNotStopped`, `stoppedText` (the dialog's words), and, like `park_work`'s, `workStateText`: the line the app shows under the control. A run you cannot stop keeps running but can no longer write into the work: its `doc_*` writes are refused, a coding planner it started publishes and submits no plan (the publish result is `work_parked`), and an edit a comment send asked for is not applied when it finishes (each thread gets "The work was parked, stopped or marked done while the agent worked, so its edit was not applied; the document was not changed."). For work started from a brief, stopping any stage its router run made holds the whole chain: the runs below that router run create no new stage. Each stopped run records the fixed reason **Stopped with its work**, never the reason you gave for the stop. If a run cannot be stopped, the work is still stopped. Parking stops no runs.

Reopening stopped work brings it back to **Waiting for me** or **Active**; the runs that were stopped are not started again.

Stopped or done work offers only what still works there. Its documents' pages lock the editor, with the banner "This work was stopped, so it can't be edited." (or "marked done") and a **Reopen project** link to the project page it is a stage of; their state line says who stopped it and why, then that no one is asked: **Stopped by _name_: _reason_. No one is asked any more.** (a share-link visitor reads only that no one is asked). The project page says the same once, under its strip, and a brief whose project was stopped ends its line with it. They offer no **Make this set a gate** and no **Mark replaced by…**; **Archive** stays. To work on it again, reopen it: a set's row has **Reopen**, an issue's project view has **Reopen project** for the issue, and a project with no issue (work started from a brief) has **Reopen project** on its project page and on its row under **Done projects** once it has ended with a stage a person stopped or marked done (every other stage stopped, marked done or finished by its reviewers), which reopens the stopped and marked-done ones (`reopen_work` with `work`; `get_project` says so with `canReopen`). On an ended project's page, **Reopen project** in the title row is the only reopen: its stage rows offer none. A stage a redo stopped is the exception once its new copy is written: its row links the new copy instead of **Reopen**, reopening it is refused with [work_rebuilt](errors/work-rebuilt.md), and reopening its project leaves it stopped.

## Mark project done

**Mark project done** wraps up a whole project in one step: an issue and every set linked to it, or work started from a brief with no issue (every stage of it, its brief included). It is offered on the project view (beside **Stop…**, which stays), on the project's row on the **Projects** tab (work with no issue), and on the project's card under **Your projects in progress** on **Waiting for me** (while one of your stages is on hold the card gives way to that item, which carries **Mark project done** instead), to someone who may stop it (the same write access), for as long as any stage of it has not ended: an ended project is not offered it again. Nothing has to be finished first: whatever is still open is ended with it. A stage that was finished (nothing in it waiting on anyone) is marked done; a stage still open (a document in review, sent back or a draft, or an agent still writing it) is **stopped**, with your reason or, without one, "Stopped when the project was marked done", so it never reads as accepted. The dialog says so.

- The runs still going for the project are stopped, as **Stop…** stops them (only those you could stop with `stop_run`; the rest are counted and can no longer write into the work).
- No one is asked any more: a review still open is closed, and each reviewer who still owed a verdict is told "Closed by _name_; your review is no longer needed." under **No longer needed** on their **Waiting for me** for a week (`list_work`'s `summary.closed`, each with `closedText`), and on the document, whose state reads **Done** with "No one is asked any more: open reviews are no longer needed."
- The dialog's reason is optional (500 characters at most, stored redacted like any work reason). Afterwards the dialog says what it did: **Done: no one is asked any more and nothing new starts. No agent was working on it.**, or how many runs it stopped.

A set's row offers **Mark done** for that set alone, and only when nothing in it waits on anyone: no document of it is a draft, in review, or sent back with changes requested, and no agent is working on it now (its router included, also in the minute after the last verdict before the router's run starts). It is not offered on a set its router has already moved on from or started nothing after: that set reads **Done**, and there is nothing left to mark. Otherwise the server refuses a set's Mark done with [`work_not_done`](errors/work-not-done.md) and nothing changes; wrap up its project, or stop it, instead.

`complete_work` is the same over MCP: `setId` for a set's Mark done; `issue`, or `work` with the project's id for work with no issue, for Mark project done (`park_work`, `stop_work` and `reopen_work` take `work` the same way). It returns `finishedText`, the dialog's words, and, for a project, `runsStopped` and `runsNotStopped`. `list_work` rows carry `canComplete` (a set's Mark done), `get_project` has `park.canComplete` (an issue's Mark project done), a `list_projects` row of issue-less work has `canComplete`, and an item of `list_work`'s `summary.moving` (Your projects in progress) or `summary.held` (a document of yours on hold, with `projectId` and `projectName`) has `canComplete` with `complete`, the target to pass to `complete_work` (`{ "work": … }` or `{ "issue": "jira:PROJ-1" }`). A set linked to the issue while it is being wrapped up is wrapped up with it.

Finished work is held like stopped work: it leaves **Waiting for me** and **Active** for the **Done** tab (with the other ended work, not under **Stopped**), nothing new starts in it, agents cannot write into it, and its router is told once per set (a `completed` event). It reads **Done** on its row, its project view and its strip, and the project is under **Done projects**; each of its documents' state reads **Done** with "Wrapped up by <name>. No one is asked any more.", and its banner shows no count of approvals A set's Mark done stops no run (none is going), and does not cut off a next stage its router already started: a writer still drafting that next stage, in its own set, keeps writing; only writes into the finished set and new router starts from it are refused. When a next stage is still being written, the Mark done dialog says so ("<agent> is still writing the next stage. Marking this done does not stop it: it keeps writing there."), and the set's `list_work` row carries `nextStageWriter` (the agent's name). **Reopen** brings it back, as for stopped work. A stage a person stopped before the wrap-up stays **Stopped**, and ended work never shows **Run failed**. Under the strip, an ended project says how it ended: **Done** only when every stage is done, **Stopped** when every stage was stopped, otherwise for example **Ended · 1 done, 2 stopped**. Stages stopped so they could be built again from a new version of the brief are counted on their own: **Ended · 2 done, 1 stopped, 1 built again**.

The documents of a **stopped** stage say the same: **Stopped**, with "No one is asked any more." (with ": open reviews are no longer needed." for a document whose review was still open; its **Reviewers** count reads "no verdict" for a reviewer who never answered, never "waiting"). A reviewer who still owed a verdict on it is told on **Waiting for me** too, as above.

## Issues and sets

- Parking an issue parks every set linked to it, except a set a person parked on its own. A set linked to a parked issue later starts parked.
- Unparking or reopening an issue clears only the sets it parked. A set parked on its own stays parked.
- A person unparking or reopening a set directly always clears it.
- A set linked to a parked issue after the park starts parked without a reason of its own. Parking work already in that state changes nothing and routes nothing. A document outside a set that is on a parked issue is parked too. A park, stop, unpark or reopen is told to the router on its own, never combined with other queued actions; actions that waited in the queue on parked work are refused.

See [The work index](work-index.md), [Route work from reviews](route-work-from-reviews.md), [work_parked](errors/work-parked.md), [document_access_denied](errors/document-access-denied.md), [Flags and Resume stage](resume-stage.md) (Resume stage is refused on parked work) and [Agent levels and gate tiers](agent-levels-and-gate-tiers.md) (an agent cannot close a gate on parked work).
