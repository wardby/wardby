---
id: parts-of-this-feature
title: Parts of this feature - the list of stages and documents beside a document or design
summary: The list left of a document page (and atop the design viewer's left panel) shows the project's stages in order with their documents nested under them, or a loose set's documents; on a phone it opens as a sheet.
audience: operator
tags:
  [
    parts of this feature,
    documents in this set,
    plan bar,
    plan rail,
    stages,
    project,
    set,
    inputs,
    pick an option,
    phone,
    sheet,
    review tab,
    agent working,
    live updates,
  ]
appliesTo: ">=0.12.0"
---

# Parts of this feature

Every document or design that belongs to a set has one list on its left. On a
design page it sits at the top of the left panel, above the boards.

## A project's document

When the document's set is a stage of a project (work handed to a router), the
list is titled **Parts of this feature**:

- The project's name, and a line such as "Open · stage 2 of 4".
- Every stage in order: its mark (✓ done, ● current, ○ not run), its label,
  "(optional)" when the router's stage list says it may be skipped, and on a
  second line the stage's state words (the same words as its state chip).
- The documents of each stage nested under it. The current stage is open; the
  others are folded, and a click on a stage opens or folds it.
- While an options stage is choosing, its owner sees **Pick an option…**, which
  opens the stage's choose step. A chosen option is marked chosen, a rejected
  one rejected.
- **Inputs · not counted** at the bottom: what the work was based on (documents
  the set links to) and the project's issue. They never count toward approval.

A stage you cannot read keeps its mark and shows no name, words or documents.

While an agent is working on a stage (the same rule as the Work board's
**agent working** marker: the stage's state says someone is working and a run
is live), its row shows a pulsing dot and the agent's name under its label:
`<agent> working`, or `<agent> starting` before the run begins. The page's
working bar above the document counts the minutes. The document the run is
writing, or whose review its router is routing, pulses beside its title.

## Live updates

The list keeps itself current while the page is open: a stage moving on, a new
stage and its documents, a document added to a stage, a run starting or
finishing on any stage, the Update and issue markers, a pin, and the project
being done, parked, ended or reopened all show without a reload. Only members
get these updates (a share-link guest does not see the project's parts). The
project view on the Work page updates live for the same changes.

## A set in no project

A loose set, or a plan, is listed as **Documents in this set**: its name (or
"Plan N") and "X of Y approved", then its documents, with no stage rows. A plan
groups its alternatives (`layout-a-tree/`, `layout-b-cards/`) under their own
heading with a **Pick** button; see [Review and approve documents](document-review.md#choose-this-option).

## Each document row

A row shows a Document or Design icon, the title, and its review state on a
second line. The page you are on is marked. Rejected, archived and removed
documents stay listed, struck through, last in their stage. A long state wraps
onto more lines; it is never cut.

A row opens its document on the side-panel tab you have open: on **Review**, the
next document opens on **Review** too, so a reviewer can step through the work.

## On a phone

On a screen narrower than 768px the list is hidden. A **Parts of this feature ▸**
button above the page opens it as a sheet; Escape or **Close** closes it and
returns you to the button.

## Related

- [Review and approve documents](document-review.md): the Review tab, verdicts and choices.
- [Plan documents](plan-documents.md): plans written by a planner agent.
- [Document sets](document-sets.md): sets made by a native agent.
