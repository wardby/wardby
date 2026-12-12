---
id: errors/document-transfer-plan
title: Plan documents cannot be moved (document_transfer_plan)
summary: transfer_resource was refused because the document is a planner's plan document or belongs to a plan's set; plan documents follow the planner agent's owner.
audience: operator
tags: [error, documents, plans, transfer_resource, document_transfer_plan]
appliesTo: ">=0.12.0"
---

# Plan documents cannot be moved

`document_transfer_plan` (HTTP 409). The document is part of a planner's plan (a plan document, or a document in a plan's set). A plan's documents are owned by the planner agent's owner and move only with that agent. Nothing changed.

To give a team the plan, move the planner agent to the team (an admin's `make_owner`), so its next plans are the team's, or share the plan document with the team with `grant_access`.

See [Team-owned documents](../team-owned-documents.md) and [Plan documents](../plan-documents.md).
