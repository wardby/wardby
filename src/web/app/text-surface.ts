/**
 * The anchoring surface for documents: comments on words in the Tiptap editor.
 * Highlights (editor.ts decorations), the floating 💬 Comment button, the
 * margin badges, ⌘⌥M, and reading and snapping the selection live here; the
 * comment dialog (comments-ui.ts) reaches them only through AnchorSurface.
 */
import type { Editor } from "@tiptap/core";
import { anchorForRange, docText, rangeForAnchor, type TextAnchor } from "./anchors.js";
import { liveComments, type Anchor, type ThreadView } from "./api.js";
import { previewText, stackBadges } from "./comments.js";
import { openViewer } from "./diagram-viewer.js";
import { clear, h, placeAt } from "./dom.js";
import {
  DIAGRAM_COMMENT_EVENT,
  DIAGRAM_VIEW_MOVED_EVENT,
  diagramCardAt,
  diagramShapeEl,
  markDiagramShapes,
  type DiagramCommentDetail,
  type ShapeMarks,
} from "./diagrams.js";
import { getHighlights, setHighlights, type Highlight } from "./editor.js";
import { quoteClipped, type AnchorSurface, type DraftStart } from "./surface.js";

const BADGE_GAP = 24;
/** Shown in the panel when the selection can't be commented on. */
export const SELECT_WORDS = "Select some words to comment on (up to 10,000 characters).";
/** Shown when a diagram's source is over the quote limit: its words can still be commented on. */
export const DIAGRAM_TOO_LONG =
  "This diagram is too long to comment on as a whole. Show its source and select the lines to comment on.";

/**
 * A diagram anchor's name in the threads panel and popover: a whole diagram by its first line, one shape by how its
 * source writes it ("B{Reviewed?}").
 */
export function diagramLabel(anchor: Pick<TextAnchor, "quote" | "node">, max?: number): string {
  if (anchor.node) return `Diagram shape ${quoteClipped(anchor.quote, max)}`;
  return `Diagram ${quoteClipped(anchor.quote.split("\n")[0], max)}`;
}

type Handlers = Parameters<AnchorSurface["connect"]>[0];

/** Live co-editing: comment ranges held as positions in the shared document, so they follow everyone's edits. */
export interface LiveAnchors {
  has(id: string): boolean;
  resolve(id: string): { from: number; to: number } | null;
  store(id: string, from: number, to: number): void;
  /** Positions for a range that are not shared yet (a draft): they follow edits until adopt() shares them. */
  capture(from: number, to: number): unknown;
  resolveCaptured(captured: unknown): { from: number; to: number } | null;
  adopt(id: string, captured: unknown): void;
}

const sameText = (a: TextAnchor, b: TextAnchor) =>
  a.quote === b.quote && a.prefix === b.prefix && a.suffix === b.suffix;

export class TextSurface implements AnchorSurface {
  private handlers: Handlers | null = null;
  private threads: readonly ThreadView[] = [];
  private active: string | null = null;
  private canStart = false;
  private suspended = false;
  /** The range draft() found, until mark() shows it. */
  private pendingDraft: { from: number; to: number } | null = null;
  /**
   * Live co-editing: the draft's range as positions, captured when it is shown, so it follows other people's
   * edits until its thread exists (which then takes these positions over, even if the quoted words changed).
   */
  private draftLive: unknown = null;
  /** The open draft's positions were handed to its thread already (so they are never captured again). */
  private draftAdopted = false;
  /** The anchor of the draft last shown: the thread created from it takes over its highlight. */
  private lastDraft: TextAnchor | null = null;
  private drawQueued = false;
  /** The diagram a card's Comment button asked to comment on, until draft() takes it. */
  private diagramAsk: DiagramCommentDetail | null = null;

  /**
   * `preview` gives a badge's tooltip from the thread's first comment (the dialog's, so mentions show names).
   */
  constructor(
    private readonly editor: Editor,
    private readonly els: { page: HTMLElement; margin: HTMLElement; bubble: HTMLButtonElement; stage: HTMLElement },
    private readonly preview: (body: string) => string = (body) => previewText(body),
    private readonly live?: LiveAnchors,
  ) {}

