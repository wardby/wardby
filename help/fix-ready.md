---
id: fix-ready
title: Get told when a fix is ready for review (fix_ready)
summary: The fix_ready event fires when a fix round or a follow-up from a comment pushes its changes to a pull request, so the pull request is ready for someone to look at again.
audience: all
tags:
  [
    fix_ready,
    fix ready,
    ready for review,
    review again,
    fix round,
    review_fix,
    follow-up,
    mention,
    pull-requests,
    subscribe,
    notifications,
    events,
  ]
appliesTo: ">=0.12.0"
---

# Get told when a fix is ready for review

`fix_ready` fires when an agent has pushed a fix to a pull request and the
pull request is ready for someone to look at again. It covers:

- an automatic [fix round](review-fix-rounds.md) answering wardby's own
  review, and
- a follow-up run started by a comment that @-mentions the App on the pull
  request.

It fires once per run, when the run **succeeds and pushed changes to that
same pull request**. A run that failed sends `run_failed` instead; a run that
changed nothing sends nothing. (`review_fix` is the event for a fix round
_starting_, or for the rounds running out.)

The message names the agent, the pull request and its link, and what the
changes answer: the review (with the round number, such as "fix round 1 of
2"), or a comment. It never carries the diff, the review text or the run's
output.

## Getting it

- **A direct message or a channel post:** [`subscribe`](subscribe-to-events.md)
  with `event: "fix_ready"`. Filter it with `repository` or `agent`, or watch
  the agent or router doing the fixing.
- **A linked Slack channel:** it posts in the pull request's thread and sets
  the thread's status to `fix ready` — see
  [Slack notifications](slack-notifications.md).
- **A run hook:** add `fix_ready` to the hook's `events` — see
  [Run hooks](run-hooks.md).

## Related

- [List the events you can subscribe to](list-event-kinds.md)
- [Automatic review fix rounds](review-fix-rounds.md)
