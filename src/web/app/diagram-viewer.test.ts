// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { MAX_SCALE, MIN_SCALE, fitView, openDiagramViewer, openViewer, zoomAt } from "./diagram-viewer.js";

describe("fitView", () => {
  it("fits a large drawing inside the stage with a margin, centred", () => {
    const v = fitView({ width: 2000, height: 500 }, { width: 1048, height: 800 });
    expect(v.scale).toBeCloseTo(0.5);
    expect(v.x).toBeCloseTo(24);
    expect(v.y).toBeCloseTo((800 - 250) / 2);
  });

  it("never enlarges a small drawing past its natural size", () => {
    const v = fitView({ width: 200, height: 100 }, { width: 1000, height: 800 });
    expect(v).toEqual({ scale: 1, x: 400, y: 350 });
  });

  it("survives a drawing or stage with no size", () => {
    const v = fitView({ width: 0, height: 0 }, { width: 0, height: 0 });
    expect(Number.isFinite(v.scale) && Number.isFinite(v.x) && Number.isFinite(v.y)).toBe(true);
  });
});

describe("zoomAt", () => {
  it("keeps the point under the pointer still", () => {
    const before = { scale: 1, x: 10, y: 20 };
    const at = { x: 110, y: 70 };
    const after = zoomAt(before, 2, at);
    expect(after.scale).toBe(2);
    // The drawing point under `at` before: (100, 50); after: x + 100 * 2 === at.x.
    expect(after.x + 100 * after.scale).toBeCloseTo(at.x);
    expect(after.y + 50 * after.scale).toBeCloseTo(at.y);
  });

  it("stops at the limits", () => {
    expect(zoomAt({ scale: 1, x: 0, y: 0 }, 1000, { x: 0, y: 0 }).scale).toBe(MAX_SCALE);
    expect(zoomAt({ scale: 1, x: 0, y: 0 }, 0.0001, { x: 0, y: 0 }).scale).toBe(MIN_SCALE);
  });
});

