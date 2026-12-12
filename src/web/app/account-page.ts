/**
 * The Account page (`/d/?view=account`): who is signed in, and Appearance, Light / Dark / System, remembered in this
 * browser (theme.ts). The choice is a radio group: arrow keys move and pick, as a native radio group does; each choice
 * has a small preview. Picking one applies at once, here and on every other open page of this browser.
 */
import { h } from "./dom.js";
import { readTheme, setTheme, THEME_CHOICES, type ThemeChoice } from "./theme.js";

/** The Appearance setting alone (also testable without the page around it). */
export function appearanceSetting(storage: () => Storage = () => localStorage): HTMLElement {
  let current = readTheme(storage);
  const radios: HTMLButtonElement[] = [];
  const tiles: HTMLElement[] = [];
  const draw = () => {
    radios.forEach((r, i) => {
      const on = THEME_CHOICES[i].id === current;
      r.setAttribute("aria-checked", String(on));
      r.tabIndex = on ? 0 : -1;
    });
    tiles.forEach((t, i) => t.classList.toggle("on", THEME_CHOICES[i].id === current));
  };
  const pick = (id: ThemeChoice, focus: boolean) => {
    current = id;
    setTheme(id, storage);
    draw();
    if (focus) radios[THEME_CHOICES.findIndex((c) => c.id === id)]?.focus();
  };
  for (const c of THEME_CHOICES) {
    radios.push(
      h(
        "button",
        {
          type: "button",
          role: "radio",
          class: "seg",
          data: { theme: c.id },
          onClick: () => pick(c.id, false),
        },
        c.label,
      ),
    );
    tiles.push(
      h(
        "button",
        {
          type: "button",
          class: `theme-tile theme-tile-${c.id}`,
          tabIndex: -1,
          aria: { hidden: "true" },
          onClick: () => pick(c.id, true),
        },
        h("span", { class: "theme-tile-art" }, h("span", { class: "a" }), h("span", { class: "b" })),
        h("span", { class: "theme-tile-note" }, c.note),
      ),
    );
  }
  const group = h("div", { class: "seg-group", role: "radiogroup", aria: { label: "Colour mode" } }, ...radios);
  group.addEventListener("keydown", (e) => {
    const at = THEME_CHOICES.findIndex((c) => c.id === current);
    const step =
      e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    pick(THEME_CHOICES[(at + step + THEME_CHOICES.length) % THEME_CHOICES.length].id, true);
  });
  draw();
  return h("div", { class: "appearance" }, group, h("div", { class: "theme-tiles" }, ...tiles));
}

/** The whole page. */
export function accountPage(viewer: { name: string | null }): HTMLElement {
  return h(
    "section",
    { class: "account-page" },
    h("h1", {}, "Account"),
    h(
      "div",
      { class: "set-box" },
      h(
        "div",
        { class: "set-row" },
        h("div", {}, h("strong", {}, "Signed in"), h("div", { class: "set-info" }, "Sign out from the account menu.")),
        h("div", { class: "set-value" }, viewer.name ?? "member"),
      ),
      h(
        "div",
        { class: "set-row" },
        h(
          "div",
          {},
          h("strong", { attrs: { id: "appearance-h" } }, "Appearance"),
          h("div", { class: "set-info" }, "Applies in this browser."),
        ),
        appearanceSetting(),
      ),
    ),
  );
}
