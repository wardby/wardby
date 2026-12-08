/**
 * Folded explanations on the Review tab (#721 R16 3.7, owner 2026-12-08): each button has its own small ⓘ right after
 * it, which opens that button's one-line explanation under its row; the verdict row has one ⓘ for its lines. Every
 * explanation starts folded, weighty ones too (Force approve, Reopen, Reject, the lines about a router): a weighty
 * action says its warning again as the first line of its confirm step, before anything happens, so folding it here
 * hides nothing at the moment of choice. Situation lines (last reviewer, holds, late notes, until when Reject stays)
 * are state, not explanations: they never fold, and are not drawn through here.
 *
 * What a person opened stays open while the page is open (the panel redraws often), never kept across pages: every
 * page starts folded.
 */
import { h } from "./dom.js";
import { icon } from "./icons.js";

const opened = new Set<string>();

/** Whether `key`'s explanation was opened on this page. */
export function explanationOpen(key: string): boolean {
  return opened.has(key);
}

/** Folds every explanation again (a new page; tests). */
export function foldAllExplanations(): void {
  opened.clear();
}

/**
 * The ⓘ for `lines` (each given an id), named `label`: `aria-expanded` and `aria-controls` say what it opens. It
 * shows or hides the lines in place, so focus stays on it; the choice is kept for this page under `key`.
 */
export function explainToggle(key: string, label: string, lines: HTMLElement[]): HTMLButtonElement {
  const id = (i: number) => `rv-why-${key.replace(/[^a-z0-9]+/gi, "-")}${lines.length > 1 ? `-${i}` : ""}`;
  for (const [i, line] of lines.entries()) if (!line.id) line.id = id(i);
  const open = explanationOpen(key);
  for (const line of lines) line.hidden = !open;
  const button: HTMLButtonElement = h(
    "button",
    {
      type: "button",
      class: `link rv-explain-toggle${open ? " open" : ""}`,
      title: open ? "Hide what it does" : "What it does",
      aria: { label, expanded: String(open), controls: lines.map((l) => l.id).join(" ") },
      data: { explain: key },
      onClick: () => {
        const now = !explanationOpen(key);
        if (now) opened.add(key);
        else opened.delete(key);
        for (const line of lines) line.hidden = !now;
        button.setAttribute("aria-expanded", String(now));
        button.classList.toggle("open", now);
        button.title = now ? "Hide what it does" : "What it does";
      },
    },
    icon("info"),
  );
  return button;
}
