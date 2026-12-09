/**
 * Opening links in a document. While editing, a click places the cursor (the editor's openOnClick is off), so
 * Cmd/Ctrl-click opens a link, and a small card under a link with the cursor in it shows where it goes, with
 * an Open link; a link to another Wardby document opens on a plain click all the same (#721 E14). Read-only, a
 * plain click opens it. A Wardby page (a same-origin path such as /d/<id>) opens
 * in this tab; anything else opens in a new tab, without an opener. Only paths, #fragments, http(s) and
 * mailto links open; any other scheme does nothing.
 */
import { Extension, getMarkRange } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { h, placeAt } from "./dom.js";
import type { PlanLinkTargets } from "./extensions.js";

export interface LinkDestination {
  href: string;
  newTab: boolean;
}

/** Where a link's href (as written) opens, or null when it opens nothing. */
export function linkDestination(
  href: string,
  targets: PlanLinkTargets | null,
  origin: string = location.origin,
): LinkDestination | null {
  const to = targets?.get(href) ?? pageTarget(href, targets, origin) ?? href;
  if (/^\/(?!\/)/.test(to) || to.startsWith("#")) return { href: to, newTab: false };
  if (/^mailto:/i.test(to)) return { href: to, newTab: true };
  if (!/^https?:\/\//i.test(to)) return null;
  try {
    return { href: to, newTab: new URL(to).origin !== origin };
  } catch {
    return null;
  }
}

/**
 * A link to a Wardby page (/d/<id>, as a path or a full same-origin address) whose page `targets` maps by its path
 * (an input of the page's set, opened with `?set=`, extensions.ts inputLinkTargets), keeping the link's own query
 * and fragment. Null for anything else.
 */
function pageTarget(href: string, targets: PlanLinkTargets | null, origin: string): string | null {
  if (!targets?.size) return null;
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }
  const m = url.origin === origin ? /^\/d\/([^/]+)\/?$/.exec(url.pathname) : null;
  const target = m ? targets.get(`/d/${m[1]}`) : undefined;
  if (!target) return null;
  const out = new URL(target, origin);
  url.searchParams.forEach((value, key) => {
    if (!out.searchParams.has(key)) out.searchParams.set(key, value);
  });
  if (url.hash) out.hash = url.hash;
  return `${out.pathname}${out.search}${out.hash}`;
}

/** A link to a Wardby document page (/d/<id>, opened in this tab): it opens on a plain click even while editing. */
export function opensOnPlainClick(d: LinkDestination): boolean {
  return !d.newTab && /^(?:https?:\/\/[^/]+)?\/d\/(?!api(?:[/?#]|$))[A-Za-z0-9_-]+(?:[/?#]|$)/i.test(d.href);
}

export function openDestination(d: LinkDestination): void {
  if (d.newTab) window.open(d.href, "_blank", "noopener,noreferrer");
  else location.assign(d.href);
}

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

/** The link mark's href and range at the cursor, when the selection is a cursor inside a link. */
function linkAtCursor(view: EditorView): { href: string; from: number; to: number } | null {
  const { selection, schema } = view.state;
  const type = schema.marks.link;
  if (!type || !selection.empty) return null;
  const range = getMarkRange(selection.$from, type);
  if (!range) return null;
  const mark =
    view.state.doc
      .resolve(range.from + 1)
      .marks()
      .find((m) => m.type === type) ?? null;
  const href = mark && typeof mark.attrs.href === "string" ? mark.attrs.href : "";
  return href ? { href, ...range } : null;
}

/** How far a press may move and still be a click, not a drag that selects text. */
const CLICK_SLOP_PX = 4;

export function linkOpening(targets: () => PlanLinkTargets | null) {
  return Extension.create({
    name: "wardbyLinkOpening",
    addProseMirrorPlugins() {
      let card: HTMLDivElement | null = null;
      /** Where the last press in the editor went down: a click that ends elsewhere was a drag (#721 E14). */
      let down: { x: number; y: number } | null = null;
      const hide = () => {
        if (card) card.hidden = true;
      };
      return [
        new Plugin({
          key: new PluginKey("wardby-link-opening"),
          props: {
            handleDOMEvents: {
              mousedown(_view, event) {
                down = { x: event.clientX, y: event.clientY };
                return false;
              },
              click(view, event) {
                const a = (event.target as Element | null)?.closest?.("a[href]");
                if (!a || !view.dom.contains(a)) return false;
                // A rendered plan link's href is already its page; any other is the href as written.
                const d = linkDestination(
                  a.getAttribute("href") ?? "",
                  a.classList.contains("plan-link") ? null : targets(),
                );
                // While editing, a plain click places the cursor, except on a link to another document, which opens
                // it (#721 E14), unless the click selected text. That is read from the click itself (a single click
                // that went down where it came up), never from the editor's selection: a Cmd/Ctrl-click just before
                // leaves a node selection there that a plain click does not always clear.
                const from = down;
                down = null;
                const plain =
                  event.detail <= 1 &&
                  (from === null || Math.hypot(event.clientX - from.x, event.clientY - from.y) <= CLICK_SLOP_PX);
                if (view.editable && !(event.metaKey || event.ctrlKey) && !(d && opensOnPlainClick(d) && plain))
                  return false;
                event.preventDefault();
                if (d) openDestination(d);
                return true;
              },
              blur(_view, event) {
                if (!(card && event.relatedTarget instanceof Node && card.contains(event.relatedTarget))) hide();
                return false;
              },
            },
          },
          view(editorView) {
            card = h("div", { class: "link-card", hidden: true, role: "group", aria: { label: "Link" } });
            // Keep the editor's focus (and the card) while the Open link is pressed.
            card.addEventListener("mousedown", (e) => e.preventDefault());
            document.body.append(card);
            const update = (view: EditorView) => {
              if (!card) return;
              const at = view.editable && view.hasFocus() ? linkAtCursor(view) : null;
              const d = at ? linkDestination(at.href, targets()) : null;
              if (!at || !d) return hide();
              card.replaceChildren(
                h("span", { class: "link-card-href", title: d.href }, d.href),
                h(
                  "a",
                  {
                    class: "link-card-open",
                    attrs: { href: d.href, ...(d.newTab ? { target: "_blank", rel: "noopener noreferrer" } : {}) },
                  },
                  "Open",
                ),
                h("span", { class: "muted" }, `or ${isMac() ? "⌘" : "Ctrl"}-click`),
              );
              card.hidden = false;
              const start = view.coordsAtPos(at.from);
              placeAt(card, Math.max(8, start.left), start.bottom + 6);
            };
            update(editorView);
            return {
              update,
              destroy() {
                card?.remove();
                card = null;
              },
            };
          },
        }),
      ];
    },
  });
}
