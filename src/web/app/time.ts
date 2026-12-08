/**
 * Relative times ("just now", "16m", "3 d ago", "Waiting · 9 days") as `<time>` elements: the machine time in
 * `datetime`, and the exact date and time in the viewer's own locale and time zone as the hover title. Every surface
 * that shows a relative time builds it here, so a re-render always writes the text, `datetime` and `title` together.
 */
import { startedAgoText } from "../../core/work/state.js";
import { h } from "./dom.js";

/** The exact local date and time for a hover ("5 Dec 2026, 14:03" in en-GB); "" for a value that is not a date. */
export function localDateTime(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  return new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * `text` (a relative time already worded by the caller) in a `<time datetime="<iso>" title="<local>">`. `titlePrefix`
 * words the title for a time that is not the moment itself, such as a waiting age's start ("Waiting since").
 * A value that is not a date gives a plain `<time>` with neither attribute.
 */
export function timeEl(iso: string, text: string, opts: { class?: string; titlePrefix?: string } = {}): HTMLElement {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return h("time", opts.class ? { class: opts.class } : {}, text);
  const local = localDateTime(iso);
  return h(
    "time",
    {
      ...(opts.class ? { class: opts.class } : {}),
      title: opts.titlePrefix ? `${opts.titlePrefix} ${local}` : local,
      attrs: { datetime: new Date(t).toISOString() },
    },
    text,
  );
}

/** How a relative time is worded at `now` (comments.ts relativeTime, version-rows.ts ago, a caller's own). */
export type RelativeWords = (iso: string, now: number) => string;

/** How often shown relative times are worded again while the page is open (#721 R16 P9). */
export const LIVE_TIME_TICK_MS = 30_000;

const live = new Map<HTMLElement, { iso: string; words: RelativeWords }>();
let ticker: ReturnType<typeof setInterval> | null = null;

/**
 * A relative time that stays current while the page is open (#721 R16 P9: "just now" never sits there for minutes):
 * `timeEl` with `words(iso, now)` as its text, worded again every LIVE_TIME_TICK_MS while it is on the page. One timer
 * serves every such time; one taken off the page (a redraw replaced it) is let go at the next tick, and the timer stops
 * when none is left. `now` is the first wording's time (a view's own clock); later ones use the real time.
 */
export function liveTimeEl(
  iso: string,
  words: RelativeWords,
  opts: { class?: string; titlePrefix?: string; now?: number } = {},
): HTMLElement {
  const { now, ...rest } = opts;
  const el = timeEl(iso, words(iso, now ?? Date.now()), rest);
  if (Number.isNaN(Date.parse(iso))) return el;
  live.set(el, { iso, words });
  ticker ??= setInterval(() => refreshLiveTimes(), LIVE_TIME_TICK_MS);
  return el;
}

/** Words every shown live time again at `now`; drops the ones no longer on the page. */
export function refreshLiveTimes(now: number = Date.now()): void {
  for (const [el, { iso, words }] of live) {
    if (!el.isConnected) {
      live.delete(el);
      continue;
    }
    const text = words(iso, now);
    if (el.textContent !== text) el.textContent = text;
  }
  if (live.size === 0 && ticker !== null) {
    clearInterval(ticker);
    ticker = null;
  }
}

/** The "started …" part of a server sentence (core work/state.ts startedAgoText): "started just now", "… 3 min ago". */
const STARTED_AGO = /started (?:just now|(\d+) min ago|(\d+) h ago)/u;

/**
 * A server sentence ("loop-explorer is working · started just now.") whose "started …" part stays current while the page
 * is open (#721 R16 P9): the part is worded again by core's startedAgoText from the start time it gives, counted back
 * from when the page received the sentence (`receivedAt`), to the minute it was worded in. A sentence without one is
 * returned as it is.
 */
export function liveSentence(text: string, receivedAt: number = Date.now()): (string | HTMLElement)[] {
  const m = STARTED_AGO.exec(text);
  if (!m) return [text];
  const minutes = m[1] ? Number(m[1]) : m[2] ? Number(m[2]) * 60 : 0;
  const startedAt = new Date(receivedAt - minutes * 60_000).toISOString();
  const words: RelativeWords = (iso, now) => startedAgoText(new Date(iso), new Date(now));
  const el = h("span", { class: "live-ago" }, m[0]);
  live.set(el, { iso: startedAt, words });
  ticker ??= setInterval(() => refreshLiveTimes(), LIVE_TIME_TICK_MS);
  return [text.slice(0, m.index), el, text.slice(m.index + m[0].length)].filter((x) => x !== "");
}
