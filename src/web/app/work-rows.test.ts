// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { WorkRowView } from "./work-api.js";
import { keepFocus, renderRow, safeHttpUrl, trackerLink, trackerName, type WorkNav } from "./work-rows.js";

const nav: WorkNav = { go: () => undefined, refresh: () => undefined, now: () => Date.parse("2026-11-29T12:00:00Z") };

const row = (over: Partial<WorkRowView> = {}): WorkRowView => ({
  id: "s1",
  kind: "set",
  title: "Stories",
  issue: { provider: "jira", key: "PROJ-1", title: "Lead", url: null, workItemId: "w1" },
  agentId: "a1",
  agentName: "pm-stories",
  repository: null,
  state: { summary: "Draft", tone: "draft", done: false, archived: false, progress: { approved: 0, total: 1 } },
  waitingOn: "",
  updatedAt: "2026-11-29T11:00:00Z",
  approvedAt: null,
  documents: [],
  rejectedCount: 0,
  working: null,
  ask: null,
  askedAt: null,
  ...over,
});

describe("tracker links", () => {
  it("links only http: and https: URLs, never javascript:, data: or relative ones", () => {
    expect(safeHttpUrl("https://acme.atlassian.net/browse/PROJ-1")).toBe("https://acme.atlassian.net/browse/PROJ-1");
    expect(safeHttpUrl("http://jira.local/browse/X-1")).toBe("http://jira.local/browse/X-1");
    for (const bad of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      " javascript:alert(1)",
      "data:text/html,x",
      "/d/x",
      "",
      null,
    ])
      expect(safeHttpUrl(bad)).toBeNull();
  });

  it("draws Open in Jira ↗ / Open in GitHub ↗, and nothing for a javascript: URL", () => {
    const jira = trackerLink({ provider: "jira", url: "https://acme.atlassian.net/browse/PROJ-1" });
    expect(jira?.textContent).toBe("Open in Jira ↗");
    expect(jira?.getAttribute("href")).toBe("https://acme.atlassian.net/browse/PROJ-1");
    expect(jira?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(trackerLink({ provider: "github", url: "https://github.com/o/r/issues/2" })?.textContent).toBe(
      "Open in GitHub ↗",
    );
    expect(trackerLink({ provider: "jira", url: "javascript:alert(1)" })).toBeNull();
    expect(trackerName("jira")).toBe("Jira");
    expect(trackerName("github")).toBe("GitHub");
  });

  it("shows the tracker's name beside the row's key; the key opens the issue view", () => {
    const el = renderRow(row(), { api: {} as never, nav, expanded: new Set() });
    expect(el.querySelector(".w-issue")?.textContent).toBe("PROJ-1");
    expect(el.querySelector(".w-issue")?.getAttribute("href")).toBe("/d/?issue=jira:PROJ-1");
    expect(el.querySelector(".w-tracker")?.textContent).toBe("Jira");
  });
});

describe("keepFocus", () => {
  it("puts focus back on the redrawn control with the same focus key", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const draw = () => {
      root.replaceChildren(renderRow(row(), { api: {} as never, nav, expanded: new Set() }));
    };
    draw();
    root.querySelector<HTMLElement>(".w-toggle")!.focus();
    const before = document.activeElement;
    keepFocus(root, draw);
    expect(document.activeElement).not.toBe(before);
    expect((document.activeElement as HTMLElement).dataset.focusKey).toBe("row:s1:toggle");
  });

  it("falls back to the row's toggle when the focused control is gone (Attach became Detach)", () => {
    const root = document.createElement("div");
    document.body.append(root);
    root.replaceChildren(renderRow(row({ issue: null }), { api: {} as never, nav, expanded: new Set() }));
    root.querySelector<HTMLElement>('[data-focus-key="row:s1:attach"]')!.focus();
    keepFocus(root, () => root.replaceChildren(renderRow(row(), { api: {} as never, nav, expanded: new Set() })));
    expect((document.activeElement as HTMLElement).dataset.focusKey).toBe("row:s1:toggle");
  });
});
