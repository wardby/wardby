/**
 * Foldable explanations (critic round 14, the Impeccable help-fold design): the quiet standing lines under everyday,
 * undoable actions fold behind one ⓘ toggle per group: the verdict buttons' lines and Owner actions'. Everything starts
 * unfolded; a person's choice is kept in this browser (localStorage, as the Waiting sort is: wardby has no per-person
 * preference store on the server), and the toggle is the way back. A line about a router, a weightier action (Force
 * approve, Reopen, Reject) or the situation (last reviewer, holds, late notes) never folds, nor does any step's form.
 * Bumping the key's version shows every line again, for when what a line says changes.
 */
import { h } from "./dom.js";
import { icon } from "./icons.js";

export type ExplainGroup = "verdict" | "owner";

const KEY = (group: ExplainGroup) => `wardby.explain.${group}:v1`;
const FOLDED = "folded";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function safeStorage(): Store | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/** Whether the group is folded in this browser; shown when nothing was chosen or storage fails. */
export function explanationsFolded(group: ExplainGroup, store: Store | null = safeStorage()): boolean {
  try {
    return store?.getItem(KEY(group)) === FOLDED;
  } catch {
    return false;
  }
}

export function keepExplanationsFolded(
  group: ExplainGroup,
  folded: boolean,
  store: Store | null = safeStorage(),
): void {
  try {
    if (folded) store?.setItem(KEY(group), FOLDED);
    else store?.removeItem(KEY(group));
  } catch {
    /* not kept: this view still folds */
  }
}

export const EXPLANATIONS_TEXT = "Explanations";
const LABEL: Record<ExplainGroup, string> = {
  verdict: "Explanations for the verdict buttons",
  owner: "Explanations for owner actions",
};

/**
 * The group's ⓘ toggle. `lines` are the foldable lines (hidden while folded); `onChange` redraws. Shown: the icon on a
 * tonal fill. Folded: the icon and a visible "Explanations", so it stays easy to find.
 */
export function explainToggle(group: ExplainGroup, lines: HTMLElement[], onChange: () => void): HTMLButtonElement {
  const folded = explanationsFolded(group);
  for (const line of lines) line.hidden = folded;
  const ids = lines.map((l) => l.id).filter(Boolean);
  return h(
    "button",
    {
      type: "button",
      class: `link rv-explain-toggle${folded ? " folded" : ""}`,
      title: folded ? "Show explanations" : "Hide explanations",
      aria: { label: LABEL[group], expanded: String(!folded), ...(ids.length ? { controls: ids.join(" ") } : {}) },
      data: { explain: group },
      onClick: () => {
        keepExplanationsFolded(group, !folded);
        onChange();
      },
    },
    icon("info"),
    folded ? h("span", {}, EXPLANATIONS_TEXT) : null,
  );
}
