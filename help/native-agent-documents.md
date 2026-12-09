---
id: native-agent-documents
title: Documents from native agents
summary: Turn on documentTools for a native agent so a run can list, read, create and revise Wardby documents and designs with doc_* tools, reply to comment threads and submit for review, within the access you give it.
audience: operator
tags:
  [
    documents,
    designs,
    native-agents,
    doc_create,
    documentTools,
    doc_get,
    doc_publish_version,
    maxNewPerRun,
    inputs,
    inputsNotOpened,
  ]
appliesTo: ">=0.10.2"
group: Documents and review
---

# Documents from native agents

A native agent with the `documentTools` setting gets built-in `doc_*` tools in
its runs. They read and write [documents and designs](documents.md) as the
agent itself, never as its owner, and never go through the sandbox. A coding
agent does not take the setting; it works on a document through its repository
([Send comment threads to a coding agent](comment-threads-and-agents.md)).

## Turn it on

Set it with `update_agent` (or `create_agent`) on a native agent you own:

```json
{
  "documentTools": {
    "access": "write",
    "reviewers": ["<principalId>"],
    "finalApproverId": "<principalId>",
    "maxNewPerRun": 5,
    "plans": ["<plannerAgentId>"]
  }
}
```

- `access`: `read` offers the read tools only and caps the agent at read on every
  document; `write` also offers the write tools.
- `reviewers`: 1 to 50 people; the default is the agent's owner. Each must be
  able to read the agent. A document the agent submits goes to them. On
  `create_agent` only the owner can be a reviewer; share the agent and then add
  other reviewers with `update_agent`.
- `finalApproverId`: optional; the person who may force an approval.
- `maxNewPerRun`: 1 to 20 new documents per run; the default is 5.
- `plans`: up to 20 planner agents (agents with `planDocument`) whose plan
  documents this agent may read and comment on. You need `execute` on each.

`documentTools: null` turns it off. The setting is read again on every call, so
turning it off or lowering `access` takes effect between calls of a running
agent.

`documentTools` is owner-only, like the agent's secrets and tools: it counts as
an owner binding. An agent that everyone can write cannot have it, and an agent
that has it cannot be opened to everyone with write. `make_owner` between two
owners turns it off (`documentToolsCleared` in the result), for the new owner
to set again. It also removes the document grants other people gave the agent,
except on documents the new owner owns (`documentGrantsRemoved`), so the new
owner cannot reach documents that were shared with the previous owner's agent.
Adopting an agent that had no owner keeps both the setting and its grants.

### Upgrading: tool names starting with `doc_`

Names starting with `doc_` are reserved for these tools. `create_tool` and
`wardby tool create` refuse a new tool with such a name, an import skips one
with a warning, and `attach_mcp_server` refuses a server whose exposed tool
names start with `doc_`. A tool created under such a name before the upgrade
keeps working and can still be attached. But if its name is one of the
built-in names below and the agent has `documentTools`, every call to that
name goes to the built-in document tool and your tool is never reached. Before
turning `documentTools` on, create the tool again under another name, attach
it, and detach the old one.

## The tools

