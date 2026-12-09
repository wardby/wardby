import { describe, expect, it } from "vitest";
import { markdownPrintFile, markdownToSafeHtml } from "./markdown-export.js";

describe("markdown print file", () => {
  it("renders headings and drops scripts, handlers and external references", () => {
    const { html, droppedImages } = markdownToSafeHtml(
      '# Plan\n\nText <script>alert(1)</script> <img src="https://evil.example/x.png" onerror="x()">\n\n[a](javascript:alert(1))',
    );
    const file = markdownPrintFile("A <b> title", html);
    expect(file).toContain("<h1");
    expect(file).toContain("Plan");
    expect(file).not.toContain("<script");
    expect(file).not.toContain("onerror");
    expect(file).not.toMatch(/https?:/);
    expect(file).not.toContain("javascript:");
    expect(file).toContain("<title>A &lt;b&gt; title</title>");
    expect(droppedImages).toBeGreaterThanOrEqual(1);
  });

  it("prints frontmatter as one small line, escaped, without a title that repeats the heading", () => {
    const { html } = markdownToSafeHtml(
      '---\ntitle: Plan\nstatus: draft\ntags: [a, b]\nnote: "<b onclick=x()>"\n---\n\n# Plan\n\nBody.\n',
    );
    expect(html).toContain(
      '<p class="fm"><span class="fm-k">status:</span> draft · <span class="fm-k">tags:</span> a, b · <span class="fm-k">note:</span> &lt;b onclick=x()&gt;</p>',
    );
    expect(html).not.toContain("<hr");
    expect(html).not.toContain("title:");
    expect(html).not.toContain("<b");
  });

  it("prints YAML that does not parse as written, and leaves a leading horizontal rule alone", () => {
    expect(markdownToSafeHtml("---\nbad: [x\n---\n\n# T\n").html).toContain('<pre class="fm">bad: [x</pre>');
    expect(markdownToSafeHtml("---\n\nText\n\n---\n").html).toMatch(/^<hr>/);
  });

  it("highlights a code block in a known language, escaped, with only hljs- classes", () => {
    const { html } = markdownToSafeHtml('```ts\nconst a = "<b onclick=x()>";\n```\n');
    expect(html).toContain('<span class="hljs-keyword">const</span>');
    expect(html).toContain('<span class="hljs-string">"&lt;b onclick=x()&gt;"</span>');
    expect(html).not.toContain("<b");
    for (const [, cls] of html.matchAll(/<span class="([^"]*)"/g))
      for (const c of cls.split(" ")) expect(c).toMatch(/^hljs-/);
  });

  it("marks each added and removed line of a diff", () => {
    const { html } = markdownToSafeHtml("```diff\n@@ -1 +1 @@\n-old\n+new\n```\n");
    expect(html).toContain('<span class="hljs-deletion">-old</span>');
    expect(html).toContain('<span class="hljs-addition">+new</span>');
  });

  it("leaves a block with no language, or one it does not know, plain: no guessing", () => {
    for (const md of [
      "```\nconst a = 1;\n```\n",
      "```mermaid\nflowchart LR\n  A --> B\n```\n",
      '```ts" onclick="x\nconst a = 1;\n```\n',
    ]) {
      const { html } = markdownToSafeHtml(md);
      expect(html).not.toContain("hljs");
      expect(html).not.toContain("onclick");
    }
  });

  it("draws a task list's checkboxes as glyphs (the allow-list keeps no form fields)", () => {
    const { html } = markdownToSafeHtml("- [ ] todo\n- [x] done\n  - [X] nested\n- plain");
    expect(html).not.toContain("<input");
    expect(html).toContain('<li class="task-item"><span class="task-box" data-checked="false">\u2610</span> todo');
    expect(html).toContain('<span class="task-box" data-checked="true">\u2611</span> done');
    expect(html.match(/data-checked="true"/g)).toHaveLength(2);
    expect(html).toContain("<li>plain</li>");
    // A loose list puts the box inside the item's paragraph.
    expect(markdownToSafeHtml("- [x] one\n\n- [ ] two").html).toContain(
      '<li class="task-item"><p><span class="task-box" data-checked="true">\u2611</span> one</p>',
    );
  });
});
