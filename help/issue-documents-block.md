---
id: issue-documents-block
title: Wardby documents block on Jira and GitHub issues
summary: Opt a Jira project or GitHub repository link into issueDocumentsBlock and Wardby keeps a "Wardby documents" section at the end of the issue, listing document titles and review states with links. Covers who sees it, how to stop it, the comment fallback and Jira's update emails.
audience: operator
tags:
  [
    issueDocumentsBlock,
    issue block,
    Wardby documents,
    jira,
    github,
    link_issue_project,
    link_repository,
    issue description,
    watchers,
    Issue updated,
    Show on issue,
  ]
appliesTo: ">=0.12.0"
group: Work and projects
---

# Wardby documents block on issues

The block is a section at the end of an issue that lists the issue's [Wardby documents](work-index.md): each title with its review state and a link. It is off unless you turn it on, per link.

## Turn it on

Set `issueDocumentsBlock: true` on the link, which needs `access: "write"`:

- Jira: `link_issue_project` (an administrator's call).
- GitHub: `link_repository`, repositories only. Re-linking replaces the link, so send the flag again to keep it on; omitting it turns it off.

The agent whose run started the issue's work, or made its ticket, and whose link has the flag, decides: the block shows what that agent's owner can read.

## Status pages and pins

Status pages come first, each as a title, a link and its update time, and never their text. [Pinned documents](pinned-documents.md) follow, in pin order, with their state, label and note. The sets and child tickets come after them.

## Who sees it

**Everyone who can read the issue** sees the titles and states, including people with no Wardby access. Never content. Turn it on only where that is acceptable, and keep sensitive titles out of the documents of linked issues.

## Where it goes

- **GitHub:** a section after a `---` line, between hidden markers, headed "Wardby documents". Text outside is kept as is. GitHub's edit history shows each change.
- **Jira:** the last section of the description, headed "Wardby documents". Every write mails the issue's watchers ("Issue updated"), so changes within 2 minutes are combined into one write.

Each section ends with "Kept up to date by Wardby. Delete this section to stop it." (Jira) or "... Delete this block to stop it." (GitHub).

## Stop and restart

Delete the section: the block is off for that issue. The issue's page in the work index shows the block's state (shown in the description, kept as a comment, turned off, or waiting to be written) and the last error code, if any. When the block is turned off, its **Show on issue** button turns it back on. The button is there for the owner of the deciding agent and for anyone with write access to one of the issue's documents.

## When the description cannot be edited

If the description cannot be edited (no permission, a closed issue), Wardby keeps one comment up to date instead. It starts with "I couldn't edit this issue's description, so the list is kept here."

## Failures

Rate limits and credential errors are retried with growing delays. After 20 failures in a row the block pauses until the issue's work next changes. The issue view shows the error as a code and HTTP status only, never a tracker response.

These codes pause the block at once, with no retry, until the issue's work next changes. Fix the cause first:

| Code                        | Cause                                                                                                     |
| --------------------------- | --------------------------------------------------------------------------------------------------------- |
| `issue_tracker_unavailable` | No Jira tracker is configured on the server for a Jira issue.                                             |
| `review_host_unavailable`   | No GitHub host (the GitHub App) is configured on the server for a GitHub issue.                           |
| `canonical_uri_invalid`     | The server's public address (`MCP_CANONICAL_URI`) is not set or not a valid URL, so links can't be built. |

A 404 or a 410 from Jira or GitHub turns the block off for that issue, as if a person deleted it: the issue was deleted, or Wardby lost access to it. The same goes for the fallback comment. **Show on issue** turns it back on.

**Changing the public address.** Wardby finds its Jira section by its heading and a link to this server's work index. After you change `MCP_CANONICAL_URI`, the sections written under the old address no longer match, so every Jira block looks deleted and turns off at its next write. Use **Show on issue** on each issue to write a new section (remove the old one by hand). GitHub blocks are found by their hidden markers and are not affected.

## Related

[The work index](work-index.md) · [Jira](jira.md) · [GitHub](github.md) · [Attribute agent spend to issues](cost-attribution.md)
