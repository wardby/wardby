---
id: route-work-from-reviews
title: Route work from reviews (review routers)
summary: A router agent decides who works next whenever someone acts on a document or plan in review (submit, approve, choose an option, request changes, reject, reopen, archive, change reviewers), and request_work sends work described in plain words to a router. Set router on an agent, link work to it, and set limits with maxStartsPerDecision.
audience: operator
tags:
  [
    review router,
    moved on,
    router decided,
    choosing what starts next,
    last stage,
    sent to the team,
    router,
    route work,
    request_work,
    review actions,
    revised,
    updated,
    onApproved,
    choose option agent,
    which agent,
    maxStartsPerDecision,
    allowTaskOverride,
    doc_close_stage,
    close stage,
    the team,
    router_gone,
    superseded,
    took its place,
    not started,
    sent on,
    send on again,
    hand to router,
    handed to,
    started no agent,
    being written,
  ]
appliesTo: ">=0.11.0"
group: Work and projects
---

# Route work from reviews (review routers)

A **router** is a native agent that decides who works next. When someone acts on a document, a design or a plan set in review, Wardby starts the router with a short description of what happened. The router reads the documents and starts the agents that should do the next piece of work, each with its own task. Nothing about the route is wired in advance: no list per event and no table of options. Wardby keeps the limits (which agents, budgets, how many starts) and shows every decision on the document's **Review** tab.

With no router in play, review actions start nothing, as before.

## Make an agent a router

Set these with `create_agent` or `update_agent` (all owner-only):

| Setting                                    | Meaning                                                                                                                                                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `router: true`                             | The agent routes work. Native agents only. It needs a `description` (people and `request_work` find it by that text) and `documentTools` (it reads documents).                                                                              |
| `description`                              | What work this router takes. Anyone who can edit the agent may change it.                                                                                                                                                                   |
| `reviewRouter`                             | On a writer or planner: the router that gets reviews of its documents when no router started the work. It must be a router you can run.                                                                                                     |
| `maxStartsPerDecision` (1-100)             | The most agents one person decision may start across all the runs it sets off. Default 20.                                                                                                                                                  |
| `waitingThresholdDays` (1-60, null clears) | Working days a Waiting document may wait before it is overdue. Counted Mon-Fri in the router's `timezone` (then the writer's, then UTC). Overdue rows are highlighted, and the review task lists each Waiting document's age and "overdue". |

Attach the agents the router may start with `attach_subagent`; it starts them with its `delegate_to_*` tools, waits for their results and can start more when a result shows the work needs someone else. It can start only its attached agents. `maxDelegationsPerRun` and `parallelDelegations` apply to it as to any lead.

A router can also declare `loopLabels`, the names its loops use for states; see the help article "loop-labels". When its loop moves past a stage, the router closes that set's open documents in its own run with `doc_close_stage` (replaced by the later stage's document, or declined); its own close does not start it again, and a person's `close_stage` routes once as "stage closed" on the set. See the help article "close-stage". Its owner can declare `loopStages`, the stage labels of the sets its loops make, which the router names with `doc_create` `stage`; see "loop-stages". A person can park or stop work, and the router is told once per set (actions `parked`, `stopped`, `work reopened`) but starts nothing in it: see "park-and-stop-work".

An invalid setting is refused with [`review_router_invalid`](errors/review-router-invalid.md).

## Which router gets a review action

1. The router whose work produced the document. Wardby finds it when the document is created, by looking up the run tree from the run that created it (router, then lead, then writer, at any depth).
2. Otherwise the writer's (or planner's) `reviewRouter`, read when the action happens.
3. Otherwise nothing starts.

The router is checked again when each action happens: it must still be `router: true`, a router the document's owner set must still be one the owner can run, and a writer's `reviewRouter` one the writer's owner can run (a router recorded from the run tree needs nothing more). A router that fails the check is skipped. The document's owner can change or clear the router with `link_document` and `routerAgentId` (a router the owner can run, or `null`); a document in a set is refused, since its set's router applies. `trigger_agent` on a writer with a `reviewRouter` answers `reviewsGoTo` while it is `router: true` and you can run it, and `list_agent_links` shows a `routes_reviews` link from the writer to its router.

## Which actions route

