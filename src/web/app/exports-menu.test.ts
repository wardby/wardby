// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api, DownloadedFile } from "./api.js";
import { documentExportMenu, exportMenu } from "./exports-menu.js";

const file = (name: string): DownloadedFile => ({ blob: new Blob(["x"]), filename: name });
const flush = () => new Promise((r) => setTimeout(r, 0));
const key = (el: Element, k: string) =>
  el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
const items = () => [...document.querySelectorAll<HTMLButtonElement>(".exp-menu [role=menuitem]")];
const menu = () => document.querySelector<HTMLElement>(".exp-menu")!;

describe("exportMenu", () => {
  let button: HTMLButtonElement;
  beforeEach(() => {
    document.body.innerHTML = "";
    button = document.createElement("button");
    document.body.append(button);
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const setup = (canRender: boolean, note?: HTMLElement) => {
    const fileJob = vi.fn(() => Promise.resolve(file("a.md")));
    const renderJob = vi.fn(() => Promise.resolve(file("a.pdf")));
    exportMenu(
      button,
      [
        { label: "PDF", kind: "rendered", job: renderJob },
        { label: "Markdown (.md)", kind: "file", job: fileJob },
      ],
      { canRender, ...(note ? { note } : {}) },
    );
    return { fileJob, renderJob };
  };

  it("is a menu button: opens and closes on click, with the ARIA a menu needs", () => {
    setup(true);
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(menu().getAttribute("role")).toBe("menu");
    expect(items().map((b) => b.textContent)).toEqual(["PDF", "Markdown (.md)"]);
    expect(items().every((b) => b.tabIndex === -1)).toBe(true);
    button.click();
    expect(menu().hidden).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    button.click();
    expect(menu().hidden).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("moves with the arrow keys, Home and End; Escape closes and returns focus to the button", () => {
    setup(true);
    key(button, "ArrowDown");
    expect(menu().hidden).toBe(false);
    expect(document.activeElement).toBe(items()[0]);
    key(items()[0], "ArrowDown");
    expect(document.activeElement).toBe(items()[1]);
    key(items()[1], "ArrowDown");
    expect(document.activeElement).toBe(items()[0]);
    key(items()[0], "ArrowUp");
    expect(document.activeElement).toBe(items()[1]);
    key(items()[1], "Home");
    expect(document.activeElement).toBe(items()[0]);
    key(items()[0], "End");
    expect(document.activeElement).toBe(items()[1]);
    key(items()[1], "Escape");
    expect(menu().hidden).toBe(true);
    expect(document.activeElement).toBe(button);
    // ArrowUp on the button opens on the last entry.
    key(button, "ArrowUp");
    expect(document.activeElement).toBe(items()[1]);
  });

  it("closes on a click outside", () => {
    setup(true);
    button.click();
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(menu().hidden).toBe(true);
  });

  it("runs a file choice and writes status to the note given", async () => {
    const note = document.createElement("span");
    const { fileJob } = setup(true, note);
    button.click();
    items()[1].click();
    expect(note.textContent).toBe("Preparing…");
    await flush();
    expect(fileJob).toHaveBeenCalledTimes(1);
    expect(note.textContent).toBe("");
    // The note given is not moved into the menu.
    expect(menu().contains(note)).toBe(false);
  });

  it("lists a rendered choice without a renderer, and answers it with the fixed text and no request", () => {
    const { renderJob } = setup(false);
    button.click();
    items()[0].click();
    expect(renderJob).not.toHaveBeenCalled();
    expect(document.querySelector(".exp-menu .exp-note")?.textContent).toBe(
      "PNG and PDF export isn't set up on this server.",
    );
  });
});

describe("documentExportMenu", () => {
  it("asks for the Markdown of the version on screen, or the current one", async () => {
    document.body.innerHTML = "";
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const button = document.createElement("button");
    const note = document.createElement("span");
    document.body.append(button, note);
    const exportFile = vi.fn(() => Promise.resolve(file("plan.md")));
    let viewing: number | undefined = 3;
    documentExportMenu(button, note, { exportFile } as unknown as Api, () => viewing, true);
    button.click();
    const md = items().find((b) => b.textContent === "Markdown (.md)")!;
    md.click();
    await flush();
    expect(exportFile).toHaveBeenLastCalledWith({ format: "markdown", version: 3 });
    viewing = undefined;
    md.click();
    await flush();
    expect(exportFile).toHaveBeenLastCalledWith({ format: "markdown" });
  });
});
