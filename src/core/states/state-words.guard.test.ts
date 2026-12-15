/**
 * Guard: the pages never write state words of their own. Every state chip, state sentence, count and "working" mark
 * comes from the state model through core/states/words.ts (the server sends them as text); a page only draws them.
 *
 * It reads the source of the browser bundles (src/web/app) and of the Work and Projects builders (src/core/work), and
 * checks each string and template literal as a sentence, not against a list of phrases:
 *
 * - a count sentence: "<n> of <m> …" built from two values ("2 of 3 approved", "1 of 4 done");
 * - an activity sentence: "<someone> is working / writing / starting / choosing";
 * - a state sentence: a literal that starts with one of the state model's own headlines. The headlines are read from
 *   words.ts itself (every `label:` it writes, up to its first " · "), so a new state is guarded as soon as
 *   words.ts names it;
 * - who has it, built from names on the page: "… Waiting for <names>.";
 * - a lock sentence: "… and locked.", "it's locked";
 * - a state table: an object with three or more state codes as keys and words as values.
 *
 * A finding that is not state wording goes in ALLOWED with the reason.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SCANNED = ["src/web/app", "src/core/work"];

/** Findings that are not state wording, by file and literal text. */
const ALLOWED: { file: string; text: string; why: string }[] = [
  {
    file: "src/web/app/comments-ui.ts",
    text: "Agent is working on it…",
    why: "a comment thread's reply status (an agent answering a comment), not a stage's state",
  },
  {
    file: "src/web/app/review-model.ts",
    text: "EVENT_LABEL",
    why: "history event verbs (submitted, approved, archived…), not state words",
  },
  {
    file: "src/web/app/compare-ui.ts",
    text: "# of # (preview)",
    why: 'a preview frame\'s title ("Home of Homepage B (preview)"): a board of a design, not a count',
  },
  {
    file: "src/web/app/compare-ui.ts",
    text: "# of #",
    why: 'the compare page\'s One at a time pager ("2 of 3"), not a state count',
  },
  {
    file: "src/web/app/plan-bar.ts",
    text: "# of # match",
    why: 'the side bar\'s name filter: how many document names match what was typed ("3 of 9 match"), not a state count',
  },
];

const STATE_CODES = new Set([
  "draft",
  "in_review",
  "changes_requested",
  "approved",
  "rejected",
  "archived",
  "being_written",
  "being_revised",
  "changes_asked",
  "choosing",
  "not_run",
  "moved_on",
  "last_stage_done",
  "ended",
  "not_chosen",
  "waiting_on_children",
]);

