/**
 * Cards or List, per Work view, remembered in this browser (localStorage). Each view starts in the layout it was
 * designed around: the Active board and Done as cards, Waiting for me and Projects as a list. The switch is a pair of
 * pressed buttons with a 14px icon beside each word.
 */
import { h } from "./dom.js";
import { icon } from "./icons.js";

export type WorkLayout = "cards" | "list";
export type LayoutView = "waiting" | "active" | "approved" | "projects";

export const DEFAULT_LAYOUT: Record<LayoutView, WorkLayout> = {
  waiting: "list",
  active: "cards",
  approved: "cards",
  projects: "list",
};

export const layoutKey = (view: LayoutView) => `wardby.work.layout.${view}`;

/** The view's remembered layout, else its default (also when storage is blocked). */
export function readLayout(view: LayoutView, storage: () => Storage = () => localStorage): WorkLayout {
  try {
    const kept = storage().getItem(layoutKey(view));
    return kept === "cards" || kept === "list" ? kept : DEFAULT_LAYOUT[view];
  } catch {
    return DEFAULT_LAYOUT[view];
  }
}

export function writeLayout(view: LayoutView, layout: WorkLayout, storage: () => Storage = () => localStorage): void {
  try {
    storage().setItem(layoutKey(view), layout);
  } catch {
    /* no storage: the layout is not remembered */
  }
}

const CHOICES: { id: WorkLayout; label: string; icon: "board" | "list" }[] = [
  { id: "cards", label: "Cards", icon: "board" },
  { id: "list", label: "List", icon: "list" },
];

/** The switch: Cards and List, the current one pressed. */
export function renderLayoutSwitch(current: WorkLayout, pick: (layout: WorkLayout) => void): HTMLElement {
  return h(
    "div",
    { class: "layout-switch", role: "group", aria: { label: "Layout" } },
    ...CHOICES.map((c) =>
      h(
        "button",
        {
          type: "button",
          class: `layout-btn with-icon${c.id === current ? " on" : ""}`,
          attrs: { "aria-pressed": String(c.id === current) },
          data: { focusKey: `layout:${c.id}` },
          onClick: () => pick(c.id),
        },
        icon(c.icon),
        c.label,
      ),
    ),
  );
}
