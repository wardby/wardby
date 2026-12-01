import { describe, expect, it } from "vitest";
import { cssRuleList, editsDelta, expandEdits } from "./edits-delta.js";

/** Same rules: the same keys with the same declarations (in order when `ordered`). */
const sameRules = (a: string, b: string, ordered = false) => {
  const list = (css: string) => {
    const rules = cssRuleList(css).map(({ key, props }) => ({ key, props }));
    return ordered ? rules : rules.sort((x, y) => x.key.localeCompare(y.key));
  };
  expect(list(a)).toEqual(list(b));
};

/** The delta, checked to expand back to the full stylesheet. */
const delta = (base: string, full: string) => {
  const out = editsDelta(base, full);
  sameRules(expandEdits(base, out), full);
  return out;
};

const keys = (css: string) => cssRuleList(css).map((r) => r.key);

describe("cssRuleList", () => {
  it("keys rules by selector, enclosing at-rule and occurrence, whitespace dropped (as the live merge does)", () => {
    const rules = cssRuleList(
      ".a .b { color: red }\n@media (max-width: 600px) { .a .b { color: blue !important } }\n.a .b{margin:0}",
    );
    expect(rules.map((r) => r.key)).toEqual([".a.b@@#0", ".a.b@@@media(max-width:600px)#0", ".a.b@@#1"]);
    expect(rules[1].props).toEqual([["color", "blue !important"]]);
    expect(rules[1].text).toBe("@media (max-width: 600px){.a .b { color: blue !important }}");
  });

  it("takes a rule-less at-rule as one rule, keyed by its name and params", () => {
    expect(
      keys("@font-face{font-family:X;src:url(x.woff)}@keyframes spin{from{opacity:0}to{opacity:1}}.a{color:red}"),
    ).toEqual(["@font-face@@#0", "@keyframesspin@@#0", ".a@@#0"]);
  });

  it("has no rules for a stylesheet that does not parse", () => {
    expect(cssRuleList(".a{color:red")).toEqual([]);
  });
});

