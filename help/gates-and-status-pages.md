---
id: gates-and-status-pages
title: Gates and status pages (gate, statusPage, set_gate, set_status_page)
summary: Mark a set a gate so a person decides it, and mark a document a status page so it reports progress. doc_create gate and statusPage, set_gate and set_status_page, and how the project page and the Jira block show them.
audience: operator
tags: [gate, gates, status page, statusPage, set_gate, set_status_page, project page, jira block, pinned, router]
appliesTo: ">=0.12.0"
group: Work and projects
---

# Gates and status pages

## Gates

A **gate** is a set that holds its loop until a person approves it: agents cannot finish its documents.

- `doc_create` `gate: true` (needs a `set`): only from a run of the set's review router, or one it started; otherwise `document_review_forbidden` and nothing is stored.
- `set_gate` (MCP): `setId` and `gate`. Only the set's owner. On the page, the owner's **Make this set a gate** / **Remove the gate**.
- Only a person turns a gate off.

A router's owner can go further and let agents close low-risk gates once they have earned it. That uses `gateKind` and `gateTier` on `doc_create`, `set_gate_tier` for people and `doc_set_gate_tier` for the router: see [Agent levels and gate tiers](agent-levels-and-gate-tiers.md).

## Status pages

A **status page** reports progress. It always shows as Working, is not counted on a set's strip, and is never submitted, finished or replaced.

- `doc_create` `statusPage: true`: only from a run of a review router, or one it started; otherwise `document_review_forbidden`.
- `set_status_page` (MCP): `documentId` and `statusPage`. Only the document's owner, and only on a draft that was never submitted or finished (`document_review_state_invalid` otherwise).

## Where they show

- **Project page** (`/d/?issue=…`): a **Status** section first, one card per readable status page (the first 1,200 characters as text, who wrote it, `v<n>`, `updated <age>`, **Open**), then **Pinned** documents. `get_project` returns `status` and `pinned`.
- **Jira block** (the Wardby documents block in the issue): status pages first as links with the update time only, never their text, then the pins in order. See [Issue documents block](issue-documents-block.md).
- **Work index**: a status page is badged **Status** and a gate set shows a lock and its tier.

Pins are separate from status pages: see [Pinned documents](pinned-documents.md).

Related: [Document states and outcomes](document-loop-states.md) · [The work index](work-index.md) · [Route work from reviews](route-work-from-reviews.md) · [Stage labels for sets](loop-stages.md)
