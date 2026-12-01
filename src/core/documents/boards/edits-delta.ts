/**
 * The edits layer of a board (`<style data-wardby-edits>`) against its base layer (`<style data-wardby-base>`).
 *
 * The editor works on the full stylesheet. What it stores in the edits layer is only what differs from the base
 * layer ({@link editsDelta}), written so that a browser, which applies the base layer and then the edits layer,
 * picks the same declaration for every element as it would with the full stylesheet as the edits layer.
 * {@link expandEdits} goes the other way, for the loader and the live merge; an older board whose edits layer is a
 * full copy expands to that copy.
 *
 * Pure: no Node built-ins (the browser editor bundles this module).
 */
import postcss from "postcss";

export interface CssRule {
  key: string;
  text: string;
  props: [string, string][];
}

/** A rule as the functions here use it. */
interface Rule extends CssRule {
  /** The key without the occurrence: `<selector>@@<at-rule>`, whitespace dropped. */
  base: string;
  occurrence: number;
  /** The rule with no declarations, in the same at-rule wrappers: a base rule removed in the editor. */
  emptyText: string;
  /** The property families the rule sets, for "could these two rules decide the same property". */
  groups: Set<string>;
}

/** At-rules whose body is a list of rules; every other at-rule is one rule as a whole. */
const GROUPING_AT_RULES = new Set([
  "media",
  "supports",
  "container",
  "layer",
  "document",
  "-moz-document",
  "scope",
  "starting-style",
]);

const atHead = (a: postcss.AtRule) => (a.params ? `@${a.name} ${a.params}` : `@${a.name}`);

/**
 * The families a property belongs to. Two rules that set properties of one family can decide the same longhand
 * (`margin` and `margin-top`, `border-color` and `border-top`, `font` and `line-height`), so their order matters.
 * Errs towards sharing: a family too many only puts an unchanged rule in the edits layer.
 */
function propertyGroups(prop: string): string[] {
  let p = prop.trim().toLowerCase();
  if (p.startsWith("--")) return [p];
  p = p.replace(/^-(webkit|moz|ms|o)-/, "");
  if (p === "all") return ["*"];
  const out = new Set([p.split("-")[0]]);
  if (p === "line-height") out.add("font");
  if (["top", "right", "bottom", "left"].includes(p)) out.add("inset");
  if (/^(align|justify|place)-/.test(p)) out.add("align");
  if (/gap$/.test(p)) out.add("gap");
  if (p === "white-space" || p.startsWith("text-wrap")) out.add("text");
  if (p === "word-wrap") out.add("overflow");
  if (p.startsWith("page-break-")) out.add("break");
  return [...out];
}

const sharesGroup = (a: Set<string>, b: Set<string>) => {
  if ((a.has("*") && b.size) || (b.has("*") && a.size)) return true;
  for (const g of a) if (b.has(g)) return true;
  return false;
};

/** The rules of a stylesheet; throws when it does not parse. */
function parseRules(css: string): Rule[] {
  const root = postcss.parse(css);
  const out: Rule[] = [];
  const seen = new Map<string, number>();
  const push = (node: postcss.Rule | postcss.AtRule, wrappers: postcss.AtRule[]) => {
    const parent = wrappers[wrappers.length - 1];
    const at = parent ? atHead(parent) : "";
    const isRule = node.type === "rule";
    const selector = isRule ? node.selector : atHead(node);
    const base = `${selector.replace(/\s+/g, "")}@@${at.replace(/\s+/g, "")}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const props: [string, string][] = [];
    const groups = new Set<string>();
    node.walkDecls((d) => {
      const inner = d.parent && d.parent !== node && d.parent.type === "rule" ? `${d.parent.selector.trim()}>` : "";
      props.push([inner + d.prop.trim(), (d.value + (d.important ? " !important" : "")).trim()]);
      if (isRule) for (const g of propertyGroups(d.prop)) groups.add(g);
    });
    // A rule-less at-rule (@font-face, @keyframes, @page) competes only with others of its name.
    if (!isRule) groups.add(`@${node.name.toLowerCase()}`);
    const wrap = (inner: string) => wrappers.reduceRight((acc, a) => `${atHead(a)}{${acc}}`, inner);
    const empty = isRule ? `${node.selector}{}` : `${atHead(node)}{}`;
    out.push({
      key: `${base}#${n}`,
      base,
      occurrence: n,
      text: wrap(node.toString()),
      emptyText: wrap(empty),
      props,
      groups,
    });
  };
  const visit = (container: postcss.Container, wrappers: postcss.AtRule[]) => {
    container.each((node) => {
      if (node.type === "rule") push(node, wrappers);
      else if (node.type === "atrule") {
        if (node.nodes && GROUPING_AT_RULES.has(node.name.toLowerCase())) visit(node, [...wrappers, node]);
        else push(node, wrappers);
      }
    });
  };
  visit(root, []);
  return out;
}

