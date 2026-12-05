/**
 * The "⋯" overflow menu for a row's rare and destructive actions (Attach to issue…, Detach, Archive): a button
 * (aria-haspopup="menu", aria-expanded) that opens a list of menu items right below it, in the page (never a browser
 * dialog). Arrow keys, Home and End move between items; Escape closes the menu and puts focus back on the button;
 * Tab and a click outside close it. Choosing an item closes the menu and puts focus on the button before its action
 * runs, so a dialog it opens returns focus to the button when it closes.
 */
import { h } from "./dom.js";
import { icon } from "./icons.js";

export interface OverflowItem {
  label: string;
  /** A suffix for the item's focus key (`<menuKey>-<key>`). */
  key: string;
  /** A destructive action (Detach): styled as one. */
  danger?: boolean;
  onChoose: () => void;
}

/** The menu's button and its list, in one wrapper; null when there is nothing to put in it. */
export function overflowMenu(opts: {
  label: string;
  focusKey: string;
  items: readonly OverflowItem[];
}): HTMLElement | null {
  if (opts.items.length === 0) return null;
  const menuId = `menu-${Math.random().toString(36).slice(2, 10)}`;
  const button: HTMLButtonElement = h(
    "button",
    {
      type: "button",
      class: "icon-only w-icon-btn w-more",
      title: opts.label,
      aria: { label: opts.label, haspopup: "menu", expanded: "false", controls: menuId },
      data: { focusKey: opts.focusKey },
    },
    icon("more"),
  );
  const items = opts.items.map((it) =>
    h(
      "button",
      {
        type: "button",
        role: "menuitem",
        class: `w-menu-item${it.danger ? " danger" : ""}`,
        attrs: { tabindex: "-1" },
        data: { focusKey: `${opts.focusKey}-${it.key}` },
        onClick: () => {
          close(true);
          it.onChoose();
        },
      },
      it.label,
    ),
  );
  const menu = h(
    "div",
    { class: "w-menu", role: "menu", hidden: true, attrs: { id: menuId }, aria: { label: opts.label } },
    ...items,
  );
  const wrap = h("span", { class: "w-overflow" }, button, menu);

  const onOutside = (e: MouseEvent) => {
    if (!wrap.contains(e.target as Node)) close(false);
  };
  function open(focusIndex: number): void {
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    document.addEventListener("mousedown", onOutside, true);
    items[(focusIndex + items.length) % items.length]?.focus();
  }
  function close(refocus: boolean): void {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    document.removeEventListener("mousedown", onOutside, true);
    if (refocus) button.focus();
  }
  button.addEventListener("click", () => (menu.hidden ? open(0) : close(true)));
  button.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      open(e.key === "ArrowDown" ? 0 : -1);
    }
  });
  menu.addEventListener("keydown", (e) => {
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const move = (to: number) => {
      e.preventDefault();
      items[(to + items.length) % items.length]?.focus();
    };
    if (e.key === "ArrowDown") move(at + 1);
    else if (e.key === "ArrowUp") move(at - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(items.length - 1);
    else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab") close(false);
  });
  return wrap;
}
