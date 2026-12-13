/**
 * The work index's cards and list rows (the Active board, Waiting for me, Done): every card and row has the same
 * parts in the same places.
 *
 * - A title link "feature · stage" to the document (just the feature when the two are the same), with a page or
 *   design icon.
 * - The state block: the state model's chip, sentence and marker lines (ui-parts.ts stateBlock), as the server wrote
 *   them. No wording here is about the state.
 * - The issue key chip, and a live `<time>`.
 * - One lead button and the ⋯ menu, always at the end of the card's last line: the lead never moves with text length,
 *   and ⋯ is always last (an empty slot holds its place when it has nothing to list). The lead is Open to review
 *   where the viewer has review work, else Choose… where they may choose, else nothing. Approve is secondary: in ⋯ on a
 *   card, a second button on a Waiting for me row. ⋯ lists only what the viewer may do.
 *
 * Every server string is set as text (dom.ts h()).
 */
import { append, h } from "./dom.js";
import { icon } from "./icons.js";
import { overflowMenu, type OverflowItem } from "./overflow-menu.js";
import { verdictLabels } from "./review-model.js";
import { openDialog, stateBlock, stateChip, timeEl } from "./ui-parts.js";
import { workErrorMessage, type WorkApi, type WorkRowView } from "./work-api.js";
import { LABEL, projectActions, runProjectAction } from "./work-projects.js";
import {
  approveVersion,
  archiveConfirmText,
  attachDialog,
  detachDialog,
  issueHref,
  navClick,
  statusLine,
  withParam,
  type RowStatus,
  type WorkNav,
} from "./work-rows.js";

export interface CardContext {
  api: WorkApi;
  nav: WorkNav;
  /** Rows' status lines (an Approve's error or lost race), kept across refetches. */
  status: Map<string, RowStatus>;
}

type Doc = WorkRowView["documents"][number];

// ---- the board's lanes ------------------------------------------------------------

export type Lane = "turn" | "others" | "working" | "parked" | "done";

export const LANES: readonly { id: Lane; name: string }[] = [
  { id: "turn", name: "Your turn" },
  { id: "others", name: "Waiting for others" },
  { id: "working", name: "Working" },
  { id: "parked", name: "Parked" },
  { id: "done", name: "Done" },
];

/** How far back the board's Done lane looks. */
export const DONE_LANE_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * The lane a row goes in, decided only by the state model's facts on the row (never by its words), in this order:
 *
 * 1. Done: the stage is done (`state.done`, the Approved tab's rows).
 * 2. Your turn: the row is on the viewer's Waiting for me (`state.tab === "waiting"`), parked or not, so the lane
 *    always matches that count.
 * 3. Parked: the project is parked (the `parked` marker code; a code, never shown).
 * 4. Working: someone is working on it (`state.working`), or nobody holds it (an agent or a router has it next).
 * 5. Waiting for others: a person other than the viewer holds it.
 */
export function laneOf(row: WorkRowView): Lane {
  const s = row.state;
  if (s.done || s.tab === "approved") return "done";
  if (s.tab === "waiting") return "turn";
  if (s.markers.includes("parked")) return "parked";
  if (s.working || s.holder.length === 0) return "working";
  return "others";
}

/**
 * The board's lanes from the Waiting for me rows, the Active rows and the Done rows (the Approved list, kept to the
 * last 14 days by when each was approved). A row seen twice is placed once.
 */
export function boardLanes(
  waiting: readonly WorkRowView[],
  active: readonly WorkRowView[],
  done: readonly WorkRowView[],
  now: number = Date.now(),
): Record<Lane, WorkRowView[]> {
  const lanes: Record<Lane, WorkRowView[]> = { turn: [], others: [], working: [], parked: [], done: [] };
  const seen = new Set<string>();
  for (const r of [...waiting, ...active]) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    lanes[laneOf(r)].push(r);
  }
  for (const r of done) {
    if (seen.has(r.id) || !recentlyDone(r, now)) continue;
    seen.add(r.id);
    lanes.done.push(r);
  }
  return lanes;
}

/** Approved (or, without that date, last changed) within the Done lane's 14 days. */
export function recentlyDone(r: WorkRowView, now: number = Date.now()): boolean {
  const t = Date.parse(r.approvedAt ?? r.updatedAt);
  return Number.isFinite(t) && now - t < DONE_LANE_MS;
}

