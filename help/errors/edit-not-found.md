---
id: errors/edit-not-found
title: Edit matched nothing (edit_not_found)
summary: A publish_version or doc_publish_version edit's find text (without all) does not occur in its file, or the design has no file at its path. Nothing was stored.
audience: operator
tags: [error, documents, designs, publish_version, doc_publish_version, edits, patch, edit_not_found]
appliesTo: ">=0.12.0"
---

# Edit matched nothing

`edit_not_found` (HTTP 400 over MCP). A publish with `edits` makes exact text replacements in the version
`baseNumber`. One edit's `find` text (an edit without `all: true`) does not occur in its file (after the edits before it were applied), or the
design has no file at the edit's `path`. The refusal names the edit's index (from 0) and its path only, never the
text. No version was stored: every edit applies, or none does.

An edit with `all: true` that matches nothing is not refused: it is skipped, listed in `editSummary` with
`replacements: 0`, and the result's `warnings` say `edit <index> (<path>): no matches, skipped`. A path the design
does not have is still refused, with or without `all`. When every edit is skipped and nothing else changed, the
publish is refused with `invalid_arguments: edits` (nothing to publish).

To fix it:

1. Read the version again (`get_document`, or `doc_get` for a native agent; for a design, `paths` to read a few
   files) and copy `find` exactly, including spaces, quotes and letter case.
2. Check that an earlier edit in the same call did not already change that text: edits apply in order.
3. Check the `path` against the design's file list (`boards/<id>.html`, `manifest.json`, `brand.md`).

See [Design boards](../design-boards-format.md#publishing-only-what-changed) and
[`edit_ambiguous`](edit-ambiguous.md).
