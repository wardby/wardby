---
id: errors/document-set-router-conflict
title: Document set router conflict (document_set_router_conflict)
summary: A document joining a set has its own router that differs from the set's, or routerAgentId differs from the router the set already has; pass clearRouter true to drop the document's router.
audience: operator
tags: [error, documents, sets, routers, add_to_set, clearRouter, routerAgentId, document_set_router_conflict]
appliesTo: ">=0.12.0"
---

# Document set router conflict

`document_set_router_conflict` (HTTP 409). A set routes as one piece of work, so its documents have no router of their own. Nothing changed. Either:

- a document you are adding has its own router (`link_document` `routerAgentId`) that is not the set's router. Call `add_to_set` again with `clearRouter: true` to drop the document's router; the set's router then applies, and the result lists the document under `clearedRouters`. Or take the router off the document first (`link_document` with `routerAgentId: null`);
- you gave `routerAgentId` for a set that already has a different router. Leave `routerAgentId` out to keep the set's router.

See [Document sets over MCP](../document-sets.md#routers).
