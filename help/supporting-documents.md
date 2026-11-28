---
id: supporting-documents
title: Supporting documents - link a design or spec to the document it is for
summary: A document or design can name the one document it supports, such as wireframes for an epic; both show on each other's page in the Related rail, agents and the router see the link, and each keeps its own review.
audience: operator
tags: [documents, designs, supports, supporting, related, link_document, doc_create, document_supports_invalid]
appliesTo: ">=0.11.0"
---

# Supporting documents

A document or design can **support** one other document: wireframes for an epic, research behind a proposal, a spec for a design. The link only records that they belong together. Each keeps its own versions, comments and [review](document-review.md); approving one says nothing about the other. Nothing is chosen between them, unlike an [option set](document-review.md).

## Make the link

- **On the page**: a writer chooses **Related** in the top bar, pastes the link of the document this one supports and chooses **Link**. **Remove** clears it.
- **MCP**: `link_document` with `documentId` and `supports` (an id, or `null` to clear). `supports` alone needs only write access to the document; the target must be one you can read.
- **Native agents**: `doc_create` with `supports` (a document id the agent can read) creates the document already linked.

One level only: a document cannot support itself, a document that already supports another, or another document while others support it. Those are refused with [`document_supports_invalid`](errors/document-supports-invalid.md). A plan document's page has no **Related** button (its plan links already tie its set together), but MCP and agents can still link it.

## What people and agents see

- The page's left rail shows **Related**: **Supports** (the document this one is for) and **Supporting** (documents for this one), each with its review state. Only documents the viewer can read are listed; share-link guests see none.
- `get_document` returns `supports` and `supporting` (id, kind, review state and page link); a native agent's `doc_get` returns them with titles.
- A [router](route-work-from-reviews.md) started by a review action is told what the document supports and what supports it, and may read them.

## Routing

When a document without a router of its own is linked, it takes the router of the document it supports (or that document's set's router), so a review action on wireframes reaches the same router as the epic. The router is checked again when each action happens, as always.

## Related

- [Documents](documents.md)
- [Documents from native agents](native-agent-documents.md)
- [Route work from reviews](route-work-from-reviews.md)
