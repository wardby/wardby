---
id: errors/document-access-denied
title: Document access denied (document_access_denied)
summary: You can see the document but your level is too low for this action.
audience: operator
tags: [error, documents, document_access_denied, park_work, stop_work]
appliesTo: ">=0.10.0"
---

# Document access denied

`document_access_denied` (HTTP 403). You hold a lower level than the action needs. Levels, lowest first: `read`, `comment`, `write`; the owner may also manage grants and every share link.

- Reading and listing comments needs `read`.
- Commenting and replying needs `comment`.
- Publishing a version, resolving others' threads and sending threads to an agent needs `write`.
- `create_share_link` (and the page's **Share**) needs `write`. `list_share_links` and `revoke_share_link` need `write` for the links you made, and the owner for anyone else's.
- Grants need the owner.
- Guests (share-link visitors) can never send threads to an agent or create share links.
- Parking, stopping or reopening an issue (`park_work`, `stop_work`, `reopen_work` with `issue`, or the issue's **Park…** / **Stop…** / **Reopen** in the work index) needs `write` on every set and document linked to the issue; see the `park-and-stop-work` article where your version has it.

Ask the owner to raise your level with `grant_access` (`resourceType: "document"`). Granting `everyone` is capped at `comment`.

See [Documents](../documents.md).