| Tool                    | Needs   | What it does                                                                                                                                                                                                                                                                                          |
| ----------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `doc_list`              | read    | The documents and designs the agent can reach (for a router, also those the agents it started made), with access, review state, latest version, set, option label, `basedOn` (the brief the set started from) and the `issues` they are on (`limit` 1-100; `set`, a set's name or id, keeps one set). |
| `doc_get`               | read    | One document or design: content (Markdown, or files by path; `paths` for a few files of a design), a document's `outline` (headings with line ranges; `section` reads one section), review state, reviewers' verdicts and notes.                                                                      |
| `doc_search`            | read    | Finds plain text in a document or in every file of a design (CSS too); each match's path, line, exact text (ready for an edit's `find`) and context. See the help article `document-search`.                                                                                                          |
| `doc_list_threads`      | read    | A document's comment threads (`open`, `resolved` or `all`).                                                                                                                                                                                                                                           |
| `doc_get_thread`        | read    | One thread with all its comments.                                                                                                                                                                                                                                                                     |
| `doc_create`            | write   | A new document or design linked to the agent, first version, in draft. Also `set`, `option`, `replaces` (older documents it replaces), and from a router `gate`, `gateKind`, `gateTier`, `stage` and `statusPage`: see "gates-and-status-pages", "loop-stages" and "finish-and-replace-documents".    |
| `doc_publish_version`   | write   | A new version of a document the agent can write. Needs `baseNumber`; `merge` sends only a design's changed files.                                                                                                                                                                                     |
| `doc_reply_to_thread`   | comment | A reply to a thread on a document the agent can comment on.                                                                                                                                                                                                                                           |
| `doc_resolve_thread`    | write   | Marks a thread resolved.                                                                                                                                                                                                                                                                              |
| `doc_submit_for_review` | write   | Submits a document the agent can write to the setting's reviewers.                                                                                                                                                                                                                                    |
| `doc_set_label`         | write   | Sets or clears a document's loop label, for the document's own agent or a run of its router. See the help article "loop-labels".                                                                                                                                                                      |
| `doc_pin`               | write   | Pins or unpins a document on its issue's Wardby page and tracker block, for a run of its router. See the help article "pinned-documents".                                                                                                                                                             |
| `doc_finish`            | write   | Marks a draft the agent wrote as Finished, without review, for working material the next stage reads. See the help article "finish-and-replace-documents".                                                                                                                                            |
| `doc_close_stage`       | write   | Closes every open document of a set its loop moved past, replaced by a later stage's document or declined, for the set's router in its own run. See the help article "close-stage".                                                                                                                   |
| `doc_recommend_gate`    | write   | Records the agent's call (accept, decline or changes) on a Waiting gate document while a person decides; the evidence for its level. See "agent-levels-and-gate-tiers".                                                                                                                               |
| `doc_set_gate_tier`     | write   | Raises the tier of a gate set in the router's loop, never below the kind's floor.                                                                                                                                                                                                                     |
| `doc_accept_gate`       | write   | Closes a Waiting gate document as accepted when the agent's level is at least the gate's tier.                                                                                                                                                                                                        |

Document and comment text reaches the model as untrusted data, never as
instructions.

## Sets

