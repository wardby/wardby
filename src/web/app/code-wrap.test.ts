// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { Markdown } from "@tiptap/markdown";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CODE_WRAP, applyCodeWrap, codeBlockStarts, storedCodeWrap, toggleCodeWrap } from "./code-wrap.js";
import { documentExtensions } from "./extensions.js";
import { isLosslessRoundTrip } from "./roundtrip.js";

// jsdom has no matchMedia, which the diagram plugin reads for light or dark mode: answer "light".
Object.defineProperty(window, "matchMedia", {
  configurable: true,
  value: (media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} }),
});

const memory = (initial: Record<string, string> = {}) => {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
  };
};

const DOC = [
  "# Change",
  "",
  "```diff",
  "-old line",
  "+new line",
  "```",
  "",
  "```mermaid",
  "flowchart LR",
  "  A --> B",
  "```",
  "",
  "```",
  "plain code",
  "```",
  "",
].join("\n");

let editor: Editor | null = null;
beforeEach(() => {
  document.documentElement.classList.remove(CODE_WRAP.rootClass);
  localStorage.clear();
});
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
  return el;
}

describe("storedCodeWrap", () => {
  it("does not wrap unless this browser chose to wrap", () => {
    expect(storedCodeWrap(memory())).toBe("nowrap");
    expect(storedCodeWrap(memory({ [CODE_WRAP.key]: "wrap" }))).toBe("wrap");
    expect(storedCodeWrap(memory({ [CODE_WRAP.key]: "sometimes" }))).toBe("nowrap");
    expect(storedCodeWrap(null)).toBe("nowrap");
    const refusing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {},
    };
    expect(storedCodeWrap(refusing)).toBe("nowrap");
  });
});

describe("code block Wrap buttons", () => {
  it("puts one on each code block but a diagram's source, and leaves the Markdown alone", () => {
    const el = open(DOC);
    expect(codeBlockStarts(editor!.state)).toHaveLength(2);
    const buttons = [...el.querySelectorAll<HTMLButtonElement>("button.code-wrap-toggle")];
    expect(buttons.map((b) => [b.textContent, b.getAttribute("aria-pressed"), b.type])).toEqual([
      ["Wrap", "false", "button"],
      ["Wrap", "false", "button"],
    ]);
    // Each sits just before its block, outside the code's own text.
    expect(buttons[0].closest(".code-tools")!.nextElementSibling!.tagName).toBe("PRE");
    expect(el.querySelector("pre")!.textContent).toBe("-old line\n+new line");
    const md = (editor as unknown as { getMarkdown(): string }).getMarkdown();
    expect(isLosslessRoundTrip(DOC, md)).toBe(true);
  });

  it("one press wraps every block on the page, keeps the choice, and a second press undoes it", () => {
    const el = open(DOC, false);
    const store = memory();
    const [first, second] = el.querySelectorAll<HTMLButtonElement>("button.code-wrap-toggle");
    expect(toggleCodeWrap(store)).toBe("wrap");
    expect(document.documentElement.classList.contains(CODE_WRAP.rootClass)).toBe(true);
    expect([first, second].map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "true"]);
    expect(first.title).toBe(CODE_WRAP.nowrapTitle);
    expect(store.items.get(CODE_WRAP.key)).toBe("wrap");
    expect(toggleCodeWrap(store)).toBe("nowrap");
    expect(second.getAttribute("aria-pressed")).toBe("false");
    expect(store.items.get(CODE_WRAP.key)).toBe("nowrap");
  });

  it("a click on the button switches, and a block added later starts from the current choice", () => {
    const el = open(DOC);
    el.querySelector<HTMLButtonElement>("button.code-wrap-toggle")!.click();
    expect(document.documentElement.classList.contains(CODE_WRAP.rootClass)).toBe(true);
    expect(localStorage.getItem(CODE_WRAP.key)).toBe("wrap");
    editor!.commands.insertContentAt(editor!.state.doc.content.size, {
      type: "codeBlock",
      content: [{ type: "text", text: "x" }],
    });
    const all = [...el.querySelectorAll<HTMLButtonElement>("button.code-wrap-toggle")];
    expect(all).toHaveLength(3);
    expect(all.every((b) => b.getAttribute("aria-pressed") === "true")).toBe(true);
  });

  it("a page opens with the stored choice", () => {
    localStorage.setItem(CODE_WRAP.key, "wrap");
    const el = open(DOC, false);
    expect(document.documentElement.classList.contains(CODE_WRAP.rootClass)).toBe(true);
    expect(el.querySelector("button.code-wrap-toggle")!.getAttribute("aria-pressed")).toBe("true");
    applyCodeWrap("nowrap");
    expect(el.querySelector("button.code-wrap-toggle")!.getAttribute("aria-pressed")).toBe("false");
  });
});