/**
 * Rules in order, keyed `<selector without whitespace>@@<enclosing at-rule without whitespace>#<occurrence>` (the
 * live merge's key, merge.ts cssRules). Non-rule at-rules (@font-face, @page, @keyframes as a whole) are rules too,
 * keyed by `@name params`. A stylesheet that does not parse has no rules.
 */
export function cssRuleList(css: string): CssRule[] {
  try {
    return parseRules(css).map(({ key, text, props }) => ({ key, text, props }));
  } catch {
    return [];
  }
}

const sameProps = (a: [string, string][], b: [string, string][]) =>
  a.length === b.length && a.every(([p, v], i) => p === b[i][0] && v === b[i][1]);

/** Indexes into `xs` of a longest strictly increasing subsequence. */
function longestIncreasing(xs: number[]): Set<number> {
  const prev = new Array<number>(xs.length).fill(-1);
  const tails: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[tails[mid]] < xs[i]) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const out = new Set<number>();
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) out.add(k);
  return out;
}

/**
 * The edits layer to store: only what differs from the base layer, written so the cascade is the same as the full
 * stylesheet's. A stylesheet that does not parse is returned whole (never lose edits).
 *
 * In a browser the base layer applies first and the edits layer after it. With the full stylesheet as the edits
 * layer, every base rule is repeated after the base layer and the copies decide. With only the changed rules there,
 * a changed rule would move after rules it used to precede, so the delta also carries, until nothing more is added:
 * - every later rule that sets a property of a family the emitted rule sets (it must still come after it);
 * - every rule whose base copy comes before an emitted rule's base copy and sets a family that the base copy set and
 *   the new version no longer does (in the full stylesheet it beat that old declaration; in the base layer it does
 *   not);
 * - every earlier occurrence of an emitted rule's selector (the loader matches the nth edits rule with a key to the
 *   nth base rule with that key).
 * Rules the base layer has in a different order than the full stylesheet count as changed.
 */
export function editsDelta(baseCss: string, fullCss: string): string {
  let B: Rule[];
  let F: Rule[];
  try {
    B = parseRules(baseCss);
    F = parseRules(fullCss);
  } catch {
    return fullCss;
  }
  const bIndex = new Map(B.map((r, i) => [r.key, i]));
  const fIndex = new Map(F.map((r, i) => [r.key, i]));
  /** F index → B index of the same key (when there is one). */
  const matchOf = F.map((r) => bIndex.get(r.key));

  const emittedF = new Set<number>();
  const removed = B.map((_, i) => i).filter((i) => !fIndex.has(B[i].key));
  const queue: number[] = [];
  const emit = (i: number) => {
    if (emittedF.has(i)) return;
    emittedF.add(i);
    queue.push(i);
  };

  // Added, changed, and out of base order.
  const matched = F.map((_, i) => i).filter((i) => matchOf[i] !== undefined);
  const inOrder = longestIncreasing(matched.map((i) => matchOf[i] as number));
  matched.forEach((i, k) => {
    if (!inOrder.has(k)) emit(i);
  });
  F.forEach((r, i) => {
    const b = matchOf[i];
    if (b === undefined || !sameProps(B[b].props, r.props)) emit(i);
  });

  /** Families the base copy `b` set that its new version (`now`, none when removed) no longer sets. */
  const lostGroups = (b: Rule, now: Rule | undefined): Set<string> => {
    if (!now) return b.groups;
    if (b.groups.size && [...b.groups].every((g) => g.startsWith("@"))) {
      return sameProps(b.props, now.props) ? new Set() : b.groups;
    }
    const kept = new Set(now.props.map(([p]) => p));
    const lost = new Set<string>();
    for (const [p] of b.props) if (!kept.has(p)) for (const g of propertyGroups(p)) lost.add(g);
    return lost;
  };
  /** Unchanged rules whose base copy precedes base rule `bi` and set one of `lost`. */
  const beatenEarlier = (bi: number, lost: Set<string>) => {
    if (!lost.size) return;
    F.forEach((g, i) => {
      const gb = matchOf[i];
      if (gb !== undefined && gb < bi && sharesGroup(g.groups, lost)) emit(i);
    });
  };
  const earlierOccurrences = (r: Rule) => {
    for (let n = 0; n < r.occurrence; n++) {
      const i = fIndex.get(`${r.base}#${n}`);
      if (i !== undefined) emit(i);
    }
  };

  for (const bi of removed) {
    earlierOccurrences(B[bi]);
    beatenEarlier(bi, lostGroups(B[bi], undefined));
  }
  // Each rule's consequences depend only on the rule, so one pass per emitted rule reaches the fixed point; the set
  // only grows and is bounded by F, so this ends.
  while (queue.length) {
    const i = queue.shift() as number;
    const e = F[i];
    earlierOccurrences(e);
    for (let j = i + 1; j < F.length; j++) if (sharesGroup(e.groups, F[j].groups)) emit(j);
    const b = matchOf[i];
    if (b !== undefined) beatenEarlier(b, lostGroups(B[b], e));
  }

  const parts = F.filter((_, i) => emittedF.has(i)).map((r) => r.text);
  // Removed rules last: empty, they change no cascade, and every earlier occurrence of their selector is above them.
  for (const bi of removed) parts.push(B[bi].emptyText);
  return parts.join("");
}

