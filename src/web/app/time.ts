/**
 * Relative times ("just now", "16m", "3 d ago", "Waiting · 9 days") as `<time>` elements: the machine time in
 * `datetime`, and the exact date and time in the viewer's own locale and time zone as the hover title. Every surface
 * that shows a relative time builds it here, so a re-render always writes the text, `datetime` and `title` together.
 */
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
