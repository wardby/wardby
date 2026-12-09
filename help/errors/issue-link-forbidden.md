---
id: errors/issue-link-forbidden
title: Can't link that agent (issue_link_forbidden)
summary: Link and attach named an agent you may not link a project to. You need to own it (for Jira, execute or write on it is enough), or hold agents:admin and read it; it must be a native agent with an owner that everyone cannot write.
audience: operator
tags: [error, attach to issue, link and attach, issue_link_forbidden, work index]
appliesTo: ">=0.12.0"
---

# issue_link_forbidden

`issue_link_forbidden` (HTTP 403). The Attach dialog tried to link an issue's Jira project or GitHub repository to an agent you may not link. You can link a native agent that has an owner and is not writable by everyone, when you own it (or a Team you belong to does). For a Jira project, `execute` or `write` on it is also enough; a grant to everyone does not count. A GitHub repository link is the owner's alone, whatever grants you hold. A person whose role grants `agents:admin` can also link any such agent they can read.

The agent may also have been deleted, changed to a coding agent, shared with everyone for write, or had your access removed since the dialog listed it. Reload the page and pick another agent. If none is offered, ask an agent's owner to link it (or, for a Jira project, to give you `execute` access).

See [Link a project from the Attach dialog](../attach-link-project.md).
