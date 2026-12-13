import { describe, expect, it } from "vitest";
import { SHAPES, iconSvg, type IconName } from "./shapes.js";

describe("iconSvg", () => {
  it("draws a path icon with the page's attributes", () => {
    expect(iconSvg("approve")).toBe(
      '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false" class="icon"><path d="M20 6.5 9.5 17 4 11.5"/></svg>',
    );
  });
  it("draws circles and rects", () => {
    expect(iconSvg("choose")).toContain('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5"/>');
    expect(iconSvg("stop")).toContain('<rect x="6" y="6" width="12" height="12" rx="1.5"/>');
  });
  it("draws every icon with one element per shape", () => {
    for (const name of Object.keys(SHAPES) as IconName[]) {
      const svg = iconSvg(name);
      expect(svg.match(/<(path|circle|rect) /g)?.length).toBe(SHAPES[name].length);
    }
  });
});
