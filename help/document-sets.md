---
id: document-sets
title: Document sets over MCP - group documents with create_document set, add_to_set and remove_from_set
summary: Group documents you make from an MCP client into one document set (one piece of work in the work index, one stage of its project once a router takes it, one router run per review action) with create_document set, add_to_set, and take one out with remove_from_set. Covers set names, routers, issue links and what is refused.
audience: operator
tags:
  [
    documents,
    sets,
    document set,
    add_to_set,
    remove_from_set,
    create_document,
    set,
    option,
    clearRouter,
    routerAgentId,
    work index,
  ]
appliesTo: ">=0.12.0"
---

# Document sets over MCP

A **document set** is one piece of work made of several documents or designs, each reviewed on its own: for example a problem statement, a request, research and a design discussion for one ticket. A set gives the documents:

- one row in the [work index](work-index.md) and, once a router takes the work, one stage of its [project](projects.md);
- one router run per review action for the whole set, instead of one router link per document;
- one rail on every document page of the set, and agents and routers that read the set's documents together.

Native agents make sets with `doc_create` `set` (see [Documents from native agents](native-agent-documents.md#sets)). From an MCP client such as Claude Code you use these tools (`documents:write`):

| Tool                                        | What it does                                                                     |
| ------------------------------------------- | -------------------------------------------------------------------------------- |
| `create_document` with `set` (and `option`) | Creates the document in a set: a new name starts one, an existing set is joined. |
| `add_to_set { documentIds, set }`           | Adds existing documents (1 to 50) to a set, or starts a set from them.           |
| `remove_from_set { documentId }`            | Takes a document you own out of its set.                                         |

## Naming a set

`set` is a set id or a name.

- **A name** finds the set of that name its owner started over MCP, or starts a new one owned by the documents' owner. Names are unique per owner: two calls with the same name from the same owner use one set. Another owner's same name is their own set.
- **An id** joins an existing set you can write (`list_documents` shows each document's set). Use the id to add to a set a native agent made: an agent's set names count only inside the run that made them, so a name never finds one.

`option` (only with `set`, on `create_document`) makes the document one of a group of alternatives a person chooses between, as for a native agent's set.

`partOf` (with `set`, on `create_document`) makes the document an option of an overview in the same set, for a router's options stage: reviewers approve the overview, and the project's owner then chooses one option, which is stored on the stage without rejecting the others (see [A router's stage list](router-stage-list.md#options-stages)). An overview in another set, one that is itself an option, or an archived one is refused with [document_part_of_invalid](errors/document-part-of-invalid.md).

The documents and the set must have the **same owner**, and you need write access to every document and to the set. `add_to_set` is all or nothing: every document joins, or the call is refused and nothing changes.

## Routers

A set routes as one piece of work. Its router is:

- the one you give with `routerAgentId` (a router agent you can run) when the set has none yet: a new set, or one with no router;
- otherwise none. Review actions then go to the writer's review router of the document acted on, if it has a writer with one.

A document with a router of its own that differs from the set's is refused with [document_set_router_conflict](errors/document-set-router-conflict.md). Pass `clearRouter: true` to drop the document's router so the set's applies; the result lists the documents whose router was dropped (`clearedRouters`). A router is never dropped without it. Once a document is in a set, `link_document` `routerAgentId` is refused for it (the set's router applies).

## Issues

A set and a document can each be on several issues. When documents join a set, their issue links move onto the set, merged with the set's own (an issue on both is kept once), so nothing is lost and nothing is refused; the result says how many moved (`issuesMoved`). A set's documents then show on each of the set's issues as one piece of work.

## Taking a document out

`remove_from_set` (the document's owner) takes a document out of its set. The document gets its own copy of each of the set's issue links (`issuesCopied`), has no router of its own (set one with `link_document` `routerAgentId`), and loses its option label. A set left with no documents is deleted.

## What is refused

| Code                                                                   | When                                                                                  |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [document_set_owner_mismatch](errors/document-set-owner-mismatch.md)   | The documents, or the documents and the set, have different owners.                   |
| [document_set_router_conflict](errors/document-set-router-conflict.md) | A document's own router, or the `routerAgentId` given, differs from the set's router. |
| [document_set_plan](errors/document-set-plan.md)                       | A plan's set or a plan document: plans keep their own membership.                     |
| [document_locked](errors/document-locked.md)                           | The document is approved, rejected or archived.                                       |
| [document_set_approved](errors/document-set-approved.md)               | The set is approved: joining never changes what is already approved.                  |
| [document_in_other_set](errors/document-in-other-set.md)               | The document is already in another set.                                               |
| [document_not_in_set](errors/document-not-in-set.md)                   | `remove_from_set` on a document in no set.                                            |
| [document_set_not_found](errors/document-set-not-found.md)             | The set id names no set you can write.                                                |
| [document_set_invalid](errors/document-set-invalid.md)                 | `option` or `routerAgentId` without `set`, or no documents (or more than 50).         |

If a set changes between `create_document`'s check and its join (approved meanwhile), the document is still created, outside the set: the result has `set: null` and `setRefused` with the code.

## Changing the owner

`transfer_resource` with `kind: "document"` on any document of a set moves the whole set to the new owner (see [Team-owned documents](team-owned-documents.md)). A set and its documents always have one owner.

## Access

A set started over MCP has no creating agent, and that gives no agent access to its documents. Agents reach a set's documents as they reach any set's: a native agent that writes one document of the set reads its others with the same owner.

The `wardby` Claude Code plugin makes sets this way for the Markdown your planning skills write, one set per task folder or per session: see [Sync workspace Markdown to Wardby documents](claude-code-doc-sync.md).

See also [Document review](document-review.md#sets-made-by-native-agents) and [Work index](work-index.md).
