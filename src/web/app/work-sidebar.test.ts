// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { RecentView } from "./work-api.js";
import { recentParts, WorkSidebar } from "./work-sidebar.js";
import { NO_QUERY } from "./work-view-state.js";

const nav = (go: (href: string) => void = () => undefined) => ({ go, refresh: () => undefined, now: () => Date.now() });
const recent = (title: string, feature: string | null, kind = "document"): RecentView => ({
  documentId: title.replace(/\W/g, ""),
  setId: null,
  title,
  feature,
  kind,
  issueKey: null,
  visitedAt: "2026-12-01T00:00:00Z",
});

describe("the sidebar's views", () => {
  it("lists Waiting for me, Active, Done and Projects with their counts; the current one is aria-current", () => {
    const side = new WorkSidebar(nav(), document.createElement("span"));
    document.body.append(side.el);
    const links = () => [...side.el.querySelectorAll<HTMLAnchorElement>(".side-link")];
    expect(links().map((a) => a.querySelector(".side-label")?.textContent)).toEqual([
      "Waiting for me",
      "Active",
      "Done",
      "Projects",
      "Archived",
    ]);
    expect(links().map((a) => a.getAttribute("href"))).toEqual([
      "/d/?tab=waiting",
      "/d/?tab=active",
      "/d/?tab=approved",
      "/d/?tab=projects",
      "/d/?tab=archived",
    ]);
    // No counts until they load.
    expect(links().every((a) => a.querySelector<HTMLElement>(".side-count")?.hidden)).toBe(true);
    side.setRoute("active", "active", { q: "x", agent: "", repo: "" });
    side.setCounts({ waiting: 2, active: 5, approved: 9, projects: 3, archived: 4 });
    expect(links().map((a) => a.querySelector(".side-count")?.textContent)).toEqual(["2", "5", "9", "3", "4"]);
    expect(links().map((a) => a.getAttribute("aria-current"))).toEqual([null, "page", null, null, null]);
    // The narrowing travels to Archived too.
    expect(links()[4].getAttribute("href")).toBe("/d/?tab=archived&q=x");
    // The narrowing travels with the document views, never to Projects.
    expect(links()[0].getAttribute("href")).toBe("/d/?tab=waiting&q=x");
    expect(links()[3].getAttribute("href")).toBe("/d/?tab=projects");
    // Waiting for me's count is filled (accent) only while something waits.
    expect(links()[0].querySelector(".side-count")?.classList.contains("strong")).toBe(true);
    side.setCounts({ waiting: 0, active: 5, approved: 9, projects: 3, archived: 4 });
    expect(links()[0].querySelector(".side-count")?.classList.contains("strong")).toBe(false);
    side.el.remove();
  });

  it("Recently opened shows the stage in full and the feature after it, with the full text as its title", () => {
    const side = new WorkSidebar(nav(), document.createElement("span"));
    expect(side.el.querySelector<HTMLElement>(".side-recent")?.hidden).toBe(true);
    side.setRecent([recent("Plan", "card checkout"), recent("Directions", "SSO", "design"), recent("Loose", null)]);
    const items = [...side.el.querySelectorAll<HTMLAnchorElement>(".recent-item")];
    expect(items.map((a) => a.querySelector(".recent-stage")?.textContent)).toEqual(["Plan", "Directions", "Loose"]);
    expect(items.map((a) => a.querySelector(".recent-feature")?.textContent ?? null)).toEqual([
      "· card checkout",
      "· SSO",
      null,
    ]);
    expect(items.map((a) => a.title)).toEqual(["Plan · card checkout", "Directions · SSO", "Loose"]);
    expect(items[1].querySelector("svg")).not.toBeNull();
    expect(recentParts(recent("Same", "Same")).feature).toBeNull();
  });
});

describe("the search box", () => {
  it("emptied while a search is applied (✕, Escape or deleting the text) drops q at once; typing waits for Enter", () => {
    const go = vi.fn();
    const side = new WorkSidebar(nav(go), document.createElement("span"));
    document.body.append(side.el);
    side.setRoute("active", "active", { q: "wire", agent: "a1", repo: "" });
    const input = side.searchInput;
    expect(input.value).toBe("wire");
    expect(input.getAttribute("aria-label")).toBe("Search or jump to");
    input.value = "wires";
    input.dispatchEvent(new Event("input"));
    expect(go).not.toHaveBeenCalled();
    input.value = "";
    input.dispatchEvent(new Event("search"));
    expect(go).toHaveBeenLastCalledWith("/d/?tab=active&agent=a1");
    input.value = "";
    input.dispatchEvent(new Event("input"));
    expect(go).toHaveBeenCalledTimes(2);
    // Escape empties the box and clears the search, in every browser (Firefox has no search event).
    go.mockClear();
    input.value = "wire";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(input.value).toBe("");
    expect(go).toHaveBeenLastCalledWith("/d/?tab=active&agent=a1");
    // Submitting searches the view shown; from Projects (or off the index) it searches Active.
    go.mockClear();
    input.value = "plan";
    input.form!.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(go).toHaveBeenLastCalledWith("/d/?tab=active&q=plan&agent=a1");
    side.setRoute("projects", null, NO_QUERY);
    input.value = "plan";
    input.form!.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(go).toHaveBeenLastCalledWith("/d/?tab=active&q=plan");
    // Off the index, an empty box changes nothing.
    go.mockClear();
    input.value = "";
    input.dispatchEvent(new Event("search"));
    expect(go).not.toHaveBeenCalled();
    side.el.remove();
  });

  it("Ctrl K and ⌘ K focus it", () => {
    const side = new WorkSidebar(nav(), document.createElement("span"));
    document.body.append(side.el);
    expect(side.el.querySelector(".side-kbd")?.textContent).toBe("Ctrl K");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    expect(document.activeElement).toBe(side.searchInput);
    side.searchInput.blur();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "K", metaKey: true, bubbles: true }));
    expect(document.activeElement).toBe(side.searchInput);
    side.el.remove();
  });
});
