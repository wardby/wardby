---
id: design-boards-format
title: Design board format v1 - the rules agents and people follow
summary: The eight rules a design's manifest and board HTML files must follow, publishing only what changed (merge, edits, dry run with previews, publish a dry run by id), a manifest example, and a copy-ready skill for repositories that want coding agents to follow the format.
audience: operator
tags:
  [
    designs,
    boards,
    board format,
    publish merge,
    changedFiles,
    diff,
    editSummary,
    style layers,
    style blocks,
    dry run,
    dryRun,
    dryRunId,
    dry_run_not_found,
    preview,
    manifest,
    design-boards,
    skill,
    board_format_invalid,
    create_document,
  ]
appliesTo: ">=0.10.0"
group: Documents and review
---

# Design board format v1

A [design](designs.md) is stored as plain files: a `manifest.json`, one HTML file per board under `boards/`, and an optional `brand.md` (notes on tone, colours and fonts, up to 64 KB, that an agent may read). Wardby checks the files when a design is created, published, saved in the editor, restored or returned by a coding agent. Files that break a rule are refused with [`board_format_invalid`](errors/board-format-invalid.md); a board over the size limit with [`board_too_large`](errors/board-too-large.md).

## The rules

1. Files: `manifest.json` (`title`, `boards: [{ id, name, file, width }]`, the first board is the start screen) and `boards/<id>.html`; `id` is lowercase letters, digits and `-`, and `file` is `boards/<id>.html`.
2. No JavaScript: no `<script>`, no `on*=` attributes, no `javascript:` URLs.
3. All CSS in the file. No external stylesheets, images, fonts or scripts; system fonts; pictures as CSS, emoji, inline SVG or `data:` images.
4. Responsive: designed at 1280 px wide and must work at 768 and 390 (stack columns, `flex-wrap`, `grid auto-fit/minmax`, media queries).
5. Links between boards use `href="#board:<id>"`. Every board shows the same header/navigation; the logo links to the first board. Other links may use `https://` or `#`.
6. CSS variables on `body`, not `:root`; longhand properties when a value uses `var()` (`background-color`, `border-color`, not `background: var(--x)` or `border: 2px solid var(--x)`).
7. Under 40 KB per board (512 KB is the hard limit).
8. A board the editor saved has two style blocks: `<style data-wardby-base>` (the CSS as written) and then `<style data-wardby-edits>` (the editor's changes, which win). To change a style on such a board, change it in the edits block; keep both blocks.

Wardby sends these same rules to a coding agent in every design task, and to a native agent in the `doc_create` and `doc_publish_version` tool descriptions, so an agent needs no extra setup. A repository that also wants agents to follow them outside Wardby tasks can add the skill below.

## What is removed and what is refused

Scripts, `on*` attributes, `javascript:` links and elements that load other content (frames, media, `<link>`, `<meta>`) are removed when the design is stored, and the version lists a warning saying how many. External references are refused instead: a stylesheet, image, font or `url()` that is not a `data:` image or a `#fragment`. A link to an `https://` page is fine. Details and the reasons are in [Documents and designs](../docs/documents.md#security).

Boards are pictures, so buttons, form fields (`<input>`, `<select>`, `<textarea>`) and forms are not kept: a button's or form's text stays as plain text and a field is removed. `create_document`, `publish_version` and a native agent's `doc_create`/`doc_publish_version` return one warning per board that lost any, naming the board file and how many of each, for example `boards/home.html: 2 buttons and 1 form field were turned into plain text or removed`. Draw a button as a styled `<span>` or `<a>` instead.

The tool descriptions state the key rules up front: Boards are pictures: buttons, forms and form fields are turned into text or removed, so draw a button as a styled `<span>` or `<a>`. Scripts and event handlers are removed. External references are refused.

## Manifest example

```json
{
  "title": "Checkout flow",
  "boards": [
    { "id": "cart", "name": "Cart", "file": "boards/cart.html", "width": 1280 },
    { "id": "payment", "name": "Payment", "file": "boards/payment.html", "width": 1280 }
  ]
}
```

- `title`: 1 to 200 characters.
- `boards`: 1 to 50 entries; the first is the start screen of Play. `id` is lowercase letters, digits and `-` and must be unique. `name` is 1 to 80 characters. `file` must be exactly `boards/<id>.html`. `width` is the design width in pixels (320 to 2560, default 1280).
- Every file must be listed (`brand.md` aside). A file the manifest does not list is a format problem.

A link from the cart to the payment board is `<a href="#board:payment">Pay</a>`. In Play and in the prototype export it moves between boards.

## Style layers

A board the visual editor has saved holds its CSS in two blocks. `<style data-wardby-base>` is the CSS as written and always renders as written. `<style data-wardby-edits>` follows it and holds only what the editor changed: the rules that differ from the base, the rules needed to keep the cascade the same, and rules the editor made from inline `style=""` attributes. The edits block wins. To change a style on such a board, change it in the edits block and keep both blocks. A board saved earlier with a full copy of the base in the edits block still loads, and is reduced to the differences the next time it is saved.

The `get_document`, `publish_version`, `doc_get` and `doc_publish_version` tool descriptions give the short rule for publishing with `edits`: A board saved in the editor has `<style data-wardby-base>` then `<style data-wardby-edits>`; the edits block wins. A value can be in either block or both, so to change a colour or style use an edit with `all: true` across the file.

## Publishing only what changed

`publish_version` normally takes every file of a design. With `merge: true` (a design only), `files` holds just the files you changed, plus `manifest.json` when you add or remove boards, and every other file is kept from `baseNumber`; a board the manifest no longer lists is removed. `merge` on a document, or without `files`, is refused with `invalid_arguments`. A native agent's `doc_publish_version` takes the same `merge` argument. For a design, both tools return `changedFiles`, one entry per file the stored version changed against `baseNumber`: `{ path, change, bytes }`, where `change` is `added`, `changed` or `removed`.

### Patch mode: exact text edits

For a small change, send `edits` instead of whole files: a list of exact text replacements in the version `baseNumber`, `{ path, find, replace, all? }`. Each `find` must occur exactly once in its file, or at least once with `all: true` (then every occurrence is replaced). Edits apply in order, each to the result of the ones before. Every other file is kept from `baseNumber`, as with `merge`, and editing `manifest.json` to unlist a board removes that board's file, as with `merge`. To swap a colour in two boards:

```json
{
  "documentId": "<id>",
  "baseNumber": 4,
  "edits": [
    { "path": "boards/home.html", "find": "#C1623B", "replace": "#0F766E", "all": true },
    { "path": "boards/menu.html", "find": "#C1623B", "replace": "#0F766E", "all": true }
  ]
}
```

An `all: true` edit without `path` is design-wide: it applies to every file of the design (each board, `manifest.json` and `brand.md`) in path order, and files with no match are skipped. A theme change is one design-wide edit per colour:

```json
{
  "documentId": "<id>",
  "baseNumber": 4,
  "edits": [
    { "find": "#C1623B", "replace": "#0F766E", "all": true },
    { "find": "#FBF3E7", "replace": "#F4F7F6", "all": true }
  ]
}
```

Its `editSummary` entry is `{ "edit": 0, "path": "all files", "replacements": <total>, "files": [{ "path": "boards/home.html", "replacements": 3 }, …] }`, listing only the files it changed; one that matches nothing anywhere is skipped like any `all: true` edit (`edit <index> (all files): no matches, skipped`). An exact edit (no `all`) without `path` on a design is refused with `invalid_arguments: edits`. To find the text first, including colours used only in CSS, use `search_document` or a native agent's `doc_search`: each match's `text` can be pasted into `find`.

A `find` that matches nothing, or a `path` the version does not have, is refused with `edit_not_found`; one that matches more than once without `all` is refused with `edit_ambiguous`. The refusal names the edit's index and path, and nothing is stored unless every edit applies. An `all: true` edit that matches nothing is not refused: it is skipped, its `editSummary` entry has `replacements: 0`, and `warnings` says `edit <index> (<path>): no matches, skipped`. That lets one call swap a colour across several boards, whether or not each board uses it. When every edit is skipped and nothing else changes, the publish is refused with `invalid_arguments: edits` (nothing to publish). `edits` combine with `files` only with `merge: true` (the files apply first, then the edits, and only then is a board the final manifest does not list removed, so a new board can be sent in `files` and added to the manifest by an edit) and never with `markdown`; otherwise the call is refused with `invalid_arguments: edits`. A Markdown document takes `edits` too, without `path`. The result goes through the same checks as any publish (board format, removed elements, secret values) and lists `changedFiles`, and `editSummary`: one `{ edit, path, replacements }` per edit, in order (`path` is "the document" for a Markdown document; `replacements` counts the occurrences replaced, so an `all: true` edit shows how many it changed). It never repeats the find or replace text. A native agent's `doc_publish_version` takes the same `edits` and returns the same `editSummary`. Search ignores case but edits match exactly: Each match's `text` is the exact stored text, with its own case and spacing: use it as the edit's `find`.

### Dry run: check a publish before storing it

Add `dryRun: true` to `publish_version` (or a native agent's `doc_publish_version`) to see what a publish would do without publishing anything. Everything a publish does runs (files, `merge` and `edits` are applied, the board format is checked, the HTML is sanitised and secret values are redacted), but no version is stored, no review event is recorded, no review router is notified and a live copy is not touched. The result has the fields a publish returns where they make sense: `dryRun: true`, `wouldBeNumber` (the number the publish would get) instead of `number`, `changedFiles` against `baseNumber`, `diff` (one unified diff part per changed file, of the HTML the version would store; see the help article `publish-diff`), `editSummary`, `warnings`, and for a document in review `reviewNote` in the conditional, for example "1 approval on v15 would stop counting: v16 would need review." A stale `baseNumber` is refused with `document_version_conflict`, as the publish would be. On a document being edited live, the publish would merge your change with the versions since `baseNumber`; a dry run does not, and says so in a warning (`live edits since v<base> are not included in a dry run`). Because it checks against the base version, it cannot see a board that someone else also changed since: the real publish can still be refused with `document_version_conflict` in that case.

For a design, `publish_version` with `dryRun` also returns a PNG preview of each added or changed board (at most 6, at the width the manifest gives), as image content after the JSON result; `previews` lists their paths. They are rendered by the export renderer from the HTML the version would store. Each board rendered counts as one export against the document's hourly export limit (30 an hour); when that is used up the previews are skipped with the warning `previews unavailable: export_rate_limited`. Without a renderer, when it fails, or when the previews take over 45 seconds (renders still running are then cancelled), the result has no images and a warning `previews unavailable: export_renderer_unavailable`; the dry run itself does not fail. A native agent's `doc_publish_version` returns the same JSON without images, since its results are text.

#### Publish a dry run by id

A dry run with something to publish also returns `dryRunId` and `dryRunExpiresAt` (30 minutes on). To publish exactly what the dry run checked, without sending the files or edits again, call `publish_version` (or `doc_publish_version`) with `documentId`, the same `baseNumber`, `dryRunId` and optionally `summary`:

```json
{ "documentId": "<id>", "baseNumber": 15, "dryRunId": "<dryRunId from the dry run>", "summary": "Teal theme" }
```

Give no `markdown`, `files`, `merge`, `edits` or `dryRun` with it; otherwise the call is refused with `invalid_arguments: dryRunId`. The edits are not applied again: the content the dry run checked (sanitised and with secret values redacted, as the version would store it) is published as if you had sent it, through the normal publish. So a newer version since `baseNumber` is refused with `document_version_conflict` (or merged, on a document being edited live), the review effects are the same, and the result has `number`, `changedFiles`, `diff`, `warnings` and `reviewNote` as any publish does (no `editSummary`, since no edits run).

A `dryRunId` works once, only for whoever ran the dry run (the same MCP caller, or the same native agent), and only with that document and `baseNumber`. Any other use, or one after it expires, is refused with `dry_run_not_found`. A newer dry run on the same document replaces your previous `dryRunId`: only the newest one can be published. A publish refused before anything is stored (a version conflict, a locked document, `board_format_invalid`, a base too old to merge, an invalid summary) leaves the `dryRunId` usable until it expires; any other failure uses it up, so a publish whose answer was lost is never applied twice. A dry run that would publish nothing (the same content as `baseNumber`, or every edit skipped) returns no `dryRunId`. Wardby keeps the checked content until it is published or expires, and deletes expired dry runs.

A typical loop: read the design, send the edits with `dryRun: true`, look at `changedFiles`, `diff`, `editSummary` and the previews, then publish with the `dryRunId` it returned.

## Limits

A board is recommended to stay under 40 KB (a larger one gets a warning) and must stay under 512 KB. A design version is at most 2 MiB in all. The MCP request body is at most 1 MiB, so a design that large cannot be sent whole over MCP: use `publish_version` with `merge: true` to send only the changed files (or `edits` for exact text changes), or publish it from the repository (`create_document` with `repository`, `path` and `baseRef`) or the editor.

## A skill for repositories

Save this as `.claude/skills/design-boards/SKILL.md` (or the equivalent for your coding agent) in a repository that holds a design:

```markdown
---
name: design-boards
description: Write or edit design boards (manifest.json and boards/*.html) so Wardby accepts them. Use when creating or changing a design's HTML screens.
---

# Design boards

A design is `manifest.json` plus one HTML file per board under `boards/`. Follow these rules for every board:

1. Files: `manifest.json` (`title`, `boards: [{ id, name, file, width }]`, the first board is the start screen) and `boards/<id>.html`; `id` is lowercase letters, digits and `-`, and `file` is `boards/<id>.html`.
2. No JavaScript: no `<script>`, no `on*=` attributes, no `javascript:` URLs.
3. All CSS in the file. No external stylesheets, images, fonts or scripts; system fonts; pictures as CSS, emoji, inline SVG or `data:` images.
4. Responsive: designed at 1280 px wide and must work at 768 and 390 (stack columns, `flex-wrap`, `grid auto-fit/minmax`, media queries).
5. Links between boards use `href="#board:<id>"`. Every board shows the same header/navigation; the logo links to the first board. Other links may use `https://` or `#`.
6. CSS variables on `body`, not `:root`; longhand properties when a value uses `var()` (`background-color`, `border-color`, not `background: var(--x)` or `border: 2px solid var(--x)`).
7. Under 40 KB per board (512 KB is the hard limit).
8. A board the editor saved has two style blocks: `<style data-wardby-base>` (the CSS as written) and then `<style data-wardby-edits>` (the editor's changes, which win). To change a style on such a board, change it in the edits block; keep both blocks.
```

## Related

- [Designs](designs.md)
- Documents in Claude (help article `documents-in-claude`)
- [Exporting designs and documents](document-exports.md)
- [Documents and designs guide](../docs/documents.md)
