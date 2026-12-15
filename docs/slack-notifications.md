# Send workflow updates to Slack

> **Requires Wardby 0.6.0 or later.**

Link a Slack channel to a Jira project or to an agent (native or coding), and wardby posts
that project's or agent's workflow updates there: a card picked up, a pull
request opened, a review verdict, fix rounds, and the merge — one thread per
card. This is outbound only: nothing in Slack starts or affects a run, and
wardby exposes no new inbound endpoint for it.

## What it does

### Events

Eleven kinds of lifecycle event can post to a linked channel:

| Kind                  | Posts when                                                                                                                                     | Content                                                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `issue_picked_up`     | A Jira event starts a run on a linked issue                                                                                                    | Issue key, title, and link; agent name; trigger kind                                                                                                     |
| `run_failed`          | A top-level run ends `failed`, `refused`, `budget_exhausted`, `cancelled`, or `lost`                                                           | Agent name, status, a short first-line reason (never the full error)                                                                                     |
| `run_blocked`         | A top-level run succeeds without a pull request, but a coding child refused packages and made no changes or failed                             | ⛔ Blocked status, refused packages, and code-specific fixes                                                                                             |
| `pr_opened`           | A coding run opens a pull request                                                                                                              | Repository#number and link, the issue it is for, any Jira status move                                                                                    |
| `review_posted`       | wardby's own review check posts a verdict                                                                                                      | `APPROVE` / `CHANGES_REQUESTED` / `COMMENT`, the reviewer agent, the PR link                                                                             |
| `review_fix`          | An automatic [fix round](../help/review-fix-rounds.md) starts or hits the cap                                                                  | Round number of the cap, started or capped                                                                                                               |
| `fix_ready`           | A fix round or a follow-up from a comment succeeds and pushed changes to its pull request                                                      | The agent, the PR link, and what it answers: the review (with the round number) or a comment                                                             |
| `vulnerability_found` | GitHub's Dependabot opens an alert on a repository a linked agent works on ([details](event-subscriptions.md#vulnerability-events))            | The repository; per advisory its GHSA and CVE ids, severity, package, affected range and fixed version                                                   |
| `vulnerability_fixed` | Dependabot marks alerts fixed                                                                                                                  | The same per advisory, and the pull request that most likely fixed them                                                                                  |
| `pr_closed`           | A pull request is merged or closed                                                                                                             | Merged or closed, any Jira status move                                                                                                                   |
| `packages_audited`    | A top-level run ends (any status) and its coding children installed anything under [package audit mode](coding-packages.md#package-audit-mode) | The mode, up to ten package names to approve, any names of unknown relation listed apart, and counts of their dependencies and of advisories served past |

A successful run normally shows up as `pr_opened` or `review_posted`. A run
blocked by package refusals instead emits `run_blocked`, once per run, using
the same rule and guidance as [status comments](../help/status-comments.md):
see [When a refusal blocks the run](../help/errors/package-refusals.md#when-a-refusal-blocks-the-run). Child
coding runs surface through their parent's events.

Some runs do not post `run_failed` at all:

- a coding agent's run triggered directly (rather than as a child of a
  native agent's run),
- a review verdict or failure from a coding agent acting as the reviewer, and
- runs started from the `wardby run` CLI command.

`pr_opened` and `pr_closed` also post for a pull request opened from a GitHub
issue mention, the same as for a Jira issue: GitHub issues record the pull
requests opened for them. The thread is the issue's, one per GitHub issue
(`issue:github:owner/repo#N`) however many pull requests it has, not one per
pull request. Once a pull request is recorded for the issue, its
`review_posted`, `review_fix` and `fix_ready` events reply in that thread too. The run
events (`run_failed`, `run_blocked`, `packages_audited`) of a run a GitHub
issue mention started are not tied to the issue and post in a thread of
their own.

A pull request linked to several issues posts `pr_opened` and `pr_closed`
only to the first linked issue's thread.

The vulnerability events belong to a repository, not to an agent or a run: they
post through the channel links of every agent linked to that repository, in one
thread per repository (`repo:github:owner/repo`).

### Threads

Each channel gets one thread per card: one per issue (a Jira issue, or the
GitHub issue a pull request was opened from) when the event has one, else one
per pull request. The first event for a card
posts a parent message naming the issue or pull request; every later event
for the same card is a reply in that thread, and the parent is kept updated
with a short status line. The statuses are:

| Status                 | Set by                                                             |
| ---------------------- | ------------------------------------------------------------------ |
| `picked up`            | `issue_picked_up` on a new thread, or after `merged ✅`/`closed`   |
| `PR open`              | `pr_opened`                                                        |
| `changes requested`    | a `CHANGES_REQUESTED` review                                       |
| `approved`             | an `APPROVE` review                                                |
| `fixing`               | a fix round starting (the round number is in the thread reply)     |
| `fix rounds exhausted` | fix rounds reaching the cap with changes still requested           |
| `fix ready`            | `fix_ready`: a fix was pushed and the PR is ready for review again |
| `vulnerable ⚠️`        | `vulnerability_found` (a repository thread)                        |
| `vulnerability fixed`  | `vulnerability_fixed` (a repository thread)                        |
| `merged ✅`            | the pull request merged                                            |
| `closed`               | the pull request closed without merging                            |
| `blocked ⛔`           | `run_blocked`                                                      |
| `failed ❌`            | `run_failed`                                                       |

A `COMMENT` review and `packages_audited` leave the status as it was. `merged ✅` and `closed` stick:
a late review, fix round, failure, or repeated close does not change them.
Only a new start does — the card picked up again, or a new pull request
opened for it — which sets `picked up` or `PR open` again.

Most events only post as a thread reply. A merge, a blocked run, and a top-level run failure
also post to the channel itself, so they are visible without opening the
thread.

### What is never sent

Notifications never post code, diffs, review bodies, or run output to Slack.
Error messages shown in Slack are a short first line only (at most 200
characters), never a full error or stack trace. A run's report reaches Slack
only through a [run hook](run-hooks.md) an admin approved to include it
(`includeFinalText`), whether the hook's tool posts with its own token or with
this server's bot (a system tool, see
[Post through the server's Slack connection](run-hooks.md#post-through-the-servers-slack-connection)).

## 1. Create the Slack app

Use the manifest in [`deploy/slack/app-manifest.yaml`](../deploy/slack/app-manifest.yaml):

1. Open [api.slack.com/apps](https://api.slack.com/apps), choose **Create New
   App → From a manifest**, pick your workspace, and paste the manifest.
2. On **OAuth & Permissions**, click **Install to Workspace** and approve the
   requested scopes.
3. Copy the **Bot User OAuth Token** (starts `xoxb-`).

See [`deploy/slack/README.md`](../deploy/slack/README.md) for the full
walkthrough, including the optional per-agent display-name scope.

## 2. Configure wardby

| Variable                    | Value                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------- |
| `WARDBY_SLACK_BOT_TOKEN`    | The bot token from step 1 (`xoxb-…`). Unset = Slack notifications are disabled.                   |
| `WARDBY_SLACK_API_BASE_URL` | Optional. Overrides the Slack Web API base URL (`https://slack.com/api`); must be `https`.        |
| `WARDBY_SLACK_CUSTOMIZE`    | Optional, `true` or `false` (default `false`). Needs `chat:write.customize` in the installed app. |

The two variables for [mention messages](#mention-messages-direct-messages) are
optional, and are set together or not at all:

| Variable                     | Value                                                                                         |
| ---------------------------- | --------------------------------------------------------------------------------------------- |
| `WARDBY_SLACK_CLIENT_ID`     | The app's **Client ID** (Basic Information → App Credentials), `digits.digits`.               |
| `WARDBY_SLACK_CLIENT_SECRET` | The app's **Client Secret**. Store it like the bot token. Both need `WARDBY_SLACK_BOT_TOKEN`. |

Store `WARDBY_SLACK_BOT_TOKEN` in your secrets backend the same way you store
other provider credentials (`GITHUB_APP_PRIVATE_KEY`, `WARDBY_JIRA_API_TOKEN`)
— never in a committed file, and `WARDBY_SLACK_CLIENT_SECRET` the same way.
On the GKE reference deployment, see
[Getting started on GKE](getting-started-gke.md), which seeds all three from
`.env.local`; the AWS module creates matching secrets (see
[`deploy/aws/README.md`](../deploy/aws/README.md#optional-secrets)). With the
Helm chart, put them in the `wardby-slack-env` Secret, which the control plane
loads if it exists. Restart wardby after setting
it. The startup log line `chat notifications acting as` names the Slack team
and bot user id wardby authenticated as. If that check fails instead, wardby
only logs an error and still starts: it does not fail to boot, and delivery
is not paused up front. Delivery pauses when the first actual delivery fails
authentication (see [Failure modes](#failure-modes)).

With `WARDBY_SLACK_CUSTOMIZE=true`, a message about an event that names an
agent (`issue_picked_up`, `run_failed`, `run_blocked`, `review_posted`, `packages_audited`) is posted under that
agent's name; every other message, and every message when the option is off,
posts as `wardby`. A thread's parent message uses the name of the event that
started the thread. wardby sets no icon.

Without `WARDBY_SLACK_BOT_TOKEN`, `link_notification_channel` and
`test_notification_channel` are refused and the dispatcher does not start;
`unlink_notification_channel` and `list_notification_channels` still work, so
you can clean up old links. See
[`errors/slack-not-configured`](../help/errors/slack-not-configured.md).

## Scopes and why

| Scope                  | Required    | Used for                                                                                                  |
| ---------------------- | ----------- | --------------------------------------------------------------------------------------------------------- |
| `chat:write`           | Yes         | Posting and updating the bot's own messages, including threaded replies                                   |
| `chat:write.public`    | Recommended | Posting to public channels without inviting the bot first                                                 |
| `channels:read`        | Recommended | Validating a channel id and recording its name when linking                                               |
| `groups:read`          | Recommended | The same, for private channels                                                                            |
| `chat:write.customize` | Optional    | Posting under the name of the agent an event is about instead of `wardby` (`WARDBY_SLACK_CUSTOMIZE=true`) |
| `im:write`             | Mentions    | Opening the bot's direct message with a person for [mention messages](#mention-messages-direct-messages)  |

Mention messages also use Sign in with Slack, which asks each person only for
`openid` and `profile` when they connect their own account. wardby asks for
those itself at sign-in, so don't add them to the app as **User Token Scopes**:
Slack can't request them together with other scopes, and installing or
reinstalling the app then fails with "Invalid permissions requested".

Without `channels:read`/`groups:read`, linking still accepts a raw channel id
but skips validating it. Any other authentication error while linking (an
invalid or revoked token) refuses the link; see
[`errors/slack-auth-failed`](../help/errors/slack-auth-failed.md). Private channels always need `/invite @wardby` (or
whatever you named the app) regardless of scopes — Slack never lets a bot see
or post to a private channel it hasn't been invited to. `chat.postMessage` is
rate-limited to about one message per second per channel; wardby's dispatcher
paces its own posts to stay under that.

## Link channels

Use the `link_notification_channel` MCP tool. It needs `agents:admin` with
the admin role, the same trust model as `link_issue_project`: wardby cannot
verify a caller's own Slack workspace access, so an administrator approves
every link.

Link a channel to a Jira project:

```json
{
  "channel": "C0123456789",
  "projectKey": "PAY",
  "issueProvider": "jira",
  "events": ["issue_picked_up", "pr_opened", "review_posted", "pr_closed"],
  "includeCost": true
}
```

Link a channel to an agent instead (every event for that agent's runs, no
filter):

```json
{
  "channel": "C0123456789",
  "agentId": "<agent id>"
}
```

- Give exactly one of `projectKey` (with optional `issueProvider`, default
  `jira`) or `agentId`.
- `channel` is the Slack channel id — `C…` for a public channel, `G…` for a
  private one — never a `#name`. Find it in the channel's details in Slack
  (**View channel details**, near the bottom). Passing a `#name` is refused.
- `events` narrows which of the six kinds post to this link; omit it (or pass
  an empty list) for all six.
- `includeCost` appends the run's spend line to messages for this link.
- Invite the bot to any private channel before linking it:
  `/invite @wardby` in that channel.
- Re-linking the same channel and subject replaces `events` and
  `includeCost` and clears any previously recorded delivery error — send the
  full desired state each time.

Then confirm delivery works before relying on it:

```json
{ "id": "<link id from link_notification_channel>" }
```

`test_notification_channel` posts "✅ wardby is connected to this channel." —
if the bot can't write there, you get the error immediately instead of
finding out when the first real event is dropped. A successful test also
clears the link's `lastError`.

`list_notification_channels` shows every link's `lastError` and its pending
and failed delivery counts (counted per channel: two links to the same
channel show the same counts); filter by `projectKey`, `agentId`, or `channel`.
Listing your own agent's links needs read access to that agent; listing
everything (or filtering by `projectKey`) needs `agents:admin` with the admin
role. `unlink_notification_channel` removes a link by `id`.

## Subscriptions: each person chooses

Channel links are set up by an admin and post everything for a project or
agent. People can also choose for themselves: with
[event subscriptions](event-subscriptions.md) anyone can watch an agent or
router, pick event kinds (for example `run_failed` and changes-requested
`review_posted`), and get a direct message or a post in a channel an admin has
already linked. A subscription cannot reach a channel no admin linked. A post
that a link and a subscription both want goes to that channel once, in the same
thread, with the same wording.

## Mention messages (direct messages)

When someone @-mentions a person in a document comment (a new thread, a reply,
or an edit that adds the mention), the wardby bot sends that person a Slack
direct message: who mentioned them, on which document (linked straight to the
comment thread), and the comment's opening lines.

Each person connects their own Slack account. wardby stores no email address
for people, so it cannot find their Slack account by itself, and an admin
cannot connect one on someone's behalf.

### Turn it on

1. Add the `im:write` bot scope to the app and reinstall it to the workspace
   (the manifest in [`deploy/slack/app-manifest.yaml`](../deploy/slack/app-manifest.yaml)
   already has it).
2. On the app's **OAuth & Permissions** page, add the redirect URL
   `https://<your wardby address>/web/account/slack/callback`, using the
   origin of `MCP_CANONICAL_URI`.
3. Set `WARDBY_SLACK_CLIENT_ID` and `WARDBY_SLACK_CLIENT_SECRET` from the
   app's **Basic Information → App Credentials**, and restart wardby.

Leave the app's **User Token Scopes** empty: wardby asks each person for
`openid` and `profile` when they connect. If you added them, Slack refuses to
install or reinstall the app with "Invalid permissions requested"; remove them
and install again.

The **Connect Slack** item appears in the account menu (the initials at the top
right of the document, design and work pages), and in a **Notifications** section
on the Account page, only when `WARDBY_SLACK_BOT_TOKEN` and both sign-in
variables are set. Without them, people see no Slack item or section at all.
Guests never see it.

### What people do

1. Open the account menu and choose **Connect Slack**.
2. Sign in to Slack and allow wardby to see who they are. They return to the
   page they started from.
3. The menu now reads **Slack: @name**, with **Slack message when mentioned**
   and **Slack message when work waits on you** (both on by default; choose
   one to turn those messages off or on) and **Disconnect Slack**. The Account
   page's **Notifications** section offers the same.

**Slack message when mentioned** is the person's default `comment_mention`
[subscription](event-subscriptions.md#comment-mentions), and **Slack message
when work waits on you** their default `waiting_for_me`
[subscription](event-subscriptions.md#work-waiting-on-you): `unsubscribe` and
`subscribe` over MCP change the same switches. A linked account also carries the
person's other [subscription](event-subscriptions.md) direct messages.

They must sign in to the same Slack workspace the bot is installed in. A Slack
account can be connected to only one wardby person; an operator can free one
with `wardby auth host-account unlink --subject <subject> --provider slack`.

### Who gets a message

- Each mentioned person once per comment, even when they are mentioned more
  than once, or the comment is edited.
- Never the person who wrote the comment, and never someone who cannot see the
  document.
- Only people who connected Slack and left mention messages on. Nothing is
  posted to a channel for anyone else.
- Only while they can still open the document: access is checked again just
  before the message is sent.

Sign in with Slack returns only the person's Slack user id and name, which
wardby keeps. The sign-in token Slack issues is revoked at once and never
stored. The comment excerpt is cut to 200 characters, and secret values (the
document agent's secrets, and anything shaped like a token) are replaced with
`[REDACTED]` before it leaves wardby.

### If an admin removes the setup

Connected accounts and settings stay stored, but no messages are sent and the
menu item disappears. They work again once the setup is back. Mentions and
subscription events from while it was removed are not sent later.

## Failure modes

- **Channel not found, bot not in channel, or channel archived.** That
  channel's pending deliveries fail immediately and are never retried, and
  every link to it shows the error in `lastError`. Invite the bot
  (`/invite @wardby`) or otherwise fix the channel in Slack. New events
  deliver as soon as the bot can post there again; the deliveries that
  already failed are not resent. Re-linking the channel (or a successful
  `test_notification_channel`) clears `lastError`. See
  [`errors/slack-channel-unreachable`](../help/errors/slack-channel-unreachable.md).
- **Invalid or revoked token.** Delivery pauses for every linked channel (no
  deliveries are lost — they stay pending), and wardby re-checks the token
  every five minutes with Slack's `auth.test`; it resumes automatically once
  the check succeeds. See
  [`errors/slack-auth-failed`](../help/errors/slack-auth-failed.md).
- **A missing scope.** Delivery pauses the same way, but `auth.test` needs no
  scope, so the five-minute check succeeds, the next delivery fails again,
  and delivery pauses again. It does not fix itself: add the scope to the app
  and reinstall it to the workspace (and if Slack issues a new token, set it
  and restart wardby). Pending deliveries are kept and sent once it works.
- **Rate limits.** wardby paces its own posts to about one per second per
  channel; if Slack still responds with a rate-limit error, that delivery is
  retried after the delay Slack specifies, with no attempt counted against
  the retry limit below.
- **Transient errors** (network issues, Slack 5xx responses) are retried with
  increasing back-off, up to 10 attempts, before the delivery is marked
  failed.
- **Events while Slack isn't configured.** An event recorded before
  `WARDBY_SLACK_BOT_TOKEN` is set is not queued and is not delivered once you
  configure it — only events recorded after Slack notifications are enabled
  reach Slack.
- **Duplicates.** Delivery is at least once: if wardby crashes or loses its
  database connection right after Slack accepts a message, that message can
  be posted again. A rare duplicate thread reply is possible.
- **Retention.** Delivery records are kept for 30 days and then pruned.
- **Mention messages** follow the same pause, rate-limit and retry rules. A
  message to a Slack account that no longer exists or is deactivated fails at
  once, as does one to a person who disconnected Slack or turned mention
  messages off after the comment was saved. A sign-in to another workspace is
  refused: see
  [`errors/slack-wrong-workspace`](../help/errors/slack-wrong-workspace.md).

## Security

wardby requests no event subscriptions and no interactivity in the manifest,
and nothing posted in Slack can start or affect a run. The only thing that
comes back from Slack is a person's browser returning from Sign in with Slack
(`/web/account/slack/callback`). That return works only for the signed-in
person who started it, once, within 10 minutes, and it checks that the
sign-in is for this app and this attempt.

What leaves to Slack: issue keys, titles, and their links; pull request
numbers and links; agent names; review verdicts; fix-round numbers; a failed
run's reason (its first line, at most 200 characters); and, only when a
link's `includeCost` is on, the run's spend line. Notifications never post
code, diffs, review bodies, or run output, and an error message shown in Slack
is a short first line only, never a full error or stack trace. (A run hook an
admin approved can post a run's report; see above.)

Issue titles go to the linked channel regardless of Jira issue security: an
issue restricted by a Jira security level still has its key and title posted.
Link a project only to a channel whose members may see every issue in it.

The bot token and the Sign in with Slack client secret stay on the wardby
server; agents, sandboxed tools, coding-run workers and the pages never see
them. A mention message carries the comment author's name, the document's
title and link, and a short excerpt with secret values removed (see
[Mention messages](#mention-messages-direct-messages)).

To send a run's report, or to post somewhere wardby has no built-in support
for, use [run hooks](run-hooks.md): your own sandbox tool, called on the same
events plus `run_completed`.