/** A lane's count as its header says it: "3", or "4 · last 14 days" for Done. */
export function laneCount(lane: Lane, n: number): string {
  return lane === "done" ? `${n} · last 14 days` : String(n);
}

// ---- Waiting for me's groups ------------------------------------------------------

export type WaitingOrder = "oldest" | "newest";
export const ORDER_KEY = "wardby.work.waitingOrder";

/** The remembered order (localStorage: per browser); oldest wait first when none is kept or storage is blocked. */
export function readOrder(storage: () => Storage = () => localStorage): WaitingOrder {
  try {
    return storage().getItem(ORDER_KEY) === "newest" ? "newest" : "oldest";
  } catch {
    return "oldest";
  }
}

export function writeOrder(order: WaitingOrder, storage: () => Storage = () => localStorage): void {
  try {
    storage().setItem(ORDER_KEY, order);
  } catch {
    /* no storage: the order is not remembered */
  }
}

export interface WaitingGroup {
  id: "blocking" | "only" | "coming";
  name: string;
  note: string;
  /** Coming to you is not counted: nothing is asked of the viewer yet. */
  counted: boolean;
  rows: WorkRowView[];
}

/**
 * Waiting for me in three groups: Others wait on you (`state.blocking`), Only you (the rest of the Waiting for me
 * rows), and the uncounted Coming to you (Active rows with `state.comingToYou`). Each in the chosen order: by when the
 * viewer was asked (Coming to you: by last change).
 */
export function waitingGroups(
  waiting: readonly WorkRowView[],
  active: readonly WorkRowView[],
  order: WaitingOrder,
): WaitingGroup[] {
  const at = (r: WorkRowView) => Date.parse(r.askedAt ?? r.updatedAt) || 0;
  const sort = (rows: WorkRowView[]) =>
    rows.sort((a, b) => (order === "oldest" ? at(a) - at(b) : at(b) - at(a)) || a.id.localeCompare(b.id));
  const mine = new Set(waiting.map((r) => r.id));
  return [
    {
      id: "blocking",
      name: "Others wait on you",
      note: "the next step starts when you act",
      counted: true,
      rows: sort(waiting.filter((r) => r.state.blocking)),
    },
    {
      id: "only",
      name: "Only you",
      note: "nothing else waits on these yet",
      counted: true,
      rows: sort(waiting.filter((r) => !r.state.blocking)),
    },
    {
      id: "coming",
      name: "Coming to you",
      note: "not counted: nothing to do yet",
      counted: false,
      rows: sort(active.filter((r) => r.state.comingToYou && !mine.has(r.id))),
    },
  ];
}

// ---- the parts --------------------------------------------------------------------

/** "feature · stage": the row's title and its stage's label; the stage is left out when it says the same. */
export function titleParts(row: WorkRowView): { feature: string; stage: string | null } {
  const stage = row.state.words.stage.trim();
  return { feature: row.title, stage: stage && stage !== row.title ? stage : null };
}

const key = (row: WorkRowView) => (control: string) => ({ focusKey: `row:${row.id}:${control}` });

/** The title link to the row's first document, with its page or design icon. */
export function titleLink(row: WorkRowView): HTMLElement {
  const first = row.documents[0];
  const { feature, stage } = titleParts(row);
  const parts = [
    icon(first?.kind === "design" ? "design" : "page"),
    h("strong", { class: "card-feature" }, feature),
    stage ? h("span", { class: "card-stage" }, `· ${stage}`) : null,
  ];
  if (!first) return h("span", { class: "card-link" }, ...parts);
  return h(
    "a",
    {
      class: "card-link",
      attrs: { href: first.pagePath, title: stage ? `${feature} · ${stage}` : feature },
      data: key(row)("open"),
    },
    ...parts,
  );
}

/** The issue key chip, to the issue view. */
function issueChip(row: WorkRowView, nav: WorkNav): HTMLElement | null {
  if (!row.issue) return null;
  const href = issueHref(row.issue);
  return h(
    "a",
    {
      class: "w-issue key-chip",
      attrs: { href, ...(row.issue.title ? { title: row.issue.title } : {}) },
      data: key(row)("issue"),
      onClick: navClick(nav, href),
    },
    row.issue.key,
  );
}