Every review action: stage closed (a person's `close_stage`; a router's own `doc_close_stage` routes nothing), submitted, revised (the first version published after changes were requested, by a writer, a person or a republished plan), updated (an agent publishing a new version of a document that is still in review, as a fix round does; a person's edits in review record nothing), approved (and force approved), option chosen, changes requested, rejected, reopened, archived, unarchived, reviewers changed, and brief changed (the owner of the brief the work started from finished a new version and chose to redo the stage after this one: the stage started before was stopped, and the task names the brief and its new version, so the router starts that stage again; see "finish-and-replace-documents"). The router decides when nothing is needed. An action an agent takes in its own run (`doc_submit_for_review`, or `doc_publish_version` on a document in review) routes exactly like a person's: the router starts as its own run, so a draft an agent submits reaches the next agent without anyone starting it.

A plan routes as one piece of work: the plan entering review once per round (its first submit or revision; a later document's in the same round routes nothing, and a published plan's documents enter review together; a round ends when a document gets changes requested, is rejected, reopened, archived or unarchived, not on an approval), the approval that completes the plan, a choice (once, not once per document), and each other action once. A plan approval routes only for the action that completed it.

A set made by native agents (`doc_create` `set`) is a piece of work whose documents are reviewed one at a time: each action on one of its documents routes on its own (approving the epic routes that approval, whatever the wireframes' state), named with the set. Its groups of alternatives (option labels of one family) act as the set: a group enters review once per round, and a choice between them routes once. Each action routes once: a repeated click or a retried hook starts nothing more.

One router run at a time per piece of work: while a set's (or a lone document's) router run is starting or running, a new action on it waits, shown as "Waiting" in the Routing section. When that run ends, one router run takes every action that waited (up to 20), with each action listed in its task, oldest first, and the document states as they were then, so the router reads them again. Five submits in a row cost two router runs, and two runs never decide the same work at once; a prompt rule cannot close that race, because each run checks before the others have acted. Archiving documents of a set routes once for the set, until another kind of action happens in it. A router start the control plane never finished (it stopped mid-start) is settled after five minutes: started if its run exists, otherwise `route_failed`, with the actions waiting on it; act on the document again to route it.

A person can add a `note` to `submit_for_review`, an approval, a choice or a request for changes. It reaches the router labelled as that person's.

### Verdicts wait for every reviewer

An approval or a request for changes on a routed document (outside a plan, and not a choice) starts nothing while any reviewer, a share-link guest included, still owes a verdict on the current version: the Routing section shows "<router> is waiting for _reviewer A_ and _reviewer B_." The verdict that completes the reviewers starts the router about a minute later, on the scheduler's next tick after the minute (it survives a restart). Saving a note, or changing a verdict, on that document within the minute starts the minute again, so the router reads it; a new version, a reject, a force approval, a reopen, an archive, or the work being parked, stopped or reopened drops the waiting start (each routes on its own); clearing an input-change flag does not. Changing the reviewers waits the same way: removing the last reviewer who still owed a verdict completes the others, and the router starts about a minute later. The router's task lists every reviewer's verdict with its note, each note cut at 2,000 characters (and the change of reviewers' own note, when it has one, on its own line; only the change that completes the verdicts carries its note to the router, so a note on a change that added a reviewer stays in the history only) ("Every reviewer has given a verdict (as of 06:18 UTC; a note added after that is not here): _reviewer A_ approved — note: "…"; _reviewer C_ requested changes (no note at that time)."): the time of day says when the notes were read. When any verdict requests changes, the task adds "A reviewer requested changes: send it back to its author for a new version, or close the stage as declined. Do not start the next stage from it or carry it into one." (`close_stage` refuses to carry it as replaced; see `close-stage`). On the page, the last reviewer's button reads **Approve: the next stage starts**, under "You're the last reviewer. Your approval hands this to <router>. Add anything it should know first.", and one click records the approval with the note box's text. After a verdict while others still owe one, `review_document`'s `reviewText` says what the Review tab says: "Waiting for _reviewer A_ and _reviewer B_. When every reviewer has given a verdict, the next step is chosen." Meanwhile the last reviewer's card says "You're the last reviewer. The next step starts in about a minute: add or change your note before then.", and the Routing section, the Work row's **Waiting for others** line, `list_work` and `review_document`/`get_document` (`routerStartsSoon`) say "<router> starts in about a minute." A verdict changed after the router had started is answered in one sentence instead (in time, or too late and what goes on hold for whom; see `late-notes`), never with "starts in about a minute" or "You can change this until…". A note saved after the router started is still kept but does not reach that run: the note box says so before you type, and you are told "Saved, but too late for <document>: <router> had already started. <owner> can still send it to <agent> from <document>." (before that document exists, "Saved, but too late: the next step had already started. The next stage's owner can send it on."). The document written from it lists the note as a late note, where its owner or a writer can send it on to its agent; see the help article `late-notes` (Late verdict notes). Every other action (submit, finish, reject, force approve, reopen, archive, a choice, a plan's approval) starts the router at once, as before.

## What the router is told

A fixed text: the action, the documents by id (with option labels, titles and review states, so the router sees what is still open), the set a document is in, the set's inputs (the documents outside it that its documents link to by page path, listed as "Inputs"), who acted, the note, and "The builder for this plan was already started." when a plan's `onApproved` is `build` (the builder starts exactly as before; the router does not start it again). The router and the agents it starts can read those documents by id with `doc_get` for the length of their run. An input is listed and readable only when the owner of the set (or of the document, outside a set) can read it, so a link alone never passes on a document its owner cannot see.

When the router's earlier runs on the same set (or the same document outside a set) already started agents, the task has one more line just before its closing instruction: "Your earlier runs on this work already started:" and, newest first, at most 5 of them (then "and N more"), each with the agent's name, how long ago, its status in plain words (starting, running, succeeded, failed, refused, lost, out of budget, stopped) and the document title and version it started from. It is read when the run starts, so a run queued behind another sees what that one started meanwhile. The router still decides: a new version or a failed start may need a new start, but it should not start the same work again. The line never carries an agent's task, final text, error or steps, and another router's starts are not listed.

A native agent started this way needs `documentTools` when the router was given documents, otherwise the start is refused with [`review_route_target_no_documents`](errors/review-route-target-no-documents.md) (work from `request_work` carries no documents, so any attached agent may take it). A coding agent gets the documents as files in `/tmp/wardby-plan` (a planner gets none; documents too large for a coding run refuse with [`plan_too_large`](errors/plan-too-large.md)). An agent owned by someone else runs its own instructions; the router's task text is dropped.

## What the router can find later

A router with `documentTools` lists, in `doc_list`, the documents made by the agents it started and by the agents those started, with `read` access. Each row names its set (`set.id`, `set.name`) and option label, and `doc_list` `set` (a set's name or id) keeps one set's documents. That lets a router check whether a stage already has work before it starts an agent, so a repeated approval or request does not start a second paid run. Each row, and `doc_get`, also carries `basedOn`, the brief the set's work started from (`id` and `pagePath`; `null` when none or when the agent cannot read the brief): match a set to its brief by `basedOn`, never by the set's name, since two projects' set names can start alike. A document its owner only linked to the router (`link_document`) is not listed: it must have been made in the router's own runs.

## Limits

- `maxStartsPerDecision` counts start attempts for one person decision, across every router run that agents' own actions set off. Each such router run is itself one start, and so is one set off by a plan that a planner in the work publishes. A start refused later (for example for budget) still counts. Past it, a start is refused with [`review_route_limit`](errors/review-route-limit.md); the person's next action starts a new count.
- `maxDelegationsPerRun` still limits each run.
- The router run's budget covers the agents it starts.
- A router starts only its attached agents, and only those its owner can run.

## Ask for work in plain words

`request_work` takes a `request`. Without `router`, it ranks up to 5 routers you can run by the words your request shares with their names and descriptions (common words such as "the" or "which" don't count) and starts nothing (no match: it lists your routers, at most 20). Its answer also lists up to 5 exposed Wardby tools you can call yourself that fit the request (`tools`); for a question one of them answers, call it with `call_exposed_tool` instead of starting a router (search help for "tools over MCP", article `tools-over-mcp`, Wardby 0.12.0 and later). With `router`, it starts that router with your request as its task. `router: true` means people who can run the agent may send it requests. Assistants are told to start the router when one clearly fits and to ask you when several do. Documents the work produces route back to that router.

## Link other work to a router

How work reaches an agent already names an agent, so a router needs no new feature: link a Jira project (`link_issue_project`), a repository (`link_repository`), a schedule or a webhook to the router, or start it with `trigger_agent` or `request_work`.

To restart one step yourself, start that agent with `trigger_agent` and a `task` saying what to redo; a native agent appends it to its instructions for that run. Its owner can always do this; anyone else who can run it only when the owner sets `allowTaskOverride: true` (`update_agent`).

## See what happened

The page, Work rows and `get_document` speak of the work, not the agents, and never of "the team" (wardby's Teams are something else). A finished document is **Sent on** (earlier wording: "Handed to <router>", "Sent to the team"), the next stage is **Being written**, and **Then the next step is chosen.** stands where the router decides. Which agent did what is only in the document's **Routing** details and its History.

A finished brief reads its hand-off as its state (**Sent on**, earlier **Handed to <router>**); when nothing starts from it, it reads **Nothing started** with the reason and what to do, and its owner gets **Send on again** (earlier **Hand again**) and **See what happened** on the card and on Waiting for me (see the help article errors/handoff-started-nothing).

The document's **Review** tab has a **Routing** section: the router (or "No router: review actions start nothing."), each action's outcome ("<router> started <agent>", or "<router> started no agent."; for a verdict made while other reviewers had still to give theirs, or a submit (or new version, or reopen) whose router run started nothing while the reviewers owed their verdicts, "<router> is waiting for _reviewer A_ and _reviewer B_." instead), the agents started (the 10 newest per action) with the first line of their task folded under **Task for <agent>**, secret values removed, and a plain sentence when a start was refused. The log keeps every action: entries are not dropped when later actions replace them (the newest 20 that were not replaced are shown, plus the replaced ones among them). An entry's decision line can still move on while the agents it started are working. An action whose minute is up reads "Routing…" until its router run starts, and a waiting action that a later one replaced before its minute was up (a newer verdict, a reject, a new version) stays in the log saying which action took its place ("Not started: _reviewer_'s request for changes took its place.", "Not started: a new version took its place."; outcome `superseded`; an action that is not a verdict, a reject, an archive, a reopen, a stop, a park or a new version reads "Not started: a later action on this document took its place."); one whose router was gone when its minute was up reads "Not routed: there was no router to start when its minute was up." (outcome `router_gone`). `get_document`'s `Routing:` line, the state line and the Approved card all read the newest entry that was not replaced. On the tab, the task text is shown only to the document's owner and people who can run that router; the person who started an action can still open its runs with `get_run`. A share-link guest, named or anonymous, sees no Routing section. When your verdict is the last one on a routed document, the Review tab's card says "You're the last reviewer. The next step starts in about a minute: add or change your note before then.", and once the router has started, "Then the next step is chosen." (see [Verdicts wait for every reviewer](#verdicts-wait-for-every-reviewer)).

### The line that says what happened next

Documents, Work rows and `get_document` say what the router's newest run decided in one line about the work and the people, not the agents: **Choosing what starts next…** while it runs, **Moved on: the Critique is being written.** (then **… is written.**), **Sent back: a new version is being written.**, **Nothing started after this.**, **Last stage: the project is done. Nothing else will ask you.**, **Stopped by <person>.** when a person stopped the work, or **Marked done by <person>.** when a person marked the project done. One rule picks that end for the Routing log and the Work row alike. Which agent the router started is in the document's Routing details. For every form, see the help article work-rows-in-the-browser.

## A starting system prompt for a router

```text
You route work for the <team> team. When you are started, you are told what a person (or an agent) just did on a
document or set, and you can read those documents. Decide who should do the next piece of work and what exactly
they should do, then start them with your delegate_to_* tools, one task each. Wait for their results; if a result
shows the work needs someone else, start them. When an agent only submitted work for review, wait for the person's
decision: start nothing. When the last step's work is approved, the work is done: start nothing. If nothing is
needed, say so and stop. Never start more agents than the work needs.
```

## Related

A run a router starts carries the issue of the work that led to it, so the documents it makes appear on that issue in the work index (help article `work-index`).

[Plan documents](plan-documents.md) · [Review and approve documents](document-review.md) · Waiting age (help article `waiting-age`) · Agent levels and gate tiers (help article `agent-levels-and-gate-tiers`) · Document states and outcomes (help article `document-loop-states`) · Stage labels for sets (help article `loop-stages`) · Close a stage the loop moved past (help article `close-stage`) · [Documents](documents.md) · The work index (help article `work-index`) · [See how your agents work together](agent-flows.md) · [Connect a client to Wardby](mcp.md)
