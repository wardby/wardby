---
id: errors/document-read-only
title: Document read only (document_read_only)
summary: The page's save or restore was refused because the document is read only; comment and send threads to the agent, or turn read only off.
audience: operator
tags: [error, documents, read only, readOnly, document_read_only, set_document_read_only]
appliesTo: ">=0.12.0"
---

# Document read only

`document_read_only` (HTTP 409). The document or design is [read only](../read-only-documents.md): people may not edit it on its page, so the page's save or **Restore** was refused. Nothing was saved, and edits typed before it turned read only stay unsaved on the page.

Agents, `publish_version` and `restore_document_version` are not affected. To change the text, comment and send the threads to the agent, or have a member with write access turn read only off (the page's **Read only** switch or **Make editable**, or `set_document_read_only` with `readOnly: false`).

See [Read-only documents](../read-only-documents.md).
