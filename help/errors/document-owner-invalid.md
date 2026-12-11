---
id: errors/document-owner-invalid
title: Document owner not allowed (document_owner_invalid)
summary: create_document ownerId or transfer_resource ownerId named someone other than you or a team you belong to.
audience: operator
tags: [error, documents, teams, create_document, transfer_resource, ownerId, document_owner_invalid]
appliesTo: ">=0.12.0"
---

# Document owner not allowed

`document_owner_invalid` (HTTP 400). A document can be given only to you or to a team you belong to. `create_document` with `ownerId`, or `transfer_resource` with `kind: "document"`, named another person, a team you are not a member of, or an id that is no principal. Nothing changed.

Pass a team's `principalId` from `list_teams` (not the team id), or your own principal id. To hand a document to another person, share it with `grant_access`, or ask a team manager to add you both to a team and move it there.

See [Team-owned documents](../team-owned-documents.md).
