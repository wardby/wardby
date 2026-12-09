---
id: waiting-age
title: Waiting age and overdue documents (waitingThresholdDays)
summary: A Waiting document shows how many working days it has waited, in the router's timezone. A router's waitingThresholdDays (1 to 60) marks documents past it as overdue in the work index, the project page and the router's review task.
audience: operator
tags: [waiting age, waiting, overdue, waitingThresholdDays, working days, timezone, router, list_work, work index]
appliesTo: ">=0.12.0"
group: Documents and review
---

# Waiting age and overdue documents

A document in **Waiting** has an age: the whole working days (Monday to Friday) since it last entered review (submitted, reopened, or revised back into review). Weekends do not count, and the days are the local calendar days in the router's `timezone`, then the document writer's, then UTC. Work that is parked or stopped has no waiting age.

## Where it shows

- The work index and the project page: `Waiting · 3 days` on a Waiting row, for its oldest Waiting document. A row in another state names the documents it counts: `1 waiting · 3 days`.
- The router's review task: each Waiting document's age and, when late, "overdue".

## The threshold

Set `waitingThresholdDays` on a router with `create_agent` or `update_agent` (owner only): a whole number from 1 to 60, or `null` to clear it. A Waiting document is **overdue** when its age is greater than the threshold (exactly at it is not yet overdue). Overdue rows are highlighted, and the review task a router is started with lists each Waiting document with its age and "overdue". With no threshold nothing is marked overdue.

The threshold changes nothing else: it starts no run and closes nothing.

Related: [Route work from reviews](route-work-from-reviews.md) · [The work index](work-index.md) · [Document states and outcomes](document-loop-states.md) · [Park and stop work](park-and-stop-work.md)
