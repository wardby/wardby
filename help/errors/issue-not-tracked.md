---
id: errors/issue-not-tracked
title: Issue not tracked (issue_not_tracked)
summary: attach_issue or Attach to issue named an issue whose Jira project or GitHub repository no agent is linked to.
audience: operator
tags: [error, work index, attach_issue, issue_not_tracked]
appliesTo: ">=0.12.0"
---

# issue_not_tracked

`issue_not_tracked` (HTTP 400). You tried to put work on an issue, with **Attach to issue** or `attach_issue`, but the issue's Jira project or GitHub repository is not linked to any agent, so Wardby does not track it.

Link an agent to the project (`link_issue_project`) or repository (`link_repository`), then attach again. A GitHub repository counts only when the link is authorized (`authorizedVia` set: the owner's GitHub write access, an administrator's approval, or a grandfathered link); a link that is not authorized still gets `issue_not_tracked`. Check the key: `PROJ-123` for Jira, `owner/repo#12` for GitHub.

See [The work index](../work-index.md).
