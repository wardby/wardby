---
id: attach-link-project
title: Link a project from the Attach dialog
summary: When Attach to issue says the issue is not tracked, link its Jira project or GitHub repository to one of your agents from the dialog, then attach. For a Jira project you need write or execute access to a native agent; for a GitHub repository you need to own one; an admin role covers both.
audience: operator
tags:
  [
    attach to issue,
    link project,
    link and attach,
    issue_not_tracked,
    link_issue_project,
    link_repository,
    jira,
    github,
    work index,
    issue_link_forbidden,
    issue_link_repo_access_denied,
    issue_link_unavailable,
  ]
appliesTo: ">=0.12.0"
---

# Link a project from the Attach dialog

**Attach to issue** only works for an issue whose Jira project or GitHub repository is linked to an agent you can read. When it is not, the dialog answers [issue_not_tracked](errors/issue-not-tracked.md) and, instead of stopping there, offers to link it:

1. Type the issue key and choose **Attach**. The dialog says which project or repository is not tracked.
2. If you may link it, pick an agent under **Link it to agent**. The button changes to **Link and attach**.
3. Choose **Link and attach**. Wardby links the project or repository to that agent, then attaches the work.

Changing the issue key takes the offer back, so you only ever link the project you were shown.

## Who can link

You can link to a native agent that has an owner and is not writable by everyone, when:

- you own it, or a Team you belong to owns it (Jira and GitHub); or
- for a **Jira project** only, you hold `execute` or `write` on it, through your own grant or a Team's. A grant to everyone does not count.

A **GitHub repository** link is the agent owner's alone, as with `link_repository`: the agent works in the repository with its owner's standing, so a grant on the agent is not enough.

Someone whose role grants `agents:admin` (the `admin` or `wardby_owner` role, held directly or through a Team) can also link any native agent they can read.

If you have none of these, the dialog says so and links nothing. Ask an agent's owner to link the project (or, for Jira, to give you `execute` access), or ask the owner of an agent that already tracks it to share that agent with you.

The page reads your roles from your self-hosted account and your Teams. A role that only your identity provider's signed claim grants applies to MCP calls, not to the page. Give it through a Team (`set_team_roles`) if admins should link from the page.

## What the link is

- A **read** link with no triggers, recorded with you as its approver (`authorizedById`). The agent can then read that project's issues with the deployment's tracker credential. Anyone who can run the agent can use that access.
- An existing link is never changed. To add write access, triggers or allowlists, use [`link_issue_project`](jira.md) or [`link_repository`](github.md).
- A GitHub repository keeps `link_repository`'s checks. The repository's account must be served by the GitHub App ([github_account_not_allowed](errors/github-account-not-allowed.md)). For anyone but an admin, the agent owner's linked GitHub account must also be able to read the repository ([issue_link_repo_access_denied](errors/issue-link-repo-access-denied.md)). The link is recorded as `authorizedVia: host_permission`, or `admin` for an admin.

The page never says whether someone else's agent already links the project.

## Errors

- [issue_link_forbidden](errors/issue-link-forbidden.md): you may not link that agent.
- [issue_link_repo_access_denied](errors/issue-link-repo-access-denied.md): GitHub, the agent owner's account cannot read the repository.
- [issue_link_unavailable](errors/issue-link-unavailable.md): Jira is not configured, or a GitHub check could not run.
- [github_account_not_allowed](errors/github-account-not-allowed.md): the GitHub App does not serve the repository's account.

Related: [The work index](work-index.md), [Jira agents](jira.md), [Connect GitHub repositories](github.md), [Sharing agents](sharing-agents.md).
