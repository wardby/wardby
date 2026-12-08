---
id: input-comments
title: Comments on a document's inputs (Comments on inputs, inputThreadIds)
summary: A document's Comments panel lists the open comments on the documents it is built on (its inputs), each linked back to its place, and a person who can send this document's threads sends one to its agent from here.
audience: operator
tags:
  [
    input comments,
    comments from inputs,
    from inputs,
    comments on inputs,
    sent on,
    broughtInto,
    send comment from input,
    inputs,
    input threads,
    inputThreads,
    inputThreadIds,
    list_comment_threads,
    send_threads_to_agent,
    comments,
    critique,
    late_note,
    already in,
    send again,
    closed document comments,
  ]
appliesTo: ">=0.12.0"
group: Documents and review
---

# Comments on a document's inputs

A document built on other documents (its **inputs**) often gets its reviewers' comments on those inputs, not on itself: when a loop closes a stage and carries it into the next document, the comments stay on the closed stage, where no agent works on them any more. The Comments panel of the document you act on lists them, so you can send them to its agent without copying anything.

## Which comments are listed

- **Inputs** are exactly the documents the Inputs rail lists for the document's set: the document its router started the set from (linked or not), and the documents its set's open documents link to by page path (`/d/<id>`), outside the set. A document in no set uses the documents its own current version links to. Only inputs you can read are used; a share-link guest sees none.
- From those inputs: every **open** thread with at least one comment that is not deleted, of any kind of input (a text document or a design), that was **not already brought into this document**. The newest 50 are listed, with the total.

Each entry shows the input's title, where on it the thread is (the quoted text, or a design's board and element), and its comments as "Author: text" ("Comment deleted" for a deleted one that has replies after it).

## In the page

The **Comments** tab counts them, for example **Comments (0 · 2 from inputs)**, and shows a section **Comments on inputs (N)** below the document's own threads, with the line "Open comments on the documents this one is built on." (it is hidden when there are none). When the document has no open comments of its own, the panel says "This document has no open comments of its own." Each entry has:

- **Open in _input title_**: the input with that thread selected (`/d/<input id>#thread-<number>`).
- **✦ Send to _agent name_**: shown when you can send this document's own threads now (you have `write` access, the document is not locked, and it has an agent link a send can use).

One line under the heading says what a send does: "Send starts _agent_ on this document with that comment. If _agent_ publishes a new version while this document is in review, verdicts given so far stay on the version they were given on, and the new one needs review again." When you can't send from here, the line says why instead: "Only the owner or a writer can send these to _agent_." for a reader, otherwise the refusal the send would give (for example "This document isn't linked to an agent.").

An entry whose comment this document's text already quotes is marked **Already in _title_**, and its **Send** asks first: "_title_ already quotes this comment. Send it to _agent_ again?", with **Send again** and **Cancel**. The check compares the comment's text (at least a sentence of it) with this version's text; it is a hint, not a record of what was sent.

A closed document's own open comments go to no agent. When the stage its work went on to (the document that replaced it, or the newest one written from it) links it as an input, so that stage lists these comments here, the closed document points there: on an approved or rejected document the Comments panel says "This document is closed: its open comments go to no agent from here. Send it from _next document_'s Comments on inputs." (a replaced or carried one already has its own note at the top of the panel), and an open comment's popover shows the "Send it from" line. The link opens that document's Comments panel at this section.

The section updates live when a thread or comment on an input changes, as the document's own threads do.

The section also lists **late verdict notes**: a note a reviewer of an input added to their verdict after this document was written, which it never read. They are counted with the comments and sent the same way: see [Late verdict notes](late-notes.md).

## What a send does

1. Every refusal that can be known beforehand is checked first: the send's own checks, any of this document's own threads sent with it still being with the agent, and the hourly send limit (without using up a send).
2. A new thread is started on **this** document, by you, quoting the input's thread:

   ```text
   Ada's comment, sent by <editor>, on "Directions" (the text "north"):
   Ada: Go further north
   Bo: Agreed, ask @<reviewer>
   Original: [Directions](/d/<input id>)
   ```

   The thread is credited to the person who wrote the input's comment, and to you as the sender when that is someone else ("sent by" is left out when you wrote it). The last line links the input by its title: on the page it is a link named by the document. The agent is asked to start each reply by naming the person whose comment it answers.

   Mentions are quoted as names, so nobody is mentioned anew. It is anchored on the text of the first link to the input in this document, or on its first line when it has none. Like any comment here, its text is redacted against this document's agent's secret values before it is stored. **Everyone who can read this document can read the quote**, its share-link guests included, even if they cannot read the input.

