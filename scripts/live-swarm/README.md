# Live editing swarm tests

Contributor tooling for live co-editing of designs, Markdown documents and plan-set pages. Six people in real
(headless) browsers edit at random for a few minutes while an "agent" publishes versions; afterwards every page, the
live copy and the saved version are checked against each other. Not part of `npm test`: it needs a running server, a
database and Playwright browsers.

## Scripts

| Script                  | npm script                                  | What it does                                                            |
| ----------------------- | ------------------------------------------- | ----------------------------------------------------------------------- |
| `swarm-setup.ts`        | `swarm:live:setup`                          | Fresh coffee design, six people with write access and sessions.         |
| `swarm.ts`              | `swarm:live`                                | The design swarm.                                                       |
| `doc-swarm-setup.ts`    | `swarm:live:docs:setup`                     | Fresh Markdown document (a small plan), six people with write access.   |
| `doc-swarm.ts`          | `swarm:live:docs`                           | The document swarm.                                                     |
| `switch-setup.ts`       | `swarm:live:switch:setup`                   | A plan set: two Markdown documents and two designs, six people.         |
| `switch-swarm.ts`       | `swarm:live:switch`                         | The page-switch swarm (timings and stress).                             |
| `review-swarm-setup.ts` | `swarm:live:review:setup`                   | A Markdown document in a routed set, its input, six people, a reviewer. |
| `review-swarm.ts`       | `swarm:live:review`                         | Review actions (finish, submit, approve, reopen) during live editing.   |
| `work-swarm-setup.ts`   | `swarm:live:work:setup`                     | An issue with four staged sets, waiting and failed work, six people.    |
| `work-swarm.ts`         | `swarm:live:work`                           | The work pages (issue view and index) under racing actions.             |
| `marker-recheck.ts`     | `swarm:live:recheck -- <result.json>...`    | Strict re-check of every typed marker against the database.             |
| `pair-box.ts`           | `npx tsx --conditions=wardby-source <file>` | Pairs double-click the same text box and type at once.                  |
| `dblclick-probe.ts`     | same                                        | One person double-clicks a text element right after arriving.           |
| `undo-split-repro.ts`   | same                                        | One person types and undoes while another is idle or typing.            |
| `ctx.ts`, `subseq.ts`   | same                                        | Helpers for lost markers (see "Reading the results").                   |
| `config.ts`             | -                                           | Shared settings and helpers (target guard, exit code).                  |

Run each setup again before each swarm run: every run needs a fresh document (or plan set).

## How to run

1. A built checkout: `npm run build` (the server serves `dist/web-assets`), and Playwright's Chromium installed
   (`npx playwright install chromium`).
2. A separate local database with all migrations applied. Do not point the swarm at a database you care about: it
   creates documents, principals and sessions.

   ```sh
   docker exec local-postgres-1 psql -U wardby -d wardby -c "CREATE DATABASE <swarm-db>;"
   DATABASE_URL=postgresql://wardby:wardby@localhost:55432/<swarm-db> npm run prisma:migrate
   ```

3. Start the server from the checkout (self-hosted sign-in) on the port you will use as `SWARM_BASE`:

   ```sh
   DATABASE_URL=<url> MCP_TRANSPORT=http MCP_HTTP_BIND=127.0.0.1:<port> MCP_CANONICAL_URI=http://localhost:<port>/mcp AUTH_AUDIENCE=http://localhost:<port>/mcp AUTH_PROVIDER=self-hosted node dist/cli.js serve
   ```

   The server also loads the checkout's `.env` files, so integrations configured there (Slack notifications, for
   example) are live during the run. Use a checkout without them, or turn them off, so the swarm's activity reaches
   no real channel.

4. Run a setup, then its swarm, with the same environment:

   ```sh
   export DATABASE_URL=<url> SWARM_BASE=http://localhost:<port> SWARM_OWNER=owner@example.test
   npm run swarm:live:setup
   SWARM_SECONDS=180 npm run swarm:live
   ```

   Open the printed design (`<SWARM_BASE>/d/<id>`) to watch. Documents: `swarm:live:docs:setup` then
   `swarm:live:docs`. Page switches: `swarm:live:switch:setup` then `swarm:live:switch`. Review actions:
   `swarm:live:review:setup` then `swarm:live:review`. Work pages: `swarm:live:work:setup` then `swarm:live:work`.

5. Drop the database when you are done.

