---
id: team-owned-documents
title: Team-owned documents - create a document for a team, or move one to it with transfer_resource
summary: Make a team the owner of a document or design, so every member manages it as its owner. Create one with create_document ownerId, or move an existing one (and its whole set) with transfer_resource kind document. Covers what a move keeps and what is refused.
audience: operator
tags:
  [
    documents,
    teams,
    team-owned documents,
    team owner,
    document owner,
    transfer_resource,
    move document,
    move a document to a team,
    change document owner,
    create_document ownerId,
    ownerId,
  ]
appliesTo: ">=0.12.0"
---

# Team-owned documents

A team can own a document or design, as it owns an agent. Every member of the owning team acts as its owner: they read and edit it, manage who it is shared with (`grant_access`), submit it for review, set it read-only and archive it. Nobody needs a grant of their own. Membership is read on every request, so a member who is removed from the team loses access at once, unless the document is also shared with them another way.

## Create a document for a team

Call `create_document` with `ownerId` set to the team's `principalId` (from `list_teams`, not the team id). You must belong to the team; any other owner is refused with [document_owner_invalid](errors/document-owner-invalid.md). Without `ownerId` you own the document, as before. Version 1 is credited to you either way.

With `set`, a set name means the team's set of that name, and a set given by id must be the team's (see [Document sets over MCP](document-sets.md)).

## Move a document to a team

Call `transfer_resource`:

```json
{ "kind": "document", "id": "<documentId>", "ownerId": "<team principalId>" }
```

- **Who can move it:** its owner, or any member of its owning team.
- **Where to:** yourself, or a team you belong to.
- **A document in a set** moves with its whole set, in one step. A set and its documents always have one owner. The result lists every document that moved (`moved`) and the set (`setId`).
- **Kept:** grants, review state and reviewers, comments, versions, share links, issue links, the writer agent link and the router.

Moving a team's document to yourself takes it away from the other members.

The same tool moves secrets, datastores, MCP servers and skills (`kind` `secret`, `datastore`, `mcp_server` or `skill`), for admins; see [teams](teams.md).

## Agents and routers work as the team

A team's document uses its writer agent, coding agent and router as the team, so the team must be able to run them: they are owned by the team, or shared with it at `execute`. Linking one that only you can run is refused (`review_router_invalid`, [document_agent_unavailable](errors/document-agent-unavailable.md)), because it would not work for the other members. A move is refused for the same reason rather than quietly breaking the link.

## What is refused

| Code                                                                                 | When                                                                                   |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| [document_owner_invalid](errors/document-owner-invalid.md)                           | `ownerId` is not you or a team you belong to.                                          |
| [document_transfer_plan](errors/document-transfer-plan.md)                           | The document is a planner's plan document, or in a plan's set.                         |
| [document_transfer_agent_unavailable](errors/document-transfer-agent-unavailable.md) | The new owner could not run the document's writer agent or router.                     |
| [document_transfer_set_name_taken](errors/document-transfer-set-name-taken.md)       | The document's set has a name the new owner already uses for another set.              |
| [document_access_denied](errors/document-access-denied.md)                           | You can open the document but do not own it (a grant, even `write`, is not ownership). |
| [document_not_found](errors/document-not-found.md)                                   | No such document, or you cannot open it.                                               |

A team that still owns documents cannot be deleted: move them to another owner first (see `teams`).

See also [Documents](documents.md) and [Manage teams](teams.md).
