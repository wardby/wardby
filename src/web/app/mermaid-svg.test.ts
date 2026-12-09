// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { naturalSize, parseDetail, sanitizeSvg, themeConfig } from "./mermaid-svg.js";

const SVG = "http://www.w3.org/2000/svg";

describe("themeConfig", () => {
  it("keeps only named hex colours from the page's theme", () => {
    const c = themeConfig({
      darkMode: true,
      vars: {
        textColor: "#e6e9ef",
        lineColor: "#9aa3b2",
        primaryColor: "red; } body { background: url(https://example.test/x)",
        mainBkg: "url(https://example.test/x)",
        "bad-key": "#ffffff",
        fontFamily: "#000000",
        numeric: 12,
      },
    });
    expect(c.securityLevel).toBe("strict");
    expect(c.htmlLabels).toBe(false);
    expect(c.darkMode).toBe(true);
    const vars = c.themeVariables as Record<string, unknown>;
    expect(vars.textColor).toBe("#e6e9ef");
    expect(vars).not.toHaveProperty("primaryColor");
    expect(vars).not.toHaveProperty("mainBkg");
    expect(vars).not.toHaveProperty("bad-key");
    expect(vars).not.toHaveProperty("numeric");
    // The font is the frame's own, never one the page sent.
    expect(vars.fontFamily).toContain("system-ui");
    expect(JSON.stringify(c)).not.toContain("example.test");
  });

  it("builds its own style rules from the validated colours only", () => {
    const c = themeConfig({ darkMode: false, vars: { textColor: "#112233", wardbyAccent: "javascript:alert(1)" } });
    expect(c.themeCSS).toContain("#112233");
    expect(c.themeCSS).not.toContain("javascript");
  });

  it("rounds rectangles only: an ellipse keeps its own radii", () => {
    const css = themeConfig({ darkMode: true, vars: {} }).themeCSS;
    expect(css).toContain(".node rect");
    expect(css).not.toMatch(/(^|[ ,])\.node \.label-container[ ,{]/);
  });

  it("gives edge labels a background box without hiding their text in it", () => {
    const css = themeConfig({ darkMode: true, vars: { textColor: "#e6e9ef", wardbySurface: "#14171c" } }).themeCSS;
    // The label group itself is never filled: its text would take the card's colour and vanish.
    expect(css).not.toContain(".edgeLabel, ");
    expect(css).toContain(".edgeLabel text, .edgeLabel tspan { fill: #e6e9ef");
  });

  it("falls back to a light theme for anything that is not a theme", () => {
    for (const t of [null, undefined, "dark", 7, { vars: "x" }]) {
      const c = themeConfig(t);
      expect(c.darkMode).toBe(false);
      expect(c.theme).toBe("base");
    }
  });

  it("gives pie slices and series their own colours, different in dark mode", () => {
    const light = themeConfig({ darkMode: false, vars: {} }).themeVariables as Record<string, unknown>;
    const dark = themeConfig({ darkMode: true, vars: {} }).themeVariables as Record<string, unknown>;
    expect(light.pie1).toMatch(/^#[0-9a-f]{6}$/);
    expect(light.pie1).not.toBe(light.pie2);
    expect(dark.pie1).not.toBe(light.pie1);
    expect(light.cScale0).toBe(light.pie1);
  });
});

describe("sanitizeSvg", () => {
  it("removes script, event handlers and javascript: links", () => {
    const dirty =
      `<svg xmlns="${SVG}" viewBox="0 0 10 10" onload="alert(1)"><script>alert(2)</script>` +
      `<a href="javascript:alert(3)"><rect width="5" height="5" onclick="alert(4)"/></a>` +
      `<image href="https://example.test/track.png"/></svg>`;
    const clean = sanitizeSvg(dirty);
    expect(clean).not.toMatch(/script|onload|onclick|javascript:/i);
    expect(clean).toContain("<rect");
  });

  it("keeps HTML labels inside foreignObject, sanitised", () => {
    const dirty =
      `<svg xmlns="${SVG}" viewBox="0 0 100 40"><g class="em-box"><foreignObject width="100" height="40">` +
      `<div xmlns="http://www.w3.org/1999/xhtml"><b>EditorUI</b><img src="x" onerror="alert(1)"></div>` +
      `</foreignObject></g></svg>`;
    const clean = sanitizeSvg(dirty);
    expect(clean).toContain("EditorUI");
    expect(clean).not.toMatch(/onerror|alert/);
  });

  it("keeps mermaid's own style element", () => {
    const clean = sanitizeSvg(`<svg xmlns="${SVG}"><style>#d .node rect { rx: 8px; }</style><rect/></svg>`);
    expect(clean).toContain("<style>");
  });
});

describe("naturalSize", () => {
  it("sizes the SVG from its viewBox and drops mermaid's max-width style", () => {
    const out = naturalSize(
      `<svg xmlns="${SVG}" width="100%" style="max-width: 300px;" viewBox="0 0 640.4 220"><rect/></svg>`,
    );
    expect(out).toContain('width="641"');
    expect(out).toContain('height="220"');
    expect(out).not.toContain("max-width");
  });

  it("writes XML an image accepts, even with HTML void tags in a label", () => {
    const out = naturalSize(
      `<svg xmlns="${SVG}" viewBox="0 0 10 10"><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">a<br>b</div></foreignObject></svg>`,
    );
    const doc = new DOMParser().parseFromString(out, "image/svg+xml");
    expect(doc.querySelector("parsererror")).toBeNull();
    expect(doc.querySelector("foreignObject > *")?.namespaceURI).toBe("http://www.w3.org/1999/xhtml");
  });

  it("drops a gantt axis label that repeats the one before it, keeping the tick", () => {
    const tick = (t: string) => `<g class="tick"><line/><text>${t}</text></g>`;
    const out = naturalSize(
      `<svg xmlns="${SVG}" viewBox="0 0 10 10"><g class="grid">${tick("Jan 1")}${tick("Jan 1")}${tick("Jan 2")}</g></svg>`,
    );
    expect(out.match(/<text>/g)).toHaveLength(2);
    expect(out.match(/<line/g)).toHaveLength(3);
  });

  it("leaves an SVG with no usable viewBox as it is", () => {
    expect(naturalSize(`<svg xmlns="${SVG}" width="5"><rect/></svg>`)).toContain('width="5"');
  });
});

describe("parseDetail", () => {
  it("reads where the parser stopped and what it wanted", () => {
    const e = Object.assign(new Error("Parse error"), {
      hash: { text: "x", token: "NODE", loc: { first_line: 3, first_column: 4 }, expected: ["'SQE'", 5] },
    });
    expect(parseDetail(e)).toEqual({ line: 3, column: 4, ended: false, found: "x", expected: ["'SQE'"] });
  });

  it("marks input that ended too soon", () => {
    expect(parseDetail({ hash: { token: "EOF", loc: { first_line: 2 } } })?.ended).toBe(true);
  });

  it("is absent for errors that are not parse errors", () => {
    expect(parseDetail(new Error("boom"))).toBeUndefined();
    expect(parseDetail(null)).toBeUndefined();
  });
});
