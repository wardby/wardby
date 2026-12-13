// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { h } from "./dom.js";
import {
  dialogField,
  exactDate,
  iconButton,
  openDialog,
  relativeText,
  stateBlock,
  tickTimes,
  timeEl,
  toneOf,
} from "./ui-parts.js";

const NOW = Date.parse("2026-12-12T10:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

afterEach(() => document.body.replaceChildren());

describe("relativeText", () => {
  it("counts minutes, hours and days, then gives the date", () => {
    expect(relativeText(ago(10_000), NOW)).toBe("just now");
    expect(relativeText(ago(12 * 60_000), NOW)).toBe("12 min ago");
    expect(relativeText(ago(2 * 3_600_000), NOW, "started")).toBe("started 2 h ago");
    expect(relativeText(ago(6 * 86_400_000), NOW, "waiting")).toBe("waiting 6 days");
    expect(relativeText(ago(86_400_000), NOW, "waiting")).toBe("waiting 1 day");
    expect(relativeText("2026-10-02T10:00:00Z", NOW)).toBe("Oct 2");
    expect(relativeText("2025-10-02T10:00:00Z", NOW)).toBe("Oct 2, 2025");
    expect(relativeText("not a date", NOW)).toBe("");
  });
});

describe("timeEl", () => {
  it("is a <time> with the exact date on hover, and tickTimes keeps its text live", () => {
    const iso = ago(5 * 60_000);
    const el = timeEl(iso, { lead: "started", now: NOW });
    expect(el.tagName).toBe("TIME");
    expect(el.dateTime).toBe(iso);
    expect(el.title).toBe(exactDate(iso));
    expect(el.textContent).toBe("started 5 min ago");
    const root = h("div", {}, el);
    tickTimes(root, NOW + 60 * 60_000);
    expect(el.textContent).toBe("started 1 h ago");
  });
});

describe("state block", () => {
  it("draws the server's words as given, coloured by the code only; a failed run's detail is red", () => {
    const el = stateBlock(
      {
        headline: "In review · 1 of 2 approved · waiting for Dana · run failed",
        sentence: "The last run failed. Retry, or stop.",
      },
      "in_review",
      { failed: true },
    );
    expect([...el.children].map((c) => c.textContent)).toEqual([
      "In review · 1 of 2 approved · waiting for Dana · run failed",
      "The last run failed. Retry, or stop.",
    ]);
    expect(el.lastElementChild?.className).toContain("tone-bad");
    expect(el.textContent).not.toContain("in_review");
  });

  it("maps codes to tones", () => {
    expect(toneOf("choosing")).toBe("choose");
    expect(toneOf("moved_on")).toBe("ok");
    expect(toneOf("ended")).toBe("end");
    expect(toneOf("being_revised")).toBe("changes");
    // docs/states.md: an option waits on its stage's choice; the chosen one is done; Content is never in review.
    expect(toneOf("option")).toBe("choose");
    expect(toneOf("chosen")).toBe("ok");
    expect(toneOf("content")).toBe("end");
    expect(toneOf("in_review", { failed: true })).toBe("bad");
  });

  it("maps a document's review state (work-api DocState) to the tone its chip had", () => {
    expect(toneOf("changes_requested")).toBe("changes");
    expect(toneOf("rejected")).toBe("end");
    expect(toneOf("archived")).toBe("end");
    expect(toneOf("draft")).toBe("work");
    // The codes it already knew keep their tones.
    expect(toneOf("in_review")).toBe("review");
    expect(toneOf("approved")).toBe("ok");
    expect(toneOf("changes_asked")).toBe("changes");
    expect(toneOf("being_written")).toBe("work");
  });
});

describe("openDialog", () => {
  // jsdom has no <dialog> modality: show and close are enough for the behaviour here.
  const polyfill = () => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
  };

  it("returns focus to the button that replaced its opener when the page redrew while it was open", async () => {
    polyfill();
    const opener = h("button", { data: { focusKey: "project-act:stop" } }, "Stop…");
    document.body.append(opener);
    opener.focus();
    const done = openDialog({
      title: "Stop it?",
      what: [],
      fields: [],
      primary: { label: "Stop", run: async () => {} },
      errorText: () => "x",
    });
    const fresh = h("button", { data: { focusKey: "project-act:stop" } }, "Stop…");
    opener.replaceWith(fresh);
    document.querySelector("dialog")!.close();
    await done;
    expect(document.activeElement).toBe(fresh);
    fresh.remove();
  });

  it("opens on its first field, has one filled button, and shows a refusal inside it", async () => {
    polyfill();
    const opener = h("button", {}, "Park…");
    document.body.append(opener);
    opener.focus();
    const reason = h("textarea", {});
    let fail = true;
    const run = vi.fn(async () => {
      if (fail) throw new Error("project_action_invalid");
    });
    const done = openDialog({
      title: "Stop it?",
      what: ["Stopping ends the project."],
      fields: [dialogField("Reason (required)", reason)],
      primary: { label: "Stop project", danger: true, run },
      errorText: () => "That can't be done now.",
      check: () => (reason.value.trim() ? null : "Say why it stops."),
    });
    const dlg = document.querySelector("dialog")!;
    expect(document.activeElement).toBe(reason);
    expect(dlg.querySelectorAll("button.primary")).toHaveLength(0);
    const go = dlg.querySelector<HTMLButtonElement>(".dlg-go")!;
    expect(go.className).toContain("tonal-bad");
    const form = dlg.querySelector("form")!;
    form.requestSubmit();
    expect(dlg.querySelector('[role="alert"]')?.textContent).toBe("Say why it stops.");
    expect(run).not.toHaveBeenCalled();
    reason.value = "Replaced";
    form.requestSubmit();
    await vi.waitFor(() => expect(dlg.querySelector('[role="alert"]')?.textContent).toBe("That can't be done now."));
    expect(dlg.open).toBe(true);
    fail = false;
    form.requestSubmit();
    await expect(done).resolves.toBe(true);
    expect(document.querySelector("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("Cancel closes it without running", async () => {
    polyfill();
    const run = vi.fn(async () => undefined);
    const done = openDialog({
      title: "Park it?",
      what: ["Parking starts nothing."],
      primary: { label: "Park", run },
      errorText: () => "",
    });
    const dlg = document.querySelector("dialog")!;
    expect(dlg.querySelectorAll("button.primary")).toHaveLength(1);
    dlg.querySelector<HTMLButtonElement>(".dlg-cancel")!.click();
    await expect(done).resolves.toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("iconButton", () => {
  it("shows its icon beside its words", () => {
    const b = iconButton("Archive", "archive", () => undefined);
    expect(b.textContent).toBe("Archive");
    expect(b.querySelectorAll("svg.icon")).toHaveLength(1);
  });

  it("icon only: no words shown; they are its label and tooltip, and a click still runs it", () => {
    const onClick = vi.fn();
    const b = iconButton("Zoom in", "zoomIn", onClick, { iconOnly: true, class: "dv-in" });
    expect(b.textContent).toBe("");
    expect(b.getAttribute("aria-label")).toBe("Zoom in");
    expect(b.title).toBe("Zoom in");
    expect(b.className).toBe("icon-only dv-in");
    expect(b.querySelectorAll("svg.icon")).toHaveLength(1);
    b.click();
    expect(onClick).toHaveBeenCalledOnce();
  });
});
