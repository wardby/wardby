/**
 * Small line icons for the review actions (24-unit grid, 1.75 stroke, `currentColor`), drawn here so the page loads
 * nothing extra. Decorative: the button's label names the action, so each icon is aria-hidden.
 */
import { SHAPES, iconAttributes, type IconName, type Shape } from "../../core/icons/shapes.js";

export type { IconName } from "../../core/icons/shapes.js";

const SVG = "http://www.w3.org/2000/svg";

/** The icon as markup, for places that take an HTML label (GrapesJS's component toolbar). */
export function iconHtml(name: IconName): string {
  return icon(name).outerHTML;
}

export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  for (const [k, v] of Object.entries(iconAttributes(name))) {
    svg.setAttribute(k, v);
  }
  for (const shape of SHAPES[name] as Shape[]) {
    const el = document.createElementNS(SVG, shape[0]);
    if (shape[0] === "path") el.setAttribute("d", shape[1]);
    else if (shape[0] === "circle") {
      el.setAttribute("cx", String(shape[1]));
      el.setAttribute("cy", String(shape[2]));
      el.setAttribute("r", String(shape[3]));
    } else {
      const [, x, y, w, hgt, rx] = shape;
      for (const [k, v] of Object.entries({ x, y, width: w, height: hgt, rx })) el.setAttribute(k, String(v));
    }
    svg.append(el);
  }
  return svg;
}