Stop the server while running `npm test`: together they can use up Postgres connections.

### Environment

| Variable        | Default                  | Meaning                                                                           |
| --------------- | ------------------------ | --------------------------------------------------------------------------------- |
| `DATABASE_URL`  | from your environment    | The swarm database (the scripts read and write it directly).                      |
| `SWARM_BASE`    | `http://localhost:3430`  | The server under test, for every script.                                          |
| `SWARM_OUT`     | `scripts/live-swarm/out` | Where sessions and results go (created mode 700; the default folder is ignored).  |
| `SWARM_OWNER`   | required by the setups   | Sign-in name that owns the documents (created if missing).                        |
| `SWARM_SECONDS` | 180; switch swarm 120    | Run length in seconds (switch swarm: counted after everyone has joined).          |
| `SWARM_HOT`     | off                      | `1` = overlap mode, see below.                                                    |
| `SWARM_BR`      | off                      | `1` (setups) = line breaks in text boxes, test data only.                         |
| `SWARM_DELETES` | off                      | `1` (design swarm) = people also delete text.                                     |
| `SWITCH_JOIN`   | `normal`                 | Switch swarm: `normal`, `slow` or `fail`, see below.                              |
| `PAIR_ROUNDS`   | 40                       | `pair-box.ts` rounds.                                                             |
| `TRIES`, `PRE`  | 12, 0                    | `dblclick-probe.ts` tries, and ms to wait before the double-click.                |
| `ROUNDS`        | 6                        | `undo-split-repro.ts` rounds.                                                     |
| `SWARM_I_KNOW`  | off                      | `1` = allow a database without `swarm` in its name, or a server off this machine. |

The setups and swarms refuse to start unless the database name contains `swarm` and `SWARM_BASE` is on this machine,
because they create people, grants, sessions and versions. `SWARM_I_KNOW=1` overrides this. The swarms (and
`pair-box.ts`) exit with code 1 when they find lost or duplicated text or other problems, and 0 on a clean run.

**The output folder holds browser session cookies** (`swarm.json`, `doc-swarm.json`, `switch.json`,
`review-swarm.json`, `work-swarm.json`). Keep it private,
never commit or share it, and delete it when you are done. The session files are written mode 600.

## Design swarm

`swarm-setup.ts` makes a fresh copy of the coffee design (the fixture in `src/core/documents/boards/fixtures/coffee`)
and six people (`swarm1..6@example.test`) with write access, and writes their browser sessions to `swarm.json`.

`swarm.ts` runs the swarm. Each person loops: switch boards, select, type a marker (`S3x12`) at the end of a text box,
keyboard undo, duplicate an element, change a style (Typography font size / colour), add a class. An agent publishes a
new paragraph at 25 %, 50 %, 75 % of the run (every other one from an older version, to exercise the older-base merge).

A **recorder** (one extra connection) logs every deletion from a text box, element removed from a container and text
box replaced whole, on the swarm's clock; for each lost marker it prints the deletion that took it and what everyone
was doing around then.

Checks at the end (after 20 s quiet): each page's canvas text and structure/classes = the live copy; pages on the same
board show the same CSS (differing rules printed); saved version = live copy; no element in two places; everything
inside an `<svg>` is `svg-in`; markers on their own board only; typed markers kept (a marker split by someone typing
at the same spot at the same moment counts as kept, "interleaved"); page errors and reloads.

Results: `swarm-result.json` (summary, every typed marker, structural actions, recorder events).

**Hot mode** (`SWARM_HOT=1`, e.g. `SWARM_SECONDS=300`): everyone works on the first four text elements of Home (and
About), so changes overlap far more; this is what surfaces rare losses.

## Document swarm

`doc-swarm-setup.ts` makes a fresh Markdown document and gives the six people write access (`doc-swarm.json`).
`doc-swarm.ts` runs the swarm: type a marker (`D3x12`) at the end of or inside a paragraph, heading or list item,
sometimes on a new line; bold a word; keyboard undo; comment on a word (select, the Comment bubble, Cmd/Ctrl+Enter).
The agent publishes at 25/50/75 % (every other one from an older version). `SWARM_HOT=1` = everyone in the first three
blocks.

