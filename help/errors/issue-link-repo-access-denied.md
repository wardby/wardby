---
id: errors/issue-link-repo-access-denied
title: The agent owner's GitHub account can't read the repository (issue_link_repo_access_denied)
summary: Link and attach could not link a GitHub repository because the agent owner has no linked GitHub account that can read it.
audience: operator
tags: [error, attach to issue, link and attach, github, issue_link_repo_access_denied, link_host_account, repo access]
appliesTo: ">=0.12.0"
---

# issue_link_repo_access_denied

`issue_link_repo_access_denied` (HTTP 403). A repository link made from the Attach dialog by anyone but an admin needs the **agent owner's** linked GitHub account to be able to read the repository. Your own account doesn't count, because the agent acts with its owner's standing. For a Team-owned agent, any one member's linked account is enough. Either the owner has not linked a GitHub account, or no linked account has read access.

What to do:

- The agent's owner links their GitHub account (`link_host_account`), or gets read access to the repository, and then you try again.
- Or a Wardby admin links it. Their link is an admin approval and skips this check, but not the account boundary ([github_account_not_allowed](github-account-not-allowed.md)).

See [Link a project from the Attach dialog](../attach-link-project.md) and [Repository access](repo-access.md).
