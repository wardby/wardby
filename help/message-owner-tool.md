---
id: message-owner-tool
title: The message_owner tool — how a notifier agent messages you
summary: message_owner is a notifier agent's only tool. It sends a direct message to the agent's owner, or each member of the owning team, and can never reach anyone else.
audience: all
tags: [message_owner, notifier, notifier agent, direct message, slack, tool, built-in tool, owner]
appliesTo: ">=0.12.0"
---

# The message_owner tool

`message_owner { text }` is the one tool a
[notifier agent](notifier-agents.md)'s runs get. Every other tool, MCP server,
sub-agent, memory, repository, Jira project or document attached to the agent
is left out of its runs.

- **Who gets it**: the agent's owner, or each current member of the team that
  owns it. It takes no recipient, so whatever an event's text says, it can't
  reach anyone else. Who owns the agent is checked again just before each
  message goes out.
- **How it goes**: as a direct message through the account you linked
  (**Connect Slack** in the account menu), through the same outbox, retries
  and pacing as every other direct message. Without a linked account the tool
  says nothing was sent.
- **Limits**: up to 2000 characters, at most 5 messages per run.
- **Secrets**: every secret value attached to the agent is masked in the text
  before it is stored or sent.
- The text is shown as written: it can't hide a link behind other words or
  mention people.

The name `message_owner` is reserved: you can't give a tool of your own that
name.

See [Notifier agents](notifier-agents.md).
