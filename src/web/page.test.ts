/** The plain pages the server sends when a page can't be shown (#721 4g). */
import { describe, expect, it } from "vitest";
import { errorPageHtml } from "./page.js";

describe("error pages", () => {
  it("use the app's stylesheet, say what to do, and link the code's help article", () => {
    const html = errorPageHtml({
      title: "This page can't be shown",
      text: "Something went wrong opening this page.",
      code: "share_link_invalid",
      css: '<link rel="stylesheet" href="/web/static/documents-x.css">',
      helpHref: "/web/help/errors/share-link-invalid",
    });
    expect(html).toContain('<link rel="stylesheet" href="/web/static/documents-x.css">');
    expect(html).toContain('<body class="help-body"><main class="help-page error-page">');
    expect(html).toContain("<h1>This page can&#39;t be shown</h1><p>Something went wrong opening this page.</p>");
    expect(html).toContain('<a href="/d/">Back to Work</a>');
    expect(html).toContain('<a href="/web/help/errors/share-link-invalid">What this means</a>');
    expect(html).toContain("<small>Error code: <code>share_link_invalid</code></small>");
  });

  it("a code with no help article gets no help link; a code is always escaped", () => {
    const html = errorPageHtml({ title: "T", text: "x", code: "<b>", css: "", helpHref: null });
    expect(html).not.toContain("What this means");
    expect(html).toContain("<code>&lt;b&gt;</code>");
  });
});
