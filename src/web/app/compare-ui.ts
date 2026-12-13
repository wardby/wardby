/**
 * The options stage's compare page (the design's "Options stage: compare and Choose"): every option of the stage on a
 * card, side by side or one at a time, each with Open in full and Choose …; choosing asks first in a small dialog that
 * says the pick becomes the stage's choice and the others read Not chosen. Nothing is rejected. On an option's own page
 * (`only`) it opens straight on that question. A full-page layer (overlay.ts): Escape closes the question, then the
 * page. Every name and state word is set as text (dom.ts); the state words come from the server and words.ts.
 *
 * A design option's card shows its first board as Overview draws it (overview.ts): a sandboxed frame (no script, form,
 * popup or navigation) loading the option's own preview URL, drawn at the board's width and scaled to the card. The
 * sandbox keeps allow-same-origin only because some embedded browsers refuse an opaque-origin frame (as diagrams.ts
 * found); with no allow-scripts nothing can use it, and the preview's own policy (`sandbox; default-src 'none'`)
 * runs it opaque and script-free regardless. The URL, not `srcdoc`: a srcdoc frame takes the framing page's policy, which on a document page blocks
 * the board's inline styles; the preview URL carries its own sandboxed policy (web/api.ts getBoardPreview).
 */
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { openOverlay } from "./overlay.js";

export interface ChooseOption {
  id: string;
  title: string;
  kind: "document" | "design";
  versionNumber?: number;
  /** Its state words from the server (states/words.ts documentListWords). */
  stateWords: string;
  pagePath: string;
  /** The set bar's compare card (plans/option-cards.ts); absent when the server sent none. */
  card?: {
    by: string | null;
    openComments: number;
    excerpt: string | null;
    /** A design's first board (name, drawn width); null when it has none. */
    board: { name: string; width: number } | null;
  };
}

export interface ChooseInput {
  /** The stage's headline from the server. */
  headline: string;
  options: ChooseOption[];
  /** The word every other option reads once one is chosen (words.ts documentWords "not_chosen"). */
  notChosen: string;
  /** On an option's own page: open on the question for this option, with no cards. */
  only?: string;
  /** Where a design option's first-board preview loads from. Absent: no previews. */
  previewSrc?(option: ChooseOption): string;
  /** Makes the choice; a rejection leaves the question open with its message. */
  onChoose(option: ChooseOption, note: string | undefined): Promise<void>;
  /** The page closed without a choice (Escape, Close, or Cancel on an option's own page). */
  onClose(): void;
}

export interface ChooseView {
  dispose(): void;
}

