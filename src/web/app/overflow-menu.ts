/**
 * The "⋯" overflow menu for a row's rare and destructive actions (Attach to issue…, Detach, Archive): a button
 * (aria-haspopup="menu", aria-expanded) that opens a list of menu items right below it, in the page (never a browser
 * dialog). Arrow keys, Home and End move between items; Escape closes the menu and puts focus back on the button;
 * Tab and a click outside close it. Choosing an item closes the menu and puts focus on the button before its action
 * runs, so a dialog it opens returns focus to the button when it closes.
 *
 * A live redraw of its row keeps an open menu open (as the Input changed popover does): the open menu's focus key and
 * the item focused in it are remembered here, and a menu drawn with that key opens again, with that item focused when
 * focus was in the menu. It closes only on Escape, Tab, a click outside, choosing an item, or when its row is gone (no
 * menu with its key is drawn again).
 */
import { h } from "./dom.js";
import { icon, type IconName } from "./icons.js";

export interface OverflowItem {
  label: string;
  /** A suffix for the item's focus key (`<menuKey>-<key>`). */
  key: string;
  /** A destructive action (Detach): styled as one. */
  danger?: boolean;
  /** An on/off setting (Slack mention messages): drawn as a menuitemcheckbox with this state. */
  checked?: boolean;
  /** A 14px line icon beside the words (never instead of them). */
  icon?: IconName;
  onChoose: () => void;
}

/** The menu open now (its focus key) and the item focused in it (its key), across redraws of its row. */
let openKey: string | null = null;
let openItemKey: string | null = null;
let settleQueued = false;

/** Forgets the open menu once no menu with its key is on the page any more (its row is gone). */
function settleSoon(): void {
  if (settleQueued || openKey === null) return;
  settleQueued = true;
  setTimeout(() => {
    settleQueued = false;
    if (openKey === null) return;
    const shown = document.querySelector(`[data-focus-key="${CSS.escape(openKey)}"][aria-expanded="true"]`);
    if (!shown) {
      openKey = null;
      openItemKey = null;
    }
  }, 0);
}

/** The menu's button and its list, in one wrapper; null when there is nothing to put in it. */
export function overflowMenu(opts: {
  label: string;
  focusKey: string;
  items: readonly OverflowItem[];
  /** In place of the "⋯" icon button (the account menu's initials): its content, class and tooltip. */
  button?: { content: string; className: string; title: string };
  /**
   * Lines above the items, read as the menu's description, never focused (the account menu's "Signed in as", and
   * "Slack: @name" once a Slack account is connected).
   */
  header?: string | readonly string[];
  /**
   * Place the open menu against the viewport (position: fixed), kept inside it, rather than inside its parent: for a
   * button in a scrolling column (the work page's sidebar), whose overflow would otherwise clip the menu.
   */
  inViewport?: boolean;
}): HTMLElement | null {
  if (opts.items.length === 0) {
    settleSoon();
    return null;
  }
  const menuId = `menu-${Math.random().toString(36).slice(2, 10)}`;
  const button: HTMLButtonElement = h(
    "button",
    {
      type: "button",
      class: opts.button ? opts.button.className : "icon-only w-icon-btn w-more",
      title: opts.button?.title ?? opts.label,
      aria: { label: opts.label, haspopup: "menu", expanded: "false", controls: menuId },
      data: { focusKey: opts.focusKey },
    },
    opts.button ? opts.button.content : icon("more"),
  );
  const items = opts.items.map((it) =>
    h(
      "button",
      {
        type: "button",
        role: it.checked === undefined ? "menuitem" : "menuitemcheckbox",
        class: `w-menu-item${it.danger ? " danger" : ""}`,
        attrs: { tabindex: "-1", ...(it.checked === undefined ? {} : { "aria-checked": String(it.checked) }) },
        data: { focusKey: `${opts.focusKey}-${it.key}` },
        onClick: () => {
          close(true);
          it.onChoose();
        },
      },
      it.icon ? icon(it.icon) : null,
      it.label,
    ),
  );
  const headerId = `${menuId}-header`;
  const headerLines = opts.header === undefined ? [] : typeof opts.header === "string" ? [opts.header] : opts.header;
  const menu = h(
    "div",
    {
      class: "w-menu",
      role: "menu",
      hidden: true,
      attrs: { id: menuId },
      aria: { label: opts.label, ...(headerLines.length ? { describedby: headerId } : {}) },
    },
    headerLines.length
      ? h(
          "div",
          { class: "w-menu-header", role: "none", attrs: { id: headerId } },
          ...headerLines.map((line) => h("div", { class: "w-menu-header-line" }, line)),
        )
      : null,
    ...items,
  );
  const wrap = h("span", { class: "w-overflow" }, button, menu);

  const onOutside = (e: MouseEvent) => {
    // Redrawn away: the menu drawn in its place (if any) keeps the open state.
    if (!wrap.isConnected) {
      document.removeEventListener("mousedown", onOutside, true);
      settleSoon();
      return;
    }
    if (!wrap.contains(e.target as Node)) close(false);
  };
  // Kept against the button as the page scrolls or resizes while the menu is open.
  const onMove = () => (wrap.isConnected ? place() : unwatch());
  function watch(): void {
    if (!opts.inViewport) return;
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
  }
  function unwatch(): void {
    window.removeEventListener("resize", onMove);
    window.removeEventListener("scroll", onMove, true);
  }
  /** With `inViewport`: below the button, its right edge at the button's, moved left or right to stay on screen. */
  function place(): void {
    if (!opts.inViewport || menu.hidden || !wrap.isConnected) return;
    const at = button.getBoundingClientRect();
    const width = menu.offsetWidth;
    const margin = 8;
    const right = Math.max(margin, window.innerWidth - margin);
    const left = Math.min(Math.max(margin, at.right - width), Math.max(margin, right - width));
    Object.assign(menu.style, { position: "fixed", top: `${at.bottom + 4}px`, left: `${left}px`, right: "auto" });
  }
  function show(): void {
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    document.addEventListener("mousedown", onOutside, true);
    openKey = opts.focusKey;
    watch();
    // A menu redrawn open is placed once it is on the page.
    if (wrap.isConnected) place();
    else queueMicrotask(place);
  }
  function open(focusIndex: number): void {
    show();
    openItemKey = null;
    items[(focusIndex + items.length) % items.length]?.focus();
  }
  function close(refocus: boolean): void {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    document.removeEventListener("mousedown", onOutside, true);
    unwatch();
    if (openKey === opts.focusKey) {
      openKey = null;
      openItemKey = null;
    }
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
  menu.addEventListener("focusin", (e) => {
    const at = items.indexOf(e.target as HTMLButtonElement);
    if (at >= 0 && openKey === opts.focusKey) openItemKey = opts.items[at].key;
  });

  // A redraw of the open menu's row: drawn open again. Focus goes back to the item that had it, once the menu is on
  // the page, unless something else has taken focus meanwhile (the row's own keepFocus may already have put it back).
  if (openKey === opts.focusKey) {
    const itemKey = openItemKey;
    show();
    if (itemKey !== null) {
      queueMicrotask(() => {
        const item = items[opts.items.findIndex((it) => it.key === itemKey)];
        const active = document.activeElement;
        const free = active === null || active === document.body || !active.isConnected;
        if (item && wrap.isConnected && !menu.hidden && free) item.focus();
      });
    }
  }
  settleSoon();
  return wrap;
}
