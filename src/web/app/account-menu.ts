/**
 * The top bar's account control on the document, design and work pages: a round button with the person's initials
 * that opens a menu saying who is signed in, with Sign out. It replaces the "Signed in as <name>" text and the
 * Sign out button, which took the room the review status needs (critic feedback on the Review tab). The menu is the
 * shared overflow menu (overflow-menu.ts): keyboard, Escape and click-outside behave the same.
 *
 * Personal notifications (Slack messages when someone @-mentions you, or work starts waiting on you): for a member, once the server says a provider
 * is set up, the menu also offers Connect <provider>, or, once connected, "<provider>: @name", the mention on/off
 * setting and Disconnect. A provider the server does not list (not set up by an admin) adds nothing at all.
 */
import { overflowMenu, type OverflowItem } from "./overflow-menu.js";
import { followThemeChanges } from "./theme.js";

/** The Account page (account-page.ts), on the work page. */
export const ACCOUNT_HREF = "/d/?view=account";

/** "Dana Owner" → "DO": the first letters of the first and last words; one letter for one word; "?" for none. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = [...words[0]][0] ?? "";
  const last = words.length > 1 ? ([...words[words.length - 1]][0] ?? "") : "";
  return `${first}${last}`.toUpperCase();
}

/** Who the account is, as the menu and the button's name say it: a guest is marked as one. */
const whoText = (name: string, guest: boolean): string => (guest ? `${name} (guest)` : name);

/** One personal-notification provider the server has ready (GET /web/api/account/notify). */
export interface NotifyProviderState {
  provider: string;
  /** Its name for people: "Slack". */
  label: string;
  /** The connected account, or null before one is connected. */
  account: { name: string } | null;
  /** Messages when someone @-mentions you (on by default). */
  mentions: boolean;
  /** Messages when work starts waiting on you (on by default; older servers leave it out). */
  waiting?: boolean;
}

export interface NotifyActions {
  connect(provider: string): void;
  disconnect(provider: string): void;
  setMentions(provider: string, on: boolean): void;
  setWaiting(provider: string, on: boolean): void;
}

/** The menu's lines and items for the ready providers. */
export function notifyMenuParts(
  providers: readonly NotifyProviderState[],
  actions: NotifyActions,
): { lines: string[]; items: OverflowItem[] } {
  const lines: string[] = [];
  const items: OverflowItem[] = [];
  for (const p of providers) {
    if (!p.account) {
      items.push({
        label: `Connect ${p.label}`,
        key: `connect-${p.provider}`,
        onChoose: () => actions.connect(p.provider),
      });
      continue;
    }
    lines.push(`${p.label}: @${p.account.name}`);
    items.push({
      label: `${p.label} message when mentioned`,
      key: `mentions-${p.provider}`,
      checked: p.mentions,
      onChoose: () => actions.setMentions(p.provider, !p.mentions),
    });
    if (p.waiting !== undefined) {
      const on = p.waiting;
      items.push({
        label: `${p.label} message when work waits on you`,
        key: `waiting-${p.provider}`,
        checked: on,
        onChoose: () => actions.setWaiting(p.provider, !on),
      });
    }
    items.push({
      label: `Disconnect ${p.label}`,
      key: `disconnect-${p.provider}`,
      onChoose: () => actions.disconnect(p.provider),
    });
  }
  return { lines, items };
}

export function accountMenu(o: {
  name: string;
  guest: boolean;
  onSignOut: () => void;
  /** Ready providers for a member; a guest never gets any. */
  notify?: { providers: readonly NotifyProviderState[]; actions: NotifyActions; problem?: string };
}): HTMLElement {
  const who = whoText(o.name, o.guest);
  const header = o.guest ? who : `Signed in as ${who}`;
  const parts = o.notify && !o.guest ? notifyMenuParts(o.notify.providers, o.notify.actions) : { lines: [], items: [] };
  const problem = o.notify?.problem && !o.guest ? [o.notify.problem] : [];
  return overflowMenu({
    label: `Account: ${who}`,
    focusKey: "account-menu",
    button: { content: initialsOf(o.name), className: "account-button", title: header },
    header: [header, ...parts.lines, ...problem],
    // The work page's sidebar scrolls, which would clip a menu inside it: the menu is placed against the viewport.
    inViewport: true,
    items: [
      ...parts.items,
      ...(o.guest
        ? []
        : [{ label: "Account and appearance", key: "account", onChoose: () => location.assign(ACCOUNT_HREF) }]),
      { label: "Sign out", key: "sign-out", onChoose: o.onSignOut },
    ],
  })!;
}

