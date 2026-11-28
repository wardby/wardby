import { describe, expect, it } from "vitest";
import { linkDestination } from "./link-open.js";

const O = "http://wardby.test";

describe("linkDestination", () => {
  it("opens a Wardby page in this tab and other sites in a new one", () => {
    expect(linkDestination("/d/abc", null, O)).toEqual({ href: "/d/abc", newTab: false });
    expect(linkDestination("#top", null, O)).toEqual({ href: "#top", newTab: false });
    expect(linkDestination("http://wardby.test/d/abc", null, O)).toEqual({
      href: "http://wardby.test/d/abc",
      newTab: false,
    });
    expect(linkDestination("https://example.com/x", null, O)).toEqual({ href: "https://example.com/x", newTab: true });
    expect(linkDestination("mailto:a@b.c", null, O)).toEqual({ href: "mailto:a@b.c", newTab: true });
  });

  it("opens a plan link at its document's page", () => {
    const targets = new Map([["screens/", "/d/design1#board-home"]]);
    expect(linkDestination("screens/", targets, O)).toEqual({ href: "/d/design1#board-home", newTab: false });
  });

  it("opens a link to one of the set's inputs with the set, by path or full address, keeping its query and fragment", () => {
    const targets = new Map([["/d/brief1", "/d/brief1?set=set1"]]);
    expect(linkDestination("/d/brief1", targets, O)).toEqual({ href: "/d/brief1?set=set1", newTab: false });
    expect(linkDestination("http://wardby.test/d/brief1/?tab=review#goals", targets, O)).toEqual({
      href: "/d/brief1?set=set1&tab=review#goals",
      newTab: false,
    });
    // Another document, or the same path on another host, is left as it is.
    expect(linkDestination("/d/other", targets, O)).toEqual({ href: "/d/other", newTab: false });
    expect(linkDestination("https://elsewhere.test/d/brief1", targets, O)).toEqual({
      href: "https://elsewhere.test/d/brief1",
      newTab: true,
    });
  });

  it("opens nothing for other schemes, protocol-relative or unresolved relative links", () => {
    for (const href of ["javascript:alert(1)", "data:text/html,x", "//evil.example/x", "api.md", "", "https://"]) {
      expect(linkDestination(href, null, O)).toBeNull();
    }
  });
});