/** The row's time: "waiting …" once the viewer was asked, "started …" while an agent works, else its last change. */
export function rowTime(row: WorkRowView, lane?: Lane): HTMLTimeElement {
  if (row.askedAt && (lane === "turn" || lane === undefined) && row.state.tab === "waiting")
    return timeEl(row.askedAt, { lead: "waiting" });
  if (row.working && row.working.status !== "failed") return timeEl(row.working.startedAt, { lead: "started" });
  if (lane === "done" && row.approvedAt) return timeEl(row.approvedAt);
  return timeEl(row.updatedAt);
}

/**
 * The lead button: Choose… where the viewer may make an open choice (an options stage's options can also be open to
 * review, but the choice is the ask), else Open to review where they have review work, else none. Review work is a
 * verdict the viewer may still give (canApprove), or another review action while the work waits on them; finished
 * work and work waiting on others have none, though an owner may still reject there (from the page itself).
 */
export function leadAction(row: WorkRowView): HTMLElement | null {
  // Where the server says the choice is made (an options stage's overview, which compares every option).
  const choice = row.chooseHref;
  const reviewWork = (d: WorkRowView["documents"][number]) =>
    !row.state.done && (d.canApprove || (d.canOpenReview && row.state.tab === "waiting"));
  // The viewer's own verdict first (the document Approve would approve), then any other document to review.
  const review = choice
    ? undefined
    : (row.documents.find((d) => reviewWork(d) && d.canApprove) ?? row.documents.find(reviewWork));
  if (review)
    return h(
      "a",
      {
        class: "pill primary with-icon w-lead",
        attrs: { href: withParam(review.pagePath, "tab", "review") },
        data: key(row)(`review-${review.id}`),
      },
      icon("reviewers"),
      "Open to review",
    );
  if (choice)
    return h(
      "a",
      {
        class: "pill primary with-icon w-lead",
        attrs: { href: choice },
        data: key(row)("choose"),
      },
      icon("choose"),
      "Choose…",
    );
  return null;
}

/** Archive…: a dialog that says what leaves the index; on success the page refreshes. */
function archiveDialog(row: WorkRowView, ctx: CardContext): void {
  const ids = row.archiveIds;
  void openDialog({
    title: `Archive ${row.title}?`,
    what: [archiveConfirmText(ids.length)],
    primary: {
      label: "Archive",
      run: async () => {
        for (const id of ids) await ctx.api.archive(id);
      },
    },
    errorText: workErrorMessage,
    // Some may have archived before a refusal: show what is left either way.
    onClosed: () => ctx.nav.refresh(),
  });
}

/** What a card's ⋯ lists for a row (Approve included): the peek (work-peek.ts) offers the same, with the same handlers. */
export function cardMenuItems(
  row: WorkRowView,
  ctx: CardContext,
  show: Parameters<typeof approveVersion>[3],
): OverflowItem[] {
  return moreItems(row, ctx, show, { approve: true, archive: true });
}

/** What ⋯ lists for a row: only what the viewer may do. */
function moreItems(
  row: WorkRowView,
  ctx: CardContext,
  show: Parameters<typeof approveVersion>[3],
  opts: { approve: boolean; archive: boolean },
): OverflowItem[] {
  const items: OverflowItem[] = [];
  const toApprove: Doc | undefined = opts.approve ? row.documents.find((d) => d.canApprove) : undefined;
  if (toApprove)
    items.push({
      label: verdictLabels(toApprove.version).approve,
      key: `approve-${toApprove.id}`,
      icon: "approve",
      onChoose: () => approveVersion(ctx.api, ctx.nav, toApprove, show),
    });
  if (!row.issue)
    items.push({
      label: "Attach to issue…",
      key: "attach",
      icon: "attach",
      onChoose: () => attachDialog(ctx.api, row, () => ctx.nav.refresh()),
    });
  else if (row.issue.workItemId)
    items.push({
      label: "Detach",
      key: "detach",
      icon: "link",
      danger: true,
      onChoose: () => detachDialog(ctx.api, row, () => ctx.nav.refresh()),
    });
  // The project's own actions (the owner's): Park… or Unpark, and Stop…, each with the Projects page's dialog.
  const project = row.project;
  if (project?.canAct) {
    const target = {
      id: project.id,
      name: row.title,
      state: project.parked ? ("parked" as const) : ("open" as const),
      canAct: true,
      strip: { stages: [], done: false, here: null },
    };
    for (const a of projectActions(target).filter((x) => x === "park" || x === "unpark" || x === "stop"))
      items.push({
        label: LABEL[a].label,
        key: `project-${a}`,
        icon: LABEL[a].icon,
        ...(a === "stop" ? { danger: true } : {}),
        onChoose: () =>
          void runProjectAction(
            ctx.api,
            target,
            a,
            () => ctx.nav.refresh(),
            (text) => show({ text }),
          ),
      });
  }
  if (opts.archive && row.canArchive && row.archiveIds.length > 0 && !row.state.done)
    items.push({ label: "Archive…", key: "archive", icon: "archive", onChoose: () => archiveDialog(row, ctx) });
  return items;
}

