---
id: errors/document-section-not-found
title: No heading matches section (document_section_not_found)
summary: get_document or doc_get was given a section that matches no heading of that version of the Markdown document.
audience: operator
tags: [error, documents, outline, section, get_document, doc_get, document_section_not_found]
appliesTo: ">=0.12.0"
---

# No heading matches section

`document_section_not_found` (HTTP 404 over MCP). `get_document` and a native
agent's `doc_get` take `section`, a heading's text, and read only that section
of a Markdown document. No heading in the version read matches it. The refusal
never repeats the `section` text.

A heading matches when its text is the same, ignoring case and surrounding
spaces; a heading marker (`#`s followed by a space) in `section` is optional, so `## Risks` and `Risks` both work, and a heading such as `## #tag` is found by `#tag`. Part of a heading does not
match, and a line inside a fenced code block is not a heading.

To fix it, read the outline (`outlineText` over MCP, `outline` natively; with
`get_document`, `omitContent: true` returns it without the text) and copy the
heading's text exactly. If the heading was renamed in a newer version, read
that version.

See [Read a document's outline or one section](../document-outline.md) and
[`document_section_ambiguous`](document-section-ambiguous.md).
