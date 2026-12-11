---
id: errors/account-link-invalid
title: Account link not valid (account_link_invalid)
summary: The Connect Slack sign-in came back with a link that is unknown, used, expired, or started by someone else.
audience: all
tags: [error, slack, connect-slack, account_link_invalid]
appliesTo: ">=0.12.0"
---

# Account link not valid

`account_link_invalid` (HTTP 400). After Sign in with Slack, wardby could not
match the return to a connection you started. This happens when:

- the sign-in took longer than 10 minutes,
- the same return link was opened twice (each works once),
- you came back signed in to wardby as someone else than the person who chose
  **Connect Slack**, or in another browser.

Nothing was connected. Open the account menu and choose **Connect Slack**
again, in the same browser you use for wardby.

See [Slack messages when you're mentioned](../slack-mention-dms.md).
