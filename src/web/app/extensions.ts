/**
 * The document schema the page edits in: the shared base list
 * (core/documents/editor-schema.ts: StarterKit without Underline, and GFM
 * tables), which the live-editing server uses too. The editor, the
 * round-trip check and the anchoring tests all use this one list.
 *
 * On a plan document the page passes its plan links: a relative link to
 * another document of the set shows as a link to that document's page (a
 * board link opens that board), and a relative link that matches none shows
 * as plain text. Only the rendering changes; the mark keeps its href as
 * written, so the saved Markdown is unchanged.
 *
 * On every document, a link the page cannot open (link-open.ts linkDestination: a relative path with nothing
 * behind it, a scheme the page does not open) shows as text, never as a link that does nothing when clicked.
 */
import { Extension } from "@tiptap/core";
import { DOMSerializer, type Mark } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { editorBaseExtensions } from "../../core/documents/editor-schema.js";
import { MermaidDiagrams } from "./diagrams.js";
import type { PlanLinksPayload, PlanSetPayload } from "../../core/plans/page-payload.js";
import { linkDestination } from "./link-open.js";
import { HighlightedCodeBlock } from "./code-highlight.js";

/** Href as written → the page it opens ("/d/<id>", plus "#board-<id>" for a board). */
export type PlanLinkTargets = ReadonlyMap<string, string>;

export function planLinkTargets(links: PlanLinksPayload | undefined): PlanLinkTargets | null {
  if (!links) return null;
  return new Map(
    links.links.map((l) => [
      l.href,
      `/d/${encodeURIComponent(l.documentId)}${l.board ? `#board-${encodeURIComponent(l.board)}` : ""}`,
    ]),
  );
}

/**
 * The set's inputs as link targets: `/d/<id>` → `/d/<id>?set=<setId>`, so a link in the text to an input opens it
 * with the set's rail (link-open.ts), as the rail's own Inputs links do. Null when the set has none.
 */
export function inputLinkTargets(planSet: PlanSetPayload | undefined): PlanLinkTargets | null {
  if (!planSet?.setId || !planSet.inputs?.length) return null;
  const set = encodeURIComponent(planSet.setId);
  return new Map(planSet.inputs.map((d) => [`/d/${d.id}`, `/d/${encodeURIComponent(d.id)}?set=${set}`]));
}

/** Both kinds of targets in one map (a plan link's own target wins). */
export function mergeLinkTargets(...maps: Array<PlanLinkTargets | null>): PlanLinkTargets | null {
  const present = maps.filter((m): m is PlanLinkTargets => m !== null);
  if (present.length === 0) return null;
  return new Map(present.reverse().flatMap((m) => [...m]));
}

/** A relative link (no scheme, no leading `/`, not `#`-only): the only kind a plan link can be. */
const isRelative = (href: string) => !/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[/#]/.test(href);

function linkRendering(targets: () => PlanLinkTargets | null) {
  return Extension.create({
    name: "wardbyLinkRendering",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey("wardby-plan-links"),
          props: {
            markViews: {
              link: (mark: Mark, _view, inline: boolean) => {
                const href = typeof mark.attrs.href === "string" ? mark.attrs.href : "";
                const map = targets();
                const to = map?.get(href);
                if (to) {
                  const a = document.createElement("a");
                  a.setAttribute("href", to);
                  a.className = "plan-link";
                  return { dom: a };
                }
                if (map && isRelative(href)) {
                  const span = document.createElement("span");
                  span.className = "plan-link-missing";
                  return { dom: span };
                }
                if (!linkDestination(href, map)) {
                  const span = document.createElement("span");
                  span.className = "link-unopenable";
                  return { dom: span };
                }
                // Any other link renders as the Link mark itself would.
                return DOMSerializer.renderSpec(document, mark.type.spec.toDOM!(mark, inline));
              },
            },
          },
        }),
      ];
    },
  });
}

export function documentExtensions(targets?: () => PlanLinkTargets | null, opts: { collab?: boolean } = {}) {
  // The highlighting code block is the same node as the server's: only the page's rendering changes.
  return [
    ...editorBaseExtensions({ ...opts, codeBlock: HighlightedCodeBlock }),
    MermaidDiagrams,
    linkRendering(targets ?? (() => null)),
  ];
}
