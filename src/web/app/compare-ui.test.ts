// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { openChoose, type ChooseOption } from "./compare-ui.js";

const option = (id: string, title: string, card?: ChooseOption["card"]): ChooseOption => ({
  id,
  title,
  kind: "document",
  versionNumber: 2,
  stateWords: "Option · not chosen yet",
  pagePath: `/d/${id}`,
  ...(card ? { card } : {}),
});
const options = [
  option("a", "Admin-first setup", {
    by: "designer",
    openComments: 1,
    excerpt: "An admin connects the provider.",
    board: null,
  }),
  option("b", "Workspace switcher", { by: "designer", openComments: 3, excerpt: "People pick a team.", board: null }),
  option("c", "Invite links only", { by: "designer", openComments: 0, excerpt: null, board: null }),
];

const buttons = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>("button")];
const button = (root: ParentNode, label: string) =>
  buttons(root).find((b) => (b.getAttribute("aria-label") ?? b.textContent) === label);
const key = (k: string) => document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));

afterEach(() => document.body.replaceChildren());

describe("openChoose: the options stage's compare page", () => {
  function open(over: Partial<Parameters<typeof openChoose>[1]> = {}) {
    const onChoose = vi.fn((_o: ChooseOption, _note: string | undefined) => Promise.resolve());
    const onClose = vi.fn();
    const view = openChoose(document.body, {
      headline: "Choosing · pick one of 3 directions · waiting for Dana Owner",
      options,
      notChosen: "Not chosen",
      onChoose,
      onClose,
      ...over,
    });
    const el = document.querySelector<HTMLElement>(".overlay.choose")!;
    return { el, onChoose, onClose, view };
  }

  it("shows every option side by side: title, version and writer, its state, open comments and opening paragraph", () => {
    const { el } = open();
    expect(el.getAttribute("role")).toBe("dialog");
    expect(el.querySelector("h2")?.textContent).toBe("Choose an option");
    expect(el.textContent).toContain("Choosing · pick one of 3 directions · waiting for Dana Owner");
    const cards = [...el.querySelectorAll<HTMLElement>(".cmp-card")];
    expect(cards.map((c) => c.querySelector("h3")?.textContent)).toEqual([
      "Admin-first setup",
      "Workspace switcher",
      "Invite links only",
    ]);
    expect(cards[0].textContent).toContain("v2 · by designer");
    expect(cards[0].textContent).toContain("Option · not chosen yet");
    expect(cards[0].textContent).toContain("1 open comment");
    expect(cards[1].textContent).toContain("3 open comments");
    expect(cards[2].textContent).toContain("No open comments");
    expect(cards[0].querySelector(".cmp-excerpt")?.textContent).toBe("An admin connects the provider.");
    expect(cards[2].querySelector(".cmp-excerpt")?.textContent).toBe(
      "No opening paragraph. Open it in full to read it.",
    );
    expect(cards[1].querySelector<HTMLAnchorElement>("a")?.getAttribute("href")).toBe("/d/b");
    expect(cards[1].querySelector("a")?.textContent).toBe("Open in full");
    // The card names the option, so its button just says Choose; its accessible name says which.
    expect(cards[1].querySelector<HTMLButtonElement>("button.cmp-choose")?.textContent).toBe("Choose");
    expect(cards[1].querySelector("button.cmp-choose")?.getAttribute("aria-label")).toBe("Choose Workspace switcher…");
  });

  it("One at a time shows one option, with Previous and Next and the arrow keys", () => {
    const { el } = open();
    button(el, "One at a time")!.click();
    expect(button(el, "One at a time")!.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(button(el, "One at a time"));
    const titles = () => [...el.querySelectorAll(".cmp-card h3")].map((h) => h.textContent);
    expect(titles()).toEqual(["Admin-first setup"]);
    expect(el.textContent).toContain("1 of 3");
    button(el, "Next")!.click();
    expect(titles()).toEqual(["Workspace switcher"]);
    key("ArrowRight");
    expect(titles()).toEqual(["Invite links only"]);
    expect(button(el, "Next")!.disabled).toBe(true);
    key("ArrowLeft");
    expect(titles()).toEqual(["Workspace switcher"]);
    button(el, "Side by side")!.click();
    expect(titles()).toHaveLength(3);
  });

  it("Choose … asks first: the pick becomes the choice, the others read Not chosen, nothing is rejected", async () => {
    const { el, onChoose } = open();
    button(el, "Choose Workspace switcher…")!.click();
    const dialog = el.querySelector<HTMLElement>(".cmp-confirm")!;
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.querySelector("h3")?.textContent).toBe("Choose Workspace switcher?");
    expect(dialog.textContent).toContain("Workspace switcher becomes this stage's choice.");
    expect(dialog.textContent).toContain(
      "Admin-first setup and Invite links only stay in the set and read Not chosen. Nothing is rejected.",
    );
    expect(dialog.querySelector("input[type=checkbox]")).toBeNull();
    const note = dialog.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(note.getAttribute("aria-label")).toBe("Note (optional), kept with the choice");
    note.value = "Keep the admin setup for later.";
    note.dispatchEvent(new Event("input"));
    button(dialog, "Choose Workspace switcher")!.click();
    await vi.waitFor(() => expect(onChoose).toHaveBeenCalled());
    expect(onChoose.mock.calls[0][0].id).toBe("b");
    expect(onChoose.mock.calls[0][1]).toBe("Keep the admin setup for later.");
  });

  it("Escape closes the question first, then the page; Cancel and Close do the same", () => {
    const { el, onClose } = open();
    button(el, "Choose Admin-first setup…")!.click();
    key("Escape");
    expect(el.querySelector(".cmp-confirm")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    button(el, "Choose Admin-first setup…")!.click();
    button(el.querySelector(".cmp-confirm")!, "Cancel")!.click();
    expect(el.querySelector(".cmp-confirm")).toBeNull();
    key("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".overlay.choose")).toBeNull();
  });

  it("a refused choice stays open with the error, and the note kept", async () => {
    const onChoose = vi.fn(() => Promise.reject(new Error("The stage moved on: reload the page.")));
    const { el } = open({ onChoose });
    button(el, "Choose Admin-first setup…")!.click();
    const note = el.querySelector<HTMLTextAreaElement>(".cmp-confirm textarea")!;
    note.value = "why";
    note.dispatchEvent(new Event("input"));
    button(el, "Choose Admin-first setup")!.click();
    await vi.waitFor(() => expect(el.querySelector(".cmp-confirm [role=alert]")?.textContent).toContain("moved on"));
    expect(el.querySelector<HTMLTextAreaElement>(".cmp-confirm textarea")?.value).toBe("why");
    expect(button(el, "Choose Admin-first setup")!.disabled).toBe(false);
  });

  it("on an option's own page it opens straight on the question for that option", () => {
    const { el, onClose } = open({ only: "a" });
    // A dialog over the option's own page (dimmed by the scrim), not a blank page: the layer has no page of its own.
    expect(el.classList.contains("only")).toBe(true);
    expect(el.querySelector(".cmp-bar")).toBeNull();
    expect(el.querySelector(".cmp-scrim")).not.toBeNull();
    expect(el.querySelectorAll(".cmp-card")).toHaveLength(0);
    expect(el.querySelector(".cmp-confirm h3")?.textContent).toBe("Choose Admin-first setup?");
    button(el.querySelector(".cmp-confirm")!, "Cancel")!.click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a design option frames its first board from its own preview URL, sandboxed and scaled to the card", () => {
    const design: ChooseOption = {
      ...option("d", "Homepage B · Night"),
      kind: "design",
      card: { by: "designer", openComments: 0, excerpt: null, board: { name: "Home", width: 1280 } },
    };
    const { el } = open({ options: [options[0], design], previewSrc: (o) => `/d/api/${o.id}/board-preview` });
    expect(el.querySelector(".cmp-grid")?.classList.contains("designs")).toBe(true);
    const frame = el.querySelector<HTMLIFrameElement>(".cmp-card[aria-label='Homepage B · Night'] iframe")!;
    expect(frame.getAttribute("src")).toBe("/d/api/d/board-preview");
    // No scripts, forms, popups or navigation; allow-same-origin only because some embedded browsers refuse an
    // opaque-origin frame. The preview's own policy (sandbox; default-src 'none') still runs it opaque and script-free.
    expect(frame.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(frame.getAttribute("tabindex")).toBe("-1");
    expect(frame.getAttribute("srcdoc")).toBeNull();
    expect(frame.title).toBe("Home of Homepage B · Night (preview)");
    expect(frame.style.width).toBe("1280px");
    // A text option keeps its opening paragraph.
    expect(el.querySelector(".cmp-card[aria-label='Admin-first setup'] iframe")).toBeNull();
  });

  it("a design with no board to show says to open it in full", () => {
    const design: ChooseOption = {
      ...option("d", "Homepage B · Night"),
      kind: "design",
      card: { by: "designer", openComments: 0, excerpt: null, board: null },
    };
    const { el } = open({ options: [design], previewSrc: (o) => `/d/api/${o.id}/board-preview` });
    expect(el.querySelector("iframe")).toBeNull();
    expect(el.querySelector(".cmp-card .cmp-excerpt")?.textContent).toBe(
      "A design. Open it in full to see its boards.",
    );
  });
});
