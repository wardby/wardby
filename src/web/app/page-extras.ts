/**
 * Small pieces of the document and design pages' top bar (#721 fix round): "Based on: <brief>" beside the title (E2),
 * and "v<n> is new: show what changed" when a newer version exists than the one the viewer last saw (D4). One source
 * for both pages; the words are core's (work/state.ts).
 */
import {
  BASED_ON_LEAD,
  NEXT_STAGE_LEAD,
  NEXT_STAGE_TAIL,
  newVersionLead,
  SHOW_WHAT_CHANGED_TEXT,
  workEndStatusText,
} from "../../core/work/state.js";
import { inputsNotOpenedLead, inputsNotOpenedTail } from "../../core/documents/agent-input-words.js";
import { clear, h } from "./dom.js";

/** "Based on: <brief>" with the brief's title a link to it; empty and hidden without one. Kept current with set(). */
export function basedOnHost(): { el: HTMLElement; set(brief: { id: string; title: string } | null | undefined): void } {
  return linkedDocHost(BASED_ON_LEAD, "based-on");
}

/**
 * How the document's work ended, from the review's one ended fact (#721 R16 D-R16-7), or null while it goes on. A stage
 * stopped by a redo is being built again (its lock banner links the new copy), so it has not ended here.
 */
export type WorkEnd = "done" | "stopped" | "ended";
export function workEndOf(r: {
  workEnded?: "stopped" | "completed";
  workRebuilt?: boolean;
  routing?: { handoff?: { projectEndKind?: WorkEnd } | null } | null;
}): WorkEnd | null {
  if (r.workRebuilt) return null;
  if (r.workEnded) return r.workEnded === "completed" ? "done" : "stopped";
  return r.routing?.handoff?.projectEndKind ?? null;
}

/**
 * The status row's next stage for a closed document whose points went on to a later stage the viewer reads (#721 R7-9):
 * "Moved on to <title> →", linked, also after the work has ended: people move between the pieces by it. With no next
 * stage (an ended brief, the last stage), the work's end in the past tense (#721 R16 D-R16-7). Hidden with neither.
 */
export function nextStageHost(): {
  el: HTMLElement;
  set(next: { id: string; title: string } | null | undefined, end?: WorkEnd | null): void;
} {
  const linked = linkedDocHost(NEXT_STAGE_LEAD, "next-stage", NEXT_STAGE_TAIL);
  return {
    el: linked.el,
    set(next, end) {
      if (next || !end) return linked.set(next);
      clear(linked.el);
      linked.el.hidden = false;
      linked.el.append(workEndStatusText(end));
    },
  };
}

function linkedDocHost(
  lead: string,
  cls: string,
  tail = "",
): { el: HTMLElement; set(doc: { id: string; title: string } | null | undefined): void } {
  const el = h("span", { class: `${cls} based-on`, hidden: true });
  return {
    el,
    set(doc) {
      clear(el);
      el.hidden = !doc;
      if (!doc) return;
      el.append(lead, h("a", { attrs: { href: `/d/${encodeURIComponent(doc.id)}`, title: doc.title } }, doc.title));
      if (tail) el.append(tail);
    },
  };
}

/**
 * "v<current> is new: show what changed" (D4): shown when the version the viewer last saw (`seen`) is older than the
 * current one. "show what changed" is a real link to the compare (#721 R16 P5: `?tab=history&compare=<seen>-<current>`,
 * which requestedCompare opens on arrival), so it can be opened in a new tab or shared; a plain click opens the History
 * tab's compare in place (`show`). Hidden once used, or when there is nothing newer.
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
      "a",
      {
        class: "link",
        attrs: { href: compareHref(seen, current) },
        onClick: (e: MouseEvent) => {
          // A click meant for another tab or window is the browser's.
          if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          el.hidden = true;
          show(seen, current);
        },
      },
      SHOW_WHAT_CHANGED_TEXT,
    ),
  );
  return el;
}

/** This page's address opened on History's compare of `from` and `to` (the page's other parameters kept). */
function compareHref(from: number, to: number): string {
  const url = new URL(location.href);
  url.searchParams.set("tab", "history");
  url.searchParams.set("compare", `${from}-${to}`);
  return `${url.pathname}${url.search}`;
}

/**
 * The compare an address asks for (`?compare=<from>-<to>`, from "show what changed"), dropped from the address bar as
 * `?tab=` is. Anything but two version numbers, older first, is ignored.
 */
export function requestedCompare(): { from: number; to: number } | undefined {
  const url = new URL(location.href);
  const asked = url.searchParams.get("compare");
  if (asked === null) return undefined;
  url.searchParams.delete("compare");
  history.replaceState(history.state, "", `${url.pathname}${url.search}${url.hash}`);
  const m = /^(\d+)-(\d+)$/.exec(asked);
  if (!m) return undefined;
  const from = Number(m[1]);
  const to = Number(m[2]);
  return from >= 1 && to > from ? { from, to } : undefined;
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