/**
 * The full stylesheet an edits layer stands for: base rules with their edited versions in place, removed ones (an
 * edits rule with no declarations) dropped, added ones in order. A full-copy layer (older boards) expands to itself.
 *
 * Each edits rule replaces the next unmatched base rule with its selector and at-rule (the loader's nth-with-key
 * matching). An edits rule with no base rule left was added: it goes just before the base place of the next edits
 * rule that replaced one (the latest place the full stylesheet can have had it), or at the end, but never before a
 * base rule or an earlier added rule with its selector and at-rule: the loader appends added rules, so the live
 * copy numbers them after those, and the live merge keys rules by that number. A stylesheet that does not parse
 * leaves the edits layer as it is.
 */
export function expandEdits(baseCss: string, editsCss: string): string {
  let B: Rule[];
  let E: Rule[];
  try {
    B = parseRules(baseCss);
    E = parseRules(editsCss);
  } catch {
    return editsCss;
  }
  const unmatched = new Map<string, number[]>();
  B.forEach((r, i) => {
    const list = unmatched.get(r.base) ?? [];
    list.push(i);
    unmatched.set(r.base, list);
  });
  const slot: (string | null)[] = B.map((r) => r.text);
  /** Each base rule's place among its selector's rules: an added rule never goes before one of them. */
  const lastOfKey = new Map<string, number>();
  B.forEach((r, i) => lastOfKey.set(r.base, i));
  // Added rules by place: just before base rule `at` (phase 0) or just after it (phase 2); B.length is the end.
  type Placed = { at: number; phase: number; seq: number; text: string };
  const added: Placed[] = [];
  const lastAdded = new Map<string, Placed>();
  let pending: Rule[] = [];
  const place = (at: number) => {
    for (const e of pending) {
      let spot = { at, phase: 0 };
      // The loader appends added rules after every base rule, so with its selector and at-rule it is numbered
      // after them (the live copy's occurrences), and after an earlier added one.
      const last = lastOfKey.get(e.base);
      const floors = [last === undefined ? null : { at: last, phase: 2 }, lastAdded.get(e.base) ?? null];
      for (const f of floors) if (f && (f.at > spot.at || (f.at === spot.at && f.phase > spot.phase))) spot = f;
      const p: Placed = { ...spot, seq: added.length, text: e.text };
      added.push(p);
      lastAdded.set(e.base, p);
    }
    pending = [];
  };
  for (const e of E) {
    const bi = unmatched.get(e.base)?.shift();
    if (bi === undefined) {
      pending.push(e);
      continue;
    }
    if (!e.props.length) {
      slot[bi] = null;
      continue;
    }
    slot[bi] = e.text;
    place(bi);
  }
  place(B.length);
  const out: { at: number; phase: number; seq: number; text: string }[] = [...added];
  slot.forEach((text, i) => {
    if (text !== null) out.push({ at: i, phase: 1, seq: 0, text });
  });
  out.sort((a, b) => a.at - b.at || a.phase - b.phase || a.seq - b.seq);
  return out.map((p) => p.text).join("");
}
