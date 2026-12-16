// @vitest-environment jsdom
/**
 * The side bar around "Parts of this feature" (issue #820): the project's pinned line and the Pin toggle, the document
 * card on hover or focus, the foldable inputs, and the name filter behind the magnifier.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PartsDocument, PlanSetPayload, ProjectParts } from "../../core/plans/page-payload.js";
import { ApiError } from "./api.js";
import { CARD_DELAY_MS, shownCard } from "./parts-card.js";
import { renderPlanBar, setPlanBarPinner } from "./plan-bar.js";

const pd = (id: string, title: string, over: Partial<PartsDocument> = {}): PartsDocument => ({
  id,
  title,
  kind: "document",
  state: "in_review",
  stateWords: "In review",
  version: 1,
  label: "In review",
  option: null,
  removed: false,
  chosen: false,
  current: false,
  writing: false,
  pagePath: `/d/${id}`,
  ...over,
});

const stage = (key: string, label: string, documents: PartsDocument[], here = false) => ({
  key,
  label,
  mark: here ? ("progress" as const) : documents.length ? ("done" as const) : ("todo" as const),
  here,
  optional: false,
  headline: null,
  line: null,
  documents,
  chooseHref: null,
  working: null,
});

/** Checkout redesign: Directions, Critique (this page), Plan (not run); the issue as an input. */
const parts = (over: Partial<ProjectParts> = {}): ProjectParts => ({
  id: "proj-1",
  name: "Checkout redesign",
  summary: "Open · stage 2 of 3",
  issue: { provider: "jira", key: "PAY-1", href: "/d/?issue=jira:PAY-1" },
  pinned: [],
  canPin: [],
  stages: [
    stage("s1", "Directions", [
      pd("dir", "Directions brief", { state: "approved", stateWords: "Approved", label: "Approved" }),
    ]),
    stage(
      "s2",
      "Critique",
      [
        pd("crit", "Payment step critique and accessibility notes for returning buyers", {
          current: true,
          version: 2,
          label: "In review · 1 of 2 approved · waiting for Priya",
        }),
        pd("err", "Error copy review", { state: "draft", stateWords: "Being revised", label: "Being revised" }),
        pd("lay", "Payment step layout", { stateWords: "Chosen", label: "Chosen" }),
      ],
      true,
    ),
    stage("s3", "Plan", []),
  ],
  ...over,
});

/** A set's inputs, as the plan bar carries them (set-inputs.ts). */
const withInputs = (inputs: NonNullable<PlanSetPayload["inputs"]>): PlanSetPayload => ({
  setId: "set-1",
  number: 1,
  approved: 0,
  counted: 1,
  documents: [],
  inputs,
  asInput: true,
});
const input = (id: string, title: string, current = false) => ({
  id,
  title,
  kind: "document" as const,
  reviewState: "approved",
  stateWords: "Approved",
  pagePath: `/d/${id}`,
  current,
});

const mount = () => {
  const host = document.createElement("nav");
  document.body.append(host);
  return host;
};
const rowOf = (host: HTMLElement, id: string) =>
  [...host.querySelectorAll<HTMLElement>("li.parts-doc")].find((li) => li.dataset.docId === id)!;
const visibleTitles = (host: HTMLElement) =>
  [...host.querySelectorAll<HTMLElement>("li.parts-doc:not([hidden]) .plan-title")].map((t) => t.textContent);

beforeEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the pinned line", () => {
  it("shows the project's pins under its name as the work card's line: three links, then +N more", () => {
    const host = mount();
    const pins = ["Brand voice notes", "Payment step layout", "PAY-1 · Returning buyer checkout", "Old screens"].map(
      (title, i) => ({
        documentId: `p${i}`,
        title,
        kind: "document" as const,
        words: "Approved",
        pagePath: `/d/p${i}`,
      }),
    );
    renderPlanBar(host, undefined, parts({ pinned: pins }));
    const line = host.querySelector(".parts-head .p-pinned-line")!;
    expect(line.getAttribute("aria-label")).toBe("Pinned");
    expect([...line.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href"), a.title])).toEqual([
      ["Brand voice notes", "/d/p0", "Approved"],
      ["Payment step layout", "/d/p1", "Approved"],
      ["PAY-1 · Returning buyer checkout", "/d/p2", "Approved"],
    ]);
    expect(line.textContent).toContain("+1 more");
    // One pin per line: the separators are decorative and the side bar hides them.
    expect([...line.querySelectorAll("span:not([aria-hidden])")].map((s) => s.textContent)).toEqual(["+1 more"]);
  });

  it("adds nothing when the project has no pins", () => {
    const host = mount();
    renderPlanBar(host, undefined, parts());
    expect(host.querySelector(".p-pinned-line")).toBeNull();
  });

  it("offers Pin on a row the viewer may pin, pins at once, and goes back if the server refuses", async () => {
    const host = mount();
    let answer: (v: unknown) => void = () => undefined;
    let refuse: (e: unknown) => void = () => undefined;
    const pinner = vi.fn(
      () =>
        new Promise((ok, no) => {
          answer = ok;
          refuse = no;
        }),
    );
    setPlanBarPinner(host, pinner);
    const p = parts({ canPin: ["err", "lay"] });
    renderPlanBar(host, undefined, p);
    // Only where the server says the viewer may pin; none on the issue or a row they may not pin.
    expect(rowOf(host, "crit").querySelector(".w-pin")).toBeNull();
    const pin = rowOf(host, "err").querySelector<HTMLButtonElement>(".w-pin")!;
    // Icon only in the side bar: the word is the tooltip.
    expect(pin.textContent).toBe("");
    expect([pin.title, pin.getAttribute("aria-pressed"), pin.getAttribute("aria-label")]).toEqual([
      "Pin",
      "false",
      "Pin Error copy review",
    ]);
    pin.click();
    expect(pinner).toHaveBeenCalledWith("proj-1", "err", true);
    // Pinned at once: the line names it and the row's toggle is pressed, with focus kept on it.
    expect(host.querySelector(".p-pinned-line a")?.textContent).toBe("Error copy review");
    const pressed = rowOf(host, "err").querySelector<HTMLButtonElement>(".w-pin")!;
    expect([pressed.title, pressed.getAttribute("aria-pressed")]).toEqual(["Pinned", "true"]);
    expect(document.activeElement).toBe(pressed);
    answer({ pinned: true });
    await new Promise((r) => setTimeout(r, 0));

    // Unpin, refused: the pin comes back and the refusal shows under the head.
    pressed.click();
    expect(pinner).toHaveBeenLastCalledWith("proj-1", "err", false);
    expect(host.querySelector(".p-pinned-line")).toBeNull();
    refuse(new ApiError("project_pin_limit", 409));
    await new Promise((r) => setTimeout(r, 0));
    expect(host.querySelector(".p-pinned-line a")?.textContent).toBe("Error copy review");
    expect(host.querySelector(".parts-pin-err")?.textContent).toBe(
      "This project already has 10 pinned documents. Unpin one first.",
    );
  });

  it("ignores a second click while the first is still out, so a refusal undoes only its own change", async () => {
    const host = mount();
    let refuse: (e: unknown) => void = () => undefined;
    const pinner = vi.fn(
      () =>
        new Promise((_ok, no) => {
          refuse = no;
        }),
    );
    setPlanBarPinner(host, pinner);
    const pinned = [
      {
        documentId: "lay",
        title: "Payment step layout",
        kind: "document" as const,
        words: "Chosen",
        pagePath: "/d/lay",
      },
    ];
    renderPlanBar(host, undefined, parts({ canPin: ["err", "lay"], pinned }));
    rowOf(host, "err").querySelector<HTMLButtonElement>(".w-pin")!.click();
    rowOf(host, "err").querySelector<HTMLButtonElement>(".w-pin")!.click();
    expect(pinner).toHaveBeenCalledTimes(1);
    expect([...host.querySelectorAll(".p-pinned-line a")].map((a) => a.textContent)).toEqual([
      "Payment step layout",
      "Error copy review",
    ]);
    refuse(new ApiError("project_pin_limit", 409));
    await new Promise((r) => setTimeout(r, 0));
    expect([...host.querySelectorAll(".p-pinned-line a")].map((a) => a.textContent)).toEqual(["Payment step layout"]);
    // Done: the row takes clicks again.
    rowOf(host, "err").querySelector<HTMLButtonElement>(".w-pin")!.click();
    expect(pinner).toHaveBeenCalledTimes(2);
  });

  it("offers no Pin without a pinner (a guest's page)", () => {
    const host = mount();
    renderPlanBar(host, undefined, parts({ canPin: ["err"] }));
    expect(host.querySelector(".w-pin")).toBeNull();
  });
});

