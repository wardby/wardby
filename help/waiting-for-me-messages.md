---
id: waiting-for-me-messages
title: Messages when work waits on you (waiting_for_me)
summary: A Slack direct message when work in a project starts waiting on you, by the same rule as Waiting for me. A document sent for your review, an options stage of yours reaching Choosing, a draft nobody is writing, a parked project's date passing. On by default. Turn it off with the account menu switch or unsubscribe default:waiting_for_me. You can also send it to a channel or a notifier agent.
audience: all
tags:
  [
    waiting_for_me,
    waiting for me,
    review requested,
    notifications,
    slack,
    direct-message,
    subscribe,
    unsubscribe,
    event,
    choosing,
    parked,
  ]
appliesTo: ">=0.12.0"
---

# Messages when work waits on you

wardby sends you a Slack direct message when work in a project starts waiting
on you. It uses the same rule as the Work page's **Waiting for me**:

- a document is sent for your review, or a new version needs your verdict
  again;
- an options stage of yours reaches **Choosing**;
- a draft of yours that nobody is writing, a failed run, a router waiting on a
  reason, or an issue to confirm;
- a parked project of yours whose date has passed.

The message names the stage, the document and its state, with a link:
**Open to review**, **Choose…** or **Open**. For example:

> 👋 Directions · Feature brief · In review · 0 of 2 approved · waiting for Lee
> and Priya — Open to review

You get one message per document version and state. Once you give your
verdict you are not told again about that version. Nothing comes when an agent
or the router has the work. If a team owns the project, each member is told.

## Turn it off or on

It is on for everyone who has
[connected Slack](slack-mention-dms.md#connect-your-slack-account).

- In the account menu, or on the Account page under **Notifications**, use
  **Slack message when work waits on you**.
- Over MCP, `unsubscribe { id: "default:waiting_for_me" }` turns it off, and
  `subscribe { event: "waiting_for_me" }` with no filter turns it back on.
- To keep one document while the rest are off, subscribe with
  `filter: { document: "<id>" }`.

## Send it somewhere else

[`subscribe`](subscribe-to-events.md) with `"event": "waiting_for_me"` and a
`deliverTo` of a linked channel or one of your
[notifier agents](notifier-agents.md). It needs no filter, because it is only
ever about you. You can narrow it with `agent` (the project's router),
`projectKey` (a project on an issue in that Jira project) or `document`.

It is personal. A team can't subscribe to it, and a channel an admin linked to
an agent or a Jira project never gets it. A channel post goes in the thread
for the project's issue, or in the project's own thread when it has none.

See [Subscribe to events](subscribe-to-events.md) and
[Projects](projects.md).
