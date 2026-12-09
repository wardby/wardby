---
id: errors/issue-link-unavailable
title: Linking isn't available right now (issue_link_unavailable)
summary: Link and attach could not link the project because Jira is not configured on this deployment, or a GitHub access check could not run.
audience: operator
tags: [error, attach to issue, link and attach, issue_link_unavailable, jira, github]
appliesTo: ">=0.12.0"
---

# issue_link_unavailable

`issue_link_unavailable` (HTTP 503). The Attach dialog could not link the issue's project:

- **Jira:** the deployment has no Jira integration configured, so a Jira project cannot be linked. An operator sets it up as in [Jira agents](../jira.md).
- **GitHub:** the GitHub access check could not run. Either no GitHub App is configured (needed to check the agent owner's access), or GitHub did not answer. Try again later. If it keeps failing, check the GitHub App setup ([GitHub App setup](../github-app-setup.md)).

Nothing was linked.

See [Link a project from the Attach dialog](../attach-link-project.md).
