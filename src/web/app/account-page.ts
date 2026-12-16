/**
 * The Account page (`/d/?view=account`): who is signed in, and Appearance, Light / Dark / System, remembered in this
 * browser (theme.ts). The choice is a radio group: arrow keys move and pick, as a native radio group does; each choice
 * has a small preview. Picking one applies at once, here and on every other open page of this browser.
 *
 * Notifications: the same personal-notification providers as the account menu (account-menu.ts), from the same
 * route. One row per provider an admin has set up: Connect, or the connected account, the mention on/off switch and
 * Disconnect. With none set up (or when the server cannot say) the section is not shown at all.
 */
import type { AccountNotifyApi, NotifyProviderState } from "./account-menu.js";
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

/** What the Notifications section calls: the account menu's API (account-menu.ts AccountNotifyApi). */
export type NotifyApi = Pick<AccountNotifyApi, "state" | "connect" | "disconnect" | "setMentions" | "setWaiting">;

/**
 * The Notifications section: hidden until the server lists a ready provider, then one row each. Every change asks
 * the server again; a failed change says so in the section and keeps the rows.
 */
export function notificationsSetting(
  api: NotifyApi,
  returnTo: () => string = () => location.pathname + location.search,
): HTMLElement {
  const box = h("div", { class: "set-box notify-box", hidden: true, aria: { labelledby: "notify-h" } });
  const section = h(
    "section",
    { class: "account-notify", hidden: true },
    h("h2", { attrs: { id: "notify-h" } }, "Notifications"),
    box,
  );
  let providers: NotifyProviderState[] = [];
  let problem: string | null = null;
  const failed = "Could not change that. Try again.";
  const fail = () => {
    problem = failed;
    draw();
  };
  const mentionBox = (p: NotifyProviderState): HTMLInputElement => {
    const box = h("input", {
      type: "checkbox",
      onChange: () => void api.setMentions(p.provider, box.checked).then(refresh, fail),
    });
    box.checked = p.mentions;
    return box;
  };
  const waitingBox = (p: NotifyProviderState): HTMLInputElement => {
    const box = h("input", {
      type: "checkbox",
      onChange: () => void api.setWaiting(p.provider, box.checked).then(refresh, fail),
    });
    box.checked = p.waiting ?? true;
    return box;
  };
  const row = (p: NotifyProviderState): HTMLElement => {
    if (!p.account) {
      return h(
        "div",
        { class: "set-row" },
        h(
          "div",
          {},
          h("strong", {}, p.label),
          h(
            "div",
            { class: "set-info" },
            `Connect your ${p.label} account to get a message when someone @-mentions you or work waits on you.`,
          ),
        ),
        h(
          "div",
          { class: "set-value" },
          h(
            "button",
            {
              type: "button",
              class: "primary",
              onClick: () => void api.connect(p.provider, returnTo()).then((url) => location.assign(url), fail),
            },
            `Connect ${p.label}`,
          ),
        ),
      );
    }
    return h(
      "div",
      { class: "set-row" },
      h("div", {}, h("strong", {}, p.label), h("div", { class: "set-info" }, `Connected as @${p.account.name}.`)),
      h(
        "div",
        { class: "set-value notify-actions" },
        h("label", { class: "notify-switch" }, mentionBox(p), ` ${p.label} message when mentioned`),
        p.waiting !== undefined
          ? h("label", { class: "notify-switch" }, waitingBox(p), ` ${p.label} message when work waits on you`)
          : null,
        h(
          "button",
          { type: "button", onClick: () => void api.disconnect(p.provider).then(refresh, fail) },
          `Disconnect ${p.label}`,
        ),
      ),
    );
  };
  function draw(): void {
    const shown = providers.length > 0;
    section.hidden = !shown;
    box.hidden = !shown;
    box.replaceChildren(
      ...providers.map(row),
      ...(problem ? [h("p", { class: "set-info notify-problem", role: "alert" }, problem)] : []),
    );
  }
  function refresh(): void {
    api.state().then(
      (next) => {
        providers = next;
        problem = null;
        draw();
      },
      // Not set up, or the server could not say: nothing is shown.
      () => undefined,
    );
  }
  refresh();
  return section;
}

/** The whole page. */
export function accountPage(viewer: { name: string | null }, notify?: NotifyApi): HTMLElement {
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
    notify ? notificationsSetting(notify) : null,
  );
}