/** What the account menu's notification items call: the server routes under /web/api/account/notify. */
export class AccountNotifyApi {
  constructor(private readonly csrf: () => string) {}

  private async call(method: "GET" | "POST", path: string, body?: unknown): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (method !== "GET") {
      headers["content-type"] = "application/json";
      headers["x-wardby-csrf"] = this.csrf();
    }
    const res = await fetch(path, {
      method,
      headers,
      credentials: "same-origin",
      ...(method !== "GET" ? { body: JSON.stringify(body ?? {}) } : {}),
    });
    if (!res.ok) throw new Error(`account_notify_${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }

  async state(): Promise<NotifyProviderState[]> {
    const r = await this.call("GET", "/web/api/account/notify");
    return Array.isArray(r.providers) ? (r.providers as NotifyProviderState[]) : [];
  }

  async connect(provider: string, returnTo: string): Promise<string> {
    const r = await this.call("POST", `/web/api/account/notify/${encodeURIComponent(provider)}/connect`, { returnTo });
    if (typeof r.authorizeUrl !== "string") throw new Error("account_notify_connect");
    return r.authorizeUrl;
  }

  async disconnect(provider: string): Promise<void> {
    await this.call("POST", `/web/api/account/notify/${encodeURIComponent(provider)}/disconnect`, {});
  }

  async setMentions(provider: string, mentions: boolean): Promise<void> {
    await this.call("POST", `/web/api/account/notify/${encodeURIComponent(provider)}/settings`, { mentions });
  }

  async setWaiting(provider: string, waiting: boolean): Promise<void> {
    await this.call("POST", `/web/api/account/notify/${encodeURIComponent(provider)}/settings`, { waiting });
  }
}

/**
 * Draws the account menu into `slot` and keeps it current: a member's menu is drawn again once the server says which
 * notification providers are ready, and after each change. A guest's menu is drawn once and asks the server nothing.
 */
export function mountAccountMenu(
  slot: HTMLElement,
  o: { name: string; guest: boolean; onSignOut: () => void; csrf: () => string },
): void {
  const draw = (notify?: Parameters<typeof accountMenu>[0]["notify"]) =>
    slot.replaceChildren(accountMenu({ name: o.name, guest: o.guest, onSignOut: o.onSignOut, notify }));
  draw();
  // Every page mounts this menu once: it also keeps the page's theme in step with the Account page's choice.
  followThemeChanges();
  if (o.guest) return;
  const api = new AccountNotifyApi(o.csrf);
  let providers: NotifyProviderState[] = [];
  const failed = "Could not change that. Try again.";
  const actions: NotifyActions = {
    connect: (provider) => {
      api.connect(provider, location.pathname + location.search).then(
        (url) => location.assign(url),
        () => draw({ providers, actions, problem: failed }),
      );
    },
    disconnect: (provider) =>
      void api.disconnect(provider).then(refresh, () => draw({ providers, actions, problem: failed })),
    setMentions: (provider, on) =>
      void api.setMentions(provider, on).then(refresh, () => draw({ providers, actions, problem: failed })),
    setWaiting: (provider, on) =>
      void api.setWaiting(provider, on).then(refresh, () => draw({ providers, actions, problem: failed })),
  };
  function refresh(): void {
    api.state().then(
      (next) => {
        providers = next;
        if (providers.length) draw({ providers, actions });
        else draw();
      },
      // Not set up, or the server could not say: the menu stays as it is (who is signed in, and Sign out).
      () => undefined,
    );
  }
  refresh();
}
