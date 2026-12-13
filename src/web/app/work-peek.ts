/**
 * The Work page's peek: a side panel beside the board or list that shows one card's row without leaving the page.
 * Every Work view (Waiting for me, Active, Done; cards or list) opens it the same way (work-index.ts wires it):
 *
 * - A click on a card's or list row's body (not on its title link, ⋯, or any other link or button in it) opens it;
 *   so does Enter or Space on the focused card. Clicking another card switches it.
 * - It shows the row's title (to its document page), its state chip and detail line exactly as the card has them,
 *   who has it, its documents with their own chips, and the actions the card's ⋯ lists (work-cards.ts
 *   cardMenuItems, with the same handlers).
 * - Escape or Close closes it, and focus goes back to the card.
 *
 * Only the row's own data is shown, all set as text (dom.ts h()); every state word is the server's (states/words.ts).
 */
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { iconButton, stateBlock, stateChip } from "./ui-parts.js";
import type { WorkRowView } from "./work-api.js";
import { cardMenuItems, titleParts, type CardContext } from "./work-cards.js";
import { statusLine } from "./work-rows.js";
import { holderText } from "./work-strip.js";

/** What a click inside a card may hit without opening the peek: its own controls. */
const CONTROLS = "a, button, input, select, textarea, label, summary, [role='menu'], [role='menuitem']";

/**
 * The card or list row a click (or key) at `target` opens the peek for, or null: a click on a control in it (the
 * title link, ⋯ and its menu, a button, a link) does that control's own thing.
 */
export function peekTarget(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const card = target.closest<HTMLElement>("[data-row-id]");
  if (!card) return null;
  const control = target.closest(CONTROLS);
  if (control && card.contains(control)) return null;
  return card;
}

/** A document's state as the stage code whose colour its chip takes (a colour only; the words are the server's). */
const DOC_TONE: Record<WorkRowView["documents"][number]["state"], string> = {
  draft: "being_written",
  in_review: "in_review",
  changes_requested: "changes_asked",
  approved: "approved",
  rejected: "ended",
  archived: "ended",
};

/** The peek's heading id (one peek on the page at a time). */
export const PEEK_TITLE_ID = "peek-title";

/** The peek panel for one row; `onClose` runs on Close (the page also closes it on Escape). */
export function renderPeek(row: WorkRowView, ctx: CardContext, opts: { onClose: () => void }): HTMLElement {
  const k = (control: string) => ({ focusKey: `peek:${row.id}:${control}` });
  const first = row.documents[0];
  const { feature, stage } = titleParts(row);
  const titleWords = [h("strong", {}, feature), stage ? h("span", { class: "card-stage" }, ` · ${stage}`) : null];
  const { el: status, show } = statusLine(row, ctx.status, k);
  const holder = holderText(row.state.holder, row.state.working);
  const items = cardMenuItems(row, ctx, show);
  return h(
    "aside",
    { class: "peek", aria: { labelledby: PEEK_TITLE_ID }, data: { peekRow: row.id } },
    h(
      "div",
      { class: "peek-head" },
      h(
        "h2",
        { class: "peek-title", attrs: { id: PEEK_TITLE_ID, tabindex: "-1" }, data: { focusKey: "peek:title" } },
        first
          ? h(
              "a",
              { attrs: { href: first.pagePath }, data: k("open") },
              icon(first.kind === "design" ? "design" : "page"),
              ...titleWords,
            )
          : h("span", {}, icon("page"), ...titleWords),
      ),
      h(
        "button",
        { type: "button", class: "peek-close", data: { focusKey: "peek:close" }, onClick: opts.onClose },
        "Close",
      ),
    ),
    stateBlock(row.state.words, row.state.code, { failed: row.working?.status === "failed" }),
    holder ? h("p", { class: "peek-holder muted" }, `With ${holder}`) : null,
    row.documents.length
      ? h(
          "section",
          { class: "peek-section", aria: { label: "Documents" } },
          h("h3", { class: "peek-sub" }, "Documents"),
          h(
            "ul",
            { class: "peek-docs" },
            ...row.documents.map((d) =>
              h(
                "li",
                {},
                h(
                  "a",
                  { attrs: { href: d.pagePath }, data: k(`doc-${d.id}`) },
                  icon(d.kind === "design" ? "design" : "page"),
                  d.title,
                ),
                stateChip(d.words, DOC_TONE[d.state]),
              ),
            ),
          ),
        )
      : null,
    items.length
      ? h(
          "section",
          { class: "peek-section", aria: { label: "Actions" } },
          h("h3", { class: "peek-sub" }, "Actions"),
          h(
            "div",
            { class: "peek-actions" },
            ...items.map((it) => {
              const b = iconButton(it.label, it.icon ?? "more", it.onChoose, { danger: it.danger === true });
              b.dataset.focusKey = `peek:${row.id}:${it.key}`;
              return b;
            }),
          ),
        )
      : null,
    status,
  );
}
