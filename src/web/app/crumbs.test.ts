// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { crumbLabels, renderCrumbs, renderWorkingBar, workingBarHost, workingBarText } from "./crumbs.js";
import { h } from "./dom.js";

const NOW = Date.parse("2026-11-29T12:00:00Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const page = () => ({ title: h("b", { class: "title" }, "Story v3"), version: h("span", { class: "badge" }, "v3") });

describe("renderCrumbs", () => {
  it("links every crumb but the last; the last is the page's own title element", () => {
    const { title, version } = page();
    const el = renderCrumbs(
      [
        { label: "Work", href: "/d/" },
        { label: "PROJ-1 Lead-to-cash", href: "/d/?issue=jira:PROJ-1" },
        { label: "Stories", href: "/d/?issue=jira:PROJ-1#stage-s" },
        { label: "Story v3", href: null },
      ],
      title,
      version,
    );
    const links = [...el.querySelectorAll("a")];
    expect(links.map((a) => a.textContent)).toEqual(["Work", "PROJ-1 Lead-to-cash", "Stories"]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/d/",
      "/d/?issue=jira:PROJ-1",
      "/d/?issue=jira:PROJ-1#stage-s",
    ]);
    // A narrow bar cuts the crumbs: each keeps its whole label on hover.
    expect(links.map((a) => a.getAttribute("title"))).toEqual(["Work", "PROJ-1 Lead-to-cash", "Stories"]);
    expect(el.querySelector(".title")).toBe(title);
    title.textContent = "Renamed";
    expect(el.textContent).toContain("Renamed");
    expect(el.textContent).not.toContain("Story v3Story");
  });

  it("marks the stage crumb, which a narrow bar never cuts: the project crumb gives way first (#721 R16 3.5)", () => {
    const { title, version } = page();
    const el = renderCrumbs(
      [
        { label: "Work", href: "/d/" },
        { label: "saved searches (smart alerts)", href: "/d/?work=w" },
        { label: "Critique of gift wrap directions", href: "/d/?work=w#stage-s" },
        { label: "Story v3", href: null },
      ],
      title,
      version,
    );
    const crumbs = [...el.querySelectorAll(".crumb")];
    expect(crumbs.map((c) => c.classList.contains("crumb-stage"))).toEqual([false, false, true]);
    expect(crumbs[2].textContent).toBe("Critique of gift wrap directions");
  });

  it("puts Next, Based on and the working bar in one status row under the top bar (#721 R16 3.5, designer step A)", async () => {
    const { statusRow } = await import("./crumbs.js");
    const working = h("div", { class: "working-bar-host" });
    const next = h("span", { class: "next-stage based-on", hidden: true });
    const based = h("span", { class: "based-on", hidden: true });
    const row = statusRow(working, next, based);
    expect(row.className).toBe("status-row");
    expect([...row.children]).toEqual([working, next, based]);
  });

  it("cuts the words the crumbs share from the left, so the part that differs shows; never Work (#721)", () => {
    expect(crumbLabels(["Work", "Expense hub first visit", "expense-hub-first-visit-design"])).toEqual([
      "Work",
      "Expense hub first visit",
      "…design",
    ]);
    // The same trail on every document of the project, whatever its title (#721 FR5): each cut crumb keeps the part
    // that differs.
    expect(crumbLabels(["Work", "ux4-gift-messaging", "ux4-gift-messaging-critique"])).toEqual([
      "Work",
      "ux4-gift-messaging",
      "…critique",
    ]);
    // Nothing shared: every label whole.
    expect(crumbLabels(["Work", "PROJ-1 Lead-to-cash", "Stories"])).toEqual(["Work", "PROJ-1 Lead-to-cash", "Stories"]);
    const title = h("b", { class: "title" }, "Expense hub first visit prototype F3");
    const el = renderCrumbs(
      [
        { label: "Work", href: "/d/" },
        { label: "Expense hub first visit", href: "/d/?issue=jira:P-1" },
        { label: "expense-hub-first-visit-design", href: "/d/?issue=jira:P-1#stage-s" },
        { label: "Expense hub first visit prototype F3", href: null },
      ],
      title,
      null,
    );
    const links = [...el.querySelectorAll("a")];
    expect(links.map((a) => a.textContent)).toEqual(["Work", "Expense hub first visit", "…design"]);
    expect(links[0].classList.contains("crumb-root")).toBe(true);
    // The whole label stays the tooltip and the accessible name.
    expect(links[2].getAttribute("title")).toBe("expense-hub-first-visit-design");
    expect(links[2].getAttribute("aria-label")).toBe("expense-hub-first-visit-design");
    expect(links[1].hasAttribute("aria-label")).toBe(false);
    // A cut crumb keeps its part (styles.css .crumb-cut); a whole one may give way.
    expect(links[2].classList.contains("crumb-cut")).toBe(true);
    expect(links[1].classList.contains("crumb-cut")).toBe(false);
  });

  it("folds the middle crumbs behind a … button that expands them", () => {
    const { title, version } = page();
    const el = renderCrumbs(
      [
        { label: "Work", href: "/d/" },
        { label: "P", href: "/d/?issue=x" },
        { label: "Set", href: "/d/?issue=x#stage-s" },
        { label: "T", href: null },
      ],
      title,
      version,
    );
    const fold = el.querySelector<HTMLButtonElement>("button.crumb-fold");
    expect(fold?.textContent).toBe("…");
    expect(fold?.getAttribute("aria-expanded")).toBe("false");
    expect([...el.querySelectorAll(".crumb-mid")].map((c) => c.textContent)).toEqual(["P"]);
    fold?.click();
    expect(fold?.getAttribute("aria-expanded")).toBe("true");
    expect(el.classList.contains("crumbs-open")).toBe(true);
    fold?.click();
    expect(fold?.getAttribute("aria-expanded")).toBe("false");
  });

  it("has no fold when there is no middle crumb", () => {
    const { title, version } = page();
    const el = renderCrumbs(
      [
        { label: "Work", href: "/d/" },
        { label: "Notes", href: null },
      ],
      title,
      version,
    );
    expect(el.querySelector("button")).toBeNull();
  });

  it("a guest's single crumb is only the title", () => {
    const { title, version } = page();
    const el = renderCrumbs([{ label: "Story v3", href: null }], title, version);
    expect(el.querySelector("a")).toBeNull();
    expect(el.textContent).toBe("Story v3v3");
  });

  it("renders labels as text and refuses a link outside /d/", () => {
    const { title, version } = page();
    const el = renderCrumbs(
      [
        { label: "<img src=x onerror=alert(1)>", href: "javascript:alert(1)" },
        { label: "Other", href: "https://evil.example/d/" },
        { label: "T", href: null },
      ],
      title,
      version,
    );
    expect(el.querySelector("a")).toBeNull();
    expect(el.querySelector("img")).toBeNull();
    expect(el.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});

describe("the working bar", () => {
  afterEach(() => vi.useRealTimers());

  it("says who is working and for how long, starting, failed, or nothing", () => {
    const bar = (m: Parameters<typeof renderWorkingBar>[0]) => renderWorkingBar(m, NOW)?.textContent;
    expect(bar({ agentName: "pm-stories", startedAt: at(4), status: "working" })).toBe(
      "pm-stories is working on this set · started 4 min ago",
    );
    expect(bar({ agentName: "pm-stories", startedAt: at(0), status: "starting" })).toBe("pm-stories starting");
    expect(bar({ agentName: "pm", startedAt: "not a date", status: "working" })).toBe(
      "pm is working on this set · started 0 min ago",
    );
    expect(bar({ agentName: "pm-stories", startedAt: at(9), status: "failed" })).toBe("the last run failed");
    expect(renderWorkingBar(null)).toBeNull();
    // The router deciding, then the agent it started: Work's words, one name each, never "<router> is working" then
    // "<agent> is working" (#721 R7-4).
    const deciding = { kind: "deciding" as const, agentName: "feature-router", startedAt: at(1) };
    expect(bar({ agentName: "feature-router", startedAt: at(1), status: "working", stage: deciding })).toBe(
      "Choosing what starts next…",
    );
    const next = { kind: "next" as const, agentName: "loop-critic", startedAt: at(3) };
    expect(bar({ agentName: "loop-critic", startedAt: at(3), status: "working", stage: next })).toBe(
      "loop-critic is writing the next stage · started 3 min ago",
    );
    expect(workingBarText({ agentName: "a", startedAt: at(0), status: "working" }, NOW)).toContain("started 0 min ago");
  });

  it("sits in a status region, ticks every 30 s, and stops when removed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const host = workingBarHost({ agentName: "pm", startedAt: at(1), status: "working" });
    document.body.append(host.el);
    expect(host.el.getAttribute("role")).toBe("status");
    expect(host.el.textContent).toContain("started 1 min ago");
    vi.advanceTimersByTime(60_000);
    expect(host.el.textContent).toContain("started 2 min ago");
    host.set(null);
    expect(host.el.textContent).toBe("");
    expect(vi.getTimerCount()).toBe(0);
    host.set({ agentName: "pm", startedAt: at(0), status: "working" });
    expect(vi.getTimerCount()).toBe(1);
    host.el.remove();
    vi.advanceTimersByTime(30_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves the region alone when a refetch shows the same mark", () => {
    const m = { agentName: "pm", startedAt: at(0), status: "working" as const };
    const host = workingBarHost(m);
    const first = host.el.firstElementChild;
    host.set({ ...m });
    expect(host.el.firstElementChild).toBe(first);
  });
});
