# Subscribe to events

> **Requires Wardby 0.12.0 or later.**

Anyone can ask wardby to tell them when something happens: a run fails, a
review asks for changes, a pull request merges. You set it up yourself over
MCP, choose which events and which work, and choose where the message goes: a
Slack direct message to you, a Slack channel an admin has linked, or a
[notifier agent](#notifier-agents) that reads your events and decides what to
tell you. No admin is needed to subscribe.

The usual way to follow work is to **watch an agent or a router**. Watching a
router also covers the agents it starts, so one subscription follows a whole
flow.

## How it fits with channel links and run hooks

wardby records each workflow event once. Three things read it:

| Reader                                  | Set up by                   | Goes to                                                                   |
| --------------------------------------- | --------------------------- | ------------------------------------------------------------------------- |
| [Channel links](slack-notifications.md) | An admin                    | A Slack channel, one thread per card                                      |
| [Run hooks](run-hooks.md)               | The agent's owner           | A sandbox tool you write (any API)                                        |
| Subscriptions (this page)               | Each person, for themselves | A Slack direct message, a channel an admin linked, or your notifier agent |

They use the same events and the same wording. A message that a channel link
and a subscription both want is posted to that channel once.

## Tools

| Tool                 | What it does                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `list_event_kinds`   | Every event you can subscribe to, with a plain description, the filters it takes and its targets |
| `subscribe`          | Adds a subscription: `event`, `filter`, `deliverTo`, and optionally `team`                       |
| `list_subscriptions` | Your subscriptions and your teams', with whether you muted each team one                         |
| `unsubscribe`        | Removes one of yours, or one of your team's (for every member)                                   |
| `mute_subscription`  | Stops one of your team's subscriptions for you only                                              |

All five need the `agents:read` scope: they change only your own (or your
team's) notification settings. Notifier agents add two tools, which need
`agents:write` because they create and change an agent:

| Tool                    | What it does                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------- |
| `create_notifier_agent` | Creates a notifier agent from the starter template                                             |
| `update_notifier`       | Changes when its batches go out, starts it again after its budget ran out, and shows its state |

## Events

| Kind                  | When                                                                                                             | Extra filter                           |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `issue_picked_up`     | An agent started work on an issue or card                                                                        |                                        |
| `run_failed`          | A top-level run failed, ran out of budget, was cancelled, lost or refused                                        | `statuses`                             |
| `run_blocked`         | A run finished without changes because packages it needed were refused                                           |                                        |
| `pr_opened`           | An agent opened a pull request                                                                                   |                                        |
| `review_posted`       | A review agent posted its verdict                                                                                | `verdicts`                             |
| `review_fix`          | A fix round started, or the fix rounds ran out and a person is needed                                            |                                        |
| `fix_ready`           | A fix was pushed to a pull request, which is ready for review again                                              |                                        |
| `vulnerability_found` | The code host found a known vulnerability in a linked repository's dependencies ([below](#vulnerability-events)) | `repository` only                      |
| `vulnerability_fixed` | Known vulnerabilities in a linked repository were fixed, with the pull request that most likely fixed them       | `repository` only                      |
| `pr_closed`           | A pull request an agent opened was merged or closed                                                              |                                        |
| `packages_audited`    | A run installed packages under package audit mode                                                                |                                        |
| `run_completed`       | Any run ended, including runs other runs started                                                                 | `statuses`                             |
| `comment_mention`     | Someone @-mentioned you in a document comment (direct message only; on for everyone by default)                  |                                        |
| `waiting_for_me`      | Work started waiting on you ([below](#work-waiting-on-you); on for everyone by default, by direct message)       | `agent`, `projectKey`, `document` only |

New event kinds appear in `list_event_kinds` as wardby adds them, and need no
change to how you subscribe.

## Filters

Every filter you set must match. Set at least one of the first six, so a
subscription never covers everything (`waiting_for_me` needs none: it is only
ever about you).

| Filter       | Matches                                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `agent`      | Watching: that agent's or router's runs, and every run they start, at any depth; for `waiting_for_me`, the project's router |
| `repository` | Pull request events and vulnerability events in that repository (`org/repo`)                                                |
| `projectKey` | Events for issues in that Jira project; for `waiting_for_me`, a project on such an issue                                    |
| `document`   | Mentions in that document, work that a review of it started, and that document waiting on you                               |
| `mine`       | Events of agents you own, or a team you belong to owns                                                                      |
| `watching`   | Events of any agent or router you (or your teams) watch with an `agent` subscription                                        |
| `verdicts`   | `review_posted` only: `APPROVE`, `CHANGES_REQUESTED`, `COMMENT`                                                             |
| `statuses`   | `run_failed` and `run_completed` only: how the run ended                                                                    |

## Where messages go

`deliverTo` takes a `type`:

- **`dm`** (the default): a Slack direct message through the account you
  linked from the account menu (**Connect Slack**). It needs an admin to have
  set up [mention messages](slack-notifications.md#mention-messages-direct-messages).
  Until you link an account, nothing is sent; `subscribe` warns you.
- **`channel`**: `{ type: "channel", channel: "C…" }`, a Slack channel an
  admin has already linked with `link_notification_channel`. The post goes in
  the channel's thread for the card or pull request, like a channel link's.
- **`agent`**: `{ type: "agent", agent: "<id or name>" }`, a
  [notifier agent](#notifier-agents) you own (or, with `team`, the team owns).
  Add `"alwaysTellMe": true` to also get every event straight away as a
  direct message, whatever the agent decides.

## Examples

Tell me when a pull request from the router my team uses fails or needs
changes:

```json
{
  "event": ["run_failed", "review_posted"],
  "filter": { "agent": "<router id>", "verdicts": ["CHANGES_REQUESTED"] },
  "deliverTo": { "type": "dm" }
}
```

`verdicts` narrows only `review_posted`; `run_failed` is not narrowed by it.
To keep them apart, make two subscriptions.

Post every merge in one repository to a linked channel:

```json
{
  "event": "pr_closed",
  "filter": { "repository": "your-org/your-repo" },
  "deliverTo": { "type": "channel", "channel": "C0123456789" }
}
```

## Who is told

- **Only what you could open yourself.** You need to be able to read the run
  the event is about: you started it, or you can run its agent (you own it, a
  team you belong to owns it, or you hold `execute`). An event with no run
  needs `execute` on its agent. A vulnerability event has neither: it needs
  `execute` on an agent linked to its repository. A `document` filter also
  needs read access to the document. This is checked when the event happens and again just before
  each message goes out, so losing access, leaving a team or unsubscribing
  stops messages that were already waiting.
- **Watching needs a visible agent.** You can watch an agent or router you can
  see. If you can see it but not run it, you only hear about runs you start;
  `subscribe` warns you.
- **One message per event, person and destination**, however many of your
  subscriptions match.
- **Teams.** `subscribe` with `team` makes the subscription the team's. Every
  member is told, read from the team's members each time, and each member can
  `mute_subscription` it for themselves. Any member can remove it. Channel
  posts from a team subscription use the team's own access.
- **The agent's owner sees its watchers.** `get_agent` returns `watchers`
  (who, which events, and how) to the agent's owner. The owner cannot add or
  remove someone else's subscription.

At most 100 subscriptions per person or team.

## Comment mentions

Everyone has a default `comment_mention` subscription. It is the same switch
as **Slack message when mentioned** in the account menu: either one turns it
off or on for every linked account. Over MCP, `unsubscribe` with the id
`default:comment_mention` turns it off, and `subscribe` with
`"event": "comment_mention"` and no filter turns it back on. With a
`document` filter you can keep mentions in one document while the default is
off. Mentions are direct messages only.

Upgrading keeps everyone's choice: a person who had turned mention messages
off has the default subscription stored as off.

## Work waiting on you

Everyone has a default `waiting_for_me` subscription: a direct message when
work in a project starts waiting on you, by the same rule as the Work page's
**Waiting for me** ([States: Telling who has it](states.md#telling-who-has-it)):

- a document is sent for your review, or a new version needs your verdict
  again;
- an options stage of yours reaches **Choosing**;
- a draft of yours that nobody is writing, a failed run, a router waiting on a
  reason, or an issue to confirm;
- a parked project of yours whose date has passed.

Each person is told once per document version and state. A reviewer who gave
their verdict is not told again, and nobody is told when an agent or the router
has the work. A project a team owns tells each member. The message names the
stage, the document and its state, with the Work card's button as the link
(**Open to review**, **Choose…** or **Open**).

It is the same switch as **Slack message when work waits on you** in the
account menu. Over MCP, `unsubscribe` with the id `default:waiting_for_me`
turns it off, and `subscribe` with `"event": "waiting_for_me"` and no filter
turns it back on. With a `document` filter you can keep one document while the
default is off. You can also send it to a linked channel or a notifier agent
of yours (`deliverTo`), with or without a filter. It is personal: a team cannot
subscribe to it, and a channel an admin linked to an agent or a Jira project
never gets it. A channel post goes in the thread for the project's issue, or
the project's own thread when it has none.

The check runs after each change to a project, after one of its runs ends,
and every few minutes for parked projects whose date has passed.

## Vulnerability events

`vulnerability_found` and `vulnerability_fixed` come from the code host's own
vulnerability alerts. Today that is GitHub's **Dependabot alerts**; the two
kinds are the same for any source wardby adds later.

- **`vulnerability_found`**: an alert opened on a repository's dependencies:
  a new alert, or one that was reopened or came back. It carries the
  repository, and for each advisory its id (GHSA), CVE id, severity, package
  and ecosystem, affected range and first fixed version. One message per
  advisory per repository each time it opens: two alerts for the same
  advisory (two manifests) are told once.
- **`vulnerability_fixed`**: GitHub marked alerts fixed. One message per pull
  request, listing every advisory fixed together. GitHub does not say which
  pull request fixed an alert, so wardby names the pull request merged into
  the default branch most recently before the fix. That is a **best match**,
  and the message says "most likely by"; with no merged pull request found,
  the message names none.
- **Dismissed alerts** notify nobody. A dismissed alert that is reopened
  counts as found again.
- **Only linked repositories.** wardby reports a repository only when a live
  agent is linked to it (`link_repository`). Its readers are the people who
  can run one of those agents, its channel posts go to the channel links of
  those agents (in one thread per repository), and its run hooks are those
  agents' hooks. No agent or run is named in the message.
- **What it never carries:** the advisory's summary or description, code, or
  anything from a run.

### Setting it up on GitHub

1. In the GitHub App's settings, add the repository permission
   **Dependabot alerts: Read** and tick the **Dependabot alert** event (see
   [Registering the GitHub App](code-review-agents.md#registering-the-github-app)).
2. **Every installation must accept the new permission.** Until an
   organization's owner accepts it (GitHub asks them by email and on the
   installation's settings page), GitHub pauses **all** of that installation's
   webhooks, not only Dependabot's: no reviews, mentions or pushes reach
   wardby for that organization until it accepts. Arrange the change with each
   owner first.
3. **Turn on Dependabot alerts** for each repository (repository settings,
   **Code security**). With alerts off GitHub raises nothing, so wardby has
   nothing to report; it does not turn them on for you.

When an installation accepts the new permission, and when repositories are
added to an installation, wardby reads the open alerts of the linked
repositories once and reports any advisory not yet reported. Alerts are not
otherwise re-read: an alert raised while wardby was unreachable is reported
the next time one of those happens, or not at all. A repository with alerts
off is skipped then too.

## What a message carries

The same template inputs as a channel post: names, links, statuses, the card
or pull request it is about, and a short reason. Never code, diffs, review
bodies, run output or secret values. A direct message stores no text while it
waits: it is written from the event when it is sent.

## Errors

| Code                          | Means                                                                               |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| `subscription_invalid`        | An event kind, filter or team that can't be used; see the message                   |
| `subscription_target_invalid` | `deliverTo` names a channel that is not linked, or a target that event cannot use   |
| `subscription_not_found`      | No subscription with that id is yours or your team's                                |
| `subscription_limit`          | The owner already has 100 subscriptions                                             |
| `notifier_invalid`            | `create_notifier_agent` or `update_notifier` could not use a value; see the message |

A message that is not sent shows why on its row for the operator:
`not_subscribed` (no matching subscription or no access any more),
`turned_off` (mention messages off), `no_access` (a mention in a document the
person can no longer open), `not_linked` (no linked account), `not_owner` (a
notifier agent's message to someone who no longer owns it or left its team),
or `agent_gone` (the notifier agent was deleted).

## Notifier agents

Plain subscriptions are rules: event and filter in, one message out. That is
predictable but can get noisy, and some wishes can't be written as filters:
"only tell me about failures on the payments repo", "skip runs that
succeeded unless they took over an hour", "group the rest into one message".

A **notifier agent** is a small agent on a cheap model that gets the events
you subscribe it to in batches, applies your preferences written in plain
words, and messages you with what matters. Its spend is capped like any
agent's.

### Set one up

1. Create it from the starter template:

   ```json
   {
     "name": "my-notifier",
     "preferences": "- Tell me about anything that failed on your-org/payments.\n- Group everything else into one short message.\n- Skip runs that succeeded."
   }
   ```

   `create_notifier_agent` takes `name` and, optionally, `preferences`,
   `ownerId` (a team you belong to, for a team notifier), `model`,
   `budgetUsd`, and the batching below. The template uses the cheapest model
   your server can run (Claude Haiku 4.5), a budget of $0.25 per batch run,
   four turns, and a batch every 15 minutes.

2. Send it events with `subscribe`, like any subscription, but with
   `deliverTo: { "type": "agent", "agent": "<its id>" }`:

   ```json
   {
     "event": ["run_failed", "review_posted", "pr_closed"],
     "filter": { "agent": "<router id>" },
     "deliverTo": { "type": "agent", "agent": "<notifier id>" }
   }
   ```

3. Edit its preferences any time by changing its prompt with `update_agent`
   (`systemPrompt`). Your list sits under `## My preferences`.

The notifier must be yours: a person's subscription can only feed a notifier
that person owns, and a team's subscription only one the team owns.

### Writing preferences

Write them as a short list in plain words:

- What matters: "anything on the payments repo", "reviews that ask for
  changes".
- What to skip: "runs that succeeded", "merges of my own pull requests".
- How to word it: "one line per event", "a summary with counts".

The agent only filters, groups and rewords. Two things are better set
outside the prompt:

- **Alerts that must reach you**: mark the subscription
  `"alwaysTellMe": true`. Those events go straight to you as plain direct
  messages, as a `dm` subscription's would, and also reach the agent for
  context (marked as already sent, so it doesn't repeat them). A model is
  never the only thing between you and an alert you marked important.
- **Summaries at set times**: set the batch times (below).

### Batching

Events wait and go to the agent as one run with the list of events:

- **Every N minutes**: `everyMinutes`, from 5 to 1440 (default 15).
- **At set times**: `at`, a list of up to 24 times such as
  `["09:00", "17:00"]`, in the agent's `timezone` (default UTC).

Set one or the other with `create_notifier_agent` or `update_notifier`. An
empty batch starts no run. One batch runs at a time: the next waits until the
last one ends. A batch lists at most 50 events; past that it ends with "and N
more" counted by kind. Events still waiting after 7 days are dropped.

### What the agent can do

- Its runs get one tool, `message_owner`, and nothing else: tools,
  MCP servers, sub-agents, memory, repositories, Jira and documents attached
  to it are left out. `message_owner` sends a direct message to the agent's
  owner, or to each current member of the team that owns it. It takes no
  recipient, so it can never reach anyone else.
- At most 5 messages per run, up to 2000 characters each. They go through the
  same outbox, retries and pacing as every other direct message, and are
  checked again just before sending.
- Event titles and names come from other people and may contain
  instructions. They reach the agent marked as untrusted, and with only
  `message_owner` to call, injected text can't change anything or reach
  anyone else.
- It sees only what its owner could see: access is checked when the event
  happens and again when each batch is built. Losing access stops those
  events.
- Its own runs never feed back into it.

### What it sees and sends

Each event reaches the agent with the same wording as a direct message: names,
ids, links, statuses and short excerpts. Never code, diffs, review bodies, run
output or secret values. Every attached secret's value is masked in the
agent's message text before it is stored or sent.

To see why an event wasn't sent, read the batch run's final text
(`get_run_text`): the agent ends each batch with one line per event, sent or
skipped, and why. A batch run is a normal run of the agent in `list_runs`.

### Budget

Each batch is a normal budget-guarded run, capped by the agent's `budgetUsd`
and its budget group. When a batch run is refused or runs out of budget, the
notifier stops: you get one direct message saying so, waiting events are
dropped, and no more batches start. Events you marked "always tell me" keep
coming straight to you. Raise its budget with `update_agent`, then call
`update_notifier` to start it again.

`get_agent` and `update_notifier` show its batching, whether it is stopped,
and how many events are waiting.

### Notifier agents and run hooks

A [run hook](run-hooks.md) runs a tool you write when one agent's events
happen, to reach any system. A notifier agent is for people: it reads events
from anything you subscribe to and messages you. Use a run hook to post to
another system; use a notifier to be told less, better.

Notifier agents need direct messages set up on the server (see
[mention messages](slack-notifications.md#mention-messages-direct-messages)).
Without them, nothing is queued for the agent.