  /**
   * Live co-editing: places every open thread from its shared positions again. Another person's edit can
   * redraw a whole paragraph, dropping the highlights mapped through it, so this starts from the threads, not
   * from the highlights that are left.
   */
  private placeLive(): void {
    const live = this.live;
    if (!live) return;
    const draft = this.draftLive ? live.resolveCaptured(this.draftLive) : null;
    const others = getHighlights(this.editor).filter(
      (r) => (r.id === "draft" && !this.draftLive) || (r.id !== "draft" && !live.has(r.id)),
    );
    const placed = this.threads.flatMap((t) => {
      if (t.status !== "open" || !live.has(t.id)) return [];
      const at = live.resolve(t.id);
      return at && at.to > at.from ? [{ id: t.id, ...at }] : [];
    });
    const drafted = draft && draft.to > draft.from ? [{ id: "draft", ...draft }] : [];
    setHighlights(this.editor, { ranges: [...others, ...placed, ...drafted] });
  }

  connect(handlers: Handlers): void {
    this.handlers = handlers;
    const { editor } = this;
    const { bubble, stage, page } = this.els;
    const moved = () => {
      this.schedule();
      handlers.layout();
    };
    bubble.addEventListener("mousedown", (e) => e.preventDefault());
    bubble.addEventListener("click", () => handlers.start());
    editor.on("selectionUpdate", () => this.updateBubble());
    editor.on("update", () => {
      // After the transaction is applied, never inside it.
      if (this.live) queueMicrotask(() => this.placeLive());
      moved();
    });
    editor.on("blur", () => setTimeout(() => this.updateBubble(), 120));
    document.addEventListener("selectionchange", () => this.updateBubble());
    stage.addEventListener("scroll", moved, { passive: true });
    addEventListener("resize", moved);
    new ResizeObserver(moved).observe(page);
    // A diagram's full-screen view moved (zoom, drag) or closed: a popover it placed is placed again.
    editor.view.dom.addEventListener(DIAGRAM_VIEW_MOVED_EVENT, moved);

    // A diagram card's Comment button (diagrams.ts): a comment on the whole diagram.
    editor.view.dom.addEventListener(DIAGRAM_COMMENT_EVENT, (e) => {
      if (!this.canStart || this.suspended) return;
      this.diagramAsk = (e as CustomEvent<DiagramCommentDetail>).detail;
      handlers.start();
    });

    editor.view.dom.addEventListener("click", (e) => {
      // A diagram card's own buttons (Full screen, Copy) never open its thread.
      if ((e.target as Element).closest?.(".mermaid-card button")) return;
      const mark = (e.target as Element).closest?.<HTMLElement>("[data-comment-id]");
      const id = mark?.dataset.commentId;
      if (!id || id === "draft" || !this.selectionRange().empty) return;
      handlers.activate(id);
    });

    document.addEventListener("keydown", (e) => {
      // ⌘⌥M (Ctrl+Alt+M elsewhere); e.code, because Option changes e.key on macOS.
      if (e.code === "KeyM" && e.altKey && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        handlers.start();
      }
    });
  }

  // ---- marks --------------------------------------------------------------------

