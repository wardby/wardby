/**
 * The project progress strip and the agent-working marker (spec §2a, §2c), drawn from the strip JSON as plain DOM.
 * Symbols: ✓ done, ● in progress, ◐ partly done, ○ not started, ‖ parked, ■ stopped; each has an accessible label, and the strip as a
 * whole is labelled "Concepts done, Stories partly done, …". A stage the viewer cannot read is its mark alone (no
 * title, no link). Every server string is set as text.
 */
import { WORK_STATE_LABELS } from "../../core/documents/review-state.js";
import { coarseLabel } from "../../core/work/state.js";
import { CURRENT_STAGE_TEXT, type StageMark } from "../../core/work/strip.js";
import { h } from "./dom.js";
import type { ChildView, StageView, WorkingView } from "./work-api.js";

const SYMBOL: Record<StageMark, string> = {
  done: "✓",
  progress: "●",
  partial: "◐",
  todo: "○",
  parked: "‖",
  stopped: "■",
};
const SPOKEN: Record<StageMark, string> = {
  done: "done",
  progress: "in progress",
  partial: "partly done",
  todo: "not started",
  parked: WORK_STATE_LABELS.parked.toLowerCase(),
  stopped: WORK_STATE_LABELS.stopped.toLowerCase(),
};
/** How an unreadable stage is named to a screen reader (its title is not the viewer's to see). */
const HIDDEN_STAGE = "Another stage";

export function markSymbol(mark: StageMark): HTMLElement {
  return h("span", { class: `stage-mark mark-${mark}`, role: "img", aria: { label: SPOKEN[mark] } }, SYMBOL[mark]);
}

/** "Being written · 4 min", "Starting", or "the last run failed": the step, never the agent's name (#721 D8, I6'). */
export function workingText(mark: WorkingView, now: number = Date.now()): string {
  if (mark.status === "failed") return "the last run failed";
  if (mark.status === "starting") return "Starting";
  const minutes = Math.max(0, Math.floor((now - Date.parse(mark.startedAt)) / 60_000));
  return `Being written · ${minutes} min`;
}

/** The marker: a pulsing dot (decorative) and the text, which tickWorking keeps current. */
export function workingMarker(mark: WorkingView, now: number = Date.now()): HTMLElement {
  const text = h("span", { class: "working-text" }, workingText(mark, now));
  return h(
    "span",
    {
      class: `working working-${mark.status}`,
      data: { agent: mark.agentName, started: mark.startedAt, status: mark.status },
    },
    h("span", { class: "working-dot", aria: { hidden: "true" } }),
    text,
  );
}

/** Updates every working marker's minutes under `root` (the page calls it every 30 s). */
export function tickWorking(root: ParentNode, now: number = Date.now()): void {
  for (const el of root.querySelectorAll<HTMLElement>(".working")) {
    const { agent, started, status } = el.dataset;
    if (agent === undefined || started === undefined) continue;
    const text = el.querySelector(".working-text");
    if (text)
      text.textContent = workingText(
        { agentName: agent, startedAt: started, status: status as WorkingView["status"] },
        now,
      );
  }
}

/** The strip's spoken summary: "Concepts done, Stories partly done, Children not started". */
export function stripLabel(stages: readonly StageView[]): string {
  return stages.map((s) => `${s.label ?? HIDDEN_STAGE} ${SPOKEN[s.mark]}`).join(", ");
}

/**
 * The strip as an ordered list. `onNavigate` (optional) turns a stage link's click into in-page navigation; the
 * link keeps its real href either way.
 */
export function renderStrip(
  stages: readonly StageView[],
  now: number = Date.now(),
  onNavigate?: (href: string, e: MouseEvent) => void,
): HTMLOListElement {
  const strip = h(
    "ol",
    { class: "strip", aria: { label: stripLabel(stages) } },
    ...stages.map((s) => {
      const name =
        s.label === null
          ? null
          : s.href
            ? h(
                "a",
                {
                  class: "stage-name",
                  attrs: { href: s.href },
                  ...(onNavigate ? { onClick: (e: MouseEvent) => onNavigate(s.href as string, e) } : {}),
                },
                s.label,
              )
            : h("span", { class: "stage-name" }, s.label);
      return h(
        "li",
        {
          class: `stage stage-${s.mark}${s.here ? " here" : ""}${s.label === null ? " stage-hidden" : ""}`,
          ...(s.here ? { attrs: { "aria-current": "step" } } : {}),
        },
        markSymbol(s.mark),
        name,
        s.label !== null && s.sub ? h("span", { class: "stage-sub" }, s.sub) : null,
        s.here ? h("span", { class: "here-pill" }, CURRENT_STAGE_TEXT) : null,
        s.working && s.label !== null ? workingMarker(s.working, now) : null,
      );
    }),
  );
  trackStrip(strip);
  return strip;
}

/**
 * On a phone the strip scrolls sideways: once it is on the page, scroll its own box (never the page) so the current
 * stage is in view, and keep `can-scroll-start` / `can-scroll-end` current for the edge fades in work.css.
 */
function trackStrip(strip: HTMLOListElement): void {
  const edges = () => {
    const max = strip.scrollWidth - strip.clientWidth;
    strip.classList.toggle("can-scroll-start", strip.scrollLeft > 1);
    strip.classList.toggle("can-scroll-end", strip.scrollLeft < max - 1);
  };
  strip.addEventListener("scroll", edges, { passive: true });
  if (typeof requestAnimationFrame !== "function") return;
  requestAnimationFrame(() => {
    const here = strip.querySelector<HTMLElement>(".stage.here") ?? strip.querySelector<HTMLElement>(".stage-progress");
    if (here && strip.scrollWidth > strip.clientWidth) {
      const box = strip.getBoundingClientRect();
      const at = here.getBoundingClientRect();
      strip.scrollLeft += at.left - box.left - (strip.clientWidth - at.width) / 2;
    }
    edges();
  });
}

/** A child ticket's coarse state as words (D11): story, plan, building, PR open, merged. */
export function childState(child: ChildView): string {
  return coarseLabel(child.coarse);
}
