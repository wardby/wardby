---
id: document-outline
title: Read a document's outline or one section
summary: get_document (MCP) and doc_get (native agents) return the outline of a Markdown document (its headings with line ranges), and with section read only one section by its heading, so a long document need not be read whole.
audience: all
tags:
  [
    documents,
    outline,
    headings,
    section,
    read one section,
    read a section,
    table of contents,
    get_document,
    doc_get,
    omitContent,
    document_section_not_found,
    document_section_ambiguous,
  ]
appliesTo: ">=0.12.0"
group: Documents and review
---

# Read a document's outline or one section

A long Markdown document does not need to be read whole to change one part of
it. `get_document` (MCP) and a native agent's `doc_get` return its outline, and
read one section when you give `section`. Designs are not affected: read a
design's files with `paths`.

## The outline

For a Markdown document, every read returns the outline: one
`{ level, heading, line, endLine }` per heading, in order.

- Headings are ATX headings, `#` to `######` followed by a space or tab.
  Lines inside fenced code blocks (` ``` ` or `~~~`) are not headings, and
  neither is `#hashtag` text or an indented code line. A closing run of `#`s
  (`## Title ##`) is not part of the heading text.
- Underlined (setext) headings, a line of text followed by a line of `===` or
  `---`, are not in the outline. The section before one runs on through it, so
  use `#` headings in documents you want to read by section.
- At most 300 headings are listed; past that the outline stops and
  `outlineTruncated` is `true` (outside the wrapper over MCP). A heading over
  200 characters is cut there and ends with `…`; `section` still matches the
  full heading text.
- `line` is 1-based in the Markdown (the title is not counted).
- `endLine` is the line before the next heading of the same or a higher level,
  or the last line. So a `##` section includes its `###` subsections.

Over MCP the outline is in `outlineText`: a JSON array wrapped as untrusted tool
output, since headings are text people wrote. A native agent gets it as the
`outline` field. With `omitContent: true`, `get_document` leaves out
`documentText` but keeps `outlineText`: the cheap way to see what a document
holds before reading part of it.

## Read one section

Give `section`, a heading's text (1 to 500 characters): it matches exactly,
ignoring case and surrounding spaces, and the heading marker is optional (`#`s followed by a space), so `Risks`,
`risks` and `## Risks` all find `## Risks`. The result holds only that section,
from its heading line to its `endLine` (in `documentText` over MCP, `markdown`
for a native agent), and `section` gives `{ line, endLine }`.

- No heading matches: refused with
  [`document_section_not_found`](errors/document-section-not-found.md).
- Several headings match: refused with
  [`document_section_ambiguous`](errors/document-section-ambiguous.md), which
  gives their line numbers.
- `section` on a design: refused with `invalid_arguments`.

A native agent's `doc_get` reads at most 60,000 characters of a document in one
call. A larger document is refused with `document_too_large_for_agent`, and the
refusal includes the outline, so the agent can read it one section at a time.

## Then change it

To change the section, find the exact text with `search_document` or
`doc_search`, then publish `edits` with a dry run first: its `diff` shows how
the section will read. See [See what a publish changes](publish-diff.md) and
[Search inside a document](document-search.md).

Related: [Documents in Claude](documents-in-claude.md).