Checks: each editor = the live copy (other people's caret labels left out), saved version = live copy, markers kept,
every open comment's words still there, page errors and reloads. `doc-swarm-result.json` holds the recorder's
deletions.

## Page switches

Measures and stresses moving between the pages of one plan set (a page must not paint empty while it waits for the
live join, before the editor draws).

- `switch-setup.ts` makes a plan set (a planner agent `swarm-page-switch-planner` owned by `SWARM_OWNER`; created if
  missing) with two Markdown documents and two coffee designs, and gives `swarm1..6@example.test` write access to all
  four, each with a browser session (`<SWARM_OUT>/switch.json`, mode 600). Run it again before each swarm run.
- `switch-swarm.ts` runs the swarm for `SWARM_SECONDS` (counted after everyone has joined). Each person loops: follow
  a plan-rail chip to another page of the set (real navigation, so the cross-document view transition runs), sometimes
  Back/Forward; on the new page an init script samples every animation frame (page clock, from navigation start): when
  the page's `.title` shows its title, when the start of its content shows (Markdown: first paragraph; design: Home's
  heading inside the canvas iframe), when the editor is ready (`.ProseMirror[contenteditable=true]`; GrapesJS canvas
  loaded with content), and every frame `#app` was empty. Paint timing gives first paint (FP) and FCP. Then, 0-300 ms
  after the editor is ready (a third of the time at once), it types a marker (`P3x12`) at the end of a block (designs:
  double-click a text element on the current board, as `swarm.ts` does) and waits for a saving page to finish.
- Designs: after the double-click it waits up to 1500 ms for editing to start (`summary.designDoubleClick.editMs`),
  skips only if it never starts (`skipWhy`), and checks the marker is in the double-clicked element (canvas right
  after, and the live copy's node of that id). The element is pinned by its id, never by position (`skipWhy` tells
  "started editing in another element" from "element gone"). Back/Forward stay within each person's own history.
- `SWITCH_JOIN`: `normal`; `slow` = Playwright `routeWebSocket` on `/d/live/` passes everything through but holds the
  server's messages for 1-3 s (random per page); `fail` = closes the live WebSocket at once, so pages fall back to
  saving versions (six people saving the same pages then conflict: those markers count as `lostRefusedSave`).
- Checks after 20 s quiet: each marker kept exactly once on its own page (and board), nowhere else; no original block
  doubled or missing (each original paragraph / heading / list item / board element counted by its start); live
  boards not doubled; saved version = live copy; each page's editor/canvas = live copy (not in `fail`); every page
  reached an editor within 15 s (`stuck` otherwise); final pages show an editor; page errors and reloads.
- Results: `<SWARM_OUT>/switch-result-<mode>.json`: `summary.byKind.{document,design}` has median/p95 of FP, server
  response start, FCP-FP, title-FP, content-FP, editor-FP, blank frames after FP (and pages with any), stuck pages,
  markers typed/kept/lost/duplicated/skipped (a design element that would not take the caret in time); `navs` and
  `typed` hold every navigation and marker.
- A "blank frame" is a sample with `#app` empty (no text, no canvas iframe) at or after one frame (17 ms) before FP.
  A negative title-FP means the title was already in the DOM in the frame before the first paint.

## Review actions

