---
id: errors/edit-ambiguous
title: Edit matched more than once (edit_ambiguous)
summary: A publish_version or doc_publish_version edit's find text occurs more than once in its file and all was not set. Nothing was stored.
audience: operator
tags: [error, documents, designs, publish_version, doc_publish_version, edits, patch, edit_ambiguous]
appliesTo: ">=0.12.0"
---

# Edit matched more than once

`edit_ambiguous` (HTTP 400 over MCP). A publish with `edits` makes exact text replacements in the version
`baseNumber`, and each `find` must occur exactly once in its file unless the edit sets `all: true`. One edit's
`find` occurs more than once. The refusal names the edit's index (from 0) and its path only, never the text. No
version was stored.

To fix it, either:

- make `find` longer, with enough of the text around it to match one place only, or
- set `all: true` on that edit to replace every occurrence (for example, a colour used throughout a board).

See [Design boards](../design-boards-format.md#publishing-only-what-changed) and
[`edit_not_found`](edit-not-found.md).
