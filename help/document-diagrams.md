---
id: document-diagrams
title: Diagrams in documents - Mermaid flowcharts, sequence diagrams, charts and more
summary: A fenced code block marked mermaid in a Markdown document is drawn as a diagram on the document page. The source stays in the Markdown; a syntax error keeps the last good drawing and says in plain words what is wrong.
audience: all
tags:
  [
    documents,
    diagrams,
    diagram,
    mermaid,
    flowchart,
    sequence diagram,
    gantt,
    pie chart,
    class diagram,
    state diagram,
    mindmap,
    code block,
    revert,
    diagram error,
  ]
appliesTo: ">=0.12.0"
group: Documents and review
---

# Diagrams in documents

Write a diagram as a fenced code block whose language is `mermaid`, and the
document page draws it:

````markdown
```mermaid
flowchart LR
  A[Write plan] --> B{Reviewed?}
  B -- yes --> C[Ship]
  B -- no --> A
```
````

The [Mermaid](https://mermaid.js.org/) language covers flowcharts, sequence,
class, state and entity-relationship diagrams, Gantt charts, pie charts,
mindmaps, timelines, user journeys, git graphs, quadrant and XY charts, and the
other diagram types of Mermaid 12.4, with its layouts (including ELK). The
source stays in the Markdown, so `get_document`, `search_document`,
`publish_version` and a coding agent all read and write it as ordinary text.

## On the page

- Each diagram shows as a card: the drawing, **Source** to show or hide the
  code under it, and **Copy** to copy the source. The code also shows while the
  cursor is in it.
- While you edit the source, the drawing updates a moment after you stop
  typing.
- A wide diagram shrinks to fit the column, down to 60% of its size so the text
  stays readable; past that it scrolls sideways in its card.
- Colours follow the page's light or dark mode.
- Diagrams draw for everyone who can open the document, including readers and
  share-link guests, and in the **History** tab's version view.

## When the source has an error

- If the diagram drew before, the last good drawing stays on screen, dimmed and
  marked **error**. The bar under the code says what is wrong in plain words,
  such as "Line 4: `X[[broken` opens a shape with `[[` but never closes it. Add
  `]]` after the label.", and the line is underlined in the code.
- **Revert** puts back the source of the drawing on screen. It is an ordinary
  edit: undo takes it back, and saving makes a new version.
- If the diagram never drew (for example a misspelt diagram type on its first
  line), the card shows the code and the message instead.

## Elsewhere

- **PDF export** and the document card in Claude show the diagram's source as a
  code block, not a drawing.
- If a browser cannot run the diagram renderer, every diagram shows its source
  with the line "Diagrams can't be drawn in this browser, so the source is
  shown."

## Security

Diagrams are drawn in the reader's browser, never on the server. The renderer
runs in a hidden, sandboxed frame with its own strict Content-Security-Policy:
it can load no other script and fetch nothing. Its output is sanitised (no
script, event handlers or links), and the page shows each drawing as an image,
so nothing in a diagram can run or load anything on the page. Details:
[Documents: Security](../docs/documents.md#security).

Related: [Documents](documents.md), [Exports](document-exports.md).