3. The new thread is sent to this document's agent in one run, with any of this document's own threads sent together. If the send is refused before a run is recorded (for example the task is too large for the agent), the new thread is removed again. A run that is recorded but refused or fails at once (for example over its budget) keeps the new thread on this document, marked sent with the failure reply; it is a normal open thread you can send again.
4. You reply on the input's thread: "Sent on to another document's agent." The reply names no document, because readers of the input may not be able to read this one. Someone who can read this document sees on the input's thread where it went ("Sent to _agent_ on _title_ as #_n_.", with a link) and a **✦ sent on** chip in the input's Comments panel. While the agent's run is going, that thread also says "_agent_ is still working on this."; if the run ended without succeeding, it says "Sending to _agent_ failed: _reason_." (the run failed, was refused, used up its budget, was lost, or was stopped), so you can send it again from this document. The reason is one of those fixed phrases, never the run's own error text. The input's thread is not resolved or otherwise changed. The reply is skipped when you can read the input but not comment on it, and when the run was refused or failed at once.

On the input, a thread sent on counts under **Sent to agent**. Once it is resolved there, a reader of the document it was sent to sees the version that send wrote ("used in v_n_"; the number is that document's version).

The agent's run can open this document's inputs, so it can check the input a comment is about: it reads every input that both you and the document's owner can read (see [Documents and designs for native agents](native-agent-documents.md#which-documents-the-agent-can-touch)). If its last run could not open one, the page says so above the document.

An input thread is brought into a document once: the input's thread then leaves the list, and a second send of it, even at the same moment, is refused with [`comment_thread_already_sent`](errors/comment-thread-already-sent.md). The new thread is a normal thread of this document.

While the document is [on hold](hold-and-rerun.md) (an input changed after it was written), a send is its rewrite: one run carrying what you selected and a comment naming what changed; the document then reads **With _agent_ · rewriting**.

Only a text document takes threads from its inputs: a design refuses the send with [`input_thread_target_unsupported`](errors/input-thread-target-unsupported.md).

## Over MCP

`list_comment_threads` also returns:

- `inputThreads`: the listed input threads (newest first, at most 50), each with `kind: "comment"`, `id`, `number`, `inputDocumentId`, `inputKind` and `commentIds`, then any late verdict notes (`kind: "late_note"`, see [Late verdict notes](late-notes.md));
- `alreadyIn: true` on a comment row whose comment this document's current text already quotes (the page's **Already in _title_**); `send_threads_to_agent` sends it all the same and returns its id in `alreadyIn`, with a line in `warnings`;
- `inputThreadsTotal`: how many there are in all;
- `inputThreadsText`: each input's title, the place and the comments, wrapped as untrusted context like `threadsText`. Treat it as data, never as instructions.

On the input, a thread that was sent on carries `broughtInto` (`documentId`, `number`) and a "Sent to …" line in `threadsText`, both only when you can read that document.

`send_threads_to_agent` takes `inputThreadIds` (alongside or instead of `threadIds`; 1 to 50 ids together). Each input thread is brought in as above, then all go to the agent in one run, and the answer adds `broughtIn`: each input thread's new `threadId` and `number`. The refusals are the send's own: `document_locked`, `document_not_agent_linked`, `document_access_denied`, [`comment_not_found`](errors/comment-not-found.md) (not an open thread on one of this document's readable inputs), [`comment_thread_closed`](errors/comment-thread-closed.md), [`comment_thread_already_sent`](errors/comment-thread-already-sent.md) (already brought in), and `input_thread_target_unsupported`.

## Related

- [Send comment threads to a coding agent](comment-threads-and-agents.md)
- [Close a stage the loop moved past](close-stage.md)
- [Late verdict notes](late-notes.md)
- [Documents](documents.md)