  /**
   * Highlights for open threads: kept where edits mapped them, otherwise located from the anchor.
   * They are worked out again only when the threads change; otherwise only the draft and the
   * active one change.
   */
  mark(state: { threads: readonly ThreadView[]; draft: Anchor | null; active: string | null; canStart?: boolean }) {
    const editor = this.editor;
    const draftAnchor = state.draft?.type === "text" ? state.draft : null;
    const current = new Map(getHighlights(editor).map((r) => [r.id, r]));
    const draftRange = draftAnchor ? (this.pendingDraft ?? current.get("draft") ?? null) : null;
    this.pendingDraft = null;
    if (this.live && draftRange && !this.draftLive && !this.draftAdopted) {
      this.draftLive = this.live.capture(draftRange.from, draftRange.to);
    }
    let ranges: Highlight[];
    if (state.threads !== this.threads) {
      let dt: ReturnType<typeof docText> | null = null;
      const shown = current.get("draft");
      ranges = [];
      for (const t of state.threads) {
        if (t.status !== "open" || t.anchor.type !== "text") continue;
        if (this.live?.has(t.id)) {
          const at = this.live.resolve(t.id);
          if (at && at.to > at.from) ranges.push({ id: t.id, ...at });
          continue;
        }
        // Found the first time: in live co-editing its range is kept as shared positions from then on.
        const keep = (r: { from: number; to: number }) => {
          ranges.push({ id: t.id, from: r.from, to: r.to });
          this.live?.store(t.id, r.from, r.to);
        };
        const kept = current.get(t.id);
        if (kept) {
          keep(kept);
          continue;
        }
        // A thread just created from the draft keeps the draft's range (no flicker while it is located again).
        if (this.lastDraft && sameText(this.lastDraft, t.anchor)) {
          if (this.live && this.draftLive) {
            // Live: the draft's positions, which followed any edit made since (the quote may no longer match).
            this.live.adopt(t.id, this.draftLive);
            this.draftLive = null;
            this.draftAdopted = true;
            const at = this.live.resolve(t.id);
            if (at && at.to > at.from) ranges.push({ id: t.id, ...at });
            continue;
          }
          if (shown) {
            keep(shown);
            continue;
          }
        }
        dt ??= docText(editor.state.doc);
        const r = rangeForAnchor(dt, t.anchor);
        if (r) keep(r);
      }
      this.threads = state.threads;
    } else {
      ranges = [...current.values()].filter((r) => r.id !== "draft");
    }
    if (draftRange) ranges.push({ id: "draft", ...draftRange });
    // The composer closed: its draft's positions go (a thread made from it has taken them by now: the thread
    // arrives either before the composer closes, from the live events, or in the reload that closes it).
    if (!draftAnchor) {
      this.draftLive = null;
      this.draftAdopted = false;
    }
    this.lastDraft = draftAnchor;
    this.active = state.active;
    this.canStart = state.canStart ?? true;
    this.els.page.classList.toggle("can-comment", this.canStart && !this.suspended);
    setHighlights(editor, { ranges, active: state.active });
    this.schedule();
  }

  /** Drops every highlight, so the next mark() locates each thread again (a newer version was loaded). */
  reset(): void {
    setHighlights(this.editor, { ranges: [] });
    this.threads = [];
  }

  private rangeOf(id: string): Highlight | null {
    return getHighlights(this.editor).find((r) => r.id === id) ?? null;
  }

  /** The diagram card a range stands on (a comment on a diagram: its folded-away source); null for words. */
  private cardOf(r: { from: number }): HTMLElement | null {
    return diagramCardAt(this.editor.state, r.from);
  }

  /** A highlight's anchor: its thread's, or the draft's. */
  private anchorOf(id: string): TextAnchor | null {
    if (id === "draft") return this.lastDraft;
    const a = this.threads.find((t) => t.id === id)?.anchor;
    return a?.type === "text" ? a : null;
  }

  /** The shape box a highlight marks on a diagram card (a comment on one shape); null otherwise. */
  private shapeOf(r: Highlight): HTMLElement | null {
    const node = this.anchorOf(r.id)?.node;
    const card = node ? this.cardOf(r) : null;
    return card && node ? diagramShapeEl(card, node) : null;
  }

  /** The full-screen view of the diagram a range stands on, when it is open now. */
  private viewOf(r: { from: number }) {
    const view = openViewer();
    const card = view?.owner ? this.cardOf(r) : null;
    return card && view?.owner === card ? view : null;
  }

  popHost(): HTMLElement | null {
    // A diagram open full screen is a modal: the page behind it is inert, so a popover opens inside it.
    return openViewer()?.root ?? null;
  }

