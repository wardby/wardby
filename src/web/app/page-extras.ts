/**
 * Small pieces of the document and design pages' top bar (#721 fix round): "Based on: <brief>" beside the title (E2),
 * and "v<n> is new: show what changed" when a newer version exists than the one the viewer last saw (D4). One source
 * for both pages; the words are core's (work/state.ts).
 */
import { BASED_ON_LEAD, newVersionLead, SHOW_WHAT_CHANGED_TEXT } from "../../core/work/state.js";
import { clear, h } from "./dom.js";

/** "Based on: <brief>" with the brief's title a link to it; empty and hidden without one. Kept current with set(). */
export function basedOnHost(): { el: HTMLElement; set(brief: { id: string; title: string } | null | undefined): void } {
  const el = h("span", { class: "based-on", hidden: true });
  return {
    el,
    set(brief) {
      clear(el);
      el.hidden = !brief;
      if (!brief) return;
      el.append(
        BASED_ON_LEAD,
        h("a", { attrs: { href: `/d/${encodeURIComponent(brief.id)}`, title: brief.title } }, brief.title),
      );
    },
  };
}

/**
 * "v<current> is new: show what changed" (D4): shown when the version the viewer last saw (`seen`) is older than the
 * current one; "show what changed" opens the History tab's compare of the two (`show`). Hidden once used, or when
 * there is nothing newer.
 */
export function newVersionNote(
  seen: number | undefined,
  current: number,
  show: (from: number, to: number) => void,
): HTMLElement {
  const el = h("span", { class: "new-version", role: "status", hidden: true });
  if (seen === undefined || seen >= current) return el;
  el.hidden = false;
  el.append(
    newVersionLead(current),
    h(
      "button",
      {
        type: "button",
        class: "link",
        onClick: () => {
          el.hidden = true;
          show(seen, current);
        },
      },
      SHOW_WHAT_CHANGED_TEXT,
    ),
  );
  return el;
}
