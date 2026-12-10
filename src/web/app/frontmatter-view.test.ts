// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { Markdown } from "@tiptap/markdown";
import { afterEach, describe, expect, it } from "vitest";
import { documentExtensions } from "./extensions.js";
import { addFrontmatter } from "./frontmatter-view.js";
import { isLosslessRoundTrip } from "./roundtrip.js";

// jsdom has no matchMedia, which the diagram plugin reads for light or dark mode: answer "light".
Object.defineProperty(window, "matchMedia", {
  configurable: true,
  value: (media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} }),
});

// jsdom does no layout: Undo scrolls the selection into view, which measures ranges. Give it empty rectangles.
const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect;

const DOC = "---\ntitle: Budget plan\nstatus: draft\ntags: [budget, q3]\n---\n\n# Budget plan\n\nBody.";

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

function open(markdown: string, editable = true) {
  const el = document.createElement("div");
  document.body.append(el);
  editor = new Editor({
    element: el,
    extensions: [...documentExtensions(), Markdown],
    content: markdown,
    contentType: "markdown",
    editable,
  } as never);
  const md = () => (editor as unknown as { getMarkdown(): string }).getMarkdown();
  const line = () => el.querySelector<HTMLElement>(".fm-line")!;
  const box = () => el.querySelector<HTMLTextAreaElement>(".fm-yaml")!;
  return { editor, el, md, line, box };
}

describe("frontmatter on the page", () => {
  it("saves it back exactly, so the document is not locked comment-only", () => {
    const { md } = open(DOC);
    expect(md()).toBe(DOC);
    expect(isLosslessRoundTrip(DOC, md())).toBe(true);
  });

  it("shows one line of properties, lists as chips, and no title that repeats the heading", () => {
    const { line } = open(DOC);
    expect(line().textContent).toBe("status:draft·tags:budgetq3");
    expect([...line().querySelectorAll(".fm-chip")].map((c) => c.textContent)).toEqual(["budget", "q3"]);
    expect(line().getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps a title that differs from the heading, and flags YAML that does not parse", () => {
    expect(open("---\ntitle: Other\n---\n\n# Budget").line().textContent).toBe("title:Other");
    editor?.destroy();
    const { line, md } = open("---\nbad: [unclosed\n---\n\n# T");
    expect(line().textContent).toContain("not valid YAML");
    expect(md()).toBe("---\nbad: [unclosed\n---\n\n# T");
  });

  it("edits the YAML as typed, and Done on an empty box removes the frontmatter", () => {
    const { line, box, md, el } = open(DOC);
    line().click();
    expect(box().closest(".fm-panel")!.hasAttribute("hidden")).toBe(false);
    box().value = "status: in review\ntags: [budget]";
    box().dispatchEvent(new Event("input"));
    expect(md()).toBe("---\nstatus: in review\ntags: [budget]\n---\n\n# Budget plan\n\nBody.");
    box().value = "oops: [";
    box().dispatchEvent(new Event("input"));
    expect(el.querySelector(".fm-note")!.textContent).toBe("Not valid YAML. Your text is kept as written.");
    expect(md()).toContain("---\noops: [\n---");
    box().value = "";
    box().dispatchEvent(new Event("input"));
    el.querySelector<HTMLButtonElement>(".fm-done")!.click();
    expect(md()).toBe("# Budget plan\n\nBody.");
    expect(el.querySelector(".fm")).toBeNull();
  });

  it("Remove deletes the frontmatter in one undo step", () => {
    const { line, el, md, editor: e } = open(DOC);
    line().click();
    el.querySelector<HTMLButtonElement>(".fm-remove")!.click();
    expect(md()).toBe("# Budget plan\n\nBody.");
    e.commands.undo();
    expect(md()).toBe(DOC);
  });

  it("Copy puts the whole block, --- lines included, on the clipboard", async () => {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: (t: string) => ((copied = t), Promise.resolve()) },
    });
    const { line, el } = open(DOC);
    line().click();
    const copy = el.querySelector<HTMLButtonElement>(".fm-copy")!;
    copy.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(copied).toBe("---\ntitle: Budget plan\nstatus: draft\ntags: [budget, q3]\n---\n");
    expect(copy.textContent).toBe("Copied");
  });

  it("shows a reader the YAML read-only, and changes nothing", () => {
    const { line, box, md } = open(DOC, false);
    line().click();
    expect(box().readOnly).toBe(true);
    expect(box().closest(".fm")!.querySelector<HTMLButtonElement>(".fm-remove")!.hidden).toBe(true);
    expect(box().closest(".fm")!.querySelector<HTMLButtonElement>(".fm-copy")!.hidden).toBe(false);
    expect(box().value).toBe("title: Budget plan\nstatus: draft\ntags: [budget, q3]");
    expect(md()).toBe(DOC);
  });

  it("an open box follows a lock that comes without an update event, and back", () => {
    const { line, box, md } = open(DOC);
    line().click();
    const remove = () => box().closest(".fm")!.querySelector<HTMLButtonElement>(".fm-remove")!;
    expect(box().readOnly).toBe(false);
    expect(remove().hidden).toBe(false);
    // As the page locks the editor (read only, a review lock): no "update" event, the box keeps focus.
    editor!.setEditable(false, false);
    expect(box().readOnly).toBe(true);
    expect(remove().hidden).toBe(true);
    box().value = "x: 1";
    box().dispatchEvent(new Event("input"));
    expect(box().value).toBe("title: Budget plan\nstatus: draft\ntags: [budget, q3]");
    expect(md()).toBe(DOC);
    editor!.setEditable(true, false);
    expect(box().readOnly).toBe(false);
    expect(remove().hidden).toBe(false);
  });

  it("starts with the cursor in the text, not on the frontmatter", () => {
    const { editor: e } = open(DOC);
    expect(e.state.selection.empty).toBe(true);
  });
});

