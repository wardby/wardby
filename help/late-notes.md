---
id: late-notes
title: Late verdict notes (a note added after the next document was written)
summary: A note a reviewer adds to their verdict, or a verdict they change, after the review router started never reaches the document it started. Wardby says so before and after, marks it on the review, lists it on that document beside its input comments, where its owner or a writer sends it to its agent, asks the owners on Waiting for me, and tells every reader of that document.
audience: operator
tags:
  [
    late note,
    late notes,
    late verdict note,
    note after router started,
    note too late,
    added after,
    save note,
    verdict note,
    lateNotes,
    late_note,
    noteAt,
    inputThreads,
    inputThreadIds,
    list_comment_threads,
    send_threads_to_agent,
    review_document,
    get_document,
    critique,
    change my verdict after approving,
    changed their verdict,
    late verdict change,
    changedTo,
    lateVerdicts,
    send on,
    too late,
    in time,
    verdictChange,
    did my change count,
  ]
appliesTo: ">=0.12.0"
group: Documents and review
---

# Late verdict notes

On a document with a [review router](route-work-from-reviews.md), the router starts about a minute after the last verdict and reads every verdict's note as it is then. A reviewer can still add or change the note on their verdict afterwards (**Save note**, or `review_document` with the same verdict and a `note`). The note is kept, but the run that already started, and the document it writes (for example the Critique written from the Directions), never read it. Wardby makes that visible and lets the note be sent on.

## When you save the note

