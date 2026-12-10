---
id: errors/account-link-taken
title: Slack account already connected (account_link_taken)
summary: The Slack account you signed in with is already connected to another wardby person.
audience: all
tags: [error, slack, connect-slack, account_link_taken]
appliesTo: ">=0.12.0"
---

# Slack account already connected

`account_link_taken` (HTTP 409). Each Slack account can be connected to one
wardby person only, and the one you signed in with already is.

- If it is your other wardby account, choose **Disconnect Slack** there first.
- Otherwise, a wardby operator can free it:
  `wardby auth host-account unlink --subject <their subject> --provider slack`.

Then choose **Connect Slack** again.

See [Slack messages when you're mentioned](../slack-mention-dms.md).
