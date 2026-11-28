import { describe, expect, it } from "vitest";
import { linkedDocumentIds } from "./set-inputs.js";

const A = "cmx0pf0pz0007a3sq46s6uxv1";
const B = "cmx0d4eic000iursqgafosp5c";
const C = "cmx0blucy0005pysq06dhvn8n";

describe("linkedDocumentIds", () => {
  it("finds page-path links in Markdown, by path or full address, once each, in order", () => {
    const md = [
      `See the [brief](/d/${B}) and the [tokens](https://wardby.acme.io/d/${A}?tab=review).`,
      `Again: [brief](/d/${B}/), <https://wardby.acme.io/d/${C}>`,
    ].join("\n");
    expect(linkedDocumentIds({ format: "markdown", markdown: md })).toEqual([B, A, C]);
  });

  it("skips links inside code, and paths that are not a page", () => {
    const md = [
      "```",
      `[in a fence](/d/${A})`,
      "```",
      `\`/d/${B}\` is code; /api/d/${C} and /d/not-an-id are not pages; x/d/${C} is no link`,
    ].join("\n");
    expect(linkedDocumentIds({ format: "markdown", markdown: md })).toEqual([]);
  });

  it("finds a design's board hrefs, in HTML files only", () => {
    const files = {
      "boards/home.html": `<a href="/d/${A}">Epic</a><a href='/d/${B}'>Brief</a>`,
      "wardby.json": `{"note":"/d/${C}"}`,
    };
    expect(linkedDocumentIds({ format: "boards-v1", files })).toEqual([A, B]);
  });
});