- Once the router has started, the note box says so before you type: "Too late to reach _document_ as it's written. A note added now goes to _its owner_ (named) to send on." (before that document exists: "Too late to reach _router_'s run. A note added now goes to the next stage's owner to send on.").
- After **Save note**, the page and `review_document`'s `reviewText` say: "Saved, but too late for _document_: _router_ had already started. _Owner_ can still send it to _agent_ from _document_." Before the document exists: "Saved, but too late: _router_ had already started. The next stage's owner can send it on." While the router's run waits behind another router run of the same work, the middle reads "_router_'s next run already has this verdict as it was".
- Under **Reviewers** (and on the reviewer's line in `reviewText`) the note is marked "added after _document_ was started" (or "added after _router_ started").

_Document_ is the newest document written from this one that you can read (one whose current version links to it).

The router's task says when it read the verdicts, as a time of day: "Every reviewer has given a verdict (as of 06:18 UTC; a note added after that is not here): _reviewer A_ approved — note: "…"; _reviewer B_ approved (no note at that time)."

## Which notes are late

A note is **late** for a document when it was set after that document was started (the start of the run that wrote its first version, or the document's creation when no run wrote it), on a verdict on the input's current version. Wardby records when each note is set; a note cleared has no time, and notes saved before Wardby recorded this count as given with their verdict. Only inputs as [Comments on a document's inputs](input-comments.md) counts them, and only those you can read; a share-link guest sees none.

## On the document written from it

- **A notice at the top**, for everyone who can read the input: one line per reviewer, "_Reviewer_ added a note to their verdict after this was written. It isn't reflected below." with **Read it →**. It stays until a version of the document written after the note was sent in exists, so the document's own "no note" is never left unexplained.
- **Under Comments on inputs**, beside the input comments and counted with them: "_Reviewer_ added a note to their verdict (Approved) after this was written:" (or "(Requested changes)"), the note, **Open in _input_** (the input's Review tab) and **✦ Send to _agent_** when you can send this document's threads.

## What a send does

It works as a comment from an input does, in the same run as anything sent with it. A new thread is started on this document by you:

```text
_reviewer B_'s note on their verdict on "Directions", added after this was written:
Gift wrap must be optional.
Original: [Directions](/d/<input id>)
```

Its text is redacted against this document's agent's secret values like any comment, and everyone who can read this document can read it. Nothing is replied anywhere for a note. The note then leaves the list; a second send is refused with [`comment_thread_already_sent`](errors/comment-thread-already-sent.md). If the reviewer edits the note again, it is listed again.

## A verdict changed late

A reviewer can still change their verdict (approve to request changes, or back) after the router started. The change is recorded and counts for the input's own review, but the run that already started, and the document it wrote, never see it. It is handled as a late note:

- Before the change, under the verdict buttons: "Changing your verdict now is too late for _document_ as it's written: the change is recorded, and _its owner_ (named) is asked to send it on." (before that document exists: "…too late for _router_'s run: … the next stage's owner is asked to send it on.").
- After it, under **Reviewers** and on the reviewer's line in `reviewText` (also `review_document`'s result): "changed after _document_ was started: it does not see the change".
- At the moment of the change, under your verdict (and in `review_document`'s and `get_document`'s `reviewText`), one sentence answers whether it came in time: "Too late for the run already started: _document_ was started from vN without your change. Once it's in review it goes on hold for _owner_, who will see your change." (once it is on hold: "Too late for the run already started. _document_ is on hold for _owner_, who will see your change."; a change back to approve: "… _owner_ can send it on from _document_."; before that document exists: "Too late for the run already started: _router_ had already started from vN. The change is recorded, and the next stage's owner is asked to send it on."). A change made before anything started from the version reads "In time: nothing had started from vN yet, so the next stage won't start on your earlier verdict." After a late change the page no longer says "_router_ starts in about a minute" or "You can change this until…", and `review_document` gives `verdictChange` (`to`, `late`) with `routerStartsSoon: false`.
- A verdict counts as changed late when the reviewer gave the other verdict on the same version before the document was started, and this one after.
- On the document written from it: the notice "_Reviewer_ changed their verdict to request changes after this was written. It isn't reflected below.", and under Comments on inputs "_Reviewer_ changed their verdict to request changes after this was written:" with their note, if any, **Open in _input_** and **✦ Send to _agent_**. A send starts a thread whose first line is `<reviewer B> changed their verdict on "Directions" to request changes after this was written.`
- On **Waiting for me**, the owner of that document and the owner of the input are asked: "_Reviewer_ changed their verdict to request changes after _document_ was started", with **Send on** (the document's owner, when a send is possible now) and **Open**. It counts in the top line and leaves once it is sent on. Verdicts from the last 30 days are looked at.

A change **to request changes** on the version a document in review was written from puts that document [on hold](hold-and-rerun.md): its owner rewrites it or sends it to review as is, and the hold's sentence is its one notice (the item stays listed under Comments on inputs, and its owner is asked about the hold, not about the late item). The warning before the change then adds "_document_ will be put on hold for _owner_." A change back to approve never holds anything.

## Over MCP

- `list_comment_threads`: a late note is a row of `inputThreads` with `kind: "late_note"`, `id` (the input's reviewer id), `inputDocumentId`, `inputKind`, `verdict`, `noteAt` and, for a verdict changed late, `changedTo`; comment rows have `kind: "comment"`. The words and the note are in `inputThreadsText`, wrapped as untrusted context.
- `send_threads_to_agent`: pass the late note's `id` in `inputThreadIds`.
- `get_document`: `lateNotes` (`id`, `inputDocumentId`, `sentAsThreadNumber`, null until it is sent, and `changedTo` for a verdict changed late) and the notice lines in `reviewText`.
- `list_work` (waiting tab): `summary.lateVerdicts`, the late verdict changes that ask you (`id`, the input's reviewer id for `send_threads_to_agent`'s `inputThreadIds`; `documentId`, `pagePath`, `inputDocumentId`, `changedTo`, `canSend`; names, titles and the row's line, `lateVerdictText`, are in `titlesText`).

## Related

- [Comments on a document's inputs](input-comments.md)
- [On hold](hold-and-rerun.md)
- [Route work from reviews](route-work-from-reviews.md)
- [Close a stage the loop moved past](close-stage.md)