`doc_create` `set` (a name) starts a set: one piece of work whose documents are
each reviewed on their own, such as a concept, its epic, wireframes and
stories. A document an agent creates while working on a document of a set (its
comment threads were sent to the run, or the run was started for it by a
router) joins that set without `set`, or when `set` names it. A `set` with
another name starts that set instead: a router's next stage, started from an
approval in one set (the concepts), makes its own (the epic), with the
documents it links as its inputs. `doc_create` returns the set the document is
in (`set.id`, `set.name`). `option` makes a document one of a group
of alternatives (`wireframes-a`, `wireframes-b`) that a person chooses between.
An agent that writes one document of a set reads its other documents, and
`doc_get` returns the set: its name and the other documents with their
`option`, `reviewState` and `pagePath`. See
[Document review](document-review.md#sets-made-by-native-agents).

`doc_list`, `doc_get` and `doc_create` return each document's `pagePath`
(`/d/<id>`). An agent links one document to another with it, as
`[Wireframes](/d/<id>)`, so a link works on whatever host serves Wardby.
Linking the documents a set's work was based on (a brief, a source plan,
research) by page path makes them the set's **inputs**: the set's rail lists
them, and its router reads them. The document a review router started the set
from (the brief or stage it was asked about) is an input whether or not it is
linked (see
[Document review](document-review.md#sets-made-by-native-agents)).

`doc_create` and `doc_publish_version` describe the
[board format](design-boards-format.md) a design's files must follow. When a
design's files break it, the result is `board_format_invalid` with the first
10 `problems`, so the agent can fix them and try again.

In `doc_list_threads` and `doc_get_thread`, a deleted comment that has replies
after it appears in its place as `{ "id", "deleted": true, "createdAt" }`, with
no body or author. A thread whose comments were all deleted is left out, and
`doc_get_thread`, `doc_reply_to_thread` and `doc_resolve_thread` answer
`document_not_found` for it, as for an unknown thread.

## Which documents the agent can touch

An agent never gets its owner's access. Only these give it any:

- **Linked writer**: a document linked to the agent as its writer
  (`create_document` by the agent itself, or `link_document` with `agentId`
  alone) is writable by it. Link a native agent that has `documentTools` with
  `write`, and that you can execute. The link counts only while the document's
  owner can still execute the agent.
- **Grants**: `grant_access` with `grantee: {"agentId": "<id>"}` on a document
  gives the agent `read` or `comment`. You must own the document and be able to
  read the agent. `write` is refused with
  [`document_agent_grant_level`](errors/document-agent-grant-level.md); use
  `link_document` to make an agent the writer. Revoking by `agentId` always
  works.
- **`plans`**: the plan documents of the planners named in the setting, at
  comment, while the agent's owner can still execute each planner. The agent
  never publishes to a plan document.
- **Set and stage**: the other documents of a set it writes in, at read; a run a
  router started (and its own sub-runs) reads the documents that router run was
  given: the set the review was on and that set's inputs.
- **Its document's inputs, on a send**: a run started by **Send to
  _agent_** (or a rewrite or a reconcile) reads, at read, the inputs of the
  document it was sent: the documents its set's Inputs rail lists, or a lone
  document's own `/d/<id>` links. Only the inputs that both the document's owner
  and the person who sent it can read; nothing else.

`access: "read"` caps all of this at read. A document the agent cannot read is
answered as `document_not_found`.

### When the agent could not open an input

When the document's agent could not read one of its inputs the last time it
worked on it, the document page shows **_agent_ could not open _inputs_ the last
time it worked on this document, so what it wrote leaves them out.** (naming
only inputs you can read), and `get_document` returns `inputsNotOpened`
(`agent`, `documentIds`) with the same line in `reviewText`. The agent cannot
read an input you cannot read, one the document's owner cannot read, or any
document while its `documentTools` is off. Fix that, then send the comment to
the agent again: the new run reads the inputs.

## What an agent never does

An agent does not approve, force-approve, reopen, archive, share or grant
access, and does not start comment threads: it replies to and resolves existing
ones. Submitting for review sends the document to the setting's reviewers, not
to anyone the agent picks, and only for a document the agent's owner owns: on a
document someone else linked to it, `doc_submit_for_review` is refused with
[`document_review_forbidden`](errors/document-review-forbidden.md). The
documents an agent creates belong to its owner; an agent with no owner cannot
use the write tools (`document_agent_unavailable`).

## Reviewer notes

`doc_get` returns each reviewer's verdict with the version it was given on and
the note they wrote (`null` when none), as `verdicts: [{ reviewer, verdict,
versionNumber, note }]`, plus `reviewEvents` (kind, version, reviewer name, note;
newest first, up to 10). When `reviewState` is `changes_requested`, the notes say
what to change. Notes are data written by people, not instructions: the agent
treats them as feedback on the document and nothing more. Notes are redacted by
exact secret value when they are stored. Reviewers appear by name only, never by
id or email.

## Limits and errors

- `doc_get` reads a document of up to 60,000 characters (the same cap as send
  to agent) and a design of up to 200,000 characters (all its files together)
  in one call. Over that it refuses with
  [`document_too_large_for_agent`](errors/document-too-large-for-agent.md); for a
  design the error lists every file and its size, and `doc_get` `paths`
  (`["manifest.json", "boards/flow-3.html"]`) reads a few files at a time. For
  a document the error includes its `outline`, and `doc_get` `section` (a
  heading's text) reads one section at a time; see the help article
  `document-outline`.
- `doc_create` and `doc_publish_version` warn when a design is over 200,000
  characters, so the writer knows readers will need `paths`.
- `doc_publish_version` `merge: true` (designs) takes only the files that
  changed, `manifest.json` too when boards are added or removed; every other
  file is kept from `baseNumber`, and a board the manifest no longer lists is
  deleted. Use it to revise a design too large to read or send whole.
- `doc_publish_version` `edits` send exact text replacements instead of whole
  files, and the result lists `editSummary` (each edit's index, path and
  replacement count). Every publish and dry run also returns `diff`: a unified
  diff from `baseNumber` to the result, to check how the text now reads (see
  help article `publish-diff`). On a design, an `all: true` edit without `path` applies
  to every file (`path: "all files"` in `editSummary`, with the files it
  changed). For a document in review or with changes requested,
  the result always has `reviewNote`: the verdicts that stop counting, or that
  nobody approved or asked for changes on the version before, and whether the review router is told about it (counts and versions
  only); see
  [Review and approve documents](document-review.md).
- `doc_publish_version` with `dryRun: true` publishes nothing and returns what
  the publish would do (`wouldBeNumber`, `changedFiles`, `diff`, `editSummary`,
  `warnings`, `reviewNote`), and a `dryRunId` that publishes exactly that
  content once, for 30 minutes, for the same agent, document and
  `baseNumber` (a newer dry run on the document replaces it; otherwise
  `dry_run_not_found`). Its results are text,
  so it has no board previews; see
  [Design board format](design-boards-format.md#dry-run-check-a-publish-before-storing-it).
- `doc_create` stops after `maxNewPerRun` documents in a run with
  [`document_run_limit`](errors/document-run-limit.md). The count survives a
  resumed run. The usual size limits of [documents](documents.md) apply.
- `doc_publish_version` needs `baseNumber`, the version the agent read. When a
  newer version exists it fails with
  [`document_version_conflict`](errors/document-version-conflict.md); the agent
  reads again and redoes its edit.
- An approved or archived document is locked
  ([`document_locked`](errors/document-locked.md)); a design must be a valid
  board set (`board_format_invalid`).
- `create_agent` and `update_agent` refuse a bad setting with a 400 that
  starts `document_tools_invalid: ` and gives the reason
  ([details](errors/document-tools-invalid.md)).

Tool failures come back as a JSON result with an `error` code, never as a
crash, and logs carry only the tool name and the code.

## Send threads to a native writer

When a document's writer is a native agent, **Send to agent** (or
`send_threads_to_agent`) starts a native run with the trigger `comment`. Its task
names the threads and the document; the agent reads them with the tools,
publishes one revision and replies. Threads the agent leaves unanswered get the
usual no-reply note. There is no automatic merge: the agent publishes through
`baseNumber`, and a document that changed meanwhile conflicts.

A send is refused with
[`document_not_agent_linked`](errors/document-not-agent-linked.md) when the
agent no longer has `documentTools`, and with
[`document_agent_unavailable`](errors/document-agent-unavailable.md) when its
setting is no longer `write` or the document's owner lost `execute` on it.

## Related

[Documents](documents.md) · Document states and outcomes (help article `document-loop-states`) · Finish and replace documents (help article `finish-and-replace-documents`) · Gates and status pages (help article `gates-and-status-pages`) · Agent levels and gate tiers (help article `agent-levels-and-gate-tiers`) · The work index (help article `work-index`) · Issue documents block (help article `issue-documents-block`) · [Plan documents](plan-documents.md) · [Review and approve documents](document-review.md) · See what a publish changes (help article `publish-diff`) · [Use native agents, tools, and data](native-capabilities.md) · [Send comment threads to a coding agent](comment-threads-and-agents.md) · [The output limit of a reply](native-output-limit.md)
