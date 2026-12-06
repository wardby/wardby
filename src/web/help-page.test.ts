/** The bundled help as web pages (#721 D1): links between articles, raw HTML shown as text, the route's ids. */
import { describe, expect, it } from "vitest";
import { HELP_PAGE, helpArticleHtml, helpLinkHref } from "./help-page.js";

describe("help pages", () => {
  it("an article link is that article's page; repository paths are not links", () => {
    expect(helpLinkHref("documents.md", "document-review")).toBe("/web/help/documents");
    expect(helpLinkHref("errors/not_found.md#fix", "document-review")).toBe("/web/help/errors/not_found#fix");
    expect(helpLinkHref("../documents.md", "errors/not_found")).toBe("/web/help/documents");
    expect(helpLinkHref("../../x.md", "documents")).toBeNull();
    expect(helpLinkHref("../src/web/api.ts", "documents")).toBeNull();
    expect(helpLinkHref("https://example.com/a", "documents")).toBe("https://example.com/a");
    expect(helpLinkHref("#section", "documents")).toBe("#section");
    expect(helpLinkHref("javascript:alert(1)", "documents")).toBeNull();
  });

  it("raw HTML is shown as text, images are left out, external links open in a new tab", () => {
    const html = helpArticleHtml(
      "# T\n\n<script>alert(1)</script>\n\n![x](http://e/x.png) [A](documents.md) [B](https://e.example/) [C](../x.ts)",
      "document-review",
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<img");
    expect(html).toContain('<a href="/web/help/documents">A</a>');
    expect(html).toContain('<a href="https://e.example/" rel="noopener noreferrer" target="_blank">B</a>');
    expect(html).toContain("C");
    expect(html).not.toContain("x.ts");
  });

  it("headings carry the slug article links use, so a #fragment lands on its section", () => {
    const html = helpArticleHtml("## Verdicts wait for every reviewer\n\nx", "route-work-from-reviews");
    expect(html).toContain('<h2 id="verdicts-wait-for-every-reviewer">Verdicts wait for every reviewer</h2>');
  });

  it("the route takes article ids and error ids only", () => {
    expect(HELP_PAGE.exec("/web/help/document-review")?.[1]).toBe("document-review");
    expect(HELP_PAGE.exec("/web/help/errors/not_found")?.[1]).toBe("errors/not_found");
    expect(HELP_PAGE.test("/web/help/../secret")).toBe(false);
    expect(HELP_PAGE.test("/web/help/a/b")).toBe(false);
  });
});