/** The lead and ⋯ (or the empty slot that keeps ⋯'s place), in fixed places. */
function actionsOf(
  row: WorkRowView,
  ctx: CardContext,
  show: Parameters<typeof approveVersion>[3],
  opts: { secondApprove: boolean },
): HTMLElement {
  const lead = leadAction(row);
  const approveDoc = opts.secondApprove ? row.documents.find((d) => d.canApprove) : undefined;
  let second: HTMLButtonElement | null = null;
  if (approveDoc) {
    const btn: HTMLButtonElement = h(
      "button",
      {
        type: "button",
        class: "pill neutral with-icon w-approve",
        data: key(row)(`approve-${approveDoc.id}`),
        onClick: () => approveVersion(ctx.api, ctx.nav, approveDoc, show, btn),
      },
      icon("approve"),
      verdictLabels(approveDoc.version).approve,
    );
    second = btn;
  }
  const menu = overflowMenu({
    label: `More actions for ${row.title}`,
    focusKey: `row:${row.id}:more`,
    items: moreItems(row, ctx, show, { approve: !opts.secondApprove, archive: true }),
  });
  return h(
    "span",
    { class: "card-actions" },
    lead,
    second,
    menu ?? h("span", { class: "w-more-slot", aria: { hidden: "true" } }),
  );
}

/** One card on the board (or in the Done and Gone quiet lists). */
export function renderCard(row: WorkRowView, ctx: CardContext, lane?: Lane): HTMLElement {
  const { el: status, show } = statusLine(row, ctx.status, key(row));
  const failed = row.working?.status === "failed";
  return h(
    "article",
    {
      class: `w-card${lane ? ` lane-${lane}` : ""}`,
      attrs: { tabindex: "0" },
      data: { rowId: row.id, ...key(row)("card") },
    },
    h("div", { class: "card-title" }, titleLink(row)),
    stateBlock(row.state.words, row.state.code, { failed }),
    h(
      "div",
      { class: "card-foot" },
      rowTime(row, lane),
      issueChip(row, ctx.nav),
      actionsOf(row, ctx, show, { secondApprove: false }),
    ),
    status,
  );
}

/** Cards as a list. */
export function renderCards(rows: readonly WorkRowView[], ctx: CardContext, lane?: Lane): HTMLUListElement {
  return h("ul", { class: "card-list" }, ...rows.map((r) => h("li", {}, renderCard(r, ctx, lane))));
}

/** The board: five lanes, each with its name and count. */
export function renderBoard(lanes: Record<Lane, WorkRowView[]>, ctx: CardContext): HTMLElement {
  return h(
    "div",
    { class: "board" },
    ...LANES.map((l) => {
      const rows = lanes[l.id];
      const headId = `lane-${l.id}-h`;
      return h(
        "section",
        { class: `lane lane-${l.id}`, aria: { labelledby: headId } },
        h(
          "h2",
          { class: "lane-head", attrs: { id: headId } },
          h("span", { class: "lane-dot", aria: { hidden: "true" } }),
          h("span", { class: "lane-name" }, l.name),
          h("span", { class: "lane-count" }, laneCount(l.id, rows.length)),
        ),
        rows.length
          ? renderCards(rows, ctx, l.id)
          : h("p", { class: "lane-empty muted" }, l.id === "turn" ? "Nothing waits on you." : "Nothing here."),
      );
    }),
  );
}

