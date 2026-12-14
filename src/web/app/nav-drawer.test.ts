// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { navDrawer, type NavDrawerSource } from "./nav-drawer.js";

const flush = () => new Promise((r) => setTimeout(r, 0));

const source = (over: Partial<NavDrawerSource> = {}): NavDrawerSource => ({
  list: vi.fn(async () => ({
    rows: [],
    next: null,
    counts: { waiting: 2, active: 5, approved: 9, archived: 4, projects: null },
  })) as unknown as NavDrawerSource["list"],
  projectCount: vi.fn(async () => ({ projects: 3 })),
  recent: vi.fn(async () => ({
    rows: [
      {
        documentId: "doc1",
        setId: null,
        title: "Plan",
        feature: "checkout",
        kind: "document",
        issueKey: null,
        visitedAt: "2026-12-01T00:00:00Z",
      },
    ],
  })),
  ...over,
});

const mounted: HTMLElement[] = [];
function mount(src = source(), go = vi.fn()) {
  const drawer = navDrawer({ source: src, go });
  document.body.append(drawer.button);
  mounted.push(drawer.button, drawer.dialog);
  return { drawer, src, go };
}
afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
});

describe("the navigation drawer of the document and design pages", () => {
  it("is opened by an icon button named for what it does, which says whether the drawer is open", () => {
    const { drawer } = mount();
    expect(drawer.button.getAttribute("aria-label")).toBe("Open navigation");
    expect(drawer.button.getAttribute("aria-expanded")).toBe("false");
    expect(drawer.button.getAttribute("aria-controls")).toBe(drawer.dialog.id);
    expect(drawer.button.querySelector("svg.icon")).not.toBeNull();
    expect(drawer.dialog.open).toBe(false);
    // Not in the page until it first opens.
    expect(drawer.dialog.isConnected).toBe(false);
    drawer.button.click();
    expect(drawer.dialog.isConnected).toBe(true);
    expect(drawer.dialog.open).toBe(true);
    expect(drawer.button.getAttribute("aria-expanded")).toBe("true");
  });

  it("holds the work page's own sidebar: the search, the views and Recently opened, none marked current", async () => {
    const { drawer, src } = mount();
    const side = drawer.dialog.querySelector<HTMLElement>("aside.work-side");
    expect(side).not.toBeNull();
    expect(side?.querySelector(".side-brand")?.textContent).toBe("wardby");
    expect(side?.querySelector(".side-search-input")).not.toBeNull();
    const links = [...drawer.dialog.querySelectorAll<HTMLAnchorElement>(".side-link")];
    expect(links.map((a) => a.querySelector(".side-label")?.textContent)).toEqual([
      "Waiting for me",
      "Active",
      "Done",
      "Projects",
      "Archived",
    ]);
    expect(links.every((a) => !a.hasAttribute("aria-current"))).toBe(true);
    // Nothing is fetched until it opens.
    expect(src.list).not.toHaveBeenCalled();
    drawer.open();
    await flush();
    expect(links.map((a) => a.querySelector(".side-count")?.textContent)).toEqual(["2", "5", "9", "3", "4"]);
    expect(drawer.dialog.querySelector(".recent-stage")?.textContent).toBe("Plan");
    expect(drawer.dialog.querySelector<HTMLAnchorElement>(".recent-item")?.getAttribute("href")).toBe("/d/doc1");
  });

  it("refetches at most once per 30 s, however often it opens", async () => {
    const { drawer, src } = mount();
    drawer.open();
    drawer.close();
    drawer.open();
    await flush();
    expect(src.recent).toHaveBeenCalledTimes(1);
  });

  it("keeps what it showed when a fetch fails", async () => {
    const { drawer } = mount(
      source({
        list: vi.fn(async () => Promise.reject(new Error("x"))) as unknown as NavDrawerSource["list"],
        recent: vi.fn(async () => Promise.reject(new Error("x"))),
      }),
    );
    drawer.open();
    await flush();
    const counts = [...drawer.dialog.querySelectorAll<HTMLElement>(".side-count")];
    expect(counts.every((c) => c.hidden)).toBe(true);
    expect(drawer.dialog.querySelector<HTMLElement>(".side-recent")?.hidden).toBe(true);
  });

  it("closes from its own close button, where the work page has the account menu", () => {
    const { drawer } = mount();
    drawer.open();
    const close = drawer.dialog.querySelector<HTMLButtonElement>(".side-top .nav-drawer-close");
    expect(close?.getAttribute("aria-label")).toBe("Close navigation");
    close?.click();
    expect(drawer.dialog.open).toBe(false);
    expect(drawer.button.getAttribute("aria-expanded")).toBe("false");
  });

  it("closes when the backdrop (the dialog itself, outside the sidebar) is clicked", () => {
    const { drawer } = mount();
    drawer.open();
    drawer.dialog.querySelector<HTMLElement>(".side-nav")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(drawer.dialog.open).toBe(true);
    drawer.dialog.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(drawer.dialog.open).toBe(false);
  });

  it("a view's link leaves for the work page; a search opens Active with it", () => {
    const { drawer, go } = mount();
    drawer.open();
    drawer.dialog.querySelectorAll<HTMLAnchorElement>(".side-link")[3].click();
    expect(go).toHaveBeenLastCalledWith("/d/?tab=projects");
    const input = drawer.dialog.querySelector<HTMLInputElement>(".side-search-input")!;
    input.value = "checkout";
    input.form!.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(go).toHaveBeenLastCalledWith("/d/?tab=active&q=checkout");
  });

  it("Ctrl K opens it and focuses the search, as on the work page", () => {
    const { drawer } = mount();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    expect(drawer.dialog.open).toBe(true);
    expect(document.activeElement).toBe(drawer.dialog.querySelector(".side-search-input"));
    drawer.close();
  });

  it("leaves Ctrl K alone while its button is hidden (a guest's page)", () => {
    const { drawer } = mount();
    drawer.button.hidden = true;
    const key = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(key);
    expect(drawer.dialog.open).toBe(false);
    expect(key.defaultPrevented).toBe(false);
  });
});
