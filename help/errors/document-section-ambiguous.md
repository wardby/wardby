---
id: errors/document-section-ambiguous
title: Several headings match section (document_section_ambiguous)
summary: get_document or doc_get was given a section whose text matches more than one heading of the Markdown document; the refusal lists their line numbers.
audience: operator
tags: [error, documents, outline, section, get_document, doc_get, document_section_ambiguous]
appliesTo: ">=0.12.0"
---

# Several headings match section

`document_section_ambiguous` (HTTP 400 over MCP). `get_document` and a native
agent's `doc_get` read one section of a Markdown document by its heading's text,
ignoring case. More than one heading matches, for example two `## Notes`
sections. The refusal gives their line numbers only (`lines` for a native
agent; "at lines 5, 13" over MCP), never the text.

`section` cannot pick one of several equal headings. Read the outline
(`outlineText` over MCP, `outline` natively) to see each heading's `line` and
`endLine`, then read the whole document, or use `search_document` or
`doc_search` to find the text you need. Renaming one of the headings also
makes each one readable by `section`.

See [Read a document's outline or one section](../document-outline.md) and
[`document_section_not_found`](document-section-not-found.md).
