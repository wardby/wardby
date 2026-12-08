/**
 * The top bar's breadcrumb trail and the working bar of a document or design page (spec §2b, §2c). The server works
 * out the trail (`crumbs`) and who is working; this only draws them. Every label is set as text, and a link is drawn
 * only for a server path under /d/.
 */
import { nextAgentText, routerDecidingNowText } from "../../core/work/state.js";
import { append, clear, h } from "./dom.js";
import { sharedPrefix, stripPrefix } from "./shared-prefix.js";

export interface CrumbView {
  label: string;
  href: string | null;
}

export interface WorkingBarMark {
  agentName: string;
  startedAt: string;
  status: "starting" | "working" | "failed";
  /**
   * What the live run is doing for this set (working.ts stage), when the server says: the router deciding, or the agent
   * it started writing the next stage. The bar then uses Work's words for it (#721 R7-4), never a flip between names.
   */
  stage?: { kind: "deciding" | "next" | "revising"; agentName: string; startedAt: string } | null;
}

/** A relative /d/ path the server sent; anything else is not made a link. */
const safeHref = (href: string | null): string | null => (href !== null && href.startsWith("/d/") ? href : null);

/**
 * What each trail crumb shows (#721): the words the crumbs after the first share are cut from the left ("…design" for
 * `expense-hub-first-visit-design` under "Expense hub first visit"), so the part that differs is what shows when the
 * bar is narrow. A crumb that is just those words stays whole; the first crumb ("Work") is never cut. The page's title
 * plays no part, so every document of a project shows its trail the same way (#721 FR5). Display only: the full label
 * stays the crumb's tooltip.
 */
export function crumbLabels(labels: readonly string[]): string[] {
  const prefix = sharedPrefix(labels.slice(1));
  return labels.map((label, i) => {
    if (i === 0) return label;
    const rest = stripPrefix(label, prefix);
    return rest === label ? label : `…${rest}`;
  });
}

/**
 * The trail: every crumb but the last is a link (or plain text without an href); the last is the page's own title
 * element and version badge, which the page keeps updating. The middle crumbs (between the first and the last) fold
 * into a "…" button at phone width (styles.css), which expands them.
 */
/** The project page the document is a stage of (core crumbs.ts projectHref), or null (#721 R15 1.4). */
export const projectHrefOf = (crumbs: readonly { projectHref?: string }[] | undefined): string | null =>
  crumbs?.find((c) => c.projectHref)?.projectHref ?? null;

export function renderCrumbs(
  crumbs: readonly CrumbView[],
  title: HTMLElement,
  version: HTMLElement | null,
): HTMLElement {
  const root = h("div", { class: "crumbs" });
  const trail = crumbs.slice(0, -1);
  const sep = () => h("span", { class: "muted crumb-sep", aria: { hidden: "true" } }, "/");
  const middle = trail.length > 2;
  let fold: HTMLButtonElement | null = null;
  if (middle) {
    fold = h(
      "button",
      { type: "button", class: "crumb-fold", aria: { expanded: "false", label: "Show the whole trail" } },
      "…",
    );
    const button = fold;
    button.addEventListener("click", () => {
      const open = !root.classList.contains("crumbs-open");
      root.classList.toggle("crumbs-open", open);
      button.setAttribute("aria-expanded", String(open));
    });
  }
  const shown = crumbLabels(trail.map((c) => c.label));
  trail.forEach((c, i) => {
    const isMiddle = i > 0 && i < trail.length - 1;
    const href = safeHref(c.href);
    // The whole label on hover: a narrow top bar cuts the crumbs first (styles.css .crumbs .crumb), and the words
    // they share are cut from the left (crumbLabels).
    const label = shown[i];
    // A cut crumb is still read by its whole label (the visible words are in it).
    const aria = label === c.label ? {} : { aria: { label: c.label } };
    const el = href
      ? h("a", { class: "crumb muted", attrs: { href, title: c.label }, ...aria }, label)
      : h("span", { class: "crumb muted", attrs: { title: c.label }, ...aria }, label);
    // The first crumb ("Work") keeps its whole width: the others give way. A cut crumb is already only the part that
    // differs: it keeps it (styles.css .crumb-cut), never shrinking to a bare ellipsis.
    if (i === 0) el.classList.add("crumb-root");
    if (label !== c.label) el.classList.add("crumb-cut");
    // The stage's crumb (core crumbs.ts: its href names the stage) shows the full stage name (#721 R16 3.5): a narrow
    // bar cuts the project crumb before it, and it wraps rather than being cut.
    if (i > 0 && href?.includes("#stage-")) el.classList.add("crumb-stage");
    if (isMiddle) el.classList.add("crumb-mid");
    if (i === 1 && fold) {
      const foldSep = sep();
      foldSep.classList.add("crumb-fold-sep");
      append(root, fold, foldSep);
    }
    append(root, el, sep());
  });
  append(root, title, version);
  return root;
}

