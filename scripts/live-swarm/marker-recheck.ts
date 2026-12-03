// Strict marker re-check: for each switch-swarm result JSON given, looks up every typed marker
// exactly (tags stripped) in its page's live copy (or, in fail mode / without one, the latest saved version), on any
// board. Prints, per run, the markers not found exactly, with what is around their first characters. The swarm's
// own "interleaved" test is loose (characters in order within a short window) and can count a lost marker as kept.
import "../../src/env.js";
import { basename } from "node:path";
import { readFileSync } from "node:fs";
import * as Y from "yjs";
import { createPrismaClient } from "../../src/core/db.js";
import { loadVersionFiles } from "../../src/core/documents/files.js";
import { liveDocToMarkdown } from "../../src/core/documents/live/markdown.js";
import { boardMaps, htmlOf } from "../../src/core/documents/boards/live/model.js";
import { stripTags, escapeRegExp } from "./config.js";
const db = createPrismaClient();
const strip = (s: string) => stripTags(s).replace(/&nbsp;/g, " ");
const cache = new Map<string, string>();
/** Whether `s` is a merge (shuffle keeping each one's order) of `a` and `b`. */
function isMerge(s: string, a: string, b: string): boolean {
  const ok: boolean[][] = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(false));
  ok[0][0] = true;
  for (let i = 0; i <= a.length; i++)
    for (let j = 0; j <= b.length; j++) {
      if (i > 0 && ok[i - 1][j] && a[i - 1] === s[i + j - 1]) ok[i][j] = true;
      if (j > 0 && ok[i][j - 1] && b[j - 1] === s[i + j - 1]) ok[i][j] = true;
    }
  return ok[a.length][b.length];
}
async function textOf(id: string, kind: string, mode: string) {
  const key = `${id}:${mode}`;
  if (cache.has(key)) return cache.get(key)!;
  const row = mode === "fail" ? null : await db.documentLiveState.findUnique({ where: { documentId: id } });
  let t = "";
  if (row) {
    const d = new Y.Doc();
    Y.applyUpdate(d, new Uint8Array(row.state as Buffer));
    if (kind === "document") t = liveDocToMarkdown(d);
    else
      for (const b of ["home", "menu", "about", "visit"])
        for (const [, v] of boardMaps(d, b).nodes) t += ` ${strip(htmlOf(v) ?? "")}`;
  } else {
    const v = await db.documentVersion.findFirstOrThrow({
      where: { documentId: id },
      orderBy: { number: "desc" },
      select: { id: true, markdown: true },
    });
    t = kind === "document" ? (v.markdown ?? "") : strip(Object.values(await loadVersionFiles(db, v.id)).join(" "));
  }
  cache.set(key, t);
  return t;
}
// Also takes the design swarm's swarm-result.json and the doc swarm's doc-swarm-result.json (their document id comes
// from swarm.json / doc-swarm.json in the same folder); undone markers there may be gone.
for (const file of process.argv.slice(2)) {
  const raw = JSON.parse(readFileSync(file, "utf8")) as {
    summary: { mode?: string };
    typed: {
      marker: string;
      page?: string;
      kind?: string;
      who: string;
      at: number;
      refused?: boolean;
      undone?: boolean;
    }[];
  };
  const name = basename(file);
  const base = name === "doc-swarm-result.json" ? "doc-swarm" : name === "swarm-result.json" ? "swarm" : null;
  if (base) {
    const { documentId } = JSON.parse(readFileSync(file.replace(/[^/]+$/, `${base}.json`), "utf8")) as {
      documentId: string;
    };
    for (const t of raw.typed) {
      t.page = documentId;
      t.kind = base === "swarm" ? "design" : "document";
      t.refused = false;
    }
    raw.summary.mode = "normal";
  }
  const r = raw as {
    summary: { mode: string };
    typed: {
      marker: string;
      page: string;
      kind: string;
      who: string;
      at: number;
      refused: boolean;
      undone?: boolean;
    }[];
  };
  const mode = r.summary.mode;
  let undoneGone = 0;
  let dups = 0;
  const dupWhy: Record<string, number> = {};
  let partialLeft = 0;
  const miss: string[] = [];
  let refusedMiss = 0;
  for (const t of r.typed) {
    const text = await textOf(t.page, t.kind, mode);
    const hits = (text.match(new RegExp(`${escapeRegExp(t.marker)}(?!\\d)`, "g")) ?? []).length;
    if (hits > 1 && t.who !== "agent") {
      dups++;
      // Partial-undo leftover: a later marker by the same person, undone, that starts with this one and is not
      // intact (one undo removed only its last characters).
      const shrunk = r.typed.some(
        (o) =>
          o.who === t.who &&
          o.undone &&
          o.marker !== t.marker &&
          o.marker.startsWith(t.marker) &&
          !new RegExp(`${o.marker}(?!\\d)`).test(text),
      );
      // Design swarm: its "duplicate an element" action copies an element with the marker in it: the text before
      // each copy of the marker is the same.
      const copies = [...text.matchAll(new RegExp(`${t.marker}(?!\\d)`, "g"))].map((h) =>
        text.slice(Math.max(0, h.index! - 40), h.index!),
      );
      // …or (design swarm) someone duplicated an element on the marker's board after it was typed.
      const dupActions = (raw as { structural?: { kind: string; board: string; at: number }[] }).structural ?? [];
      const boardOf = (t as { board?: string }).board;
      const copied =
        t.kind === "design" &&
        (copies.some((c, i) => copies.findIndex((d) => d === c) !== i) ||
          dupActions.some((x) => x.kind === "duplicate" && x.board === boardOf && x.at > t.at));
      const why = shrunk ? "partial-undo leftover" : copied ? "duplicate-element action" : "UNEXPLAINED";
      dupWhy[why] = (dupWhy[why] ?? 0) + 1;
      if (why === "UNEXPLAINED")
        console.log(
          `   unexplained duplicate ${t.marker}: ${copies.map((c) => JSON.stringify(c.slice(-25) + t.marker)).join(" || ")}`,
        );
    }
    if (hits > 0) continue;
    if (t.refused) {
      refusedMiss++;
      continue;
    }
    if (t.undone) {
      // Partly undone: a prefix of it (at least "S3x1") is still there.
      const left = [...Array(Math.max(0, t.marker.length - 4)).keys()].some((k) =>
        text.includes(t.marker.slice(0, t.marker.length - 1 - k)),
      );
      if (left) partialLeft++;
      else undoneGone++;
      continue;
    }
    // Genuine same-spot typing: some stretch of the text is an exact merge of this marker and another person's
    // marker typed on the same page within 5 s (both with their leading space); otherwise it is lost.
    const others = r.typed.filter(
      (o) => o !== t && o.page === t.page && o.who !== t.who && Math.abs(o.at - t.at) < 5000,
    );
    const merged = others.find((o) => {
      const a = ` ${t.marker}`;
      const b = ` ${o.marker}`;
      for (let st = 0; st + a.length + b.length <= text.length; st++)
        if (isMerge(text.slice(st, st + a.length + b.length), a, b)) return true;
      return false;
    });
    // Same-spot scramble: both markers' characters all there in one stretch, but out of order (two carets at one
    // list-item start; seen as "P6x643x63P"). Every character kept, garbled.
    const sorted = (x: string) => [...x].sort().join("");
    const scrambled = merged
      ? undefined
      : [...others]
          .sort((x, y) => Math.abs(x.at - t.at) - Math.abs(y.at - t.at))
          .find((o) => {
            const want = sorted(` ${t.marker} ${o.marker}`);
            const L = t.marker.length + o.marker.length + 2;
            for (let st = 0; st + L <= text.length; st++) if (sorted(text.slice(st, st + L)) === want) return true;
            return false;
          });
    miss.push(
      `${t.marker} (${t.kind}): ${merged ? `interleaved with ${merged.marker}` : scrambled ? `scrambled with ${scrambled.marker} (all characters kept)` : "LOST"}`,
    );
  }
  console.log(
    `${file.replace(/.*\//, "")}: typed ${r.typed.length}, not found exactly (not refused): ${miss.length}${miss.length ? " " + miss.join(", ") : ""}; refused-save misses ${refusedMiss}; undone and gone ${undoneGone}; undone, part left ${partialLeft}; duplicated ${dups} ${JSON.stringify(dupWhy)}`,
  );
}
await db.$disconnect();
