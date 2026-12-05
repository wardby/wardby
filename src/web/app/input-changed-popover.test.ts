// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  INPUT_CHANGES_HEADING,
  inputChangedFlag,
  inputChangeItems,
  moreText,
  unreadableText,
  versionStepText,
} from "./input-changed-popover.js";
import type { InputChangeLine, InputChangesView } from "./work-api.js";

const line = (n: number, over: Partial<InputChangeLine> = {}): InputChangeLine => ({
  documentId: `in${n}`,
  kind: "document",
  title: `Input ${n}`,
  pagePath: `/d/in${n}`,
  from: 1,
  to: 2,
  by: "Ann",
  at: "2026-11-29T10:00:00Z",
  ...over,
});
const group = (id: string, lines: InputChangeLine[], unreadable = 0) => ({
  documentId: id,
  kind: "document",
  title: `Doc ${id}`,
  pagePath: `/d/${id}`,
  lines,
  unreadable,
});

describe("Input changed popover", () => {
  it("words a line's version step, an unreadable count and the overflow", () => {
    expect(versionStepText(1, 2)).toBe("v1 → v2");
    expect(versionStepText(3, 7)).toBe("v3 → v7");
    expect(unreadableText(1)).toBe("1 input you can't read");
    expect(unreadableText(2)).toBe("2 inputs you can't read");
    expect(moreText(3)).toBe("and 3 more");
  });

  it("a document's popover lists its lines, then the unreadable count, with no group title", () => {
    const view: InputChangesView = { groups: [group("d1", [line(1), line(2)], 1)] };
    const { items, more } = inputChangeItems(view, false);
    expect(items.map((i) => i.kind)).toEqual(["line", "line", "unreadable"]);
    expect(more).toBe(0);
  });

  it("a set's popover groups the lines under each document's title", () => {
    const view: InputChangesView = { groups: [group("d1", [line(1)]), group("d2", [line(2)], 2)] };
    const { items } = inputChangeItems(view, true);
    expect(items.map((i) => (i.kind === "group" ? `# ${i.title}` : i.kind))).toEqual([
      "# Doc d1",
      "line",
      "# Doc d2",
      "line",
      "unreadable",
    ]);
  });

  it("caps at 8 lines (titles not counted), leaves out a title with nothing shown, and counts the rest", () => {
    const view: InputChangesView = {
      groups: [
        group(
          "d1",
          [1, 2, 3, 4, 5].map((n) => line(n)),
        ),
        group(
          "d2",
          [6, 7, 8].map((n) => line(n)),
          1,
        ),
        group("d3", [line(9)]),
      ],
    };
    const { items, more } = inputChangeItems(view, true);
    expect(items.filter((i) => i.kind !== "group")).toHaveLength(8);
    expect(items.filter((i) => i.kind === "group").map((i) => (i.kind === "group" ? i.documentId : ""))).toEqual([
      "d1",
      "d2",
    ]);
    // d2's unreadable count and d3's line.
    expect(more).toBe(2);
  });

  it("renders as text: the heading, the linked title, v1 → v2, the author and a <time> with the exact time", async () => {
    const view: InputChangesView = {
      groups: [group("d1", [line(1, { title: "<b>Spec</b>", by: "pm-writer" })], 1)],
    };
    const load = vi.fn(async () => view);
    const flag = inputChangedFlag({
      target: { documentId: "d1" },
      load,
      now: () => Date.parse("2026-11-29T12:00:00Z"),
    });
    document.body.append(flag);
    const button = flag.querySelector("button")!;
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(load).not.toHaveBeenCalled();
    flag.dispatchEvent(new MouseEvent("mouseenter"));
    expect(button.getAttribute("aria-expanded")).toBe("true");
    await vi.waitFor(() => expect(flag.querySelector(".ic-line")).not.toBeNull());
    expect(load).toHaveBeenCalledTimes(1);
    const pop = flag.querySelector(".ic-popover")!;
    expect(pop.querySelector("h3")?.textContent).toBe(INPUT_CHANGES_HEADING);
    const first = pop.querySelector(".ic-line")!;
    expect(first.querySelector("a")?.getAttribute("href")).toBe("/d/in1");
    expect(first.querySelector("a")?.textContent).toBe("<b>Spec</b>");
    expect(first.querySelector("b")).toBeNull();
    expect(first.textContent).toContain("v1 → v2 · pm-writer · ");
    expect(first.querySelector("time")?.getAttribute("datetime")).toBe("2026-11-29T10:00:00.000Z");
    expect(first.querySelector("time")?.getAttribute("title")).not.toBe("");
    // The unreadable input: a count only.
    expect(pop.querySelectorAll(".ic-line")[1].textContent).toBe("1 input you can't read");
    // Escape closes it and leaves focus on the flag.
    button.focus();
    flag.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
    flag.remove();
  });
});
