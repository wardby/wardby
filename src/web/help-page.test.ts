/** The bundled help as web pages (#721 D1): links between articles, raw HTML shown as text, the route's ids. */
import { describe, expect, it } from "vitest";
import type { HelpCatalog, HelpPage } from "../help/catalog.js";
import {
  HELP_INDEX,
  HELP_PAGE,
  helpArticleBody,
  helpArticleHtml,
  helpIndexBody,
  helpLinkHref,
  helpNotFoundBody,
  helpTabTitle,
} from "./help-page.js";

const page = (over: Partial<HelpPage> = {}): HelpPage => ({
  id: "document-review",
  title: "Document review and approval",
  summary: "Ask people to review a document and approve it.",
  audience: "all",
  tags: ["documents", "review"],
  appliesTo: ">=0.1.0",
  sourcePath: "document-review.md",
  markdown: "# Review and approve documents\n\nBody.\n",
  plainText: "",
  headings: [{ level: 1, text: "Review and approve documents", slug: "review-and-approve-documents" }],
  ...over,
});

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

  it("an article: the summary as its lead under the H1, and On this page for four or more sections (#721 e1, e2)", () => {
    const sections = ["Start", "Verdicts", "Send back", "Close"];
    const md = `# Review and approve documents\n\nIntro.\n\n${sections.map((t) => `## ${t}\n\nx\n`).join("\n")}`;
    const html = helpArticleBody(
      page({
        markdown: md,
        headings: [
          { level: 1, text: "Review and approve documents", slug: "review-and-approve-documents" },
          ...sections.map((t) => ({ level: 2, text: t, slug: t.toLowerCase().replace(/ /g, "-") })),
        ],
      }),
    );
    expect(html.startsWith('<article class="help-article">')).toBe(true);
    const h1End = html.indexOf("</h1>");
    expect(html.indexOf('<p class="help-lead">Ask people to review a document and approve it.</p>')).toBe(h1End + 6);
    const toc = /<nav class="help-toc"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? "";
    expect([...toc.matchAll(/href="#([^"]+)"/g)].map((m) => m[1])).toEqual(["start", "verdicts", "send-back", "close"]);
    for (const slug of ["start", "verdicts", "send-back", "close"]) expect(html).toContain(`id="${slug}"`);
    // Fewer than four sections: no contents list.
    expect(helpArticleBody(page())).not.toContain("help-toc");
  });

  it("a wide table scrolls in its own box (#721 e6)", () => {
    expect(helpArticleHtml("| a | b |\n| - | - |\n| 1 | 2 |\n", "x")).toMatch(/^<div class="help-table"><table>/);
  });

  it("the tab title is the article's H1, or its title when it has none (#721 e3)", () => {
    expect(helpTabTitle(page())).toBe("Review and approve documents");
    expect(helpTabTitle(page({ headings: [] }))).toBe("Document review and approval");
  });

  it("the index lists articles in the fixed groups' order, Other then Error codes (folded) last, with a search box (#721 e4)", () => {
    const catalog: HelpCatalog = {
      schemaVersion: 1,
      pages: [
        page({ id: "work-index", title: "The work index", tags: ["work"], group: "Work and projects" }),
        page({ id: "getting-started", title: "Get started", tags: ["start"], group: "Getting started" }),
        page({ id: "document-review", title: "Document review", tags: ["documents"] }),
        page({ id: "errors/not_found", title: "not_found", tags: ["not_found"] }),
      ],
    };
    const html = helpIndexBody(catalog, "");
    expect([...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1])).toEqual([
      "Getting started",
      "Work and projects",
      "Other",
    ]);
    // Error codes are many: a closed fold with their count, last.
    expect(html).toMatch(
      /<details class="help-group help-errors"><summary><h2 class="help-fold">Error codes<\/h2> <span class="count">1<\/span><\/summary>/,
    );
    // The summary sits on its own line under the title.
    expect(html).toContain('<span class="help-sum muted">');
    expect(html).toContain('<a href="/web/help/work-index">The work index</a>');
    expect(html).toContain('<form class="help-search" method="get" action="/web/help/"');
    // A query lists what search_help finds, in its order.
    const found = helpIndexBody(catalog, "work index");
    expect(found).toContain('<a href="/web/help/work-index">The work index</a>');
    expect(found).not.toContain("/web/help/errors/not_found");
    expect(helpIndexBody(catalog, "zzzz")).toContain("No help article matches");
    expect(HELP_INDEX.test("/web/help/")).toBe(true);
    expect(HELP_INDEX.test("/web/help")).toBe(true);
  });

  it("a missing article says so, with the search box and a link to all help (#721 e5)", () => {
    const html = helpNotFoundBody("nope<x>");
    expect(html).toContain("No help article called “nope&lt;x&gt;”.");
    expect(html).toContain('<form class="help-search"');
    expect(html).toContain('<a href="/web/help/">All help</a>');
  });
});
