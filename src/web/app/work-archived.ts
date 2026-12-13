/**
 * The Work page's Archived tab (docs/states.md Off the board: Archived): the archived documents the viewer can read,
 * newest archived first, as a table. Each row: the document's page link (a design says so) and version, its set (and
 * whether that whole set is archived), when it was archived, and Unarchive for its owner. An archived document is on
 * no other tab and in no set's card; this is the board's one way back to it.
 *
 * Every server string is set as text (dom.ts h()). An error shows fixed wording per code (workErrorMessage).
 */
import { documentWords } from "../../core/states/words.js";
import { append, h } from "./dom.js";
import { icon } from "./icons.js";
import { timeEl } from "./ui-parts.js";
import { workErrorMessage, type ArchivedRowView, type WorkApi } from "./work-api.js";
import type { WorkNav } from "./work-rows.js";

/** The tab's name and column: the state word (docs/states.md Archived row). */
export const ARCHIVED_WORD = documentWords("archived", null).label;

export interface ArchivedContext {
  api: Pick<WorkApi, "unarchive">;
  nav: WorkNav;
}

/** Unarchive: the button waits while it runs; on success the page refetches; a refusal shows on the row. */
function unarchiveButton(row: ArchivedRowView, ctx: ArchivedContext, error: HTMLElement): HTMLButtonElement {
  const btn: HTMLButtonElement = h(
    "button",
    {
      type: "button",
      class: "pill neutral with-icon",
      aria: { label: `Unarchive ${row.title}` },
      data: { focusKey: `archived:${row.id}:unarchive` },
      onClick: () => {
        btn.disabled = true;
        error.textContent = "";
        error.hidden = true;
        ctx.api.unarchive(row.id).then(
          () => ctx.nav.refresh(),
          (err: unknown) => {
            btn.disabled = false;
            error.textContent = workErrorMessage(err);
            error.hidden = false;
          },
        );
      },
    },
    icon("unarchive"),
    "Unarchive",
  );
  return btn;
}

function archivedRow(row: ArchivedRowView, ctx: ArchivedContext): HTMLTableRowElement {
  const error = h("p", { class: "w-error", role: "alert", hidden: true });
  const meta = row.kind === "design" ? `Design · v${row.version}` : `v${row.version}`;
  return h(
    "tr",
    { class: "wl-row ar-row" },
    h(
      "td",
      { class: "ar-doc" },
      h(
        "a",
        { class: "card-link", attrs: { href: row.pagePath, title: row.title } },
        icon(row.kind === "design" ? "design" : "page"),
        h("strong", { class: "card-feature" }, row.title),
      ),
      " ",
      h("span", { class: "ar-meta muted" }, meta),
    ),
    h(
      "td",
      { class: row.set ? "ar-set" : "ar-set ar-noset" },
      row.set ? h("span", {}, row.set.name) : h("span", { class: "muted" }, "—"),
      row.set?.wholeSetArchived ? " " : null,
      row.set?.wholeSetArchived ? h("span", { class: "ar-whole muted" }, "Whole set archived") : null,
    ),
    h("td", { class: "wl-time" }, timeEl(row.archivedAt, { now: ctx.nav.now() })),
    h("td", { class: "ar-act" }, row.canUnarchive ? unarchiveButton(row, ctx, error) : null, error),
  );
}

/** The archived documents as a table (the list view's look). */
export function renderArchivedTable(rows: readonly ArchivedRowView[], ctx: ArchivedContext): HTMLElement {
  const body = h("tbody", {});
  for (const r of rows) append(body, archivedRow(r, ctx));
  return h(
    "div",
    { class: "wl-wrap" },
    h(
      "table",
      { class: "wl-table ar-table" },
      h("caption", { class: "visually-hidden" }, ARCHIVED_WORD),
      h(
        "thead",
        {},
        h(
          "tr",
          {},
          ...["Document", "Set", ARCHIVED_WORD].map((c) => h("th", { attrs: { scope: "col" } }, c)),
          h("th", { attrs: { scope: "col" } }, h("span", { class: "visually-hidden" }, "Actions")),
        ),
      ),
      body,
    ),
  );
}