describe("editsDelta", () => {
  it("is empty when nothing changed", () => {
    const css = ".a{color:red}.b{margin:0}@font-face{font-family:X}";
    expect(delta(css, css)).toBe("");
  });

  it("holds only a changed rule when no later rule shares its properties", () => {
    const base = ".a{color:red}.b{margin:0}.c{padding:0}";
    const full = ".a{color:red}.b{margin:4px}.c{padding:0}";
    expect(delta(base, full)).toBe(".b{margin:4px}");
  });

  it("compares declarations, not text", () => {
    expect(delta(".a{color:red}", ".a { color : red ; }")).toBe("");
  });

  it("keeps a later rule that shares a property, so a changed rule does not start to win over it", () => {
    const base = ".x{color:red}.y{color:blue}";
    const full = ".x{color:red;padding:4px}.y{color:blue}";
    expect(delta(base, full)).toBe(".x{color:red;padding:4px}.y{color:blue}");
  });

  it("follows the chain: a rule after the kept rule that shares another property is kept too", () => {
    const base = ".e{color:red}.l{color:blue;margin:0}.n{margin:4px}.o{padding:0}";
    const full = ".e{color:red;width:1px}.l{color:blue;margin:0}.n{margin:4px}.o{padding:0}";
    expect(keys(delta(base, full))).toEqual([".e@@#0", ".l@@#0", ".n@@#0"]);
  });

  it("treats a shorthand and its longhands as one property", () => {
    const base = ".x{margin:0}.y{margin-top:4px}.z{font:12px serif}.w{line-height:2}";
    expect(keys(delta(base, ".x{margin:0;color:red}.y{margin-top:4px}.z{font:12px serif}.w{line-height:2}"))).toEqual([
      ".x@@#0",
      ".y@@#0",
    ]);
    expect(keys(delta(base, ".x{margin:0}.y{margin-top:4px}.z{font:13px serif}.w{line-height:2}"))).toEqual([
      ".z@@#0",
      ".w@@#0",
    ]);
  });

  it("keeps an earlier rule that used to beat a property the changed rule no longer sets", () => {
    // In the full stylesheet .y's copy comes after the base layer and beats the base .x's red; in the base layer
    // alone .x comes after .y, so .y must be in the edits layer.
    const base = ".y{color:blue}.x{color:red}";
    const full = ".y{color:blue}.x{padding:0}";
    expect(delta(base, full)).toBe(".y{color:blue}.x{padding:0}");
  });

  it("holds a rule added in the editor", () => {
    const base = ".a{color:red}";
    expect(delta(base, ".a{color:red}.new{margin:1px}")).toBe(".new{margin:1px}");
    expect(delta(base, ".new{margin:1px}.a{color:red}")).toBe(".new{margin:1px}");
  });

  it("writes a base rule removed in the editor with an empty body", () => {
    const base = ".a{color:red}.gone{margin:0}.c{padding:0}";
    const full = ".a{color:red}.c{padding:0}";
    expect(delta(base, full)).toBe(".gone{}");
    const out = expandEdits(base, ".gone{}");
    expect(keys(out)).toEqual([".a@@#0", ".c@@#0"]);
  });

  it("keeps earlier occurrences of a selector when a later one changed, in order", () => {
    const base = ".a{color:red}.b{margin:0}.a{padding:0}";
    const full = ".a{color:red}.b{margin:0}.a{padding:2px}";
    expect(delta(base, full)).toBe(".a{color:red}.a{padding:2px}");
  });

  it("keeps earlier occurrences before a removed later one", () => {
    const base = ".a{color:red}.a{padding:0}";
    const out = delta(base, ".a{color:red}");
    expect(out).toBe(".a{color:red}.a{}");
    expect(expandEdits(base, out)).toBe(".a{color:red}");
  });

  it("keys a change inside a media rule with the at-rule, and keeps its wrapper", () => {
    const base = ".a{color:red}@media (max-width:600px){.a{color:blue}.b{margin:0}}";
    const full = ".a{color:red}@media (max-width:600px){.a{color:green}.b{margin:0}}";
    const out = delta(base, full);
    expect(out).toBe("@media (max-width:600px){.a{color:green}}");
    expect(keys(out)).toEqual([".a@@@media(max-width:600px)#0"]);
  });

  it("leaves an unchanged @font-face out and holds a changed one", () => {
    const base = "@font-face{font-family:X;src:url(x.woff)}.a{color:red}";
    expect(delta(base, "@font-face{font-family:X;src:url(x.woff)}.a{color:blue}")).toBe(".a{color:blue}");
    expect(delta(base, "@font-face{font-family:X;src:url(y.woff)}.a{color:red}")).toBe(
      "@font-face{font-family:X;src:url(y.woff)}",
    );
  });

  it("holds rules the editor moved out of base order", () => {
    const base = ".a{color:red}.b{color:blue}";
    const out = delta(base, ".b{color:blue}.a{color:red}");
    expect(keys(out).length).toBeGreaterThan(0);
  });

  it("splits a selector list as the editor does, so its printout of an unchanged list is no change", () => {
    // Class-only selectors become rules of their own; the others go with the last of them.
    expect(keys(".a, .b:hover, h1 p, .c{color:red}")).toEqual([".a@@#0", ".b:hover@@#0", ".c,h1p@@#0"]);
    expect(keys("h1, h2, h3{color:red}")).toEqual(["h1,h2,h3@@#0"]);
    expect(delta(".a, .b{color:red}h1,h2{margin:0}", ".a{color:red;}.b{color:red;}h1, h2{margin:0;}")).toBe("");
    expect(delta(".a, .b{color:red}", ".a{color:red;}.b{color:blue;}")).toBe(".b{color:blue;}");
  });

  it("leaves out rules whose order cannot decide: other specificity or other importance", () => {
    // `#x` and `.a.b` outrank `.a` whatever the order; `!important` outranks a plain declaration.
    expect(delta(".a{color:red}#x{color:blue}.a.b{color:green}", ".a{color:pink}#x{color:blue}.a.b{color:green}")).toBe(
      ".a{color:pink}",
    );
    expect(delta(".a{color:red}.b{color:blue !important}", ".a{color:pink}.b{color:blue !important}")).toBe(
      ".a{color:pink}",
    );
    // `:where()` counts nothing, `:is()` its most specific argument.
    expect(delta(".a{color:red}:where(.b){color:blue}", ".a{color:pink}:where(.b){color:blue}")).toBe(".a{color:pink}");
    expect(delta(".a{color:red}:is(.b, p){color:blue}", ".a{color:pink}:is(.b, p){color:blue}")).toBe(
      ".a{color:pink}:is(.b, p){color:blue}",
    );
    // Equal specificity and importance: still kept. Unknown specificity (a namespace) ties with anything.
    expect(delta(".a{color:red}.b{color:blue}", ".a{color:pink}.b{color:blue}")).toBe(".a{color:pink}.b{color:blue}");
    expect(delta(".a{color:red}svg|a{color:blue}", ".a{color:pink}svg|a{color:blue}")).toBe(
      ".a{color:pink}svg|a{color:blue}",
    );
    // Shadow-tree selectors and `of` in an nth-* argument (however it is spaced) tie with anything too: a rule
    // after a changed `#x` (which they would otherwise not outrank) is kept.
    for (const sel of [
      ":host",
      ":host(.a)",
      ":host-context(.dark)",
      "::slotted(p)",
      "x-card::part(label)",
      "li:nth-child(2n of.a)",
      "li:nth-last-child(2n+1 OF .a)",
      "li:nth-child(2n\tof\n.a)",
    ]) {
      expect(delta(`#x{color:red}${sel}{color:blue}`, `#x{color:pink}${sel}{color:blue}`), sel).toBe(
        `#x{color:pink}${sel}{color:blue}`,
      );
    }
    // Without `of`, an nth-* argument counts as a class: dropped next to the changed `#x`.
    expect(delta("#x{color:red}li:nth-child(odd){color:blue}", "#x{color:pink}li:nth-child(odd){color:blue}")).toBe(
      "#x{color:pink}",
    );
    // An earlier rule that beat a declaration the change dropped: only when it ties with the old declaration.
    expect(delta("p{color:red}.x{color:blue}", "p{color:red}.x{padding:0}")).toBe(".x{padding:0}");
    expect(delta(".y{color:red}.x{color:blue}", ".y{color:red}.x{padding:0}")).toBe(".y{color:red}.x{padding:0}");
  });

  it("returns the full stylesheet when either side does not parse (never lose edits)", () => {
    expect(editsDelta(".a{color:red}", ".a{color:blue")).toBe(".a{color:blue");
    expect(editsDelta(".a{color:red", ".a{color:blue}")).toBe(".a{color:blue}");
  });
});

