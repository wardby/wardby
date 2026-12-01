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
  /** Per family, whether its declarations are !important (both when it has both kinds). */
  importance: Map<string, Set<boolean>>;
  /** The specificity of each selector in the rule's list; null when one cannot be worked out (ties with any). */
  specs: Spec[] | null;
}

/** Specificity: ids; classes, attributes and pseudo-classes; types and pseudo-elements. */
type Spec = [number, number, number];

/** Splits on commas outside parentheses, brackets and quotes. */
function splitTop(sel: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      out.push(sel.slice(start, i));
      start = i + 1;
    }
  }
  out.push(sel.slice(start));
  return out.map((x) => x.trim());
}

const specMax = (xs: Spec[]): Spec =>
  xs.reduce<Spec>((m, x) => ((x[0] - m[0] || x[1] - m[1] || x[2] - m[2]) > 0 ? x : m), [0, 0, 0]);
const LEGACY_PSEUDO_ELEMENTS = new Set(["before", "after", "first-line", "first-letter"]);
const IDENT = /^-?(?:[_a-zA-Z\u00a0-\uffff]|--)[-\w\u00a0-\uffff]*/;

/**
 * The specificity of one selector (no list), or null when it cannot be worked out here (escapes, namespaces,
 * nesting, `:nth-child(… of …)`, `:host`, `:host()`, `:host-context()`, `::slotted()`, `::part()`): such a selector
 * is taken to tie with any other, which only keeps more rules.
 * `:is()`, `:not()`, `:has()` count as their most specific argument, `:where()` as nothing.
 */
function specificity(sel: string): Spec | null {
  const s = sel.trim();
  if (!s || /[\\|&]/.test(s)) return null;
  const spec: Spec = [0, 0, 0];
  let i = 0;
  const ident = () => {
    const m = IDENT.exec(s.slice(i));
    if (!m) return null;
    i += m[0].length;
    return m[0];
  };
  /** The text inside the parentheses at `i` (balanced, quotes respected), or null. */
  const parens = (): string | null => {
    if (s[i] !== "(") return "";
    let depth = 0;
    let quote = "";
    for (let j = i; j < s.length; j++) {
      const c = s[j];
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) {
        const inner = s.slice(i + 1, j);
        i = j + 1;
        return inner;
      }
    }
    return null;
  };
  while (i < s.length) {
    const c = s[i];
    if (/[\s>+~]/.test(c) || c === "*") {
      i++;
    } else if (c === "#" || c === ".") {
      i++;
      if (!ident()) return null;
      spec[c === "#" ? 0 : 1]++;
    } else if (c === "[") {
      const end = s.indexOf("]", i);
      if (end < 0) return null;
      i = end + 1;
      spec[1]++;
    } else if (c === ":") {
      const element = s[i + 1] === ":";
      i += element ? 2 : 1;
      const name = ident()?.toLowerCase();
      if (!name) return null;
      const args = parens();
      if (args === null) return null;
      // Shadow-tree selectors cascade by their own rules (and come from another tree): taken to tie with any.
      if (["host", "host-context", "slotted", "part"].includes(name)) return null;
      if (element || (!args && LEGACY_PSEUDO_ELEMENTS.has(name))) spec[2]++;
      else if (name === "where") continue;
      else if (["is", "not", "has", "matches", "-webkit-any", "-moz-any"].includes(name)) {
        const inner = splitTop(args).map(specificity);
        if (inner.some((x) => x === null)) return null;
        const m = specMax(inner as Spec[]);
        spec[0] += m[0];
        spec[1] += m[1];
        spec[2] += m[2];
      } else if (/^nth-/.test(name) && /\sof(?![\w-])/i.test(args)) return null;
      else spec[1]++;
    } else if (ident()) {
      spec[2]++;
    } else return null;
  }
  return spec;
}

