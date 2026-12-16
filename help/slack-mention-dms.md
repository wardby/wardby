---
id: slack-mention-dms
title: Slack messages when you're mentioned
summary: Connect your Slack account from the account menu to get a direct message when someone @-mentions you in a document comment.
audience: all
tags:
  [
    slack,
    mentions,
    notifications,
    comments,
    direct-message,
    connect-slack,
    account-menu,
    im:write,
    WARDBY_SLACK_CLIENT_ID,
    WARDBY_SLACK_CLIENT_SECRET,
  ]
appliesTo: ">=0.12.0"
---

# Slack messages when you're mentioned

When someone @-mentions you in a comment on a document or design, the wardby
bot can send you a Slack direct message. It says who mentioned you and on which
document, links straight to the comment thread, and quotes the start of the
comment.

## Connect your Slack account

1. Open the account menu: your initials at the top right of a document, design
   or work page.
2. Choose **Connect Slack**, sign in to Slack, and allow wardby to see who you
   are. You come back to the page you were on.
3. The menu now shows **Slack: @your name**.

The Account page (**Account and appearance** in the same menu) has the same
controls under **Notifications**: **Connect Slack**, or once connected, who you
are connected as, the **Slack message when mentioned** switch, the **Slack
message when work waits on you** switch (see
[Messages when work waits on you](waiting-for-me-messages.md)) and
**Disconnect Slack**.

Sign in to the same Slack workspace your wardby bot is in. A Slack account can
be connected to one wardby person only.

**Connect Slack** shows only once an admin has set up mention messages. If you
don't see it, ask your wardby admin (see
[Mention messages](../docs/slack-notifications.md#mention-messages-direct-messages)).
Guests who opened a share link don't get it.

## Turn messages off or disconnect

In the account menu or under **Notifications** on the Account page, **Slack
message when mentioned** turns the messages off
(choose it again to turn them back on). **Disconnect Slack** removes the link.
Either way, nothing is sent for mentions while it is off. **Slack message when work
waits on you** works the same way for
[messages when work waits on you](waiting-for-me-messages.md).

The switch is your default `comment_mention` subscription, so
[`unsubscribe`](unsubscribe-from-events.md) with `default:comment_mention`
turns it off over MCP too. Your linked account also carries the other events
you [subscribe to](subscribe-to-events.md), such as a failed run of an agent
you watch.

## When you get a message

- Once per comment, however many times it mentions you, and also when someone
  edits a comment to add you.
- Not for mentioning yourself, and not for documents you can't open (checked
  again just before it is sent).
- Never in a channel: only you see it.

Secret values in a comment (tokens, keys) are replaced with `[REDACTED]`, and
only the first 200 characters are quoted.

## If it doesn't work

- [`account_link_invalid`](errors/account-link-invalid.md): the sign-in page
  link was old or already used.
- [`account_link_taken`](errors/account-link-taken.md): that Slack account is
  connected to another wardby person.
- [`slack_wrong_workspace`](errors/slack-wrong-workspace.md): you signed in to
  a different Slack workspace.
- [`account_link_failed`](errors/account-link-failed.md): Slack did not
  complete the sign-in.

See also [Send workflow updates to Slack](slack-notifications.md) and
[Documents](documents.md#mentions).
