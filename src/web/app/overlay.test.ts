// @vitest-environment jsdom
/** The full-page overlays (Overview, Play): modal for real (#721 4g). */
import { describe, expect, it } from "vitest";
import { h } from "./dom.js";
import { openOverlay } from "./overlay.js";

describe("openOverlay", () => {
  it("a modal layer makes the page behind it inert, takes focus, and gives it back on close", async () => {
    const opener = h("button", { type: "button" }, "Overview");
    const crumb = h("a", { attrs: { href: "/d/" } }, "Work");
    const root = h("div", {}, h("header", {}, crumb, opener));
    document.body.replaceChildren(root);
    opener.focus();
    const overlay = openOverlay(root, { className: "overview", label: "Overview" }, () => undefined);
    const close = h("button", { type: "button" }, "Close");
    overlay.el.append(close);
    await Promise.resolve();
    expect(root.firstElementChild!.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(close);
    overlay.dispose();
    expect(root.firstElementChild!.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it("a region layer leaves the page usable", () => {
    const root = h("div", {}, h("header", {}));
    document.body.replaceChildren(root);
    const overlay = openOverlay(root, { className: "v", label: "V", role: "region" }, () => undefined);
    expect(root.firstElementChild!.hasAttribute("inert")).toBe(false);
    overlay.dispose();
  });
});
