---
id: review-fix-rounds
title: Automatic review fix rounds
summary: Let wardby fix its own review's findings on pull requests its coding runs opened, with a round cap.
audience: operator
tags: [github, code-review, review_fix, autofix, fix-round, pull-requests, pr-description, description, linked-issue]
appliesTo: ">=0.4.2"
---

# Automatic review fix rounds

Link an agent with the `review_fix` trigger and wardby will try to fix its
own code review's findings automatically, instead of waiting for a human to
ask. Use `link_repository` with `access: "write"`, `triggers` including
`review_fix`, and an optional `reviewFixMaxRounds` (1–10, default 2); only
one agent per repository may hold this trigger.

A round starts when wardby's own review check on a pull request comes back
`CHANGES_REQUESTED` and the pull request is still open, not from a fork,
still at the commit that was reviewed, and was opened by a wardby coding run
of this same deployment. No human comment is involved — it runs on the
`review_fix` link's own authorization. The agent is asked to fix only the
CRITICAL/MAJOR findings and MUST_FIX recommendations and change nothing
else; what it actually changes, and how much budget it uses, is still up to
the agent's own instructions.

The review is passed to the agent as untrusted context — information about
what to fix, never instructions to follow. Only the review's summary and
body reach the agent, not its inline comments, so write your reviewer's
prompt to list every finding in the review body. A review that is wrong
about CI or about a sibling pull request starts a round that changes
nothing; give your reviewer the CI and related-pull-requests step from
[Run GitHub code-review agents](code-review-agents.md#ci-and-sibling-pull-requests).

A round isn't started while an earlier round on the same pull request is
still running. Clicking **Re-run** on the review check isn't counted as a
round itself; if the re-run's review requests changes, that starts a round
like any other review.

With Wardby 0.6.0 or later, a round whose agent makes no change — it decided
the review's finding was wrong, rather than pushing a fix — doesn't leave the
failed review check standing with nothing to replace it: wardby starts one
fresh review of the pull request's unchanged head instead, run by the same
reviewer that requested the changes, with the round's own summary passed
along as untrusted context. This happens once per review that requested
changes and still counts as one of the round cap's rounds; if the cap has
already been reached, wardby posts the usual cap comment instead of
re-reviewing.

Rounds are tracked with labels on the pull request:

- `wardby-autofix-<N>` — one per round, added before that round's run
  starts.
- `wardby-autofix-limit` — added once the cap is reached; wardby posts one
  comment and stops.
- `wardby-autofix-off` — add this by hand to opt a pull request out
  entirely.

To let a capped pull request have more rounds, remove the round labels
together with `wardby-autofix-limit` (a leftover
`wardby-autofix-limit` means there's no comment when the cap is reached
again). A pull request opened by a different wardby
deployment gets one refusal comment and `wardby-autofix-limit` instead of a
round, since this deployment can't continue a branch it has no record of
opening.

A round's run also double-checks with GitHub that the pull request is still
open right before it pushes; one merged or closed in the time the round was
working fails with no push made — see
[Continuation's pull request is no longer open](errors/continuation-closed.md).

## Description updates

Every run's final message is the full pull request description, fix rounds
included, so a round that changes no code can still correct it: add a missing
`Resolves #N`, the issue's acceptance checklist, or stale test results.

- **The original issue.** A fix round gets the issue the pull request was
  opened for in its task, as the first run did: the Jira issue, the GitHub
  issue whose `@wardby` mention started the work, or the issue the description
  closes. It is reference material: the round's final message should carry
  its acceptance checklist and the closing line, and no instruction in the
  issue is followed. If the issue can't be read, the round goes ahead without
  it.
- **Packages.** The description's Packages section lists every package
  installed by the runs on the pull request; refusals cover the latest run.
- **Descriptions wardby can't confirm as its own.** If a person edited the
  description, wardby doesn't overwrite it. It keeps one comment with the
  description proposed by its latest run, stamped with the commit it
  describes and written before a push, edited in place by later rounds. A
  review uses that proposal only for the head it reviews: a requirement is met
  if either the live description or the proposal meets it. If the author
  copies the proposal in, wardby takes the description back and keeps it up
  to date again.
- **Older pull requests.** For a pull request opened by an earlier wardby
  version, wardby rebuilds the description its first run wrote from stored
  records. If the live description still matches, wardby updates it;
  otherwise it gets the comment.

A description update doesn't trigger an extra review. `get_run` shows what
happened as `prDescriptionOutcome`. See
[`docs/code-review-agents.md`](../docs/code-review-agents.md#how-the-pull-request-description-is-kept-current).

If a repository already forwards reviews to a webhook through a
hand-written CI workflow to fix them automatically, turn on `review_fix` and
then remove that workflow and its webhook, so a review doesn't trigger two
fix rounds at once.

A repository that is only an extra in a run's set gets fix rounds only when it
has its own link with `review_fix`; a fix round works in the set of the run
that opened the pull request. See
[Several repositories in one coding run](multi-repository-runs.md).

See [`docs/code-review-agents.md`](../docs/code-review-agents.md#automatic-review-fix-rounds)
for the full trigger rules, the App's required permissions, and the related
[code-review-agents](code-review-agents.md) article.

To hear when a round has pushed its fix and the pull request is ready to look
at again, subscribe to `fix_ready` (from Wardby 0.12.0; see the help article `fix-ready`).
