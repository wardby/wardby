// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { localDateTime, timeEl } from "./time.js";

const ISO = "2026-11-20T14:03:00.000Z";

describe("relative times as <time>", () => {
  it("gives the exact time in the viewer's own locale and time zone", () => {
    const expected = new Date(ISO).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    expect(localDateTime(ISO)).toBe(expected);
    expect(localDateTime("not a date")).toBe("");
  });

  it("wraps the caller's text with datetime and the local title", () => {
    const el = timeEl("2026-11-20T14:03:00Z", "16m", { class: "t" });
    expect(el.tagName).toBe("TIME");
    expect(el.textContent).toBe("16m");
    expect(el.getAttribute("datetime")).toBe(ISO);
    expect(el.title).toBe(localDateTime(ISO));
    expect(el.className).toBe("t");
  });

  it("words a title for a time that is not the moment shown, such as a wait's start", () => {
    const el = timeEl(ISO, "Waiting · 9 days", { titlePrefix: "Waiting since" });
    expect(el.title).toBe(`Waiting since ${localDateTime(ISO)}`);
    expect(el.textContent).toBe("Waiting · 9 days");
  });

  it("keeps a value that is not a date as plain text, with no datetime or title", () => {
    const el = timeEl("nope", "");
    expect(el.hasAttribute("datetime")).toBe(false);
    expect(el.hasAttribute("title")).toBe(false);
  });

  it("a re-render writes the text, datetime and title together", () => {
    const host = document.createElement("div");
    host.append(timeEl(ISO, "just now"));
    const later = "2026-11-21T09:00:00.000Z";
    host.replaceChildren(timeEl(later, "1d"));
    const el = host.querySelector("time")!;
    expect([el.textContent, el.getAttribute("datetime"), el.title]).toEqual(["1d", later, localDateTime(later)]);
  });
});
