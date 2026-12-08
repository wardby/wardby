// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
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

describe("relative times that stay current (#721 R16 P9)", () => {
  it("re-words a shown relative time on each tick while the page is open; a removed one is let go", async () => {
    const { liveTimeEl, refreshLiveTimes } = await import("./time.js");
    const start = Date.parse(ISO);
    const words = (iso: string, now: number) => `${Math.round((now - Date.parse(iso)) / 60_000)} min`;
    const shown = liveTimeEl(ISO, words, { class: "t", now: start });
    const gone = liveTimeEl(ISO, words, { now: start });
    document.body.append(shown, gone);
    expect(shown.textContent).toBe("0 min");
    expect(shown.className).toBe("t");
    gone.remove();
    refreshLiveTimes(start + 3 * 60_000);
    expect(shown.textContent).toBe("3 min");
    expect(shown.getAttribute("datetime")).toBe(ISO);
    // Taken off the page: no longer re-worded, even when put back.
    expect(gone.textContent).toBe("0 min");
    document.body.append(gone);
    refreshLiveTimes(start + 5 * 60_000);
    expect(gone.textContent).toBe("0 min");
    expect(shown.textContent).toBe("5 min");
    shown.remove();
    // None left on the page: the timer stops.
    refreshLiveTimes();
  });

  it("ticks by itself every 30 s", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse(ISO));
    const { liveTimeEl } = await import("./time.js");
    const el = liveTimeEl(ISO, (iso, now) => (now - Date.parse(iso) < 45_000 ? "just now" : "2m"));
    document.body.append(el);
    expect(el.textContent).toBe("just now");
    vi.advanceTimersByTime(120_000);
    expect(el.textContent).toBe("2m");
    el.remove();
    vi.useRealTimers();
  });
});

describe("server sentences that carry a start time stay current (#721 R16 P9)", () => {
  it("re-words the started part of a server sentence from when the page received it", async () => {
    const { liveSentence, refreshLiveTimes } = await import("./time.js");
    const received = Date.parse(ISO);
    const p = document.createElement("p");
    p.append(...liveSentence("loop-explorer is working · started just now.", received));
    document.body.append(p);
    expect(p.textContent).toBe("loop-explorer is working · started just now.");
    refreshLiveTimes(received + 3 * 60_000);
    expect(p.textContent).toBe("loop-explorer is working · started 3 min ago.");
    p.replaceChildren(...liveSentence("loop-critic is writing the Critique · started 5 min ago.", received));
    refreshLiveTimes(received + 7 * 60_000);
    expect(p.textContent).toBe("loop-critic is writing the Critique · started 12 min ago.");
    // A sentence with no start time is left as it is.
    expect(liveSentence("Choosing what starts next…", received)).toEqual(["Choosing what starts next…"]);
    p.remove();
    refreshLiveTimes();
  });
});
