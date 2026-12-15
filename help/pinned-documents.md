---
id: pinned-documents
title: Pinned documents on a project
summary: Pin up to ten of a project's documents, such as the chosen proposal or a product decision, so they show at the top of the project view and on its card in the Projects list. Pin from the project view, with pin_document over MCP, or with doc_pin from a native agent run working for the project.
audience: operator
tags:
  [
    pins,
    pinned documents,
    pin,
    unpin,
    pin_document,
    doc_pin,
    projects,
    project card,
    project_pin_limit,
    project_pin_not_linked,
  ]
appliesTo: ">=0.12.0"
---

# Pinned documents on a project

Pin the documents people should find first on a [project](projects.md): the chosen proposal, a product decision, the spec the rest builds on. A project holds up to ten pins, in the order they were pinned.

## Where pins show

- **The project view**: a **Pinned** section above the work, one line per document with its title, its state, who pinned it and the note, if any.
- **The Projects list**: on each project's card (Cards) and row (List), the first three pinned titles as links, then **+N more**.
- **Beside a document**: the same line under the project's name in the page's **Parts of this feature** list (help article `parts-of-this-feature`).

A viewer sees only the pinned documents they can read. A document that leaves the project's stages stops showing.

## Pin or unpin

- **On the web**: in the project view, open a stage's documents and use **Pin** on a document's row; or, on a document or design page, point at (or focus) a stage document's row in the **Parts of this feature** list and use **Pin** there. **Pinned** (or **Unpin** in the Pinned section) takes it off. The button shows only on documents you can write.
- **Over MCP**: `pin_document` (`documents:write`) with `projectId`, `documentId`, `pinned` (default `true`; `false` unpins) and an optional `note` (at most 500 characters). It returns `projectId`, `documentId` and `pinned`.
- **From a native agent**: `doc_pin` with `documentId`, `pinned` and an optional `note`. It pins on the project the run works for (the router's run, or a run below it); `projectId` is optional. See [Native agent documents](native-agent-documents.md).

Pinning a document that is already pinned changes only its note. Unpinning one that is not pinned succeeds and changes nothing.

## Rules

| Rule                                                                                | Refusal                                                                  |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| A person needs write access to the document.                                        | `document_access_denied` (or `document_not_found` with no access at all) |
| An agent run must work for the project.                                             | `document_review_forbidden`                                              |
| The document must be in one of the project's stages, or one of its child projects'. | [`project_pin_not_linked`](errors/project-pin-not-linked.md)             |
| At most ten pins per project.                                                       | [`project_pin_limit`](errors/project-pin-limit.md)                       |

A pin is display only: it changes no state, records no review event and routes nothing. Its note is stored with every secret value of the project's agents removed; in MCP results the note, the title and who pinned it arrive in `titlesText` as untrusted text.

## Related

[Projects](projects.md) · [The work index](work-index.md) · [Native agent documents](native-agent-documents.md)