describe("expandEdits", () => {
  it("expands a full-copy edits layer (older boards) to the same rules", () => {
    const base = ".a{color:red}.b{margin:0}@media (max-width:600px){.a{color:blue}}.a{padding:0}";
    const full = ".a{color:red}.b{margin:2px}.new{width:1px}@media (max-width:600px){.a{color:blue}}.a{padding:0}";
    sameRules(expandEdits(base, full), full, true);
    sameRules(expandEdits(base, base), base, true);
  });

  it("numbers a rule added for a selector after the base rules with that selector, as the loader does", () => {
    // The editor writes media rules last, so the added `.card` comes before the edited media rule in the edits
    // layer; the loader still appends it after every base `.card` (the live copy's occurrences).
    const base = ".card{color:red}@media (max-width:480px){.m{color:blue}}.card{padding:0}";
    const rules = (css: string) => cssRuleList(css).map((r) => `${r.key}=${r.props.map((p) => p.join(":")).join()}`);
    const edits = ".card{color:red}.card{padding:0}.card{margin:2px}@media (max-width:480px){.m{color:green}}";
    expect(rules(expandEdits(base, edits))).toEqual([
      ".card@@#0=color:red",
      ".m@@@media(max-width:480px)#0=color:green",
      ".card@@#1=padding:0",
      ".card@@#2=margin:2px",
    ]);
    // Two added rules for one selector keep their order.
    const two = `${edits.replace("@media", ".card{margin:3px}@media")}`;
    expect(rules(expandEdits(base, two)).filter((k) => k.startsWith(".card"))).toEqual([
      ".card@@#0=color:red",
      ".card@@#1=padding:0",
      ".card@@#2=margin:2px",
      ".card@@#3=margin:3px",
    ]);
  });

  it("is the base layer when the edits layer is empty", () => {
    expect(expandEdits(".a{color:red}", "")).toBe(".a{color:red}");
  });

  it("leaves the edits layer as it is when either side does not parse", () => {
    expect(expandEdits(".a{color:red", ".a{color:blue}")).toBe(".a{color:blue}");
  });
});

/**
 * A model browser: same-specificity class selectors, no shorthands, so the last matching declaration wins. Checks
 * that base + delta picks the same declaration for every element and property as base + full stylesheet.
 */
