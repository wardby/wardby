// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { ProjectHistoryView } from "./work-api.js";
import { historyState, renderHistory, type HistoryProps } from "./work-history.js";

const LONG = "Checkout: card-on-file storage, tokenisation and the repeat-purchase flow for returning customers";

const event = (i: number, over: Partial<ProjectHistoryView> = {}): ProjectHistoryView => ({
  id: `ev${i}`,
  at: new Date(Date.UTC(2026, 11, 1) + (100 - i) * 60_000).toISOString(),
  kind: "approved",
  actor: "Lee",
  document: { id: `d${i}`, title: `Doc ${i}`, pagePath: `/d/d${i}` },
  version: 2,
  note: null,
  ...over,
});
const started: ProjectHistoryView = {
  id: null,
  at: "2026-11-30T10:00:00Z",
  kind: "project_started",
  actor: null,
  document: null,
  version: null,
  note: null,
};

/** Renders History into a host that redraws itself as the page would. */
function mount(over: Partial<HistoryProps> = {}) {
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  const props: HistoryProps = {
    projectId: "p1",
    entries: [],
    count: 0,
    more: false,
    state: historyState(),
    load: () => Promise.reject(new Error("not used")),
    redraw: () => draw(),
    ...over,
  };
  const draw = () => host.replaceChildren(renderHistory(props));
  draw();
  const rows = () => [...host.querySelectorAll<HTMLLIElement>(".p-history-list > li")];
  const button = (name: RegExp) =>
    [...host.querySelectorAll<HTMLButtonElement>(".p-history-foot button")].find((b) => name.test(b.textContent ?? ""));
  return { host, props, rows, button };
}

describe("project History (work-history.ts)", () => {
  it("shows the newest 5 of 20 with Show all (20), and Show all shows every one", () => {
    const entries = Array.from({ length: 20 }, (_, i) => event(i));
    const { rows, button } = mount({ entries, count: 20 });
    expect(rows()).toHaveLength(5);
    expect(rows()[0].textContent).toContain("Doc 0");
    const all = button(/^Show all \(20\)$/);
    expect(all).toBeDefined();
    all!.click();
    expect(rows()).toHaveLength(20);
    expect(button(/^Show all/)).toBeUndefined();
    button(/^Show fewer$/)!.click();
    expect(rows()).toHaveLength(5);
  });

  it("has no control with 5 entries or fewer", () => {
    const { rows, host } = mount({ entries: [event(0), event(1), event(2), event(3), started], count: 5 });
    expect(rows()).toHaveLength(5);
    expect(host.querySelector(".p-history-foot")).toBeNull();
  });

  it("keeps Show all open across a redraw with a fresh first page (a live refresh)", () => {
    const state = historyState();
    const first = mount({ entries: Array.from({ length: 8 }, (_, i) => event(i)), count: 8, state });
    first.button(/^Show all/)!.click();
    const again = mount({ entries: Array.from({ length: 8 }, (_, i) => event(i)), count: 8, state });
    expect(again.rows()).toHaveLength(8);
  });

  it("Show more loads the page before the last event, back to Project started", async () => {
    const entries = Array.from({ length: 20 }, (_, i) => event(i));
    const older = [...Array.from({ length: 3 }, (_, i) => event(20 + i)), started];
    const load = vi.fn(async () => ({ entries: older, more: false }));
    const { rows, button } = mount({ entries, count: 24, more: true, load });
    button(/^Show all \(24\)$/)!.click();
    expect(rows()).toHaveLength(20);
    button(/^Show more$/)!.click();
    expect(load).toHaveBeenCalledWith("p1", "ev19");
    await vi.waitFor(() => expect(rows()).toHaveLength(24));
    expect(rows().at(-1)!.textContent).toContain("Project started");
    expect(button(/^Show more$/)).toBeUndefined();
  });

  it("a failed Show more says so and can be tried again", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("boom"));
    const { host, button } = mount({
      entries: Array.from({ length: 20 }, (_, i) => event(i)),
      count: 30,
      more: true,
      load,
    });
    button(/^Show all/)!.click();
    button(/^Show more$/)!.click();
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
    expect(button(/^Show more$/)).toBeDefined();
  });

  it("long titles and notes render on one line, the full text in the title and the accessible name", () => {
    const note = `${LONG}. Say where card details are kept before this goes further.`;
    const { rows } = mount({
      entries: [event(0, { kind: "changes_requested", document: { id: "d0", title: LONG, pagePath: "/d/d0" }, note })],
      count: 1,
    });
    const row = rows()[0];
    const link = row.querySelector<HTMLAnchorElement>("a.p-history-doc")!;
    expect(link.title).toBe(`${LONG} v2`);
    expect(link.getAttribute("aria-label")).toBe(`${LONG} v2`);
    expect(link.getAttribute("href")).toBe("/d/d0");
    expect(row.querySelector(".p-history-what")!.textContent).toBe("Lee requested changes");
    const n = row.querySelector<HTMLButtonElement>("button.p-history-note")!;
    expect(n.title).toBe(note);
    expect(n.getAttribute("aria-expanded")).toBe("false");
    n.click();
    expect(row.querySelector("button.p-history-note")!.getAttribute("aria-expanded")).toBe("true");
  });

  it("words the project's start and an event with no actor", () => {
    const { rows } = mount({ entries: [event(0, { actor: null, kind: "archived" }), started], count: 2 });
    expect(rows()[0].querySelector(".p-history-what")!.textContent).toBe("Someone archived");
    expect(rows()[1].textContent).toContain("Project started");
  });
});
