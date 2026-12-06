/**
 * Small pieces of the document and design pages' top bar (#721 fix round): "Based on: <brief>" beside the title (E2),
 * and "v<n> is new: show what changed" when a newer version exists than the one the viewer last saw (D4). One source
 * for both pages; the words are core's (work/state.ts).
 */
import { BASED_ON_LEAD, NEXT_STAGE_LEAD, newVersionLead, SHOW_WHAT_CHANGED_TEXT } from "../../core/work/state.js";
import { inputsNotOpenedLead, inputsNotOpenedTail } from "../../core/documents/agent-input-words.js";
import { clear, h } from "./dom.js";

/** "Based on: <brief>" with the brief's title a link to it; empty and hidden without one. Kept current with set(). */
export function basedOnHost(): { el: HTMLElement; set(brief: { id: string; title: string } | null | undefined): void } {
  return linkedDocHost(BASED_ON_LEAD, "based-on");
}

/**
 * "Next: <title>" for a closed document whose points went on to a later stage the viewer reads (#721 R7-9): the page
 * names where the work is now, linked, instead of only in the Comments panel. Hidden without one.
 */
export function nextStageHost(): {
  el: HTMLElement;
  set(next: { id: string; title: string } | null | undefined): void;
} {
  return linkedDocHost(NEXT_STAGE_LEAD, "next-stage");
}

function linkedDocHost(
  lead: string,
  cls: string,
): { el: HTMLElement; set(doc: { id: string; title: string } | null | undefined): void } {
  const el = h("span", { class: `${cls} based-on`, hidden: true });
  return {
    el,
    set(doc) {
      clear(el);
      el.hidden = !doc;
      if (!doc) return;
      el.append(lead, h("a", { attrs: { href: `/d/${encodeURIComponent(doc.id)}`, title: doc.title } }, doc.title));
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

/**
 * "<agent> could not open <inputs> the last time it worked on this document, …" (#721 R6-7): a banner naming each input
 * as a link, hidden when there is none. Kept current with set().
 */
export function inputsNotOpenedHost(): {
  el: HTMLElement;
  set(v: { agent: string; inputs: { id: string; title: string }[] } | null | undefined): void;
} {
  const el = h("div", { class: "banner inputs-not-opened", hidden: true, role: "note" });
  return {
    el,
    set(v) {
      clear(el);
      el.hidden = !v || v.inputs.length === 0;
      if (!v || v.inputs.length === 0) return;
      const parts: (string | HTMLElement)[] = [];
      v.inputs.forEach((i, n) => {
        if (n > 0) parts.push(n === v.inputs.length - 1 ? " and " : ", ");
        parts.push(h("a", { attrs: { href: `/d/${encodeURIComponent(i.id)}` } }, i.title));
      });
      el.append(h("p", {}, inputsNotOpenedLead(v.agent), ...parts, inputsNotOpenedTail(v.inputs.length)));
    },
  };
}