/** "A", "A and B", "A, B and C". */
function listOf(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function commentsText(n: number): string {
  if (n === 0) return "No open comments";
  return n === 1 ? "1 open comment" : `${n} open comments`;
}

export function openChoose(root: HTMLElement, input: ChooseInput): ChooseView {
  const s = {
    view: "side" as "side" | "one",
    index: 0,
    asking: input.only ?? null,
    note: "",
    busy: false,
    error: "",
  };
  let lastFocus: HTMLElement | null = null;
  const resizers: ResizeObserver[] = [];

  const close = () => {
    overlay.dispose();
    lastFocus?.focus();
    input.onClose();
  };
  const cancelAsk = () => {
    if (input.only !== undefined) return close();
    s.asking = null;
    s.error = "";
    render();
    lastFocus?.focus();
  };
  // On an option's own page the layer is only the question over that page (`only`): no page of its own behind it.
  const overlay = openOverlay(
    root,
    { className: input.only !== undefined ? "choose only" : "choose", label: "Choose an option" },
    () => (s.asking !== null && input.only === undefined ? cancelAsk() : close()),
  );
  const onKey = (e: KeyboardEvent) => {
    if (s.view !== "one" || s.asking !== null) return;
    if (e.key === "ArrowRight") step(1);
    else if (e.key === "ArrowLeft") step(-1);
  };
  document.addEventListener("keydown", onKey, true);
  const step = (by: number) => {
    const next = Math.min(input.options.length - 1, Math.max(0, s.index + by));
    if (next === s.index) return;
    s.index = next;
    render();
    const again = overlay.el.querySelector<HTMLButtonElement>(`.cmp-pager [data-step="${by > 0 ? "next" : "prev"}"]`);
    if (again && !again.disabled) again.focus();
  };

  /** The board drawn at its own width and scaled to fit the card's preview area as the card resizes. */
  const preview = (o: ChooseOption, board: { name: string; width: number }, src: string): HTMLElement => {
    const frame = h("iframe", { class: "cmp-frame", title: `${board.name} of ${o.title} (preview)` });
    frame.setAttribute("sandbox", "allow-same-origin");
    frame.setAttribute("tabindex", "-1");
    frame.setAttribute("loading", "lazy");
    frame.src = src;
    frame.style.width = `${board.width}px`;
    const box = h("div", { class: "cmp-preview" }, frame);
    const fit = () => {
      const scale = box.clientWidth > 0 ? box.clientWidth / board.width : 1;
      frame.style.transform = `scale(${scale})`;
      frame.style.height = `${Math.ceil(box.clientHeight / scale)}px`;
    };
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(fit);
      ro.observe(box);
      resizers.push(ro);
    }
    queueMicrotask(fit);
    return box;
  };

  const card = (o: ChooseOption): HTMLElement => {
    const c = o.card;
    const board = o.kind === "design" && input.previewSrc ? (c?.board ?? null) : null;
    const excerpt =
      c?.excerpt ??
      (o.kind === "design"
        ? "A design. Open it in full to see its boards."
        : "No opening paragraph. Open it in full to read it.");
    const meta = [o.versionNumber ? `v${o.versionNumber}` : null, c?.by ? `by ${c.by}` : null]
      .filter(Boolean)
      .join(" · ");
    const choose = h(
      "button",
      {
        type: "button",
        class: "cmp-choose",
        aria: { label: `Choose ${o.title}…` },
        onClick: (e) => {
          lastFocus = e.currentTarget as HTMLElement;
          s.asking = o.id;
          s.error = "";
          render();
        },
      },
      "Choose",
    );
    return h(
      "article",
      { class: "cmp-card", aria: { label: o.title } },
      board && input.previewSrc
        ? preview(o, board, input.previewSrc(o))
        : h("p", { class: c?.excerpt ? "cmp-excerpt" : "cmp-excerpt muted" }, excerpt),
      h(
        "div",
        { class: "cmp-body" },
        h("div", { class: "cmp-head" }, h("h3", {}, o.title), meta ? h("span", { class: "muted" }, meta) : null),
        h("span", { class: "cmp-state" }, o.stateWords),
        c ? h("span", { class: "muted" }, commentsText(c.openComments)) : null,
        h(
          "div",
          { class: "cmp-actions" },
          h("a", { class: "cmp-open", attrs: { href: o.pagePath } }, "Open in full"),
          choose,
        ),
      ),
    );
  };

  const question = (o: ChooseOption): HTMLElement => {
    const others = input.options.filter((x) => x.id !== o.id).map((x) => x.title);
    const note = h("textarea", {
      attrs: { rows: "2" },
      aria: { label: "Note (optional), kept with the choice" },
      onInput: () => {
        s.note = note.value;
      },
    });
    note.value = s.note;
    const go = h(
      "button",
      {
        type: "button",
        class: "primary",
        onClick: () => {
          if (s.busy) return;
          s.busy = true;
          s.error = "";
          render();
          input.onChoose(o, s.note.trim() ? s.note.trim() : undefined).then(
            () => {
              overlay.dispose();
              document.removeEventListener("keydown", onKey, true);
            },
            (err: unknown) => {
              s.busy = false;
              s.error = err instanceof Error ? err.message : String(err);
              render();
            },
          );
        },
      },
      icon("choose"),
      `Choose ${o.title}`,
    );
    go.disabled = s.busy;
    const dialog = h(
      "div",
      { class: "cmp-confirm", role: "dialog", aria: { modal: "true", labelledby: "cmp-confirm-title" } },
      h("h3", { attrs: { id: "cmp-confirm-title" } }, `Choose ${o.title}?`),
      h("p", {}, `${o.title} becomes this stage's choice.`),
      others.length > 0
        ? h(
            "p",
            {},
            `${listOf(others)} stay in the set and read `,
            h("strong", {}, input.notChosen),
            ". Nothing is rejected.",
          )
        : null,
      h("label", { class: "cmp-note" }, h("span", { class: "muted" }, "Note (optional), kept with the choice"), note),
      s.error ? h("p", { class: "error", role: "alert" }, s.error) : null,
      h(
        "div",
        { class: "rv-actions" },
        h("button", { type: "button", class: "neutral", onClick: cancelAsk }, "Cancel"),
        go,
      ),
    );
    queueMicrotask(() => {
      if (dialog.isConnected && !s.busy && document.activeElement !== note) go.focus();
    });
    return dialog;
  };

  const render = () => {
    for (const ro of resizers.splice(0)) ro.disconnect();
    const el = overlay.el;
    const asked = s.asking === null ? null : (input.options.find((o) => o.id === s.asking) ?? null);
    if (input.only !== undefined) {
      el.replaceChildren(h("div", { class: "cmp-scrim" }));
      if (asked) el.append(question(asked));
      return;
    }
    const toggle = (view: "side" | "one", label: string) =>
      h(
        "button",
        {
          type: "button",
          aria: { pressed: String(s.view === view) },
          data: { view },
          onClick: () => {
            s.view = view;
            render();
            overlay.el.querySelector<HTMLElement>(`.cmp-views [data-view="${view}"]`)?.focus();
          },
        },
        label,
      );
    const n = input.options.length;
    const shown = s.view === "side" ? input.options : input.options.slice(s.index, s.index + 1);
    const pager =
      s.view === "one"
        ? h(
            "div",
            { class: "cmp-pager" },
            h(
              "button",
              { type: "button", data: { step: "prev" }, disabled: s.index === 0, onClick: () => step(-1) },
              "Previous",
            ),
            h("span", { class: "muted", aria: { live: "polite" } }, `${s.index + 1} of ${n}`),
            h(
              "button",
              { type: "button", data: { step: "next" }, disabled: s.index === n - 1, onClick: () => step(1) },
              "Next",
            ),
          )
        : null;
    el.replaceChildren(
      h(
        "header",
        { class: "cmp-bar" },
        h("div", { class: "cmp-title" }, h("h2", {}, "Choose an option"), h("p", { class: "muted" }, input.headline)),
        h(
          "div",
          { class: "cmp-views", role: "group", aria: { label: "Show as" } },
          toggle("side", "Side by side"),
          toggle("one", "One at a time"),
        ),
        h("button", { type: "button", class: "neutral", onClick: close }, "Close"),
      ),
      h(
        "div",
        { class: `cmp-main${s.view === "one" ? " one" : ""}` },
        pager,
        h(
          "div",
          { class: input.options.some((o) => o.kind === "design") ? "cmp-grid designs" : "cmp-grid" },
          ...shown.map(card),
        ),
      ),
    );
    if (asked) el.append(h("div", { class: "cmp-scrim" }), question(asked));
  };

  const dispose = overlay.dispose.bind(overlay);
  overlay.dispose = () => {
    for (const ro of resizers.splice(0)) ro.disconnect();
    document.removeEventListener("keydown", onKey, true);
    dispose();
  };
  render();
  return { dispose: () => overlay.dispose() };
}
