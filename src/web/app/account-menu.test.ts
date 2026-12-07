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
    expect(out.map((b) => b.textContent)).toEqual(["Sign out"]);
    out[0].click();
    expect(signOut).toHaveBeenCalledOnce();
  });

  it("a guest: named as a guest", () => {
    const wrap = accountMenu({ name: "Ann", guest: true, onSignOut: vi.fn() });
    document.body.append(wrap);
    wrap.querySelector<HTMLButtonElement>("button.account-button")!.click();
    expect(wrap.querySelector(".w-menu-header")?.textContent).toBe("Ann (guest)");
    expect(wrap.querySelector("button.account-button")?.getAttribute("aria-label")).toBe("Account: Ann (guest)");
  });
});
