---
id: errors/document-transfer-agent-unavailable
title: New owner cannot run the document's agent or router (document_transfer_agent_unavailable)
summary: transfer_resource was refused because the new owner could not run the document's writer agent, coding agent or router, so the move would quietly break it.
audience: operator
tags: [error, documents, teams, transfer_resource, writer agent, router, document_transfer_agent_unavailable]
appliesTo: ">=0.12.0"
---

# New owner cannot run the document's agent or router

`document_transfer_agent_unavailable` (HTTP 409). A document's writer agent (native or coding) and its router are checked against the document's owner each time they are used. The new owner could not run one of them, so after the move **Send to agent** or review routing would stop working. For a document in a set, this is checked for every document of the set. Nothing changed.

Either:

- share the agent or router with the new owner at `execute` (`grant_access` with `resourceType: "agent"` and the team's `principalId`), or move it to the team; for a coding agent that the new owner does not own, its owner must also allow others' task text (`codingProfile.allowWebhookTaskOverride`); or
- unlink it first (`link_document` with `unlink: true`, or `routerAgentId: null`), then move the document and link one the new owner can run.

See [Team-owned documents](../team-owned-documents.md).
