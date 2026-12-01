import { describe, expect, it } from "vitest";
import { DESIGN_SHAPE, DOCUMENT_SHAPE } from "../core/documents/kind-icons.js";
import { faviconLink, WORK_FAVICON, workFaviconHref } from "./favicon.js";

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

describe("the work icon", () => {
  const hrefOf = (link: string) => /href="([^"]+)"/.exec(link)![1];

  it("is a list of three thick rows with a gold check on the top one, in the same light/dark scheme", () => {
    const svg = svgOf(faviconLink("work"));
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svg).toContain("@media (prefers-color-scheme:dark)");
    expect(svg.match(/<rect class="n"/g)).toHaveLength(3);
    expect(svg).toMatch(/<path class="s"[^>]*fill="none"/);
    expect(svg).not.toContain("<circle");
    expect(svg).not.toBe(svgOf(faviconLink("document")));
  });

  it("has a waiting variant: the same list with a gold dot ringed in navy/paper, top right", () => {
    const plain = decodeURIComponent(WORK_FAVICON.plain.replace(/^data:image\/svg\+xml,/, ""));
    const dot = decodeURIComponent(WORK_FAVICON.waiting.replace(/^data:image\/svg\+xml,/, ""));
    expect(WORK_FAVICON.plain).toBe(hrefOf(faviconLink("work")));
    expect(dot).toContain(plain.replace(/<\/svg>$/, ""));
    expect(dot).toMatch(
      /<circle class="p" cx="19" cy="5" r="[\d.]+"\/><circle class="g" cx="19" cy="5" r="[\d.]+"\/><\/svg>$/,
    );
  });

  it("picks the dot while something waits, the plain icon at 0 or with no count", () => {
    expect(workFaviconHref(2)).toBe(WORK_FAVICON.waiting);
    expect(workFaviconHref(0)).toBe(WORK_FAVICON.plain);
    expect(workFaviconHref(null)).toBe(WORK_FAVICON.plain);
  });
});