describe("adding frontmatter on the page", () => {
  /** Types `text` at the cursor one character at a time, as the browser does (input rules run on each). */
  function type(e: Editor, text: string) {
    for (const ch of text) {
      const { from, to } = e.state.selection;
      const handled = e.view.someProp("handleTextInput", (f) =>
        f(e.view, from, to, ch, () => e.state.tr.insertText(ch, from, to)),
      );
      if (!handled) e.view.dispatch(e.state.tr.insertText(ch, from, to));
    }
  }
  function enter(e: Editor) {
    e.commands.splitBlock();
  }
  function blocks(e: Editor) {
    const out: string[] = [];
    e.state.doc.forEach((n) => out.push(n.type.name));
    return out;
  }

  it("turns a typed rule, YAML lines and a closing --- into frontmatter; Undo gives them back", () => {
    const { editor: e, md } = open("# Budget plan\n\nBody.");
    e.commands.setTextSelection(1);
    e.commands.splitBlock();
    e.commands.setTextSelection(1);
    e.commands.setNode("paragraph");
    type(e, "---");
    expect(blocks(e)[0]).toBe("horizontalRule");
    type(e, "status: draft");
    enter(e);
    type(e, "tags: [a, b]");
    enter(e);
    type(e, "---");
    expect(md()).toBe("---\nstatus: draft\ntags: [a, b]\n---\n\n# Budget plan\n\nBody.");
    expect(e.state.selection.$from.parent.type.name).toBe("heading");
    e.commands.undo();
    expect(blocks(e).slice(0, 3)).toEqual(["horizontalRule", "paragraph", "paragraph"]);
  });

  it("keeps a lone --- a horizontal rule, and --- after lines that are not YAML a rule too", () => {
    const { editor: e } = open("Intro");
    e.commands.setTextSelection(6);
    enter(e);
    type(e, "---");
    expect(blocks(e)).toEqual(["paragraph", "horizontalRule", "paragraph"]);
    e.commands.setContent("", { contentType: "markdown" } as never);
    e.commands.setTextSelection(1);
    type(e, "---");
    type(e, "Just a sentence");
    enter(e);
    type(e, "---");
    expect(blocks(e)).toEqual(["horizontalRule", "paragraph", "horizontalRule", "paragraph"]);
  });

  it("adds empty frontmatter from the toolbar and opens its box; never a second one", async () => {
    const { editor: e, el } = open("# Budget plan\n\nBody.");
    expect(addFrontmatter(e)).toBe(true);
    await Promise.resolve();
    expect(e.state.doc.firstChild!.type.name).toBe("frontmatter");
    expect(el.querySelector(".fm-panel")!.hasAttribute("hidden")).toBe(false);
    expect(addFrontmatter(e)).toBe(false);
  });

  it("adds nothing for a reader", () => {
    const { editor: e } = open("# Budget plan", false);
    expect(addFrontmatter(e)).toBe(false);
  });
});