  /** The top of what a range marks on screen: its shape, the diagram's card, or the words. */
  private topOf(r: Highlight): number {
    const target = this.shapeOf(r) ?? this.cardOf(r);
    return target ? target.getBoundingClientRect().top : this.editor.view.coordsAtPos(r.from).top;
  }

  point(id: string): { x: number; y: number } | null {
    const r = this.rangeOf(id);
    if (!r) return null;
    const view = this.viewOf(r);
    if (view) {
      // Open full screen: at the shape as drawn there, or below the view's toolbar for the whole diagram.
      const node = this.anchorOf(r.id)?.node;
      const box = (node && view.shapeEl(node)?.getBoundingClientRect()) || null;
      if (box) return { x: box.left, y: box.bottom + 8 };
      const bar = view.bar.getBoundingClientRect();
      return { x: bar.left + 12, y: bar.bottom + 8 };
    }
    const shape = this.shapeOf(r);
    if (shape) {
      const box = shape.getBoundingClientRect();
      return { x: box.left, y: box.bottom + 8 };
    }
    const card = this.cardOf(r);
    if (card) {
      // Below the card's header, over the drawing's left edge.
      const head = card.querySelector(".mermaid-head")?.getBoundingClientRect() ?? card.getBoundingClientRect();
      return { x: card.getBoundingClientRect().left + 12, y: head.bottom + 8 };
    }
    const start = this.editor.view.coordsAtPos(r.from);
    const end = this.editor.view.coordsAtPos(r.to);
    return { x: start.left, y: end.bottom + 8 };
  }

  located(id: string): boolean {
    return this.rangeOf(id) !== null;
  }

  isMark(target: Element): boolean {
    return !!target.closest?.(".mbadge, [data-comment-id]");
  }

  emptyHint(): string {
    return "Select some text and click Comment.";
  }

  keysHint(): string {
    return "Select text, then Comment (⌘⌥M)";
  }

  /** Scrolls a thread's highlight into view. */
  reveal(thread: ThreadView): void {
    const r = this.rangeOf(thread.id);
    if (!r) return;
    const top = this.topOf(r);
    const stage = this.els.stage;
    stage.scrollTop += top - stage.getBoundingClientRect().top - 120;
  }

  label(thread: ThreadView | DraftStart, max?: number): string {
    const anchor = thread.anchor.type === "text" ? thread.anchor : null;
    const quote = "number" in thread ? (anchor?.quote ?? "") : thread.quote;
    return anchor?.block === "diagram" ? diagramLabel({ quote, node: anchor.node }, max) : quoteClipped(quote, max);
  }

  suspend(on: boolean): void {
    this.suspended = on;
    this.els.page.classList.toggle("can-comment", this.canStart && !on);
    if (on) this.els.bubble.hidden = true;
    this.schedule();
  }

  // ---- the selection and the floating button ------------------------------------------

  draft(): DraftStart | string | null {
    const ask = this.diagramAsk;
    this.diagramAsk = null;
    if (ask) {
      const made = anchorForRange(docText(this.editor.state.doc), ask.from, ask.to);
      if (!made) return DIAGRAM_TOO_LONG;
      this.els.bubble.hidden = true;
      this.pendingDraft = made.range;
      const anchor: TextAnchor = { ...made.anchor, block: "diagram", ...(ask.node ? { node: ask.node } : {}) };
      return { anchor, quote: anchor.quote };
    }
    const r = this.selectionRange();
    if (r.empty) return null;
    const made = anchorForRange(docText(this.editor.state.doc), r.from, r.to);
    if (!made) return SELECT_WORDS;
    this.els.bubble.hidden = true;
    this.pendingDraft = made.range;
    return { anchor: made.anchor, quote: made.anchor.quote };
  }

