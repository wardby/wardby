---
id: project-view-in-the-browser
title: Follow a project on the Work page - issue view, progress strip, Needs you bar, Status, Pinned, shared name and breadcrumbs
summary: Open one issue's or project's work to see its stages on a progress strip, what needs you, its status pages and pins, and who is working on it now.
audience: operator
tags:
  [
    work index,
    projects,
    issue view,
    project view,
    progress strip,
    needs you,
    status page,
    pinned,
    shared name,
    name prefix,
    agent working,
    breadcrumbs,
    child tickets,
    browser,
  ]
appliesTo: ">=0.12.0"
group: Work and projects
---

# Follow a project's progress

A project is one issue's work (a Jira ticket or GitHub issue). Work with no issue is a project too, named after its first set. Its view shows every stage, what needs you and who is working on it now. How work joins a project, and the tools that do the same over MCP, are in [The work index](work-index.md).

## Steps

1. On the Work page, open the **Projects** tab and click a project. Or search for an issue key, such as `PROJ-123` or `owner/repo#12`.
2. Read the **Needs you** bar at the top, if there is one. Each line links to its set.
3. Read the **progress strip**: one stage per set, with **Current** on the stage the work is at now. That stage's card below says **Current** too, after its state, so the strip and the list match.
4. Click a stage to scroll to its set and open it.
5. Read the **Status** cards and the **Pinned** documents.
6. To set the whole issue aside, use its **Park…** or **Stop…** button.

## What you'll see

| On the strip | Means                        |
| ------------ | ---------------------------- |
| `✓`          | Done                         |
| `●`          | In progress                  |
| `◐`          | Partly done                  |
| `○`          | Not started                  |
| `‖`          | Parked                       |
| `■`          | Stopped                      |
| **Current**  | The stage the work is at now |

**Current** shows only while the project is open. A done or stopped stage is never Current; a parked or overdue one still is. Once the project has ended, no stage is Current.

## If it doesn't work

- **The project can't be found**: see [work_not_found](errors/work-not-found.md).
- **The issue's Park…, Stop…, Unpark or Reopen are missing or refused**: they need write access to every set and document linked to the issue. See [work_parked](errors/work-parked.md) and [Park and stop work](park-and-stop-work.md).
- **A set is missing from its issue**: an issue you detached from a set is never brought back automatically. See [The work index](work-index.md#put-work-on-an-issue).

## Details

### Addresses

- `/d/?issue=jira:PROJ-123` or `/d/?issue=github:owner/repo#12` shows one issue's work: its documents and sets in order, and the progress strip.
- Work with no issue opens at `/d/?work=<setId>`.
- Child tickets roll up under their parent: a parent is a project even when the work is only on its children.

### Stage labels

- A set whose router gave it a stage label ("Design") is titled and named on the strip by that label, with the set name beside it. The strip follows the router's stage order. See [Stage labels for sets (loopStages)](loop-stages.md).
- On the other tabs the row reads "<set name> · <stage>": the feature first, the set name without a trailing repeat of the stage, and the stage muted. For example "card-on-file-checkout · Build" for `card-on-file-checkout-build`.
- Its tooltip keeps the full set name.
- On every tab, the ▸ toggle beside a row's title, named by the full title, shows the set's documents.

### The Needs you bar

- When something on the project needs you, the page opens with a **Needs you** bar: one line per item, such as **Review Checkout UI build notes (Build · 9 days)** or **Run failed in Build → Resume stage**.
- Each line is a link that scrolls to its set and opens it. It shows at most 5, then "and N more".
- On your first visit, the sets with your work and the current stage start open, and Done sets start closed. After that the page remembers what you opened.

### Status and Pinned

- A **Status** section shows one card per readable status page: its title, then the first 1,200 characters as text (without a first line that repeats the title), who wrote it, `v<n>`, `updated <age>` and **Open**.
- Then **Pinned**: each pin's kind icon and title, badge, who pinned it and the note, with a filled, pressed pin at its right end that unpins it.
- Each document in an expanded row has the same pin button at its right end, for people with write access. It is an outline pin (**Pin**), or a filled, pressed pin (**Unpin**) when the document is already pinned.
- See [Pinned documents and status pages](pinned-documents.md).

### Park or stop the issue

- The issue has its own **Park…** / **Stop…** buttons and **Reopen project**. Parking it parks every set linked to it. Once the project has ended, **Reopen project** in the title row is its only reopen: its stage rows offer none.
- They need write access to every set and document linked to the issue, as the server requires.
- The issue view always shows the issue's reason, redacted against the agent of every set and document linked to it.

### Shared name

- When several titles on the issue view start with the same words, the page shows those words once, as a muted **Shared name** line under the **Work** heading. The rows, Status cards and pins leave them out.
- For example, sets `expense-hub-first-visit-epic` and `expense-hub-first-visit-design`, or a document called "Expense Hub first visit prototype".
- Words match ignoring case and the separators space, `-`, `_`, `.`, `:` and `/`.
- The prefix is at least two words. At least two titles, and at least half of all of them, must share it. A title that would be left empty, or does not start with it, shows in full.
- The line is left out when the shared words are the page's own title. The **Needs you** bar drops them too.
- The full title stays the link's tooltip and accessible name. Only the display changes: the stored names, the index tabs and the MCP tools are untouched.

### Who is working now

- A row shows a **working** marker while a run is live: the step and minutes (`Being written · 5 min`; earlier wording `<agent> working · 5 min`), `Starting` before it begins, or `the last run failed`. The agent is named only in the Routing details. It carries no run content.
- A set's document pages also show a bar, `Being written · started 5 min ago`, while one of its agents runs.
- In the minute after the last verdict the bar reads `The next step starts in about a minute`; while its router decides, `Choosing what starts next…`. While the agent the router started writes the next stage, `<agent> is writing the next stage · started 3 min ago`, the same words as Work.
- Once that next stage is written the bar goes away, and **Moved on to <title> →** links to it.

### Breadcrumbs on a document

- On a document or design page, breadcrumbs link back to the project and set. A guest sees only the title. On a phone the crumbs fold into one line.
- The crumbs always name the document's own stage, even when you open it from a later stage's Inputs (an overview reached back from its Critique reads "… / Directions", not "… / Critique"). A document in no stage, such as a brief, takes the trail of the stage you opened it from.
- When the crumbs start with the same words, those words are cut from the left of the later crumbs ("…design" under "Expense hub first visit"). So the part that differs shows, and the trail looks the same on every document of the project.
- A cut crumb keeps that part even when the bar is narrow (never just "…"). **Work** is never shortened, and each crumb's tooltip is its whole name.
- The stage's crumb always shows the full stage name: on a narrow bar the project crumb before it gives way first, and the stage name wraps rather than being cut.
- Under the top bar, one status row holds who is working now, **Moved on to <title> →** (or, with no next stage, how the work ended) and **Based on:**. They wrap there in full instead of being cut beside the title.

## Related

- [The work index](work-index.md)
- [Find work that is waiting for you](work-index-in-the-browser.md)
- [Read a row on the Work page](work-rows-in-the-browser.md)
- [Pinned documents and status pages](pinned-documents.md)
- [Stage labels for sets](loop-stages.md)
