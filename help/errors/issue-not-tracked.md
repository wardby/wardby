---
id: errors/issue-not-tracked
title: Issue not tracked (issue_not_tracked)
summary: attach_issue or Attach to issue named an issue whose Jira project or GitHub repository no agent is linked to.
audience: operator
tags: [error, work index, attach_issue, issue_not_tracked, link and attach]
appliesTo: ">=0.12.0"
---

# issue_not_tracked

`issue_not_tracked` (HTTP 400). You tried to put work on an issue, with **Attach to issue** or `attach_issue`, but the issue's Jira project or GitHub repository is not linked to any agent you can read, so Wardby does not track it for you. An agent you can read is one you own, one a Team you belong to owns, or one shared with you (`grant_access`). A project that only someone else's agent links counts as not tracked: attaching reads the issue's title from the tracker, so it only works for projects your own agents can already see.

In the Attach dialog you can link it there and then: see [Link a project from the Attach dialog](../attach-link-project.md). You need write or execute access to a native agent for a Jira project, to own one for a GitHub repository, or an admin role. Otherwise link one of your agents to the project (`link_issue_project`) or repository (`link_repository`), or ask the owner of an agent that links it to share that agent with you, then attach again. A GitHub repository counts only when the link is authorized (`authorizedVia` set: the owner's GitHub write access, an administrator's approval, or a grandfathered link); a link that is not authorized still gets `issue_not_tracked`. Check the key: `PROJ-123` for Jira, `owner/repo#12` for GitHub.

See [The work index](../work-index.md).