describe("the document card", () => {
  it("opens on keyboard focus with the full name, stage · kind · version and the label; Escape closes it", () => {
    const host = mount();
    renderPlanBar(host, undefined, parts());
    const link = rowOf(host, "crit").querySelector<HTMLElement>(".plan-chip")!;
    link.focus();
    const card = shownCard(host)!;
    expect(card.getAttribute("role")).toBe("tooltip");
    expect([...card.children].map((c) => c.textContent)).toEqual([
      "Payment step critique and accessibility notes for returning buyers",
      "Critique · Document · v2",
      "In review · 1 of 2 approved · waiting for Priya",
    ]);
    expect(link.getAttribute("aria-describedby")).toBe(card.id);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(shownCard(host)).toBeNull();
    expect(link.hasAttribute("aria-describedby")).toBe(false);
  });

  it("opens after a short rest of the pointer, and closes when it leaves the row", () => {
    vi.useFakeTimers();
    const host = mount();
    renderPlanBar(host, undefined, parts());
    const row = rowOf(host, "err");
    row.dispatchEvent(new MouseEvent("mouseenter"));
    expect(shownCard(host)).toBeNull();
    vi.advanceTimersByTime(CARD_DELAY_MS);
    expect(shownCard(host)?.querySelector(".parts-card-title")?.textContent).toBe("Error copy review");
    row.dispatchEvent(new MouseEvent("mouseleave"));
    expect(shownCard(host)).toBeNull();
  });

  it("never opens on a phone: not in the sheet, not under the sheet's width", () => {
    const host = mount();
    renderPlanBar(host, undefined, parts());
    const narrow = vi.fn(() => ({ matches: false }) as MediaQueryList);
    vi.stubGlobal("matchMedia", narrow);
    try {
      rowOf(host, "crit").querySelector<HTMLElement>(".plan-chip")!.focus();
      expect(shownCard(host)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
    // The phone's sheet (partsSheetButton): the list moved into an open dialog.
    const dialog = document.createElement("dialog");
    document.body.append(dialog);
    dialog.append(host);
    dialog.setAttribute("open", "");
    const link = rowOf(host, "err").querySelector<HTMLElement>(".plan-chip")!;
    link.focus();
    expect(document.activeElement).toBe(link);
    expect(shownCard(host)).toBeNull();
  });
});

describe("the inputs' disclosure", () => {
  it("folds to Inputs · N, opens to Inputs · not counted with the count, and remembers it for the project", () => {
    const host = mount();
    renderPlanBar(host, undefined, parts());
    const toggle = () => host.querySelector<HTMLButtonElement>(".parts-inputs-toggle")!;
    const list = () => host.querySelector<HTMLElement>(".parts-inputs .parts-docs")!;
    expect([toggle().textContent, toggle().getAttribute("aria-expanded"), list().hidden]).toEqual([
      "▾Inputs · not counted1",
      "true",
      false,
    ]);
    toggle().click();
    expect([toggle().textContent, toggle().getAttribute("aria-expanded"), list().hidden]).toEqual([
      "▸Inputs · 1",
      "false",
      true,
    ]);
    // Another page of the same project starts folded; another project does not.
    const other = mount();
    renderPlanBar(other, undefined, parts());
    expect(other.querySelector(".parts-inputs .parts-docs")?.hasAttribute("hidden")).toBe(true);
    const elsewhere = mount();
    renderPlanBar(elsewhere, undefined, parts({ id: "proj-2" }));
    expect(elsewhere.querySelector(".parts-inputs .parts-docs")?.hasAttribute("hidden")).toBe(false);
  });

  it("opens anyway on an input's own page", () => {
    localStorage.setItem("wardby.partsInputsFolded.set:set-1", "1");
    const host = mount();
    renderPlanBar(host, withInputs([input("a", "Brand voice notes"), input("b", "Old screens")]));
    expect(host.querySelector(".parts-inputs-label")?.textContent).toBe("Inputs · 2");
    renderPlanBar(host, withInputs([input("a", "Brand voice notes", true), input("b", "Old screens")]));
    expect(host.querySelector(".parts-inputs-label")?.textContent).toBe("Inputs · not counted");
  });
});

describe("the name filter", () => {
  const field = (host: HTMLElement) => host.querySelector<HTMLInputElement>(".parts-filter-input");
  const type = (host: HTMLElement, text: string) => {
    const f = field(host)!;
    f.value = text;
    f.dispatchEvent(new Event("input"));
  };

  it("hides behind the magnifier beside the name; opening it puts the cursor in the field", () => {
    const host = mount();
    renderPlanBar(host, undefined, parts());
    const open = host.querySelector<HTMLButtonElement>(".parts-head .parts-filter-open")!;
    expect([open.getAttribute("aria-label"), open.title, open.getAttribute("aria-expanded")]).toEqual([
      "Filter by name",
      "Filter by name (/)",
      "false",
    ]);
    expect(field(host)).toBeNull();
    open.click();
    expect(host.querySelector(".parts-filter-open")?.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(field(host));
  });

  it("narrows every group to the names that hold the text, bolds it, and folds stages with no match into one line", () => {
    const host = mount();
    const pins = [
      {
        documentId: "lay",
        title: "Payment step layout",
        kind: "document" as const,
        words: "Chosen",
        pagePath: "/d/lay",
      },
    ];
    renderPlanBar(host, undefined, parts({ pinned: pins }));
    host.querySelector<HTMLButtonElement>(".parts-filter-open")!.click();
    type(host, "PAY");
    expect(visibleTitles(host)).toEqual([
      "Payment step critique and accessibility notes for returning buyers",
      "Payment step layout",
      "PAY-1 · Jira",
    ]);
    expect([...host.querySelectorAll(".parts-hit")].map((b) => b.textContent)).toEqual(["Pay", "Pay", "Pay", "PAY"]);
    expect(host.querySelector(".parts-filter-count")?.textContent).toBe("3 of 5 match");
    expect(host.querySelector(".parts-nomatch")?.textContent).toBe("No match in Directions, Plan");
    expect(host.querySelector(".parts-inputs-count")?.textContent).toBe("1 of 1");
    // The field keeps focus and its caret through the re-render.
    expect(document.activeElement).toBe(field(host));
  });

  it("matches every pin while filtering, not only the three the line shows", () => {
    const host = mount();
    const pins = ["Brand voice notes", "Copy deck", "Error states", "Payment step layout"].map((title, i) => ({
      documentId: `p${i}`,
      title,
      kind: "document" as const,
      words: "Approved",
      pagePath: `/d/p${i}`,
    }));
    renderPlanBar(host, undefined, parts({ pinned: pins }));
    expect(host.querySelectorAll(".p-pinned-line a")).toHaveLength(3);
    host.querySelector<HTMLButtonElement>(".parts-filter-open")!.click();
    type(host, "payment");
    expect(
      [...host.querySelectorAll<HTMLAnchorElement>(".p-pinned-line a")]
        .filter((a) => !a.hidden)
        .map((a) => a.textContent),
    ).toEqual(["Payment step layout"]);
  });

  it("opens a folded stage while filtering, and puts it back once the filter closes", () => {
    const host = mount();
    renderPlanBar(host, undefined, parts());
    const dirDocs = () => host.querySelector<HTMLElement>("#parts-stage-0")!;
    expect(dirDocs().hidden).toBe(true);
    host.querySelector<HTMLButtonElement>(".parts-filter-open")!.click();
    type(host, "brief");
    expect(dirDocs().hidden).toBe(false);
    field(host)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(field(host)).toBeNull();
    expect(dirDocs().hidden).toBe(true);
    expect(visibleTitles(host)).toHaveLength(5);
    expect(document.activeElement).toBe(host.querySelector(".parts-filter-open"));
  });

  it("says when nothing is named so, with Clear", () => {
    const host = mount();
    renderPlanBar(host, undefined, parts());
    host.querySelector<HTMLButtonElement>(".parts-filter-open")!.click();
    type(host, "zzz");
    expect(visibleTitles(host)).toEqual([]);
    const none = host.querySelector(".parts-nomatch")!;
    expect(none.textContent).toBe("No documents named “zzz”. Clear");
    none.querySelector<HTMLButtonElement>("button")!.click();
    expect(field(host)?.value).toBe("");
    expect(visibleTitles(host)).toHaveLength(5);
  });

  it("the ✕ closes it", () => {
    const host = mount();
    renderPlanBar(host, undefined, parts());
    host.querySelector<HTMLButtonElement>(".parts-filter-open")!.click();
    type(host, "pay");
    host.querySelector<HTMLButtonElement>(".parts-filter-clear")!.click();
    expect(field(host)).toBeNull();
    expect(visibleTitles(host)).toHaveLength(5);
  });

  it("opens with /, but not while typing in a field, and leaves Ctrl K to the navigation drawer", () => {
    const host = mount();
    renderPlanBar(host, undefined, parts());
    const box = document.createElement("textarea");
    document.body.append(box);
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));
    expect(field(host)).toBeNull();
    const ctrlK = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(ctrlK);
    expect(ctrlK.defaultPrevented).toBe(false);
    expect(field(host)).toBeNull();
    const slash = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
    document.body.dispatchEvent(slash);
    expect(slash.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(field(host));
  });
});
