/**
 * Whether two versions of a design's files say the same thing, as a live checkpoint asks before it saves (web/live/
 * formats/boards.ts): the design editor (GrapesJS) prints a board in its own form, and printing alone is not an
 * edit. Its form differs from a board as written in ways that change nothing on the page:
 *
 * - an inline style becomes a rule on a generated id (`style="width:65%"` → `id="i07g9"` and `#i07g9{width:65%}`);
 * - rules of the board's base CSS are repeated in its edits CSS (all of them in older boards; those the cascade needs
 *   next to a change in a delta, edits-delta.ts), and an empty edits block appears;
 * - a base rule emptied in the editor is a rule with no declarations in a delta, where an older board's full copy
 *   just left it out: either way it is ignored, as before (the base layer still renders it);
 * - a rule's declarations, an element's attributes, and the spacing in selectors, values and between tags come out
 *   in its own way, and a rule on a selector list comes out as one rule per selector.
 *
 * Each board is compared in a form where those are undone: an element's style is its inline declarations plus its
 * id rule's, and the id goes when nothing else names it; the edits CSS loses its id rules, rules identical to a
 * base rule and rules with no declarations; declarations are sorted when no two in a rule can override each other
 * (a shorthand and its own longhands keep their order). Anything else, any real edit, still differs. Never used for
 * what is stored.
 */
import { JSDOM, VirtualConsole } from "jsdom";
import postcss from "postcss";

interface Rule {
  /** The enclosing at-rules, outermost first ("@media (max-width: 768px)"). */
  context: string;
  selector: string;
  decls: string[];
}

const space = (s: string) => s.replace(/\s+/g, " ").trim();
/** Selectors, at-rule conditions and values without the spacing a printer chooses (`h1, h2` and `h1,h2`). */
const tight = (s: string) => space(s).replace(/\s*([,:>+~()])\s*/g, "$1");

/** Declarations in a comparable order: sorted, unless two of them can override each other. */
function canonicalDecls(decls: { prop: string; value: string; important: boolean }[]): string[] {
  const items = decls.map((d) => ({
    prop: d.prop.trim().toLowerCase(),
    text: `${d.prop.trim().toLowerCase()}:${space(d.value).replace(/\s*,\s*/g, ",")}${d.important ? "!important" : ""}`,
  }));
  const props = items.map((d) => d.prop);
  const overlaps = props.some((p, i) =>
    props.some((q, j) => i !== j && (p === q || q.startsWith(`${p}-`) || p.startsWith(`${q}-`))),
  );
  const texts = items.map((d) => d.text);
  return overlaps ? texts : [...texts].sort();
}

function rulesOf(css: string): Rule[] | null {
  let root: postcss.Root;
  try {
    root = postcss.parse(css);
  } catch {
    return null;
  }
  const out: Rule[] = [];
  root.walkRules((r) => {
    const context: string[] = [];
    for (let p = r.parent; p && p.type === "atrule"; p = p.parent) {
      const at = p as postcss.AtRule;
      context.unshift(`@${at.name} ${tight(at.params)}`);
    }
    const decls: { prop: string; value: string; important: boolean }[] = [];
    r.each((n) => {
      if (n.type === "decl") decls.push({ prop: n.prop, value: n.value, important: n.important });
    });
    // A selector list is one rule per selector, as the editor writes it: the same cascade.
    for (const selector of r.selectors.map(tight)) {
      out.push({ context: context.join(" "), selector, decls: canonicalDecls(decls) });
    }
  });
  return out;
}

const ruleKey = (r: Rule) => `${r.context}|${r.selector}|${r.decls.join(";")}`;

function inlineDecls(style: string): { prop: string; value: string; important: boolean }[] {
  try {
    const decls: { prop: string; value: string; important: boolean }[] = [];
    postcss.parse(`x{${style}}`).walkDecls((d) => {
      decls.push({ prop: d.prop, value: d.value, important: d.important });
    });
    return decls;
  } catch {
    return [{ prop: "-wardby-raw", value: style, important: false }];
  }
}

