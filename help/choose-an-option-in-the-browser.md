---
id: choose-an-option-in-the-browser
title: Choose between options in a plan or set in the browser - Choose this option, Pick, Reject and the set rail
summary: Pick one option of a plan or a set and reject the others in one step, reject a document on its own, and read the set rail.
audience: operator
tags:
  [
    documents,
    designs,
    review,
    choose this option,
    pick an option,
    pick a layout,
    alternatives,
    reject,
    set rail,
    out of the plan,
    out of the set,
    inputs,
    browser,
  ]
appliesTo: ">=0.10.0"
group: Documents and review
---

# Choose between options in a set

A [plan](plan-documents.md), or a set made by a native agent, can offer alternatives, such as `option-a/`, `option-b/` and `option-c/`. You approve the one you want and reject the rest. The rules, and the tools that do the same over MCP, are in [Review and approve documents](document-review.md#reject).

## Steps

1. Open the option you want and its **Review** tab, then click **Choose this option**.
2. Or start from the plan: in the rail, click the set's **Pick** button (**Pick an option**, **Pick a layout**) and pick one.
3. Check the list of other documents. The ones named like the chosen option are ticked. Tick or untick any of them.
4. If you like, add a note.
5. Read the sentence under the list. It says exactly what confirming does, and whether the plan is then ready to build.
6. Confirm. The chosen option gets your approval, and each ticked document is rejected.

## What you'll see

| On the page                                                | What it means                                                                               |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **Pick an option**, **Pick a layout**, **Pick wireframes** | A set of alternatives with at least two still open.                                         |
| "You chose wireframes-b. Rejected: wireframes-a."          | The choice is made. The page adds what still waits for approval.                            |
| **Rejected**, struck through, under **Out of the plan**    | A rejected plan document. **Out of the set** for a native agent's set.                      |
| "Coffee Shop Loyalty · 2 of 5 documents approved"          | The set rail's title: the set's name and how many of its documents are approved.            |
| **Done · 4 of 4 done**, **Finished**                       | The set's outcome, as its Work row shows it, once it is other than every document approved. |
| **Parked**, **Stopped**, **Done**                          | A person parked or stopped the work, or marked it done.                                     |

## If it doesn't work

- **Nothing changed**: a choice happens together or not at all. If one document can't be rejected (you can't see it, or it isn't in this plan), nothing changes.
- **A document can't be chosen as an alternative**: in a native agent's set, **Choose this option** rejects only the other alternatives of its group. See [document_choice_not_alternative](errors/document-choice-not-alternative.md).
- **Reject is refused on `plan.md`, or on a document outside a plan or set**: see [document_reject_not_plan_document](errors/document-reject-not-plan-document.md).
- **No Reject on approved work**: on an approved document of a routed set, Reject is offered only until the next stage starts ("Reject is available until <next stage> starts."). After that, reopen it instead.
- **No Reject at all**: parked, stopped or done work offers none (error `work_parked`).

## Details

### Choose this option

- **Choose this option** does the approve and the rejects in one step. You must be one of the chosen option's reviewers.
- The list holds the plan's other documents that are still undecided or approved. The ones named like the chosen option are ticked (`option-b/` and `option-c/` beside `option-a/`). Anything else, such as shared screens, is unticked.
- An already approved option stays as it is.
- The approval and each rejection carry the note "Chose option-a/", followed by your note.
- Your note is kept with the chosen option too, so the agents that read it next, and a review router, see it.
- After a choice, the page says what it rejected and what the plan still waits for.

### Pick, from the plan

- Each set of options in the plan rail has its own **Pick** button: **Pick an option**, or **Pick a layout** for `layout-a/`, `layout-b/`.
- It asks "Which layout should be built?" and lists that set's alternatives. The planner names them `<set>-<letter>-<slug>`.
- Shared parts such as `screens/` are not offered, and other sets are untouched.
- It then shows the same step as **Choose this option**, for the one you pick. After confirming, the rail says what was rejected and what the plan still waits for.
- Each set's button is shown while at least two of its alternatives are still open.

### Reject one document

- The owner, the final approver or a named member reviewer chooses **Reject** in the Review tab, under **Options**, and gives a note, such as "Option B was chosen".
- The line under it reads "Reject: takes this document out of its set; it stays as a read-only record until someone reopens it."
- Reject asks you to confirm first.
- A writer reopens a rejected document for review to bring it back into its set. See [Run a review of your document](manage-a-review-in-the-browser.md#reopen-for-review).

### The set rail

- Every page of a native agent's set shows the same rail, titled by the set's name.
- Each group of alternatives has its own **Pick** button, such as **Pick wireframes**, asking "Which wireframes should be kept?". The set's other documents are under **Documents**.
- There is nothing to build in a native agent's set. A rejected alternative is listed under **Out of the set**.
- Each document's state on the rail is coloured by what it says. Grey is ended work (Stopped, Parked, Removed, Declined), green is Done, blue is waiting on people, and amber is a send-back.

### Inputs on the rail

- Under the set's documents, **Inputs** lists what the set's work was based on, with their review state. See [Review and approve documents](document-review.md#sets-made-by-native-agents) for which documents count.
- An input opened from the rail, or from a link to it in a set document's text, keeps the set's rail. The input is marked under **Inputs**.
- The rail is read-only there: no **Pick**, and approving the input approves only the input.
- The page's address carries the set as `?set=<id>`. On a document the set does not link, or for someone who cannot read the set, it shows no rail.

## Related

- [Review and approve documents](document-review.md)
- [Plan documents](plan-documents.md)
- [Documents from native agents](native-agent-documents.md)
- [Approve or request changes on a document](review-in-the-browser.md)
- [Run a review of your document](manage-a-review-in-the-browser.md)