/** The state model's headlines: every `label:` words.ts writes (stageWords and documentWords). */
function stateHeadlines(): string[] {
  const path = join(ROOT, "src/core/states/words.ts");
  const sf = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const out = new Set<string>();
  const visit = (n: ts.Node) => {
    if (ts.isPropertyAssignment(n) && n.name.getText() === "label") {
      // Every literal the headline can be (both sides of a ternary included), up to its first " · ".
      const each = (t: ts.Node): void => {
        const text = literalText(t);
        const head = text?.split(" · ")[0].replace(/#.*$/, "").trim();
        if (head) out.add(head);
        else if (text === null) ts.forEachChild(t, each);
      };
      each(n.initializer);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return [...out];
}

function sourceFiles(dir: string): string[] {
  return (readdirSync(join(ROOT, dir), { recursive: true }) as string[])
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts") && !/\.test\.|test-support/.test(f))
    .map((f) => join(dir, f));
}

/** A literal's text with each `${…}` as "#". */
function literalText(n: ts.Node): string | null {
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
  if (ts.isTemplateExpression(n)) return n.head.text + n.templateSpans.map((s) => `#${s.literal.text}`).join("");
  return null;
}

const notText = (n: ts.Node) =>
  ts.isImportDeclaration(n.parent) ||
  ts.isExportDeclaration(n.parent) ||
  ts.isLiteralTypeNode(n.parent) ||
  ts.isExternalModuleReference(n.parent) ||
  // A key or a comparison (`state === "approved"`), not text.
  (ts.isPropertyAssignment(n.parent) && n.parent.name === n) ||
  ts.isBinaryExpression(n.parent) ||
  ts.isCaseClause(n.parent) ||
  ts.isElementAccessExpression(n.parent);

/** What kind of state sentence a literal is, or null. */
function classify(raw: string, heads: readonly string[]): string | null {
  const t = raw.trim();
  if (/#\s+of\s+#/.test(t)) return "count";
  if (/(^|#|\b)\s*(is|are)\s+(working|writing|starting|choosing)\b/i.test(t)) return "activity";
  if (heads.some((h) => t === h || t.startsWith(`${h} `) || t.startsWith(`${h}.`))) return "state";
  // Who has it, built from names on the page ("… Waiting for #."), and a lock sentence ("… and locked.").
  if (/\bwaiting (for|on) #/i.test(t)) return "holder";
  if (/\b(and|it's|is) locked\b/i.test(t)) return "locked";
  return null;
}

interface Finding {
  file: string;
  line: number;
  kind: string;
  text: string;
}

function scan(): Finding[] {
  const heads = stateHeadlines();
  const out: Finding[] = [];
  for (const file of SCANNED.flatMap(sourceFiles)) {
    if (file === "src/core/states/words.ts") continue;
    const sf = ts.createSourceFile(file, readFileSync(join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true);
    const add = (n: ts.Node, kind: string, text: string) =>
      out.push({ file, line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1, kind, text });
    const visit = (n: ts.Node) => {
      const raw = literalText(n);
      const kind = raw !== null && !notText(n) ? classify(raw, heads) : null;
      if (kind && raw !== null) add(n, kind, raw);
      if (ts.isObjectLiteralExpression(n)) {
        const codes = n.properties.filter(
          (p) =>
            ts.isPropertyAssignment(p) &&
            STATE_CODES.has(p.name.getText().replace(/["']/g, "")) &&
            literalText(p.initializer) !== null,
        );
        if (codes.length >= 3) {
          const owner = ts.isVariableDeclaration(n.parent) ? n.parent.name.getText() : "(object)";
          add(n, "state table", owner);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out.filter((f) => !ALLOWED.some((a) => a.file === f.file && a.text === f.text));
}

describe("state words come only from core/states/words.ts", () => {
  it("reads the state model's headlines from words.ts", () => {
    const heads = stateHeadlines();
    for (const h of ["In review", "Being written", "Approved", "Changes asked", "Not chosen"]) {
      expect(heads).toContain(h);
    }
  });

  it("no page or Work/Projects builder writes a state sentence, count, activity line or state table", () => {
    const found = scan().map((f) => `${relative(ROOT, join(ROOT, f.file))}:${f.line} [${f.kind}] ${f.text}`);
    expect(found).toEqual([]);
  });

  it("catches each kind of sentence (the check itself)", () => {
    const heads = stateHeadlines();
    const probe = (code: string) => {
      const sf = ts.createSourceFile("p.ts", code, ts.ScriptTarget.Latest, true);
      let hit = "";
      const visit = (n: ts.Node) => {
        const raw = literalText(n);
        if (raw !== null && !hit) hit = classify(raw, heads) ?? "";
        ts.forEachChild(n, visit);
      };
      visit(sf);
      return hit;
    };
    expect(probe("const a = `${x} of ${y} reviewed`;")).toBe("count");
    expect(probe("const a = `${name} is writing the next version`;")).toBe("activity");
    expect(probe('const a = "In review with two people";')).toBe("state");
    expect(probe('const a = "Approved.";')).toBe("state");
    expect(probe("const a = `${lead}. Waiting for ${names}.`;")).toBe("holder");
    expect(probe("const a = `${head} and locked.`;")).toBe("locked");
    expect(probe('const a = "Open to review";')).toBe("");
  });
});
