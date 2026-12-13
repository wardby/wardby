/**
 * The Work page's peek: a side panel at the right edge of the page that shows one card's row without leaving it.
 * Every Work view (Waiting for me, Active, Done; cards or list) opens it the same way (work-index.ts wires it):
 *
 * - A click on a card's or list row's body (not on its title link, ⋯, or any other link or button in it) opens it;
 *   so does Space on the focused card (Enter opens the card's page). Clicking another card switches it.
 * - A bar (Peek, the issue key, Close), then the row's title (to its document page) with its first document's
 *   version, who wrote it and when; its state words exactly as the card has them; who has it; each document's
 *   reviewers with their chips; its documents with their own chips; and the card's lead and the actions its ⋯ lists
 *   (work-cards.ts leadAction and cardMenuItems, with the same handlers).
 * - Escape or Close closes it, and focus goes back to the card.
 *
 * The row's words come with the row; the version, writer and reviewers come from /web/api/work/peek
 * (core/work/peek.ts) when the peek opens. Every string is set as text (dom.ts h()); every state word and chip is the
 * server's (states/words.ts, documents/reviewer-chip.ts).
 */
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { iconButton, stateChip, timeEl, toneOf, type Tone } from "./ui-parts.js";
import type { PeekDocumentView, WorkRowView } from "./work-api.js";
import { cardMenuItems, leadAction, titleParts, type CardContext } from "./work-cards.js";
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

type Reviewer = PeekDocumentView["reviewers"][number];

/** A reviewer's chip colour: a verdict still owed stands out, a current verdict is its own colour, an old one muted. */
function reviewerTone(r: Reviewer): Tone {
  if (r.verdict === "none") return "changes";
  if (!r.current) return "end";
  return r.verdict === "approved" ? "ok" : "changes";
}

/** The peek's details: loading, failed, or the row's readable documents (core/work/peek.ts). */
export type PeekDetails = PeekDocumentView[] | "loading" | "error";

/** The peek's heading id (one peek on the page at a time). */
export const PEEK_TITLE_ID = "peek-title";

/** The reviewers section: each document's reviewers (under its title when the row has more than one). */
function reviewersSection(details: PeekDetails): HTMLElement | null {
  const head = h("h3", { class: "peek-sub" }, "Reviewers");
  const section = (...body: (HTMLElement | null)[]) =>
    h("section", { class: "peek-section peek-reviewers", aria: { label: "Reviewers" } }, head, ...body);
  if (details === "loading") return section(h("p", { class: "peek-note muted" }, "Loading…"));
  if (details === "error") return section(h("p", { class: "peek-note muted" }, "Reviewers can't be shown right now."));
  const asked = details.filter((d) => d.reviewers.length > 0);
  if (asked.length === 0) return null;
  const many = details.length > 1;
  return section(
    ...asked.flatMap((d) => [
      many ? h("p", { class: "peek-doc-name muted" }, d.title) : null,
      h(
        "ul",
        { class: "peek-people" },
        ...d.reviewers.map((r) =>
          h(
            "li",
            {},
            h("span", { class: "peek-avatar", aria: { hidden: "true" } }, [...r.name][0]?.toUpperCase() ?? "?"),
            h("span", { class: "peek-name" }, r.you ? `${r.name} (you)` : r.name),
            h("span", { class: `peek-chip tone-${reviewerTone(r)}` }, r.chip),
          ),
        ),
      ),
    ]),
  );
}

/** The peek panel for one row; `onClose` runs on Close (the page also closes it on Escape). */
export function renderPeek(
  row: WorkRowView,
  ctx: CardContext,
  opts: { onClose: () => void; details?: PeekDetails },
): HTMLElement {
  const details = opts.details ?? "loading";
  const k = (control: string) => ({ focusKey: `peek:${row.id}:${control}` });
  const first = row.documents[0];
  const firstBox = Array.isArray(details) && first ? details.find((d) => d.id === first.id) : undefined;
  const { feature, stage } = titleParts(row);
  const titleWords = [h("strong", {}, feature), stage ? h("span", { class: "card-stage" }, ` · ${stage}`) : null];
  const { el: status, show } = statusLine(row, ctx.status, k);
  const holder = holderText(row.state.holder, row.state.working);
  const words = row.state.words;
  const failed = row.working?.status === "failed";
  // The card's lead, with a focus key of its own (the card's would pull focus back to the card on a redraw).
  const lead = leadAction(row);
  if (lead) {
    lead.dataset.focusKey = `peek:${row.id}:lead`;
    lead.setAttribute("aria-label", lead.textContent ?? "");
  }
  const items = cardMenuItems(row, ctx, show);
  const close = iconButton("Close peek", "reject", opts.onClose, { iconOnly: true, class: "peek-close" });
  close.dataset.focusKey = "peek:close";
  return h(
    "aside",
    { class: "peek", aria: { labelledby: PEEK_TITLE_ID }, data: { peekRow: row.id } },
    h(
      "div",
      { class: "peek-bar" },
      h("span", { class: "peek-label" }, "Peek"),
      row.issue ? h("span", { class: "peek-key key-chip" }, row.issue.key) : null,
      close,
    ),
    h(
      "div",
      { class: "peek-body" },
      h(
        "div",
        { class: "peek-head" },
        h(
          "h2",
          { class: "peek-title", attrs: { id: PEEK_TITLE_ID, tabindex: "-1" }, data: { focusKey: "peek:title" } },
          first
            ? h("a", { attrs: { href: first.pagePath }, data: k("open") }, ...titleWords)
            : h("span", {}, ...titleWords),
        ),
        firstBox
          ? h("p", { class: "peek-meta muted" }, `v${firstBox.version} by ${firstBox.by} · `, timeEl(firstBox.at))
          : null,
      ),
      h(
        "div",
        { class: "peek-state" },
        h("strong", { class: `peek-headline tone-${toneOf(row.state.code, { failed })}` }, words.headline),
        words.sentence ? h("span", { class: `st-sentence${failed ? " tone-bad" : ""}` }, words.sentence) : null,
        holder ? h("span", { class: "peek-holder muted" }, `With ${holder}`) : null,
      ),
      reviewersSection(details),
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
      lead || items.length
        ? h(
            "div",
            { class: "peek-actions" },
            lead,
            // Each with its ⋯ item's icon (the card's own), beside its words.
            ...items.map((it) =>
              h(
                "button",
                {
                  type: "button",
                  class: `peek-btn with-icon${it.danger ? " tonal-bad" : ""}`,
                  aria: { label: it.label },
                  data: { focusKey: `peek:${row.id}:${it.key}` },
                  onClick: it.onChoose,
                },
                it.icon ? icon(it.icon) : null,
                it.label,
              ),
            ),
          )
        : null,
      status,
    ),
  );
}