`review-swarm-setup.ts` makes a Markdown document in a set with a review router (its model names no real model, so a
run the router is told to start fails at once), an input document it links to, six people with write access
(`rs-swarm1..6@example.test`), a reviewer (`rs-reviewer@example.test`) and a session for `SWARM_OWNER`
(`<SWARM_OUT>/review-swarm.json`, with each actor's CSRF value: keep it private).

`review-swarm.ts` has the six people type markers (`R3x12`) while the owner and the reviewer act through the web API
the page uses (session cookie, Origin and CSRF value), spaced through the run: Mark finished, the owner's new version
(the editor's save path), Submit for review, Request changes, Approve, Reopen for review, then an agent's new version of
the input. Before the input step everyone stops typing until no version has been saved for 5 s (this
keeps the input's new version from racing a save, so the timing of the chip is measured cleanly).

Checks: every page follows each step (banner, and editable or read-only) with its latency; people's versions leave a
finished document finished and the owner's makes it a draft; a verdict on an older version is retried; after Approve
every page is read-only within 15 s, a marker typed on a read-only page (`L3x12`) shows nowhere, and no version is saved
while approved; the approved version never changes; Reopen's version is a copy of it and every page is editable again
within 15 s; the Input changed chip shows on every open page (if not, the pages are reloaded to see whether a loaded
page shows it) and one person's Dismiss flag clears it everywhere; at the end each editor = the live copy = the last
saved version, every marker typed is kept, and no page errors, reloads or 5xx. `beforeLock` counts the markers typed
before the lock that are in the approved version and those saved only after the reopen. A page whose editor differs
from the live copy is listed under `diverged` with the markers only it or only the live copy has. Results:
`review-swarm-result.json`.

## Work pages

`work-swarm-setup.ts` makes an issue (a Jira-shaped work item; no tracker is called) with four sets linked to it under
a router whose `loopStages` name the sets' stages, four documents each (two of each set waiting for one person's
review), a failed run on one set (Run failed, Resume stage) and a document whose input has a newer version (Input
changed). Six people (`ws-swarm1..6@example.test`) get write access to every document and execute on the agents
(`<SWARM_OUT>/work-swarm.json`).

`work-swarm.ts` puts four people on the issue view and one each on the index's Active and Waiting for me tabs. Each
loops at random: Park… / Stop… (with a reason) or Unpark / Reopen; Pin / Unpin (issue view) up to and past the limit;
expand or collapse a row; Approve (Waiting for me); open a row's ⋯ menu, or the Input changed popover, and hold it for
2.5 s; focus a row's toggle from the keyboard and hold it for 2.5 s. Spaced through the run, two people press Resume
stage at once, and one person approves a waiting document while another stops its set.

Checks: the pins on the issue, sampled from the database every 200 ms, never pass the limit; no row ever shows Parked
and Stopped at once; a double Resume never leaves two runs going at once (a run started here fails at once, so a
second start after the first ended is counted, not failed: see `resumeRaces`); Approve against Stop leaves the
document as the answer said; after 15 s quiet, one more pin change on a quiet page must reach the other issue pages
within 10 s; then each set's state, flags and pins on every live page = a freshly loaded issue view = the database
(index tabs: a stopped set is off them, flags match); focus never leaves a held control (when the held row leaves an index tab, focus moving to the next row or the tab counts as kept); no page errors, reloads or
5xx. How often a live redraw happened during a hold, and how often it closed the open menu or popover, is recorded in
`counts`, not failed. Results: `work-swarm-result.json`.

## Other checks

- `marker-recheck.ts <result.json>...`: strict re-check of every typed marker against the database (exact match, or an
  exact merge with another person's marker typed within 5 s on the same page); prints LOST ones. Takes the switch
  swarm's `switch-result-<mode>.json`, the design swarm's `swarm-result.json` and the document swarm's
  `doc-swarm-result.json` (undone markers may be gone). Pass full paths, e.g. `npm run swarm:live:recheck --
"$SWARM_OUT"/switch-result-normal.json`.
- `pair-box.ts`: pairs of people on one design double-click the same text box within 0-200 ms and type a marker each
  (`PAIR_ROUNDS`, 40); then exact / merged-with-partner / lost and duplicates against the live copy. Needs a
  `switch-setup.ts` plan set (`SWARM_BR=1` on the setup for boxes with line breaks). Result: `pair-box-result.json`.
- `dblclick-probe.ts`: one person arrives at a design through the rail, double-clicks a text element (pinned by id) as
  soon as the canvas shows, and polls up to 3 s for editing; `TRIES` (12), `PRE` (ms to wait first). Needs a
  `switch-setup.ts` plan set.
- `undo-split-repro.ts`: A types a word at the end of the first paragraph and presses Ctrl/Cmd+Z once, while B is idle
  (control) or typing elsewhere at the same time; prints what the undo left. Needs `doc-swarm-setup.ts`.
- `subseq.ts <result.json> <documentId>`: re-checks lost markers for interleaving against a design's live copy (the
  result file is looked up in `SWARM_OUT`).
- `ctx.ts <documentId> <board> <markers...>`: prints the text around markers in a design's live copy.

Run the single-purpose scripts with `npx tsx --conditions=wardby-source scripts/live-swarm/<file>.ts`, with the same
environment as above.

## Reading the results

- `problems: 0` and `lost: []` is a clean run. `interleaved` counts markers split by same-spot typing (all characters
  kept; same as documents and Google Docs).
- A board nobody opened has no live copy; its markers (and agent paragraphs) are only in the saved versions.
- For a lost marker, the recorder lines show the deletion; `subseq.ts` and `ctx.ts` (above) dig further.
- `marker-recheck.ts` is stricter than the swarm's own "interleaved" test, which is loose (characters in order within
  a short window) and can count a lost marker as kept; run it on every result you rely on.