describe("openDiagramViewer", () => {
  // jsdom's dialog has no showModal everywhere: a minimal stand-in.
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
      this.removeAttribute("open");
    };
  }
  afterEach(() => document.body.replaceChildren());

  const SRC = "data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C%2Fsvg%3E";

  it("shows the image only, labelled, with zoom, reset and close; Escape closes and focus goes back", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    openDiagramViewer(SRC, opener, "Diagram: flowchart LR");
    const dialog = document.querySelector<HTMLDialogElement>("dialog.diagram-viewer")!;
    expect(dialog.open).toBe(true);
    expect(dialog.getAttribute("aria-label")).toBe("Diagram: flowchart LR, full screen");
    const img = dialog.querySelector("img")!;
    expect(img.getAttribute("src")).toBe(SRC);
    expect(img.alt).toBe("Diagram: flowchart LR");
    // Only an image: no SVG or other markup of the diagram enters the page (the toolbar's own icons aside).
    expect(dialog.querySelector(".dv-stage")!.querySelector("svg, iframe, object, embed")).toBeNull();
    expect(dialog.querySelector("iframe, object, embed")).toBeNull();
    const buttons = [...dialog.querySelectorAll(".dv-bar button")];
    const labels = buttons.map((b) => b.getAttribute("aria-label"));
    expect(labels).toEqual(["Zoom out", "Zoom in", "Reset zoom and position", "Close full screen"]);
    // Icons, not words: each button's words are its label and its tooltip.
    for (const b of buttons) {
      expect(b.getAttribute("title")).toBe(b.getAttribute("aria-label"));
      expect(b.querySelectorAll("svg.icon")).toHaveLength(1);
      expect(b.textContent?.trim()).toBe("");
    }
    expect(document.activeElement).toBe(dialog.querySelector(".dv-close"));
    const readout = dialog.querySelector(".dv-zoom")!;
    dialog.querySelector<HTMLButtonElement>(".dv-in")!.click();
    expect(readout.textContent).toBe("125%");
    expect(dialog.querySelector<HTMLElement>(".dv-layer")!.style.transform).toContain("scale(1.25)");
    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "-", bubbles: true }));
    expect(readout.textContent).toBe("100%");
    // Escape never reaches the page's own handlers.
    let pageSawEscape = false;
    document.addEventListener("keydown", () => (pageSawEscape = true), { once: true });
    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(pageSawEscape).toBe(false);
    expect(document.querySelector("dialog.diagram-viewer")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("opens one viewer at a time; Close closes it", () => {
    openDiagramViewer(SRC, null);
    const close = openDiagramViewer(SRC, null);
    expect(document.querySelectorAll("dialog.diagram-viewer")).toHaveLength(1);
    document.querySelector<HTMLButtonElement>(".dv-close")!.click();
    expect(document.querySelector("dialog.diagram-viewer")).toBeNull();
    close();
  });

  it("outlines commented shapes; with pick, every shape is a labelled button that picks it and the view stays open", () => {
    const shapes = [
      { id: "A", label: "Write plan", x: 0, y: 0, w: 0.2, h: 0.5 },
      { id: "B", label: "", x: 0.5, y: 0, w: 0.2, h: 0.5 },
    ];
    const marks = new Map([["A", { threadId: "t1", active: true }]]);
    openDiagramViewer(SRC, null, "Diagram", { shapes, marks });
    let boxes = [...document.querySelectorAll<HTMLElement>(".dv-shape")];
    // Without pick: boxes, not buttons, and only the commented one outlined.
    expect(boxes.map((b) => [b.tagName, b.dataset.node, b.className])).toEqual([
      ["DIV", "A", "dv-shape is-commented is-active"],
      ["DIV", "B", "dv-shape"],
    ]);
    expect(boxes[0].style.left).toBe("0%");
    expect(boxes[0].style.width).toBe("20%");
    expect(document.querySelector(".dv-comment")).toBeNull();

    const picked: string[] = [];
    const owner = document.createElement("div");
    openDiagramViewer(SRC, null, "Diagram", {
      shapes,
      marks,
      owner,
      pick: (n) => picked.push(n),
      commentWhole: () => picked.push("whole"),
    });
    boxes = [...document.querySelectorAll<HTMLElement>(".dv-shape")];
    expect(boxes.map((b) => [b.tagName, b.getAttribute("aria-label")])).toEqual([
      ["BUTTON", "Comment on “Write plan”"],
      ["BUTTON", "Comment on “B”"],
    ]);
    boxes[1].click();
    // A second click straight after (a press turned into a click, and the browser's own) picks once.
    boxes[1].click();
    expect(picked).toEqual(["B"]);
    expect(document.querySelector("dialog.diagram-viewer")).not.toBeNull();
    const whole = document.querySelector<HTMLButtonElement>(".dv-comment")!;
    expect([whole.getAttribute("aria-label"), whole.title]).toEqual([
      "Comment on the whole diagram",
      "Comment on the whole diagram",
    ]);
    expect(whole.querySelectorAll("svg.icon")).toHaveLength(1);
    expect(whole.textContent?.trim()).toBe("");
    whole.click();
    expect(picked).toEqual(["B", "whole"]);
    expect(document.querySelector("dialog.diagram-viewer")).not.toBeNull();

    // The open view, for the comment popover: its card, its shape boxes, and marks that follow the threads.
    const view = openViewer()!;
    expect(view.owner).toBe(owner);
    expect(view.shapeEl("B")).toBe(boxes[1]);
    expect(view.shapeEl("Z")).toBeNull();
    view.mark(new Map([["B", { threadId: "draft", active: true }]]));
    expect(boxes.map((b) => b.className)).toEqual(["dv-shape", "dv-shape is-commented is-active"]);
  });

  it("leaves a popover opened in it its own keys, and puts it back on the page when it closes", () => {
    const moved: string[] = [];
    openDiagramViewer(SRC, null, "Diagram", { shapes: [], marks: new Map(), moved: () => moved.push("moved") });
    const view = openViewer()!;
    // A popover the page opened in the view (comments-ui.ts appends it to view.root).
    const pop = document.createElement("div");
    pop.className = "cpop";
    const textarea = document.createElement("textarea");
    pop.append(textarea);
    view.root.append(pop);
    textarea.focus();
    const pageKeys: string[] = [];
    const onPage = (e: KeyboardEvent) => pageKeys.push(e.key);
    document.addEventListener("keydown", onPage);
    // Typed in the popover: not zoom keys, and they reach the comments dialog's own handlers.
    for (const key of ["+", "0", "ArrowLeft"])
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    expect(document.querySelector(".dv-zoom")!.textContent).toBe("100%");
    // Escape with a popover open closes the popover (the comments dialog's Escape), not the view.
    view.root.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(pageKeys).toEqual(["+", "0", "ArrowLeft", "Escape"]);
    expect(document.querySelector("dialog.diagram-viewer")).not.toBeNull();
    document.removeEventListener("keydown", onPage);
    // Closing the view keeps the popover, on the page, still focused, and asks for it to be placed again.
    moved.length = 0;
    document.querySelector<HTMLButtonElement>(".dv-close")!.click();
    expect(document.querySelector("dialog.diagram-viewer")).toBeNull();
    expect(openViewer()).toBeNull();
    expect(pop.parentElement).toBe(document.body);
    expect(document.activeElement).toBe(textarea);
    expect(moved).toEqual(["moved"]);
  });
});