/** A group of rows in a list or a card grid: its name and note (none for a view with one group). */
export interface RowGroup {
  id: string;
  name: string | null;
  note: string | null;
  rows: WorkRowView[];
  /** The board lane the rows come from (their time words and colours), when any. */
  lane?: Lane;
  /** Show an empty group with "None." (Waiting for me's Only you). */
  keepEmpty?: boolean;
  /** Approve as a second button beside Open to review (Waiting for me). */
  secondApprove?: boolean;
}

/** One list row: Work, the detail line, State (the label, markers included), the time, Action. */
function listRow(row: WorkRowView, ctx: CardContext, g: RowGroup): HTMLTableRowElement {
  const { el: status, show } = statusLine(row, ctx.status, key(row));
  const failed = row.working?.status === "failed";
  const w = row.state.words;
  return h(
    "tr",
    { class: `wl-row wl-${g.id}`, attrs: { tabindex: "0" }, data: { rowId: row.id, ...key(row)("card") } },
    h("td", { class: "wl-work" }, titleLink(row), issueChip(row, ctx.nav)),
    h("td", { class: "wl-ask" }, w.sentence ? h("span", { class: "st-sentence" }, w.sentence) : null, status),
    h("td", { class: "wl-state" }, stateChip(w.headline, row.state.code, { failed })),
    h("td", { class: "wl-time" }, rowTime(row, g.lane)),
    h("td", { class: "wl-act" }, actionsOf(row, ctx, show, { secondApprove: g.secondApprove === true })),
  );
}

/** Rows as a table: one row group per group, each with its name and note; `columns` names the five columns. */
export function renderRowTable(
  groups: readonly RowGroup[],
  ctx: CardContext,
  opts: { caption: string; columns: readonly string[] },
): HTMLElement {
  const table = h(
    "table",
    { class: "wl-table" },
    h("caption", { class: "visually-hidden" }, opts.caption),
    h("thead", {}, h("tr", {}, ...opts.columns.map((c) => h("th", { attrs: { scope: "col" } }, c)))),
  );
  for (const g of groups) {
    if (g.rows.length === 0 && !g.keepEmpty) continue;
    const body = h("tbody", { class: `wl-group wl-group-${g.id}` });
    if (g.name)
      append(
        body,
        h(
          "tr",
          { class: "wl-group-head" },
          h(
            "th",
            { attrs: { colspan: "5", scope: "rowgroup" } },
            h("span", { class: "wl-group-name" }, g.name),
            g.note ? h("span", { class: "wl-group-note muted" }, g.note) : null,
          ),
        ),
      );
    if (g.rows.length === 0)
      append(body, h("tr", {}, h("td", { class: "muted wl-empty", attrs: { colspan: "5" } }, "None.")));
    for (const r of g.rows) append(body, listRow(r, ctx, g));
    append(table, body);
  }
  return h("div", { class: "wl-wrap" }, table);
}

/** Rows as cards in a grid, one section per group with its name and note. */
export function renderCardGrid(groups: readonly RowGroup[], ctx: CardContext): HTMLElement {
  return h(
    "div",
    { class: "card-groups" },
    ...groups
      .filter((g) => g.rows.length > 0 || g.keepEmpty)
      .map((g) => {
        const headId = `cg-${g.id}-h`;
        return h(
          "section",
          { class: `card-group card-group-${g.id}`, aria: g.name ? { labelledby: headId } : {} },
          g.name
            ? h(
                "h2",
                { class: "card-group-head", attrs: { id: headId } },
                h("span", { class: "card-group-name" }, g.name),
                g.note ? h("span", { class: "card-group-note muted" }, g.note) : null,
              )
            : null,
          g.rows.length
            ? h("ul", { class: "card-list card-grid" }, ...g.rows.map((r) => h("li", {}, renderCard(r, ctx, g.lane))))
            : h("p", { class: "lane-empty muted" }, "None."),
        );
      }),
  );
}

// ---- Waiting for me as a board: what you are asked to do (columns) by group (rows) ----------------------------

/** The board's columns: what the viewer is asked to do. (Spot checks come with gate tiers, not in this view yet.) */
export type WaitColumn = "review" | "choose" | "decide";
export const WAIT_COLUMNS: readonly { id: WaitColumn; name: string }[] = [
  { id: "review", name: "Review" },
  { id: "choose", name: "Choose" },
  { id: "decide", name: "Send or decide" },
];

