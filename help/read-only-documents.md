---
id: read-only-documents
title: Read-only documents - keep people from editing on the page while agents revise
summary: A read-only document or design takes no edits on its page (editor, live typing, Restore); people comment and send threads to the agent, and agents and publish_version still publish. Set it when creating (create_document, doc_create, documentTools or planDocument readOnly) and switch it with the page's Read only switch or set_document_read_only.
audience: operator
tags:
  [
    documents,
    designs,
    read only,
    readOnly,
    read-only,
    lock editing,
    accidental edits,
    set_document_read_only,
    create_document,
    doc_create,
    documentTools,
    planDocument,
    document_read_only,
  ]
appliesTo: ">=0.12.0"
---

# Read-only documents

Mark a [document](documents.md) or [design](designs.md) **read only** when people should not edit it by hand: they read it, comment, and send their threads to the agent that writes it, which revises it. The page then takes no typing, so nobody changes the text by accident.

## What read only stops, and what it does not

While read only is on:

- **The page takes no edits.** The editor (including the frontmatter box, its **Remove** button, the `---` shortcut and pasted frontmatter, and task list checkboxes), live typing (for everyone who has it open) and the History tab's **Restore** are off. The page's own saves and restores are refused with [`document_read_only`](errors/document-read-only.md).
- **Everything else keeps working.** Comments, replies, **Send to agent**, review (submit, approve, request changes), `publish_version`, `restore_document_version`, and a native agent's `doc_publish_version` all work as usual. An agent's new version appears live on open pages.

A frontmatter box that is open when read only (or an approval) arrives turns read-only at once, even with the cursor in it; **Copy** still copies the block.

Read only is separate from the review lock. An approved, rejected or archived document is locked for everyone, agents included ([`document_locked`](errors/document-locked.md)), whatever read only says. Approving, archiving, reopening and unarchiving never change read only, and switching read only never changes the review state.

## Making a document read only when it is created

Whoever creates the document decides:

| Where                                    | Setting                                                                               |
| ---------------------------------------- | ------------------------------------------------------------------------------------- |
| `create_document` (MCP)                  | `readOnly: true`                                                                      |
| A native agent's `doc_create`            | `readOnly: true` or `false`; without it, the agent's `documentTools.readOnly` applies |
| A native agent's `documentTools` setting | `readOnly: true`: the default for every document the agent creates                    |
| A coding planner's `planDocument`        | `readOnly: true`: every new document of its plans starts read only                    |

Because each stage of a [routed review loop](route-work-from-reviews.md) is usually its own writer agent, `documentTools.readOnly` on that writer sets the default for that stage. A router can also tell the agent it starts, in the task text, to create read-only documents with `doc_create` `readOnly: true`.

## Switching it on or off

Members with **write** access switch it:

- **On the page:** the **Read only** switch at the right end of the formatting toolbar (a design: the canvas toolbar). Screen readers read what it does with the switch. While it is on, the toolbar gives way to a banner saying why the page can't be edited, with **Make editable**; the switch stays at its right end. Pages that are open change in place, with no reload. Edits typed just before are not lost: on a live page they are saved as usual; otherwise they stay on the page, unsaved, until read only is turned off and the next edit saves them.
- **Over MCP:** `set_document_read_only` with `documentId` and `readOnly`. It returns the review, with `readOnly`.

Agents cannot switch it, and neither can people with comment or read access, or share-link guests. Each switch is listed in the Review tab's history ("made it read only", "made it editable"); it starts no review router.

## Where it shows

`get_document`, `list_documents`, a native agent's `doc_get` and `doc_list`, and the page's review data include `readOnly`.

The `wardby` Claude Code plugin creates every document it syncs from your workspace's Markdown read only: see [Sync workspace Markdown to Wardby documents](claude-code-doc-sync.md).

See also [Live editing](live-editing.md), [Review and approve documents](document-review.md), [Documents from native agents](native-agent-documents.md) and [Plan documents](plan-documents.md).
