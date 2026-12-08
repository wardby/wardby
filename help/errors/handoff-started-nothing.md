---
id: errors/handoff-started-nothing
title: Nothing started after a hand-off
summary: A finished brief was handed to its router and nothing started from it; the reason it shows and what to do for each.
audience: operator
tags: [hand-off, nothing started, started no agent, hand to router, hand again, send on again, router decided, moved on]
appliesTo: ">=0.12.0"
---

# Nothing started after a hand-off

A finished brief is handed to its router, which chooses and starts the next stage. When that ends with nothing
started, the brief reads **Nothing started** (amber: nothing is broken for you, but it waits on you) with one sentence
saying why and what to do. The same sentence shows on the brief's page, its Work row, Waiting for me and in
`get_document`'s `state.sentence`. The router is named only in the brief's Routing details.

| Reason shown                                    | What happened                                                               | What to do                                                                             |
| ----------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| no next stage was chosen                        | The router's run ended without starting an agent.                           | See the run in Routing details, add what it needs to the brief, then send it on again. |
| starting the next stage was refused             | The router tried to start the next stage's agent and the start was refused. | See the run in Routing details, then send it on again.                                 |
| the budget for choosing the next stage ran out  | The router's run ran out of budget.                                         | Raise the router's budget, then send it on again.                                      |
| choosing the next stage failed                  | The router's run failed or was lost.                                        | Send it on again; if it fails again, see the run in Routing details.                   |
| choosing the next stage was stopped             | Someone stopped the router's run.                                           | Send it on again when you are ready.                                                   |
| the run that chooses the next stage was refused | The run never started, often for its budget or a limit.                     | Check the router's budget, then send it on again.                                      |
| routing is off for the agent it was sent to     | The agent the brief was handed to is no longer a router.                    | Turn routing back on for it, or choose another router, then send it on again.          |

The reason is read from the run's status and codes, never from the router's own text.

Earlier releases said this as "<router> ran and started no agent", with **See what <router> did** (later **See what the team did**) and **Hand to <router> again** (later **Hand again**).

**Send on again** (the brief's owner, `finish_document` with `handAgain: true`) finishes the brief again so its router is
told again. **See what happened** opens the brief's Routing details, where the router's run is listed. See
[Finish and replace documents](../finish-and-replace-documents.md) and
[Route work from reviews](../route-work-from-reviews.md).
