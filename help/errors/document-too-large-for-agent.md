---
id: errors/document-too-large-for-agent
title: Document too large for the agent (document_too_large_for_agent)
summary: A send to agent does not fit the coding task, or a native agent's doc_get is over 60,000 characters (a document) or 200,000 (a design).
audience: operator
tags: [error, documents, document_too_large_for_agent]
appliesTo: ">=0.10.0"
---

# Document too large for the agent

`document_too_large_for_agent` (HTTP 413). Wardby sends the current content to the agent along with the threads, so both plus the agent's own instructions must fit one coding task (64 KiB). A Markdown document is refused above 60,000 characters. For a design, only the files that differ from the repository at `baseRef` are sent; if those files, the instructions and the threads still do not fit, the send is refused. When the threads leave no room, it is refused too. No run starts. A native agent's `doc_get` reads a document of up to 60,000 characters and a design of up to 200,000 (all its files) in one call, and refuses a larger one with this code; for a design the error lists each file and its size, and `doc_get` `paths` reads a few files at a time (`doc_publish_version` `merge` then revises only the changed files). For a document the error includes its `outline` (each heading with its lines), and `doc_get` `section` reads one section at a time (see the help article `document-outline`).

Split the document into smaller files, or edit it by hand. For a design, commit the boards to the repository at `baseRef` first so fewer files differ, or send fewer threads.

See [Documents](../documents.md).
