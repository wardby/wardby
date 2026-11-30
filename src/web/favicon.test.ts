import { describe, expect, it } from "vitest";
import { DESIGN_SHAPE, DOCUMENT_SHAPE } from "../core/documents/kind-icons.js";
import { faviconLink } from "./favicon.js";

const svgOf = (link: string) => decodeURIComponent(/href="data:image\/svg\+xml,([^"]+)"/.exec(link)![1]);

describe("faviconLink", () => {
  it("draws each kind's tab icon from its shared shape, as an inline SVG with dark-mode colours", () => {
    const doc = svgOf(faviconLink("document"));
    const design = svgOf(faviconLink("design"));
    expect(doc).toContain(DOCUMENT_SHAPE.outline);
    expect(design).toContain(DESIGN_SHAPE.outline);
    expect(design).toContain(DESIGN_SHAPE.cutout);
    for (const svg of [doc, design]) {
      expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
      expect(svg).toContain("@media (prefers-color-scheme:dark)");
    }
    expect(doc).not.toBe(design);
  });

  it("is one plain link tag whose URL needs no escaping in the page", () => {
    const link = faviconLink("document");
    expect(link).toMatch(/^<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,[^"<>]+">$/);
  });
});
