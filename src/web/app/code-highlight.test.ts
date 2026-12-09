// @vitest-environment jsdom
import { Editor, getSchema, type JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { editorBaseExtensions } from "../../core/documents/editor-schema.js";
import { documentExtensions } from "./extensions.js";

// jsdom has no matchMedia, which the diagram plugin reads for light or dark mode: answer "light".
Object.defineProperty(window, "matchMedia", {
  configurable: true,
  value: (media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} }),
});

const block = (language: string | null, text: string): JSONContent => ({
  type: "codeBlock",
  attrs: { language },
  content: [{ type: "text", text }],
});

function editorWith(...blocks: JSONContent[]) {
  const editor = new Editor({ extensions: documentExtensions(), content: { type: "doc", content: blocks } });
  const pres = [...editor.view.dom.querySelectorAll("pre")];
  const tokens = (i: number, cls: string) => [...pres[i].querySelectorAll(`.${cls}`)].map((e) => e.textContent);
  return { editor, pres, tokens };
}

describe("code highlighting", () => {
  it("colours keywords, strings and comments of a known language, aliases included", () => {
    const { editor, tokens } = editorWith(
      block("ts", 'const greeting = "hi"; // say it'),
      block("Python", "def f(): pass"),
      block("sh", "echo hi # done"),
    );
    expect(tokens(0, "hljs-keyword")).toContain("const");
    expect(tokens(0, "hljs-string")).toContain('"hi"');
    expect(tokens(0, "hljs-comment")).toContain("// say it");
    expect(tokens(1, "hljs-keyword")).toContain("def");
    expect(tokens(2, "hljs-comment")).toContain("# done");
    editor.destroy();
  });

  it("marks each added and removed line of a diff, without its newline", () => {
    const { editor, tokens } = editorWith(block("diff", "@@ -1,2 +1,2 @@\n keep\n-old line\n+new line"));
    expect(tokens(0, "hljs-deletion")).toEqual(["-old line"]);
    expect(tokens(0, "hljs-addition")).toEqual(["+new line"]);
    expect(tokens(0, "hljs-meta")).toEqual(["@@ -1,2 +1,2 @@"]);
    editor.destroy();
  });

  it("leaves a block plain when its language is missing or unknown: no guessing", () => {
    const { editor, pres } = editorWith(
      block(null, "const x = 1; // looks like code"),
      block("mermaid", "flowchart LR\n  A --> B"),
      block("env", "API_URL=https://example.test"),
    );
    for (const pre of pres) expect(pre.querySelector("[class*=hljs-]")).toBeNull();
    editor.destroy();
  });

  it("puts only hljs- class names on the page, never text from the code", () => {
    const { editor, pres } = editorWith(block("html", '<div class="evil onload" id=x onclick="go()">hi</div>'));
    for (const el of pres[0].querySelectorAll("code *"))
      for (const c of el.classList) expect(c).toMatch(/^hljs-[\w-]+$/);
    expect(pres[0].querySelector("[onclick]")).toBeNull();
    editor.destroy();
  });

  it("re-highlights a block as it is edited, and the document itself is unchanged", () => {
    const { editor } = editorWith(block("python", "x = 1"));
    expect(editor.view.dom.querySelector(".hljs-keyword")).toBeNull();
    editor.commands.insertContentAt(1, "def f(): ");
    expect(editor.view.dom.querySelector(".hljs-keyword")?.textContent).toBe("def");
    // (StarterKit keeps an empty paragraph after a final code block.)
    expect(editor.getJSON().content?.[0]).toEqual(block("python", "def f(): x = 1"));
    editor.destroy();
  });

  it("keeps the server's schema: the page's code block is the same node with the same attributes", () => {
    const page = getSchema(documentExtensions()).nodes.codeBlock.spec;
    const server = getSchema(editorBaseExtensions()).nodes.codeBlock.spec;
    expect(Object.keys(page.attrs ?? {})).toEqual(Object.keys(server.attrs ?? {}));
    expect(page.content).toBe(server.content);
    expect(page.marks).toBe(server.marks);
    expect(page.code).toBe(server.code);
  });
});