/**
 * The rules GrapesJS makes of one rule (its CSS parser, `parseSelector` and `checkNode`): each selector of only
 * classes (or one id), with an optional state, is a rule of its own, and the other selectors of the list go with the
 * last of those, after it. With none, the rule stays as it is. Splitting a list changes no cascade.
 */
function grapesSelectors(selector: string): string[] {
  const simple = /^(\.[\w-]+)+((:{1,2}[\w-]+)(\([^)]*\))?)*$|^#[\w-]+((:{1,2}[\w-]+)(\([^)]*\))?)*$/;
  const parts = selector.split(",").map((x) => x.trim());
  const sets = parts.filter((x) => simple.test(x));
  if (!sets.length) return [selector];
  const add = parts.filter((x) => !simple.test(x));
  if (add.length) sets[sets.length - 1] = `${sets[sets.length - 1]}, ${add.join(", ")}`;
  return sets;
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

const sameSpec = (x: Spec, y: Spec) => x[0] === y[0] && x[1] === y[1] && x[2] === y[2];

/**
 * Whether the order of rules `a` and `b` can decide a declaration: they set a property of one family (of `b`'s
 * families, only `bFamilies`) with the same importance, and some selector of each has the same specificity. Otherwise
 * importance or specificity decides whatever the order. A selector whose specificity is unknown ties with any.
 */
function compete(a: Rule, b: Rule, bFamilies: Set<string> = b.groups): boolean {
  if (a.specs && b.specs && !a.specs.some((x) => b.specs!.some((y) => sameSpec(x, y)))) return false;
  for (const [fa, ia] of a.importance) {
    for (const fb of bFamilies) {
      if (fa !== fb && fa !== "*" && fb !== "*") continue;
      const ib = b.importance.get(fb);
      if (ib && [...ia].some((x) => ib.has(x))) return true;
    }
  }
  return false;
}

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
    const importance = new Map<string, Set<boolean>>();
    node.walkDecls((d) => {
      const inner = d.parent && d.parent !== node && d.parent.type === "rule" ? `${d.parent.selector.trim()}>` : "";
      props.push([inner + d.prop.trim(), (d.value + (d.important ? " !important" : "")).trim()]);
      if (!isRule) return;
      for (const g of propertyGroups(d.prop)) {
        groups.add(g);
        importance.set(g, (importance.get(g) ?? new Set()).add(d.important));
      }
    });
    // A rule-less at-rule (@font-face, @keyframes, @page) competes only with others of its name.
    if (!isRule) {
      groups.add(`@${node.name.toLowerCase()}`);
      importance.set(`@${node.name.toLowerCase()}`, new Set([false, true]));
    }
    let specs: Spec[] | null = null;
    if (isRule) {
      const each = splitTop(node.selector).map(specificity);
      specs = each.some((x) => x === null) ? null : (each as Spec[]);
    }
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
      importance,
      specs,
    });
  };
  const visit = (container: postcss.Container, wrappers: postcss.AtRule[]) => {
    container.each((node) => {
      if (node.type === "rule") {
        // Keyed as the editor keys them: a selector list it splits is one rule per part.
        const parts = grapesSelectors(node.selector);
        if (parts.length === 1 && parts[0].replace(/\s+/g, "") === node.selector.replace(/\s+/g, ""))
          push(node, wrappers);
        else for (const selector of parts) push(node.clone({ selector }), wrappers);
      } else if (node.type === "atrule") {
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
 * The first two only where order can decide (compete): the two rules set that family with the same importance and
 * have selectors of equal specificity; otherwise importance or specificity decides whatever the order.
 * Rules the base layer has in a different order than the full stylesheet count as changed. Selector lists are split
 * as the editor splits them (one rule per class-only selector), on both sides.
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
    const b = B[bi];
    F.forEach((g, i) => {
      const gb = matchOf[i];
      if (gb !== undefined && gb < bi && compete(g, b, lost)) emit(i);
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
    for (let j = i + 1; j < F.length; j++) if (compete(e, F[j])) emit(j);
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
