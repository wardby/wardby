// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { ApiError, type ArchivedRowView, type WorkApi } from "./work-api.js";
import { renderArchivedTable } from "./work-archived.js";
import type { WorkNav } from "./work-rows.js";

const NOW = Date.parse("2026-12-12T12:00:00Z");

const archived = (id: string, over: Partial<ArchivedRowView> = {}): ArchivedRowView => ({
  id,
  title: `Doc ${id}`,
  kind: "document",
  version: 2,
  pagePath: `/d/${id}`,
  archivedAt: "2026-12-10T12:00:00Z",
  canUnarchive: true,
  set: null,
  ...over,
});

function setup(rows: ArchivedRowView[], unarchive = vi.fn(() => Promise.resolve({}))) {
  const refresh = vi.fn();
  const nav: WorkNav = { go: vi.fn(), refresh, now: () => NOW };
  const api = { unarchive } as unknown as WorkApi;
  const el = renderArchivedTable(rows, { api, nav });
  document.body.replaceChildren(el);
  return { el, unarchive, refresh };
}

const cells = (tr: Element) => [...tr.querySelectorAll("td")].map((td) => td.textContent?.trim());

describe("the Archived tab's table", () => {
  it("lists each archived document: its page, its set, when it was archived, and Unarchive", () => {
    const { el } = setup([
      archived("a", { set: { id: "s1", name: "Login flow", wholeSetArchived: false } }),
      archived("b", { kind: "design", set: { id: "s2", name: "Old homepage", wholeSetArchived: true } }),
      archived("c"),
    ]);
    expect(el.querySelector("caption")?.textContent).toBe("Archived");
    expect([...el.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual([
      "Document",
      "Set",
      "Archived",
      "Actions",
    ]);
    const rows = [...el.querySelectorAll("tbody tr")];
    expect(rows).toHaveLength(3);
    expect(rows[0].querySelector<HTMLAnchorElement>("td a")?.getAttribute("href")).toBe("/d/a");
    expect(cells(rows[0])[0]).toBe("Doc a v2");
    expect(cells(rows[0])[1]).toBe("Login flow");
    // A design says so; a set whose every document is archived says that too.
    expect(cells(rows[1])[0]).toBe("Doc b Design · v2");
    expect(cells(rows[1])[1]).toBe("Old homepage Whole set archived");
    expect(cells(rows[2])[1]).toBe("—");
    expect(rows[0].querySelector("time")?.getAttribute("datetime")).toBe("2026-12-10T12:00:00Z");
    const btn = rows[0].querySelector<HTMLButtonElement>("button")!;
    expect(btn.textContent).toBe("Unarchive");
    expect(btn.getAttribute("aria-label")).toBe("Unarchive Doc a");
  });

  it("offers Unarchive only to the owner", () => {
    const { el } = setup([archived("a", { canUnarchive: false })]);
    expect(el.querySelector("tbody button")).toBeNull();
  });

  it("Unarchive brings the document back, then the page refreshes", async () => {
    const { el, unarchive, refresh } = setup([archived("a")]);
    const btn = el.querySelector<HTMLButtonElement>("tbody button")!;
    btn.click();
    expect(btn.disabled).toBe(true);
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(unarchive).toHaveBeenCalledWith("a");
  });

  it("a refused Unarchive says why on its row and lets you try again", async () => {
    const unarchive = vi.fn(() => Promise.reject(new ApiError("document_access_denied", 403)));
    const { el, refresh } = setup([archived("a")], unarchive);
    const btn = el.querySelector<HTMLButtonElement>("tbody button")!;
    btn.click();
    await vi.waitFor(() => expect(el.querySelector("[role=alert]")?.textContent).toBeTruthy());
    expect(btn.disabled).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
  });
});
