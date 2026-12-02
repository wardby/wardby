import { describe, expect, it } from "vitest";
import {
  boundedTextDiff,
  MAX_DIFF_LINE_CHARS,
  MAX_DIFF_LINES,
  MAX_DIFF_SIDE_LINES,
  versionDiff,
} from "./version-diff.js";

const lines = (n: number, p = "l") => Array.from({ length: n }, (_, i) => `${p}${i + 1}\n`).join("");
const md = (markdown: string) => ({ format: "markdown" as const, markdown });
const design = (files: Record<string, string>) => ({ format: "boards-v1" as const, files });

describe("versionDiff", () => {
  it("is empty for identical content", () => {
    expect(versionDiff(md("a\nb\n"), md("a\nb\n"))).toBe("");
    expect(versionDiff(design({ "a.html": "x\n" }), design({ "a.html": "x\n" }))).toBe("");
  });

  it("shows a changed line with two lines of context", () => {
    const a = lines(9);
    const b = a.replace("l5\n", "five\n");
    expect(versionDiff(md(a), md(b))).toBe("@@ -3,5 +3,5 @@\n l3\n l4\n-l5\n+five\n l6\n l7\n");
  });

  it("shows an insertion and a deletion", () => {
    expect(versionDiff(md("a\nb\nc\n"), md("a\nb\nnew\nc\n"))).toBe("@@ -1,3 +1,4 @@\n a\n b\n+new\n c\n");
    expect(versionDiff(md("a\nb\nc\nd\n"), md("a\nc\nd\n"))).toBe("@@ -1,4 +1,3 @@\n a\n-b\n c\n d\n");
  });

  it("gives a design one section per changed file: changed, added against empty, removed with no body", () => {
    const out = versionDiff(
      design({ "boards/a.html": "x\ny\n", "boards/gone.html": "old\n", "manifest.json": "{}\n" }),
      design({ "boards/a.html": "x\nz\n", "boards/new.html": "n\n", "manifest.json": "{}\n" }),
    );
    expect(out).toBe(
      [
        "--- boards/a.html",
        "+++ boards/a.html",
        "@@ -1,2 +1,2 @@",
        " x",
        "-y",
        "+z",
        "--- boards/gone.html",
        "+++ /dev/null",
        "--- /dev/null",
        "+++ boards/new.html",
        "@@ -0,0 +1,1 @@",
        "+n",
        "",
      ].join("\n"),
    );
  });

  it("cuts a long line at the character limit with an ellipsis", () => {
    const long = "y".repeat(MAX_DIFF_LINE_CHARS * 3);
    const out = boundedTextDiff("x\n", `${long}\n`).split("\n");
    const added = out.find((l) => l.startsWith("+"))!;
    expect(added).toBe(`+${"y".repeat(MAX_DIFF_LINE_CHARS - 1)}…`);
  });

  it("stops at the line limit and says how many changed lines are left", () => {
    const a = lines(1000, "a");
    const b = lines(1000, "b");
    // Past the edit cap of the diff: the whole file changes (1000 removed, 1000 added).
    const out = versionDiff(md(a), md(b)).split("\n");
    expect(out.at(-1)).toBe("");
    expect(out).toHaveLength(MAX_DIFF_LINES + 2);
    // One @@ line, then 399 changed lines shown: 2000 - 399 left.
    expect(out.at(-2)).toBe(`… diff truncated (${2000 - (MAX_DIFF_LINES - 1)} more lines)`);
  });

  it("counts every dropped line of later files in the truncation note, a removed file's header too", () => {
    const out = versionDiff(
      design({ "a.html": lines(500, "a"), "b.html": "1\n2\n", "c.html": "gone\n" }),
      design({ "a.html": lines(500, "z"), "b.html": "1\n3\n" }),
    );
    // a.html: 2 header lines + @@ + 397 changed lines shown of 1000; then b.html (2 header lines, @@, 1 context,
    // 2 changed) and the removed c.html (its 2 header lines) are dropped.
    expect(out.trimEnd().split("\n").at(-1)).toBe(`… diff truncated (${1000 - 397 + 6 + 2} more lines)`);
    // Only a removed file past the cap: its header still counts, so the note is never 0.
    const removed = versionDiff(
      design({ "a.html": lines(1000, "a"), "z.html": "gone\n" }),
      design({ "a.html": lines(1000, "b") }),
    );
    expect(removed.trimEnd().split("\n").at(-1)).toBe(`… diff truncated (${2000 - 397 + 2} more lines)`);
  });

  it("counts dropped context lines too: the note never says 0", () => {
    const a = `${lines(199, "x")}c1\nc2\n`;
    const b = `${lines(199, "y")}c1\nc2\n`;
    // @@ + 398 changed + c1 = 400 lines; only the context line c2 is dropped.
    const out = versionDiff(md(a), md(b)).trimEnd().split("\n");
    expect(out.at(-2)).toBe(" c1");
    expect(out.at(-1)).toBe("… diff truncated (1 more line)");
  });

  it("never cuts a long line inside a surrogate pair", () => {
    const line = `${"y".repeat(MAX_DIFF_LINE_CHARS - 2)}😀${"y".repeat(10)}`;
    const added = boundedTextDiff("x\n", `${line}\n`)
      .split("\n")
      .find((l) => l.startsWith("+"))!;
    expect(added).toBe(`+${"y".repeat(MAX_DIFF_LINE_CHARS - 2)}…`);
  });

  it("past the size guard, shows the whole file as changed without running the diff", () => {
    const big = lines(MAX_DIFF_SIDE_LINES + 1);
    const out = boundedTextDiff(big, big.replace("l1\n", "first\n"));
    expect(out.startsWith(`@@ -1,${MAX_DIFF_SIDE_LINES + 1} +1,${MAX_DIFF_SIDE_LINES + 1} @@\n-l1\n-l2\n`)).toBe(true);
  });

  it("keeps the no-newline marker", () => {
    expect(versionDiff(md("a"), md("b"))).toBe(
      "@@ -1,1 +1,1 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n",
    );
  });
});
