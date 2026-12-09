/**
 * Folded explanations on the Review tab (#721 R16 3.7, owner 2026-12-08): each button has its own small ⓘ right after
 * it, which opens that button's one-line explanation under its row; the verdict row has one ⓘ for its lines. Every
 * explanation starts folded, weighty ones too (Force approve, Reopen, Reject, the lines about a router): a weighty
 * action says its warning again as the first line of its confirm step, before anything happens, so folding it here
 * hides nothing at the moment of choice. Situation lines (last reviewer, holds, late notes, until when Reject stays)
 * are state, not explanations: they never fold, and are not drawn through here.
 *
 * What a person opens is kept in this browser (localStorage, as the Waiting sort is: wardby has no per-person
 * preference store on the server), so an explanation they wanted stays open on the next page; nothing opened starts
 * folded. The key's version is :v2: round 14's :v1 stored the opposite (a group folded), and is not read.
 */
import { h } from "./dom.js";
import { icon } from "./icons.js";

const PREFIX = "wardby.explain.";
const KEY = (key: string) => `${PREFIX}${key}:v2`;
const OPEN = "open";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

function safeStorage(): Store | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/** Whether `key`'s explanation was opened in this browser; folded when nothing was chosen or storage fails. */
export function explanationOpen(key: string, store: Store | null = safeStorage()): boolean {
  try {
    return store?.getItem(KEY(key)) === OPEN;
  } catch {
    return false;
  }
}

function keepOpen(key: string, open: boolean, store: Store | null = safeStorage()): void {
  try {
    if (open) store?.setItem(KEY(key), OPEN);
    else store?.removeItem(KEY(key));
  } catch {
    /* not kept: this view still opens */
  }
}

/** Folds every explanation again (tests). */
export function foldAllExplanations(store: Store | null = safeStorage()): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < (store?.length ?? 0); i++) {
      const k = store?.key(i);
      if (k?.startsWith(PREFIX)) keys.push(k);
    }
    for (const k of keys) store?.removeItem(k);
  } catch {
    /* nothing kept */
  }
}

/**
 * The ⓘ for `lines` (each given an id), named `label`: `aria-expanded` and `aria-controls` say what it opens. It
 * shows or hides the lines in place, so focus stays on it; the choice is kept in this browser under `key`.
 */
export function explainToggle(key: string, label: string, lines: HTMLElement[]): HTMLButtonElement {
  const id = (i: number) => `rv-why-${key.replace(/[^a-z0-9]+/gi, "-")}${lines.length > 1 ? `-${i}` : ""}`;
  for (const [i, line] of lines.entries()) if (!line.id) line.id = id(i);
  const open = explanationOpen(key);
  // In place, from what is drawn: a choice that could not be kept still opens and folds this view.
  const line0Hidden = () => lines[0]?.hidden ?? true;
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
        const now = line0Hidden();
        keepOpen(key, now);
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
