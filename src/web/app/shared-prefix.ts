/**
 * The issue view repeats the feature name in every set and document title ("Expense Hub first visit prototype F3",
 * `expense-hub-first-visit-design`). These pure helpers find the words the titles share and strip them from the
 * rows, so the page can say them once under its Work heading. Display only: nothing here touches a stored name.
 *
 * The rule:
 *  - A title is split into words on spaces, `-`, `_`, `.`, `:` and `/`; words compare ignoring case (Unicode aware).
 *  - The shared prefix is the longest run of leading words that at least 2 titles start with and that at least half
 *    of all titles start with. It must be at least 2 words (MIN_PREFIX_WORDS): one shared word is usually a common
 *    lead word ("Plan for quote", "The …"), not a feature name. With no such run there is no prefix.
 *  - Only titles that start with every prefix word lose it. A title that would be left with no words stays whole.
 *  - What remains keeps its original characters; leading separators are trimmed, and the first letter is uppercased
 *    when the original title's first letter was uppercase.
 */

/** The wording of the muted line under the Work heading. */
export const SHARED_NAME_LABEL = "Shared name:";

/** The fewest words a shared prefix has. */
const MIN_PREFIX_WORDS = 2;

export interface SharedPrefix {
  /** The prefix words, lower-cased, for comparing. */
  words: string[];
  /** The prefix as a title writes it: the first capitalised title that starts with it, else the first one. */
  display: string;
}

const LEADING_SEPARATORS = /^[\s\-_.:/]+/u;

interface Word {
  /** The word's characters as written. */
  text: string;
  /** Where the word ends in the title, so the rest can be sliced off. */
  end: number;
}

function wordsOf(title: string): Word[] {
  const out: Word[] = [];
  const re = /[^\s\-_.:/]+/gu;
  for (let m = re.exec(title); m; m = re.exec(title)) out.push({ text: m[0], end: m.index + m[0].length });
  return out;
}

const key = (w: Word): string => w.text.toLocaleLowerCase();

/** The prefix shared by enough of `titles`, or null when there is none. */
export function sharedPrefix(titles: readonly string[]): SharedPrefix | null {
  const all = titles.map(wordsOf).filter((w) => w.length > 0);
  if (all.length < 2) return null;
  const needed = Math.max(2, Math.ceil(titles.length / 2));
  let best: { len: number; first: Word[] } | null = null;
  // Count, for each leading run of words, how many titles start with it; keep the longest that is common enough.
  const counts = new Map<string, { n: number; first: Word[] }>();
  for (const ws of all) {
    for (let len = 1; len <= ws.length; len++) {
      const k = ws.slice(0, len).map(key).join("\u0000");
      const c = counts.get(k);
      if (c) c.n++;
      else counts.set(k, { n: 1, first: ws.slice(0, len) });
    }
  }
  for (const c of counts.values()) {
    if (c.n >= needed && c.first.length >= MIN_PREFIX_WORDS && (!best || c.first.length > best.len))
      best = { len: c.first.length, first: c.first };
  }
  if (!best) return null;
  const words = best.first.map(key);
  // Shown as one of the titles writes it ("Card-on-file checkout", not "card on file checkout"): the first title that
  // starts with it and begins with a capital, else the first that starts with it.
  const starts = titles.filter((t) => startsWith(wordsOf(t), words));
  const source = starts.find((t) => /^\p{Lu}/u.test(t)) ?? starts[0];
  const display = source
    ? source.slice(0, wordsOf(source)[words.length - 1].end)
    : best.first.map((w) => w.text).join(" ");
  return { words, display };
}

const startsWith = (ws: Word[], words: string[]): boolean =>
  ws.length >= words.length && words.every((w, i) => key(ws[i]) === w);

/** Whether `text` is exactly the prefix's words (ignoring case and separators), e.g. the page's own title. */
export function samePrefixWords(prefix: SharedPrefix, text: string): boolean {
  const ws = wordsOf(text).map(key);
  return ws.length === prefix.words.length && ws.every((w, i) => w === prefix.words[i]);
}

/** `title` without the shared prefix, or whole when it does not start with it or nothing would be left. */
export function stripPrefix(title: string, prefix: SharedPrefix | null): string {
  if (!prefix) return title;
  const ws = wordsOf(title);
  if (ws.length <= prefix.words.length) return title;
  for (let i = 0; i < prefix.words.length; i++) if (key(ws[i]) !== prefix.words[i]) return title;
  const rest = title.slice(ws[prefix.words.length - 1].end).replace(LEADING_SEPARATORS, "");
  if (rest === "") return title;
  const first = title.charAt(0);
  const upper = first !== first.toLocaleLowerCase() && first === first.toLocaleUpperCase();
  return upper ? rest.charAt(0).toLocaleUpperCase() + rest.slice(1) : rest;
}