/** One board file in the comparable form (or the text itself when it cannot be read as a board). */
export function comparableBoard(html: string): string {
  const dom = new JSDOM(html, { virtualConsole: new VirtualConsole() });
  const doc = dom.window.document;
  let base = "";
  let edits = "";
  for (const style of Array.from(doc.querySelectorAll("style"))) {
    if (style.hasAttribute("data-wardby-edits")) edits += style.textContent ?? "";
    else base += `${style.textContent ?? ""}\n`;
    style.remove();
  }
  const baseRules = rulesOf(base);
  const editRules = rulesOf(edits);
  if (!baseRules || !editRules) return html;

  // Rules on a single id, outside any at-rule: what the editor made of inline styles.
  const idRule = /^#([A-Za-z_][\w-]*)$/;
  const byId = new Map<string, string[]>();
  for (const r of editRules) {
    const m = r.context === "" ? idRule.exec(r.selector) : null;
    if (m && !byId.has(m[1])) byId.set(m[1], r.decls);
  }
  const named = (id: string) => {
    if (base.includes(`#${id}`)) return true;
    for (const el of Array.from(doc.querySelectorAll("*"))) {
      for (const a of Array.from(el.attributes)) if (a.name !== "id" && a.value.includes(id)) return true;
    }
    return false;
  };
  const folded = new Set<string>();
  for (const el of Array.from(doc.body.querySelectorAll("*")).concat(doc.body)) {
    const id = el.getAttribute("id");
    const fromRule = id && byId.has(id) && doc.querySelectorAll(`[id="${id}"]`).length === 1 ? byId.get(id)! : null;
    const inline = el.getAttribute("style");
    if (!fromRule && inline === null) continue;
    const decls = [...(inline ? canonicalDecls(inlineDecls(inline)) : []), ...(fromRule ?? [])];
    if (decls.length) el.setAttribute("style", [...new Set(decls)].sort().join(";"));
    else el.removeAttribute("style");
    if (fromRule && id) {
      folded.add(id);
      if (!named(id)) el.removeAttribute("id");
    }
  }
  // The editor's copy of the base CSS: rules exactly as the base has them (it keeps rules for selectors the board
  // does not use, though a board saved before it did may lack them, and puts at-rules last, so the copy is matched
  // rule by rule, not as one block).
  const baseKeys = baseRules.map(ruleKey);
  const inBase = new Set(baseKeys);
  const rest = editRules.filter((r) => {
    const m = r.context === "" ? idRule.exec(r.selector) : null;
    // A rule with no declarations changes nothing on the page: a delta (edits-delta.ts) writes one for each
    // base rule emptied in the editor.
    return !(m && folded.has(m[1])) && !inBase.has(ruleKey(r)) && r.decls.length > 0;
  });
  // Attributes in a fixed order: the editor writes them in its own.
  for (const el of Array.from(doc.body.querySelectorAll("*")).concat(doc.body)) {
    const attrs = Array.from(el.attributes)
      .map((a) => [a.name, a.value] as const)
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
    for (const [name] of attrs) el.removeAttribute(name);
    for (const [name, value] of attrs) el.setAttribute(name, value);
  }
  return JSON.stringify({
    lang: doc.documentElement.getAttribute("lang") ?? "",
    title: doc.title.trim(),
    base: baseKeys,
    edits: rest.map(ruleKey),
    // Whitespace alone between tags is the printer's, not the board's.
    body: doc.body.outerHTML.replace(/>\s+</g, "><").replace(/\s+/g, " ").trim(),
  });
}

/** Whether two design file sets are the same design: every board alike in the comparable form, every other file equal. */
export function sameDesign(a: Record<string, string>, b: Record<string, string>): boolean {
  const paths = Object.keys(a);
  if (paths.length !== Object.keys(b).length || paths.some((p) => !Object.hasOwn(b, p))) return false;
  return paths.every((p) =>
    a[p] === b[p] ? true : p.endsWith(".html") ? comparableBoard(a[p]) === comparableBoard(b[p]) : false,
  );
}
