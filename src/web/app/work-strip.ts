/**
 * The project progress strip (one chip per stored stage, its words from the server's state model) and the
 * agent-working marker, drawn as plain DOM. Symbols: ✓ done, ● open, ○ not run; each has an accessible label, and
 * the strip as a whole is labelled. A stage the viewer cannot read is its mark alone (no words, no link). Every
 * server string is set as text.
 */
import type { StageMark } from "../../core/work/strip.js";
import { h } from "./dom.js";
import type { StageView, WorkingView } from "./work-api.js";

const SYMBOL: Record<StageMark, string> = { done: "✓", progress: "●", partial: "◐", todo: "○" };
const SPOKEN: Record<StageMark, string> = {
  done: "done",
  progress: "in progress",
  partial: "partly done",
  todo: "not started",
};
/** How an unreadable stage is named to a screen reader (its title is not the viewer's to see). */
const HIDDEN_STAGE = "Another stage";

export function markSymbol(mark: StageMark): HTMLElement {
  return h("span", { class: `stage-mark mark-${mark}`, role: "img", aria: { label: SPOKEN[mark] } }, SYMBOL[mark]);
}

/**
 * "pm-stories working · 4 min", "pm-stories starting", or "the last run failed". Without minutes (the document page's
 * side bar, whose working bar already counts them): "pm-stories working".
 */
export function workingText(mark: WorkingView, now: number = Date.now(), opts: { minutes?: boolean } = {}): string {
  if (mark.status === "failed") return "the last run failed";
  if (mark.status === "starting") return `${mark.agentName} starting`;
  if (opts.minutes === false) return `${mark.agentName} working`;
  const minutes = Math.max(0, Math.floor((now - Date.parse(mark.startedAt)) / 60_000));
  return `${mark.agentName} working · ${minutes} min`;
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

/** The strip's spoken summary: "Directions ✓ → Critique done, Critique · in review in progress". */
export function stripLabel(stages: readonly StageView[]): string {
  return stages.map((s) => `${s.chip ?? HIDDEN_STAGE} ${SPOKEN[s.mark]}${s.active ? ` (${s.active})` : ""}`).join(", ");
}

/**
 * The strip as an ordered list: one chip per stored stage, its words from the server (the state model's Projects
 * chip), and the Active pill on every open stage (a tint on the compact strip). Each readable stage links to its
 * details on the project page; `onNavigate` (optional) turns that click into in-page navigation, and the link keeps
 * its real href.
 */
export function renderStrip(
  stages: readonly StageView[],
  onNavigate?: (href: string, e: MouseEvent) => void,
  /**
   * The Projects list: each stage as a small chip of its mark and label ("(optional)" when the router may skip it);
   * the stage's words are its title and spoken, not shown.
   */
  opts: { compact?: boolean } = {},
): HTMLOListElement {
  return h(
    "ol",
    { class: `strip${opts.compact ? " strip-compact" : ""}`, aria: { label: stripLabel(stages) } },
    ...stages.map((s) => {
      const compactName = s.optional ? `${s.label ?? ""} (optional)` : (s.label ?? "");
      const name =
        s.chip === null
          ? null
          : opts.compact
            ? s.href
              ? h(
                  "a",
                  {
                    class: "stage-name",
                    attrs: { href: s.href },
                    ...(onNavigate ? { onClick: (e: MouseEvent) => onNavigate(s.href as string, e) } : {}),
                  },
                  compactName,
                )
              : h("span", { class: "stage-name" }, compactName)
            : s.href
              ? h(
                  "a",
                  {
                    class: "stage-name",
                    attrs: { href: s.href },
                    ...(onNavigate ? { onClick: (e: MouseEvent) => onNavigate(s.href as string, e) } : {}),
                  },
                  s.chip,
                )
              : h("span", { class: "stage-name" }, s.chip);
      return h(
        "li",
        {
          class: `stage stage-${s.mark}${s.active ? " active" : ""}${s.chip === null ? " stage-hidden" : ""}`,
          data: { code: s.code },
          // Compact: the Active pill is a tint, its words in the title with the chip's.
          ...(opts.compact && s.chip ? { title: s.active ? `${s.chip} · ${s.active}` : s.chip } : {}),
        },
        markSymbol(s.mark),
        name,
        s.active && !opts.compact ? activeMark(s.active) : null,
      );
    }),
  );
}

/**
 * The Active pill and who it waits on, from the server's words ("Active · Needs you"): the pill holds only the first
 * word, and the rest follows it as plain text.
 */
export function activeMark(words: string): HTMLElement {
  const at = words.indexOf(" · ");
  const pill = at >= 0 ? words.slice(0, at) : words;
  const rest = at >= 0 ? words.slice(at + 3) : "";
  return h(
    "span",
    { class: "active-mark" },
    h("span", { class: "active-pill" }, pill),
    rest ? h("span", { class: "active-who" }, rest) : null,
  );
}

/** Who has the `here` stage and whether they are working on it: "Lee and Priya", "feature-writer · working". */
export function holderText(holder: readonly string[], working: boolean): string {
  if (holder.length === 0) return "";
  const names = holder.length === 1 ? holder[0] : `${holder.slice(0, -1).join(", ")} and ${holder[holder.length - 1]}`;
  return working ? `${names} · working` : names;
}
