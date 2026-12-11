---
id: errors/account-link-failed
title: Slack sign-in failed (account_link_failed)
summary: Slack did not complete Sign in with Slack, or its answer could not be checked; nothing was connected.
audience: operator
tags: [error, slack, connect-slack, WARDBY_SLACK_CLIENT_ID, WARDBY_SLACK_CLIENT_SECRET, account_link_failed]
appliesTo: ">=0.12.0"
---

# Slack sign-in failed

`account_link_failed` (HTTP 502). wardby asked Slack to finish the sign-in and
Slack refused, or its answer did not check out. Nothing was connected; the
person can choose **Connect Slack** again.

If it keeps happening, an operator should check:

- `WARDBY_SLACK_CLIENT_ID` and `WARDBY_SLACK_CLIENT_SECRET` match the Slack
  app's **Basic Information → App Credentials**.
- The app's **OAuth & Permissions** page lists the redirect URL
  `https://<your wardby address>/web/account/slack/callback`, with the origin
  of `MCP_CANONICAL_URI`.
- The app has no user token scopes. wardby asks for `openid` and `profile`
  itself when a person connects; listing them on the app stops it installing.
- `WARDBY_SLACK_BOT_TOKEN` still works: wardby checks the person's workspace
  against the bot's.

The server log line `oauth link: the callback failed` carries a short `reason`
code (for example `token_invalid_code` or `token_bad_redirect_uri`), never a
token.

See [Mention messages](../../docs/slack-notifications.md#mention-messages-direct-messages).
