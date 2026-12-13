---
id: document-diagrams
title: Diagrams in documents - Mermaid flowcharts, sequence diagrams, charts and more
summary: A fenced code block marked mermaid in a Markdown document is drawn as a diagram on the document page. Open it full screen to zoom and pan, or comment on the whole diagram. The source stays in the Markdown; a syntax error keeps the last good drawing and says in plain words what is wrong.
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
    full screen,
    diagram full screen,
    zoom,
    pan,
    comment on diagram,
    diagram comments,
    comment on a shape,
    diagram node,
    pick shape,
    comment in full screen,
  ]
appliesTo: ">=0.12.0"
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
  code under it, **Comment**, **Full screen**, and **Copy** to copy the source
  (a tick and **Copied** show for a moment). These buttons, and **Revert** below, are
  icons; hover over one (or focus it) to see its name, which screen readers
  also announce. The code also shows while the cursor is in it.
- While you edit the source, the drawing updates a moment after you stop
  typing.
- A wide diagram shrinks to fit the column, down to 60% of its size so the text
  stays readable; past that it scrolls sideways in its card.
- Colours follow the page's light or dark mode.
- Diagrams draw for everyone who can open the document, including readers and
  share-link guests, and in the **History** tab's version view.

## Full screen

**Full screen** on a diagram's card opens the drawing over the whole window.
It works on the reading page, in the editor, in Wide view and in the History
tab's version view.

The toolbar's buttons are icons; hover over one (or focus it) to see its name,
which screen readers also announce.

- **Zoom:** the **Zoom in** and **Zoom out** buttons (magnifiers with a plus
  and a minus) or the `+` and `-` keys, the mouse wheel (zooms around the
  pointer), or a trackpad or touch pinch.
- **Move:** drag the drawing, or use the arrow keys.
- **Reset zoom and position** (the circular arrow), or `0`, fits the whole
  diagram to the window again.
- **Close full screen** (the ✕) or Esc returns to the page, with focus back on
  the **Full screen** button.

The full-screen view shows the same drawing as the card, and does not animate
when your system asks for reduced motion. The button appears once the diagram
has drawn.

## Comment on a diagram

A drawing has no words to select, so each card has a **Comment** button (anyone
who can comment sees it).

- **On one shape:** on a flowchart, state, class or ER diagram, **Comment**
  outlines the diagram's shapes. Click the one you mean (or Tab to it and
  press Enter). In full screen, click a shape directly.
- **On the whole diagram:** choose **Whole diagram** instead (or **Comment on
  the whole diagram**, the speech bubble in the full-screen toolbar). Diagrams without shapes to pick, such as sequence
  diagrams, Gantt and pie charts, go straight to a comment on the whole
  diagram.
- Esc or **Cancel** stops picking.
- **In full screen** you stay in full screen: the comment box opens there,
  under the shape you clicked (or under the toolbar for the whole diagram), and
  follows the drawing as you zoom or move it. Esc closes the comment box first,
  then full screen. Clicking elsewhere in the view closes an unposted comment,
  as it does on the page.

A shape with an open thread is outlined on the card and in full screen;
clicking it opens the thread. A whole diagram with an open thread is outlined
as a card. The Comments list names threads `Diagram "flowchart LR"` (the whole
diagram, by its first line) or `Diagram shape "B{Reviewed?}"` (one shape, as
the source writes it), and choosing one scrolls to it and marks it.

- The thread follows the diagram through edits elsewhere in the document. If
  the diagram is deleted, or the shape's source changes (renamed or
  relabelled), the thread is marked **outdated**, like a comment whose words
  changed, and still takes replies.
- To comment on other parts of a diagram's source (an arrow, a style line),
  show the source and select those lines. A diagram over 10,000 characters of
  source can only be commented on that way.
- Agents, `list_comment_threads` and `get_comment_thread` see
  `on the diagram starting "flowchart LR"…` or
  `on the diagram shape "B{Reviewed?}" (id "B")`. The anchor has
  `"block": "diagram"`, quotes the source, and for one shape has `"node"`: the
  shape's id. See [Comment threads and agents](comment-threads-and-agents.md).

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

Related: [Documents](documents.md), [Exports](document-exports.md),
[Comment threads and agents](comment-threads-and-agents.md).