describe("editsDelta keeps the cascade (generated stylesheets)", () => {
  const classes = ["c0", "c1", "c2", "c3"];
  const propNames = ["color", "width", "height", "padding"];
  const rand = (seed: number) => () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  /** Selector forms for one class on a div, with their specificity (worked out by hand, not by the code). */
  const forms: [(c: string) => string, number][] = [
    [(c) => `.${c}`, 10],
    [(c) => `div.${c}`, 11],
    [(c) => `.${c}.${c}`, 20],
    [(c) => `:is(.${c}, #z)`, 100],
    [(c) => `:where(.${c})`, 0],
    [(c) => `:not(#z).${c}`, 110],
  ];
  const meta = new Map<string, { cls: string; spec: number }>();
  for (const c of classes) for (const [f, spec] of forms) meta.set(f(c).replace(/\s+/g, ""), { cls: c, spec });
  type R = { sel: string; decls: [string, string][] };
  const text = (rs: R[]) => rs.map((r) => `${r.sel}{${r.decls.map(([p, v]) => `${p}:${v}`).join(";")}}`).join("");
  /** A model browser: for each set of classes on a div and each property, the declaration that wins. */
  const winners = (css: string) => {
    const rules = cssRuleList(css).map((r) => ({ ...meta.get(r.key.split("@@")[0])!, props: r.props }));
    const out: string[] = [];
    for (let mask = 1; mask < 1 << classes.length; mask++) {
      const has = new Set(classes.filter((_, i) => mask & (1 << i)));
      for (const p of propNames) {
        let won = "-";
        let rank = -1;
        for (const r of rules) {
          if (!has.has(r.cls)) continue;
          for (const [q, v] of r.props) {
            if (q !== p) continue;
            const r2 = (v.endsWith("!important") ? 1000 : 0) + r.spec;
            if (r2 >= rank) [won, rank] = [v, r2];
          }
        }
        out.push(`${[...has].join(".")}:${p}=${won}`);
      }
    }
    return out;
  };

  it("for 2000 random edits", () => {
    const next = rand(683);
    const pick = <T>(xs: T[]) => xs[Math.floor(next() * xs.length)];
    const declsOf = (): [string, string][] =>
      [...new Set(Array.from({ length: 1 + Math.floor(next() * 2) }, () => pick(propNames)))].map((p) => [
        p,
        `v${Math.floor(next() * 3)}${next() < 0.15 ? " !important" : ""}`,
      ]);
    // Mostly plain classes, so equal specificity (where order decides) stays common.
    const ruleOf = (): R => ({ sel: (next() < 0.5 ? forms[0] : pick(forms))[0](pick(classes)), decls: declsOf() });
    let expanded = 0;
    for (let round = 0; round < 2000; round++) {
      const B = Array.from({ length: 3 + Math.floor(next() * 5) }, ruleOf);
      let F = B.map((r) => ({ ...r }));
      const moved = next() < 0.2;
      for (let k = 0; k < 1 + Math.floor(next() * 2); k++) {
        const at = Math.floor(next() * F.length);
        const kind = next();
        if (kind < 0.5) F[at] = { sel: F[at].sel, decls: declsOf() };
        else if (kind < 0.75) F = F.filter((_, i) => i !== at);
        else F.splice(at, 0, ruleOf());
      }
      if (moved && F.length > 1) F.push(...F.splice(Math.floor(next() * F.length), 1));
      const base = text(B);
      const full = text(F);
      const out = editsDelta(base, full);
      expect(winners(base + out), `base ${base}\nfull ${full}\ndelta ${out}`).toEqual(winners(base + full));
      const slots = cssRuleList(full)
        .map((r) => keys(base).indexOf(r.key))
        .filter((i) => i >= 0);
      if (slots.every((s, i) => i === 0 || s > slots[i - 1])) {
        // Expanding puts each edited rule in its base rule's place (as the editor's loader does), so this holds
        // when the full stylesheet keeps its matched rules in base order. Rules emptied in the editor expand to
        // nothing, so compare with what the full stylesheet decides on its own.
        expanded++;
        expect(winners(expandEdits(base, out)), `base ${base}\nfull ${full}\ndelta ${out}`).toEqual(winners(full));
      }
    }
    expect(expanded).toBeGreaterThan(500);
  });
});
