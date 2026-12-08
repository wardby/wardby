---
id: hold-and-rerun
title: On hold - a document whose input changed after it was written (rewrite or review as is)
summary: A document in review is put on hold when one of its inputs gets a new version, or a reviewer of an input changes their verdict to request changes, after it was written. Its reviewers are not asked and no verdict is taken until its owner decides - Rewrite with its agent, or Review as is. Nothing reruns by itself.
audience: operator
tags:
  [
    on hold,
    hold,
    held,
    document on hold,
    input changed,
    rewrite,
    rewrite with agent,
    rerun,
    review as is,
    rewriting,
    document_on_hold,
    document_not_on_hold,
    send_threads_to_agent rewrite,
    clear_input_change,
    verdict changed,
    stageFrom,
    which version counts,
    review a new version while the critique is written,
    out of date,
  ]
appliesTo: ">=0.12.0"
group: Documents and review
---

# On hold: a document whose input changed after it was written

A document is often written from others: a Critique from a Directions overview, for example. When one of those inputs changes after the document was written, the document under review no longer matches what it was written from. Wardby then puts it **on hold** until its owner decides what to do. Nothing is rerun by itself.

## When a document is put on hold

A document **in review** is on hold when, after it was written, one of its inputs changed as below. A routed document sent back by one reviewer while others still owe a verdict (it reads **In review · 1 of 3 verdicts in**) counts as in review here too. It is on hold when, after it was written, one of its inputs:

- got a new version (the version it was written from is older than the input's current one), or
- had a reviewer change their verdict on the version it was written from to **request changes**, having approved that version before.

A change the other way (request changes to approve) never holds anything: it stays a late item under **Comments on inputs** (see [Late verdict notes](late-notes.md)). A late note with an unchanged verdict does not hold anything either. An approved, declined, replaced or carried document never goes on hold. Nor does a document whose work is parked, stopped or marked done (see [Park, stop and complete work](park-and-stop-work.md)): stopping it clears the hold, its **Rewrite** and **Review as is**, and its owner's item under **Waiting for me**; reopening the work brings the hold back if its input is still changed. An input that was carried into a later stage still takes its reviewers' verdict changes, so a reviewer who approved it and then requests changes puts the documents written from it on hold the same way (see [Stage close](close-stage.md#changing-your-verdict-on-a-carried-stage)).

Its inputs are the ones its **Comments on inputs** lists ([Comments on a document's inputs](input-comments.md)): its set's Inputs rail, or, for a document in no set, the documents it links to. "Written" means when the agent run that wrote its newest agent-written version started (so an input that changed while the agent was working counts), or when the document was made. An agent that finishes and submits a document after its input changed puts it straight on hold.

## What it looks like

- Its state reads **On hold · input changed** everywhere (the page, the work index rows, `list_work`, `get_document`), with one sentence at the top of the page, for example `On hold: Directions overview changed after this was written (v2 → v3).`, `On hold: <reviewer> changed their verdict on Directions overview to request changes after this was written.`, or both joined in one sentence; with three or more inputs, `On hold: 3 inputs changed after this was written.` When the input's new version is itself still in review it adds `Directions overview v3 is still in review.` Titles of inputs you cannot read are not shown.
- The hold is the only notice on the page: late notes and late verdict changes stay listed under **Comments on inputs** and in its count, without their own notice. **Input changed** and **Dismiss flag** are not shown on a document in review that is on hold: **Review as is** takes their place.
- Its reviewers are not asked: it leaves their **Waiting for me**, and in place of the verdict buttons they read `On hold until <owner> rewrites it or sends it to review as is. Nothing for you to do yet.` A verdict over MCP is refused with [`document_on_hold`](errors/document-on-hold.md). Verdicts already given stay recorded. A share-link guest reads `On hold until its owner rewrites it or sends it to review as is. Nothing for you to do yet.`, with no input titles or names, and no verdict buttons.
- **Force approve** and **Reject** are refused (`document_on_hold`) and not offered, for everyone but the document's owner. The owner keeps **Force approve** as a deliberate override: its confirm says `This is on hold because Directions overview changed. Approving now hands the old version on.` While its agent rewrites it, nobody can force approve or reject it.
- The input's own page shows the hold too, at the end of its status line in the top bar and on its Review tab: `Critique: On hold · input changed · waiting for <owner>` (`· waiting for you` to the owner), or `Critique: Being rewritten` while its agent rewrites it (earlier wording `Critique: With <agent> · rewriting`), so the input never reads as only waiting on its reviewers. Only people who can read the held document see it; `get_document` and `review_document` give the same line in `reviewText`.
- Before a reviewer of the input changes an approval, the warning under the verdict buttons adds `<document> will be put on hold for <owner>.` After the change, the reviewer's line on the input (and in `get_document`'s and `review_document`'s `reviewText`) reads, while that hold lasts, `Too late for the run already started. <document> is on hold for <owner>, who will see your change.`

## Reviewing a new version while the next stage uses an older one

A reviewer asked about a new version of the input (say Directions overview v2) while the next stage is being written, or was written, from another version is told on the input's Review tab, above the verdict buttons, which version that stage uses, that it does not wait for this review, and what a verdict on the new version changes. `get_document` and `review_document` give the same line in `reviewText`, and `stageFrom` (`fromVersion`, `status`: `writing`, `held`, `rewriting` or `written`) in their result. For example:

- `Critique is being written from v1, not this v2: it does not wait for your review. Once it's in review it goes on hold for its owner, who decides whether it is rewritten from v2.`
- `Critique was written from v1, not this v2: it does not wait for your review. It is on hold for <owner>, who decides whether it is rewritten from v2; until then an approval here starts nothing new.`
- `Critique is being rewritten from this v2 now: it does not wait for your review. If you request changes and a newer version follows, Critique goes on hold again for <owner>.` (or, once written, `Critique was written from this v2 without waiting for your review. …`)

Only reviewers of the input see it, while the input is in review or sent back, and only for a document they can read (before the stage exists, it is named "the next stage").

## The owner decides

Only the document's owner is asked, on **Waiting for me**: `Critique is on hold: Directions overview changed. Rewrite it, or send it to review as is?` (it counts in the top line). Other people with write access see the same two actions on the document's Review tab. Each action is confirmed in place first.

- **Rewrite it** sends the document's agent one fixed comment naming what changed (input titles, versions and links) together with the verdict changes (each brought in as its late item, with the reviewer's note), in one run, through the same path, permissions, hourly limit and budget as any send to the agent. The confirm says `A new version of the Critique is written from Directions overview v3. It counts against the Loop budget group. Verdicts on v1 stay, marked "older version".` (the agent's budget group, or `its budget` when it has none). History records `<name> asked loop-critic to rewrite it.` While it runs, the document reads **Being rewritten** (earlier wording **With _agent_ · rewriting**) and nothing is asked. Its new version ends the hold and goes to review as usual. A run that ends without a new version puts it back **On hold**, adding `<agent> stopped without a new version.` While the document is on hold, any **Send to _agent_** (from Comments on inputs or its own comments) is the rewrite: one run, carrying what you selected.
- When it has no agent (or no agent you may send to), the action is absent and the card says who can act: `Ask <owner> to rewrite it, or edit it yourself.` (to its owner: `No agent can rewrite it. Edit it yourself, or send it to review as is.`). A design is never rewritten by its agent: the card says `Its agent can't rewrite a design.` and then the same choice.
- **Review as is** confirms `Reviewers are asked again about v1 as it is. Verdicts already given still count.` and ends the hold: verdicts already given still count, reviewers without one are asked again, and if every verdict is in the review completes as usual. History records `<name> sent it to review as is (Directions overview v3).`, naming each input at the version it was sent on as against. A later change to an input holds it again.

A person's own edit of the document does **not** end a hold: a hand edit keeps what it was written from. Use **Review as is** after editing it yourself.

## No chain reactions

A rewritten document has a new version, so the documents written from it go on hold in turn, for their own owners. Nothing reruns automatically, and a hold never starts an agent. While a document is on hold (or being rewritten), an approval of its input does not start that input's router again for another copy of it: the input's Routing log reads `<document> is on hold; its owner decides.`

## Over MCP

- `get_document`, `review_document`: `state.label` is `On hold · input changed` (or `Being rewritten`; earlier wording `With <agent> · rewriting`) and `reviewText` starts with the sentence. `hold` gives `inputs` (`inputDocumentId`, `from`, `to`), `verdictChanges` (`inputDocumentId`, `lateItemId`), `rewriting`, `canRewrite` and `canReviewAsIs`.
- `review_document` on a held document, or `choose_plan_option` choosing a held option: [`document_on_hold`](errors/document-on-hold.md) (409).
- `send_threads_to_agent` with `rewrite: true` (no thread needed) is **Rewrite**; refused with [`document_not_on_hold`](errors/document-not-on-hold.md) when it is not on hold. A second ask while the rewrite runs (or at the same moment as the first, from another person or the web) returns that run with `alreadyRewriting: true`: one run is started.
- `clear_input_change` is **Review as is**.
- `list_work` (waiting tab): `summary.held`, your documents on hold (`documentId`, `pagePath`, `agent`, `canRewrite`, `version`, `hold`; the row's line, `heldText`, and titles are in `titlesText`).

## Related

- [Late verdict notes](late-notes.md)
- [Comments on a document's inputs](input-comments.md)
- [Document review states and transitions](document-states.md)
- [Flags and Resume stage](resume-stage.md)
- [Work index](work-index.md)
