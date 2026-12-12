---
id: errors/slack-wrong-workspace
title: Signed in to another Slack workspace (slack_wrong_workspace)
summary: Connect Slack was refused because you signed in to a different workspace from the one the wardby bot is in.
audience: all
tags: [error, slack, connect-slack, workspace, slack_wrong_workspace]
appliesTo: ">=0.12.0"
---

# Signed in to another Slack workspace

`slack_wrong_workspace` (HTTP 409). The wardby bot can only message people in
the Slack workspace it is installed in, and you signed in to a different one.

Choose **Connect Slack** again, and on Slack's sign-in page pick the workspace
your team uses with wardby (use the workspace switcher at the top right of the
page if it opens another one).

See [Slack messages when you're mentioned](../slack-mention-dms.md).
