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
});