/** "pm-stories is working on this set · started 4 min ago", "pm-stories is starting on this set", or the failure. */
export function workingBarText(mark: WorkingBarMark, now: number = Date.now()): string {
  if (mark.status === "failed") return "the last run failed";
  // One wording with Work and the state line (#721 R7-4): the router deciding, or the agent it started writing the next
  // stage, named once, the same from start to finish.
  if (mark.stage?.kind === "deciding") return routerDecidingNowText();
  if (mark.stage?.kind === "next")
    return nextAgentText(
      { name: mark.stage.agentName, stage: null, startedAt: new Date(mark.stage.startedAt) },
      new Date(now),
    ).replace(/\.$/u, "");
  if (mark.status === "starting") return `${mark.agentName} starting`;
  const elapsed = Math.floor((now - Date.parse(mark.startedAt)) / 60_000);
  const minutes = Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
  return `${mark.agentName} is working on this set · started ${minutes} min ago`;
}

/** The bar under the top bar: a dot (decorative) and the text; null when nothing is working. */
export function renderWorkingBar(mark: WorkingBarMark | null, now: number = Date.now()): HTMLElement | null {
  if (!mark) return null;
  return h(
    "div",
    {
      class: `working-bar working-bar-${mark.status}`,
      data: { agent: mark.agentName, started: mark.startedAt, status: mark.status },
    },
    h("span", { class: "working-bar-dot", aria: { hidden: "true" } }),
    h("span", { class: "working-bar-text" }, workingBarText(mark, now)),
  );
}

export interface WorkingBarHost {
  /** The status region to place under the top bar (empty, so not announced, until something is working). */
  el: HTMLElement;
  /** Shows the bar for this mark (or removes it), restarting the 30 s minutes tick. */
  set(mark: WorkingBarMark | null): void;
}

/** The region holding the bar: updated in place from each fetch; its minutes tick every 30 s. */
export function workingBarHost(initial: WorkingBarMark | null, tickMs = 30_000): WorkingBarHost {
  const el = h("div", { class: "working-bar-host", role: "status" });
  let timer: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };
  let shown: string | undefined;
  const set = (mark: WorkingBarMark | null) => {
    // Unchanged (every refetch calls this): leave the region alone, so a screen reader is not told again.
    const key = JSON.stringify(mark);
    if (key === shown) return;
    shown = key;
    stop();
    clear(el);
    const bar = renderWorkingBar(mark);
    if (!bar || !mark) return;
    append(el, bar);
    if (mark.status !== "working") return;
    timer = setInterval(() => {
      // The page replaced the region: nothing left to keep current.
      if (!el.isConnected || !el.firstElementChild) return stop();
      const text = el.querySelector(".working-bar-text");
      if (text) text.textContent = workingBarText(mark);
    }, tickMs);
  };
  set(initial);
  return { el, set };
}

/**
 * The one status row under the top bar (designer step A, #721 R16 3.5): who is working now, then "Next: <stage>", then
 * "Based on: <brief>", each on the page's full width so a long stage name wraps instead of being cut in the top bar.
 * It takes no room while all of them are empty or hidden (styles.css .status-row).
 */
export function statusRow(...parts: HTMLElement[]): HTMLElement {
  return h("div", { class: "status-row" }, ...parts);
}
