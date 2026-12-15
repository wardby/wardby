// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { accountMenu, initialsOf } from "./account-menu.js";

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe("account menu (the top bar's Signed in as and Sign out)", () => {
  afterEach(async () => {
    document.body.replaceChildren();
    await flush();
  });

  it("initials: first and last word, one for a single name, ? for none", () => {
    expect(initialsOf("Dana Owner")).toBe("DO");
    expect(initialsOf("  priya  ")).toBe("P");
    expect(initialsOf("Ana María de la Cruz")).toBe("AC");
    expect(initialsOf("")).toBe("?");
  });

  it("a member: an initials button named for the account; its menu says who and offers Sign out", () => {
    const signOut = vi.fn();
    const wrap = accountMenu({ name: "Dana Owner", guest: false, onSignOut: signOut });
    document.body.append(wrap);
    const button = wrap.querySelector<HTMLButtonElement>("button.account-button")!;
    expect(button.textContent).toBe("DO");
    expect(button.getAttribute("aria-label")).toBe("Account: Dana Owner");
    expect(button.title).toBe("Signed in as Dana Owner");
    const menu = wrap.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu.hidden).toBe(true);
    button.click();
    expect(menu.hidden).toBe(false);
    expect(menu.querySelector(".w-menu-header")?.textContent).toBe("Signed in as Dana Owner");
    const out = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    expect(out.map((b) => b.textContent)).toEqual(["Account and appearance", "Sign out"]);
    out[1].click();
    expect(signOut).toHaveBeenCalledOnce();
  });

  it("a guest: named as a guest", () => {
    const wrap = accountMenu({ name: "Ann", guest: true, onSignOut: vi.fn() });
    document.body.append(wrap);
    wrap.querySelector<HTMLButtonElement>("button.account-button")!.click();
    expect(wrap.querySelector(".w-menu-header")?.textContent).toBe("Ann (guest)");
    expect(wrap.querySelector("button.account-button")?.getAttribute("aria-label")).toBe("Account: Ann (guest)");
  });

  const actions = () => ({ connect: vi.fn(), disconnect: vi.fn(), setMentions: vi.fn(), setWaiting: vi.fn() });
  const labels = (wrap: HTMLElement) =>
    [...wrap.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].map((b) => b.textContent);

  it("Slack set up, not connected: Connect Slack above Sign out", () => {
    const a = actions();
    const wrap = accountMenu({
      name: "Dana Owner",
      guest: false,
      onSignOut: vi.fn(),
      notify: { providers: [{ provider: "slack", label: "Slack", account: null, mentions: true }], actions: a },
    });
    document.body.append(wrap);
    expect(labels(wrap)).toEqual(["Connect Slack", "Account and appearance", "Sign out"]);
    wrap.querySelector<HTMLButtonElement>("button.account-button")!.click();
    [...wrap.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')][0].click();
    expect(a.connect).toHaveBeenCalledWith("slack");
  });

  it("Slack connected: says who, offers the mention setting as on/off and Disconnect", () => {
    const a = actions();
    const wrap = accountMenu({
      name: "Dana Owner",
      guest: false,
      onSignOut: vi.fn(),
      notify: {
        providers: [{ provider: "slack", label: "Slack", account: { name: "dana" }, mentions: true }],
        actions: a,
      },
    });
    document.body.append(wrap);
    const lines = [...wrap.querySelectorAll(".w-menu-header-line")].map((l) => l.textContent);
    expect(lines).toEqual(["Signed in as Dana Owner", "Slack: @dana"]);
    expect(labels(wrap)).toEqual([
      "Slack message when mentioned",
      "Disconnect Slack",
      "Account and appearance",
      "Sign out",
    ]);
    const toggle = wrap.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    wrap.querySelector<HTMLButtonElement>("button.account-button")!.click();
    toggle.click();
    expect(a.setMentions).toHaveBeenCalledWith("slack", false);
  });

  it("Slack connected on a server that knows the waiting switch: offers it under the mention one", () => {
    const a = actions();
    const wrap = accountMenu({
      name: "Dana Owner",
      guest: false,
      onSignOut: vi.fn(),
      notify: {
        providers: [{ provider: "slack", label: "Slack", account: { name: "dana" }, mentions: true, waiting: true }],
        actions: a,
      },
    });
    document.body.append(wrap);
    expect(labels(wrap)).toEqual([
      "Slack message when mentioned",
      "Slack message when work waits on you",
      "Disconnect Slack",
      "Account and appearance",
      "Sign out",
    ]);
    const toggle = [...wrap.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')][1];
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    wrap.querySelector<HTMLButtonElement>("button.account-button")!.click();
    toggle.click();
    expect(a.setWaiting).toHaveBeenCalledWith("slack", false);
    expect(a.setMentions).not.toHaveBeenCalled();
  });

  it("nothing about Slack when it is not set up, and never for a guest", () => {
    const none = accountMenu({
      name: "Dana",
      guest: false,
      onSignOut: vi.fn(),
      notify: { providers: [], actions: actions() },
    });
    expect(labels(none)).toEqual(["Account and appearance", "Sign out"]);
    const guest = accountMenu({
      name: "Ann",
      guest: true,
      onSignOut: vi.fn(),
      notify: { providers: [{ provider: "slack", label: "Slack", account: null, mentions: true }], actions: actions() },
    });
    expect(labels(guest)).toEqual(["Sign out"]);
  });
});