  /** The selection in the editor; read from the DOM too, so read-only pages work the same. */
  private selectionRange(): { from: number; to: number; empty: boolean } {
    const { view, state } = this.editor;
    const { from, to, empty } = state.selection;
    if (!empty) return { from, to, empty };
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return { from, to, empty: true };
    const r = sel.getRangeAt(0);
    if (!view.dom.contains(r.startContainer) || !view.dom.contains(r.endContainer)) return { from, to, empty: true };
    try {
      const a = view.posAtDOM(r.startContainer, r.startOffset);
      const b = view.posAtDOM(r.endContainer, r.endOffset);
      return { from: Math.min(a, b), to: Math.max(a, b), empty: a === b };
    } catch {
      return { from, to, empty: true };
    }
  }

  private updateBubble(): void {
    const { bubble } = this.els;
    const r = this.selectionRange();
    if (r.empty || !this.canStart || this.suspended) {
      bubble.hidden = true;
      return;
    }
    const a = this.editor.view.coordsAtPos(r.from);
    const b = this.editor.view.coordsAtPos(r.to);
    bubble.hidden = false;
    placeAt(
      bubble,
      Math.max(12, (a.left + b.right) / 2 - bubble.offsetWidth / 2),
      Math.max(8, Math.min(a.top, b.top) - bubble.offsetHeight - 8),
    );
  }

  // ---- margin badges -------------------------------------------------------------

  private schedule(): void {
    if (this.drawQueued) return;
    this.drawQueued = true;
    requestAnimationFrame(() => {
      this.drawQueued = false;
      this.drawBadges();
      this.updateBubble();
    });
  }

  /** Diagram cards with a comment on the whole diagram: outlined, the active one (or the draft's) emphasised. */
  private markDiagrams(): void {
    const marked = new Map<HTMLElement, { id: string; active: boolean }>();
    const shapes = new Map<HTMLElement, ShapeMarks>();
    if (!this.suspended) {
      for (const r of getHighlights(this.editor)) {
        const card = this.cardOf(r);
        if (!card) continue;
        const active = r.id === this.active || r.id === "draft";
        const node = this.anchorOf(r.id)?.node;
        if (node) {
          // A comment on one shape marks that shape, not the whole card.
          const m: ShapeMarks = shapes.get(card) ?? new Map<string, { threadId: string; active: boolean }>();
          if (!m.get(node)?.active) m.set(node, { threadId: r.id, active });
          shapes.set(card, m);
          continue;
        }
        const had = marked.get(card);
        if (!had || (active && !had.active)) marked.set(card, { id: r.id, active });
      }
    }
    for (const card of this.editor.view.dom.querySelectorAll<HTMLElement>(".mermaid-card")) {
      markDiagramShapes(card, shapes.get(card) ?? (new Map() as ShapeMarks));
      const m = marked.get(card);
      card.classList.toggle("has-thread", !!m);
      card.classList.toggle("is-active-thread", !!m?.active);
      if (m && m.id !== "draft") card.dataset.commentId = m.id;
      else delete card.dataset.commentId;
    }
  }

  private drawBadges(): void {
    const { margin, page } = this.els;
    clear(margin);
    this.markDiagrams();
    if (this.suspended) return;
    const top = page.getBoundingClientRect().top;
    const items: { t: ThreadView; y: number }[] = [];
    for (const t of this.threads) {
      if (t.status !== "open") continue;
      const r = this.rangeOf(t.id);
      if (!r) continue;
      items.push({ t, y: this.topOf(r) - top });
    }
    const ys = stackBadges(
      items.map((i) => i.y),
      BADGE_GAP,
    );
    items.forEach(({ t }, i) => {
      const live = liveComments(t);
      const b = h(
        "button",
        {
          type: "button",
          class: `mbadge${this.active === t.id ? " on" : ""}`,
          title: this.preview(live[0]?.body ?? ""),
          aria: { label: `Thread ${t.number}, ${live.length} message${live.length === 1 ? "" : "s"}` },
          onClick: () => this.handlers?.activate(t.id),
        },
        h("span", {}, String(t.number)),
        h("small", {}, String(live.length)),
      );
      b.style.top = `${Math.round(ys[i])}px`;
      margin.append(b);
    });
  }
}
