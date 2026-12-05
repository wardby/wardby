// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { ProjectDetailView, WorkApi } from "./work-api.js";
import { WorkProject } from "./work-project.js";

const nav = { go: () => undefined, refresh: () => undefined, now: () => Date.parse("2026-11-29T12:00:00Z") };

const project = (over: Partial<ProjectDetailView> = {}): ProjectDetailView => ({
  id: "w1",
  name: "Lead-to-cash",
  issue: { provider: "jira", key: "PROJ-1", title: "Lead", url: null },
  strip: { stages: [], children: [], done: false, here: null },
  waitingOn: "",
  updatedAt: "2026-11-29T11:00:00Z",
  href: "/d/?issue=jira:PROJ-1",
  block: null,
  pinned: [],
  status: [],
  park: { workItemId: "w1", state: null, reason: null },
  sets: [],
  children: [],
  ...over,
});

async function draw(p: ProjectDetailView, api: Partial<Record<keyof WorkApi, unknown>> = {}) {
  document.body.replaceChildren();
  const view = new WorkProject(
    { project: () => Promise.resolve(p), ...api } as unknown as WorkApi,
    nav,
    () => undefined,
  );
  document.body.append(view.el);
  await view.show({ issue: "jira:PROJ-1" });
  return view.el;
}

describe("the project page's Status and Pinned sections", () => {
  it("puts Status first, then Pinned, then the strip, each excerpt as text", async () => {
    const evil = "<img src=x onerror=alert(1)>";
    const el = await draw(
      project({
        status: [
          {
            documentId: "st1",
            kind: "document",
            title: "Loop status",
            excerpt: `# Round 3\n\nAll **green** ${evil}`,
            truncated: true,
            by: "router",
            version: 4,
            updatedAt: "2026-11-29T09:00:00Z",
            pagePath: "/d/st1",
          },
        ],
        pinned: [
          {
            documentId: "p1",
            kind: "document",
            title: "Chosen proposal",
            state: "finished",
            label: "QA: Pass",
            pinnedBy: "router",
            note: evil,
            pagePath: "/d/p1",
          },
        ],
      }),
    );
    const order = [...el.querySelectorAll("h2")].map((x) => x.textContent);
    expect(order.slice(0, 3)).toEqual(["Status", "Pinned", "Work"]);
    const excerpt = el.querySelector(".status-excerpt")!.textContent;
    expect(excerpt).toContain("Round 3");
    expect(excerpt).toContain("All green");
    expect(excerpt.endsWith("…")).toBe(true);
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector(".status-meta")?.textContent).toBe("router · v4 · updated 3h · Open");
    expect(el.querySelector(".status-open")?.getAttribute("href")).toBe("/d/st1");
    const pin = el.querySelector(".pin-row")!;
    expect(pin.textContent).toContain("Closed · Finished — QA: Pass");
    expect(pin.textContent).toContain("pinned by router");
    expect(pin.querySelector(".pin-note")?.textContent).toBe(evil);
  });

  it("draws no Status or Pinned section when there are none", async () => {
    const el = await draw(project());
    expect([...el.querySelectorAll("h2")].map((x) => x.textContent)).toEqual(["Work"]);
  });

  it("Unpin posts the pin off for the issue", async () => {
    const pin = vi.fn().mockResolvedValue({});
    const el = await draw(
      project({
        pinned: [
          {
            documentId: "p1",
            kind: "document",
            title: "T",
            state: "draft",
            label: null,
            pinnedBy: "Sam",
            note: null,
            pagePath: "/d/p1",
          },
        ],
      }),
      { pin },
    );
    el.querySelector<HTMLButtonElement>('[data-focus-key="unpin:p1"]')!.click();
    expect(pin).toHaveBeenCalledWith("p1", "w1", false);
  });

  it("shows the issue's Parked mark with its reason, and Reopen", async () => {
    const workState = vi.fn().mockResolvedValue({ ok: true });
    const el = await draw(project({ park: { workItemId: "w1", state: "parked", reason: "Waiting on legal" } }), {
      workState,
    });
    expect(el.querySelector(".w-flag-parked")?.textContent).toBe("Parked — Waiting on legal");
    el.querySelector<HTMLButtonElement>('[data-focus-key="issue-reopen"]')!.click();
    expect(workState).toHaveBeenCalledWith({ workItemId: "w1" }, "open");
  });
});
