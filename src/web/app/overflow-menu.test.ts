// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { overflowMenu, type OverflowItem } from "./overflow-menu.js";

const items = (onChoose = () => {}): OverflowItem[] => [
  { label: "Attach to issue…", key: "attach", onChoose },
  { label: "Archive", key: "archive", onChoose },
];
const make = (key = "row:s1:more", list = items()) =>
  overflowMenu({ label: "More actions", focusKey: key, items: list })!;
const buttonOf = (wrap: HTMLElement) => wrap.querySelector<HTMLButtonElement>("button.w-more")!;
const menuOf = (wrap: HTMLElement) => wrap.querySelector<HTMLElement>('[role="menu"]')!;
const itemOf = (wrap: HTMLElement, label: string) =>
  [...wrap.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === label)!;

/** A row's redraw: the old menu is taken off the page and a new one drawn in its place. */
function redraw(row: HTMLElement, key?: string): HTMLElement {
  row.replaceChildren();
  const again = make(key);
  row.append(again);
  return again;
}
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe("overflow menu", () => {
  afterEach(async () => {
    document.body.replaceChildren();
    await flush();
  });

  it("inViewport: opens below the button, kept inside the viewport (a sidebar's scrolling never clips it)", () => {
    const wrap = overflowMenu({ label: "Account", focusKey: "account-menu", items: items(), inViewport: true })!;
    document.body.append(wrap);
    // An avatar near the viewport's left edge: a menu anchored to its right edge would run off the left.
    vi.spyOn(buttonOf(wrap), "getBoundingClientRect").mockReturnValue({
      left: 180,
      right: 208,
      top: 10,
      bottom: 38,
      width: 28,
      height: 28,
      x: 180,
      y: 10,
    } as DOMRect);
    vi.spyOn(menuOf(wrap), "offsetWidth", "get").mockReturnValue(260);
    buttonOf(wrap).click();
    const style = menuOf(wrap).style;
    expect(style.position).toBe("fixed");
    expect(style.left).toBe("8px");
    expect(style.top).toBe("42px");
  });

  it("without inViewport the menu stays placed by its stylesheet", () => {
    const wrap = make();
    document.body.append(wrap);
    buttonOf(wrap).click();
    expect(menuOf(wrap).style.position).toBe("");
  });

  it("a redraw of its row keeps an open menu open, with focus on the same item", async () => {
    const row = document.createElement("div");
    document.body.append(row);
    const first = make();
    row.append(first);
    buttonOf(first).click();
    itemOf(first, "Archive").focus();
    const again = redraw(row);
    expect(menuOf(again).hidden).toBe(false);
    expect(buttonOf(again).getAttribute("aria-expanded")).toBe("true");
    await Promise.resolve();
    expect(document.activeElement).toBe(itemOf(again, "Archive"));
    // Still open after a second redraw, and the settle check keeps it.
    const third = redraw(row);
    await flush();
    expect(menuOf(third).hidden).toBe(false);
    expect(document.activeElement).toBe(itemOf(third, "Archive"));
  });

  it("Escape, a click outside and choosing an item close it for good", async () => {
    const row = document.createElement("div");
    document.body.append(row);
    let m = make();
    row.append(m);
    buttonOf(m).click();
    itemOf(m, "Attach to issue…").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(menuOf(m).hidden).toBe(true);
    expect(menuOf(redraw(row)).hidden).toBe(true);

    m = row.firstElementChild as HTMLElement;
    buttonOf(m).click();
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(menuOf(m).hidden).toBe(true);
    expect(menuOf(redraw(row)).hidden).toBe(true);

    const chosen = vi.fn();
    row.replaceChildren();
    m = make("row:s1:more", items(chosen));
    row.append(m);
    buttonOf(m).click();
    itemOf(m, "Archive").click();
    expect(chosen).toHaveBeenCalledOnce();
    expect(menuOf(redraw(row)).hidden).toBe(true);
  });

  it("a click outside after a redraw closes the redrawn menu", () => {
    const row = document.createElement("div");
    document.body.append(row);
    const first = make();
    row.append(first);
    buttonOf(first).click();
    const again = redraw(row);
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(menuOf(again).hidden).toBe(true);
    expect(menuOf(redraw(row)).hidden).toBe(true);
  });

  it("is forgotten when its row is gone, so the row coming back later draws it closed", async () => {
    const row = document.createElement("div");
    document.body.append(row);
    const first = make();
    row.append(first);
    buttonOf(first).click();
    // Another row's menu is drawn; this row's is not.
    redraw(row, "row:s2:more");
    await flush();
    expect(menuOf(redraw(row)).hidden).toBe(true);
  });

  it("only the menu with the open one's key opens again", () => {
    const row = document.createElement("div");
    document.body.append(row);
    const first = make();
    row.append(first);
    buttonOf(first).click();
    const other = make("row:s2:more");
    expect(menuOf(other).hidden).toBe(true);
  });
});
