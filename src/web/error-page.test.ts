import { describe, expect, it } from "vitest";
import { errorPageHtml, errorPageText } from "./error-page.js";

const NONCE = "abcdefghijklmnopqrstuvwx";

describe("error pages: a card that says what happened and where to go", () => {
  it("names each case in plain words, never whether a document exists", () => {
    expect(errorPageText("document_not_found", 404)).toEqual({
      title: "You can’t open this document",
      line: "It doesn’t exist, or it isn’t shared with you. Ask its owner to add you, or open it from a share link.",
    });
    expect(errorPageText("not_found", 404).title).toBe("Page not found");
    expect(errorPageText("share_link_invalid", 404).title).toBe("This share link doesn’t work");
    expect(errorPageText("work_forbidden", 403).title).toBe("You don’t have access to this page");
    expect(errorPageText("web_login_failed", 400).title).toBe("Sign-in didn’t finish");
    expect(errorPageText("something_new", 500).title).toBe("This page can’t be shown");
    expect(errorPageText("toString", 500).title).toBe("This page can’t be shown");
  });

  it("shows the title, the line, Go to Work and the error code; no sign-out without a session", () => {
    const html = errorPageHtml({ code: "document_not_found", status: 404, nonce: NONCE, css: null });
    expect(html).toContain("<h1>You can’t open this document</h1>");
    expect(html).toContain('<a class="primary" href="/d/">Go to Work</a>');
    expect(html).toContain('<p class="err-code muted">Error code: <code>document_not_found</code></p>');
    expect(html).not.toContain("err-who");
    expect(html).not.toContain('<link rel="stylesheet"');
    expect(html.match(new RegExp(`<script nonce="${NONCE}">`, "g"))).toHaveLength(2);
  });

  it("says who is signed in, escaped, with a Sign out that posts with the session's CSRF value", () => {
    const html = errorPageHtml({
      code: "document_not_found",
      status: 404,
      nonce: NONCE,
      css: { href: "/web/static/work-1.css", integrity: "sha384-x" },
      signedIn: { name: "Dana <b>Owner</b>", csrf: "c".repeat(43), logoutUrl: "/web/logout" },
    });
    expect(html).toContain(
      `<p class="err-who muted">Signed in as Dana &lt;b&gt;Owner&lt;/b&gt; · <button type="button" class="link" data-logout="/web/logout" data-csrf="${"c".repeat(43)}">Sign out</button></p>`,
    );
    expect(html).toContain(
      '<link rel="stylesheet" href="/web/static/work-1.css" integrity="sha384-x" crossorigin="anonymous">',
    );
  });

  it("escapes the code it is given", () => {
    expect(errorPageHtml({ code: "<x>", status: 500, nonce: NONCE, css: null })).not.toContain("<x>");
  });
});