/**
 * The column a Waiting for me row goes in, from the state model's code only: choosing an option is Choose; a verdict
 * owed (in review), or a document coming to the viewer to review, is Review; the rest (changes asked, a failed run, a
 * draft to send) is the owner's to send or decide.
 */
export function waitColumnOf(row: WorkRowView, groupId: WaitingGroup["id"]): WaitColumn {
  if (row.state.code === "choosing") return "choose";
  if (row.state.code === "in_review" || groupId === "coming") return "review";
  return "decide";
}

/**
 * Waiting for me as cards: a header row of columns with their counts (Coming to you is not counted), then each group
 * as a row across the columns. Under 900px of its own width it is one column, each cell named.
 */
export function renderWaitingBoard(groups: readonly WaitingGroup[], ctx: CardContext): HTMLElement {
  const shown = groups.filter((g) => g.rows.length > 0 || g.id === "only");
  const counted = groups.filter((g) => g.id !== "coming").flatMap((g) => g.rows.map((r) => waitColumnOf(r, g.id)));
  return h(
    "div",
    { class: "wb-wrap" },
    h(
      "div",
      { class: "wb" },
      h(
        "div",
        { class: "wb-cols", aria: { hidden: "true" } },
        ...WAIT_COLUMNS.map((c) =>
          h(
            "div",
            { class: `wb-col-head wb-${c.id}` },
            h("span", { class: "lane-dot" }),
            h("span", { class: "lane-name" }, c.name),
            h("span", { class: "lane-count" }, String(counted.filter((x) => x === c.id).length)),
          ),
        ),
      ),
      ...shown.map((g) => {
        const headId = `wb-${g.id}-h`;
        const lane = g.id === "coming" ? ("working" as const) : undefined;
        return h(
          "section",
          { class: `wb-group wb-group-${g.id}`, aria: { labelledby: headId } },
          h(
            "h2",
            { class: "card-group-head", attrs: { id: headId } },
            h("span", { class: "card-group-name" }, g.name),
            h("span", { class: "card-group-note muted" }, `${g.rows.length} · ${g.note}`),
          ),
          g.rows.length === 0
            ? h("p", { class: "lane-empty muted" }, "None.")
            : h(
                "div",
                { class: "wb-row" },
                ...WAIT_COLUMNS.map((c) => {
                  const rows = g.rows.filter((r) => waitColumnOf(r, g.id) === c.id);
                  return h(
                    "div",
                    { class: `wb-cell wb-${c.id}`, data: { column: c.id } },
                    rows.length ? h("span", { class: "wb-cell-name muted" }, c.name) : null,
                    rows.length
                      ? h(
                          "ul",
                          { class: "card-list", aria: { label: `${c.name}: ${g.name}` } },
                          ...rows.map((r) => h("li", {}, renderCard(r, ctx, lane))),
                        )
                      : null,
                  );
                }),
              ),
        );
      }),
    ),
  );
}

/** Waiting for me's groups as row groups: each with its count and note; Coming to you is timed as work. */
export function waitingRowGroups(groups: readonly WaitingGroup[]): RowGroup[] {
  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    note: `${g.rows.length} · ${g.note}`,
    rows: g.rows,
    keepEmpty: g.id === "only",
    secondApprove: g.id !== "coming",
    ...(g.id === "coming" ? { lane: "working" as const } : {}),
  }));
}

/** The board's lanes as row groups, in lane order, each with its count. */
export function laneRowGroups(lanes: Record<Lane, WorkRowView[]>): RowGroup[] {
  return LANES.map((l) => ({
    id: l.id,
    name: l.name,
    note: laneCount(l.id, lanes[l.id].length),
    rows: lanes[l.id],
    lane: l.id,
    keepEmpty: l.id === "turn",
  }));
}

export const WAITING_COLUMNS = ["Work", "What you are asked", "State", "Waiting", "Action"] as const;
export const ROW_COLUMNS = ["Work", "Where it stands", "State", "Changed", "Action"] as const;

/** Waiting for me as a table: one row group per group, each with its name, count and note. */
export function renderWaitingList(groups: readonly WaitingGroup[], ctx: CardContext): HTMLElement {
  return renderRowTable(waitingRowGroups(groups), ctx, { caption: "Waiting for me", columns: WAITING_COLUMNS });
}
