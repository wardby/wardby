import "../../src/env.js";
import { readFileSync } from "node:fs";
import * as Y from "yjs";
import { createPrismaClient } from "../../src/core/db.js";
import { boardMaps, htmlOf } from "../../src/core/documents/boards/live/model.js";
import { writeBoard } from "../../src/core/documents/boards/live/writer.js";
import { OUT } from "./config.js";
if (!process.argv[2] || !process.argv[3]) {
  console.error("usage: subseq.ts <result file in SWARM_OUT> <documentId>");
  process.exit(1);
}
const res = JSON.parse(readFileSync(`${OUT}/${process.argv[2]}`, "utf8")) as {
  summary: { lost: string[] };
  typed: { marker: string; board: string; elementId?: string }[];
};
const DOC = process.argv[3];
const db = createPrismaClient();
const row = await db.documentLiveState.findUniqueOrThrow({ where: { documentId: DOC } });
const live = new Y.Doc();
Y.applyUpdate(live, new Uint8Array(row.state as Buffer));
/** The marker's characters in order within `window` characters of text (someone else's typing interleaved). */
const inOrder = (text: string, m: string, window = m.length * 2 + 2) => {
  for (let s = text.indexOf(m[0]); s >= 0; s = text.indexOf(m[0], s + 1)) {
    let i = 1,
      j = s + 1;
    while (i < m.length && j < text.length && j - s < window) {
      if (text[j] === m[i]) i++;
      j++;
    }
    if (i === m.length) return text.slice(s, j);
  }
  return null;
};
let interleaved = 0,
  gone = 0;
for (const l of res.summary.lost) {
  const m = l.split(" ")[0];
  const t = res.typed.find((x) => x.marker === m)!;
  const board = t.board.toLowerCase();
  const el = t.elementId ? htmlOf(boardMaps(live, board).nodes.get(t.elementId)) : undefined;
  const whole = writeBoard(boardMaps(live, board)).body.replace(/<[^>]+>/g, " ");
  const hit = inOrder(el ?? "", m) ?? inOrder(whole, m);
  if (hit) {
    interleaved++;
    console.log(`${m.padEnd(9)} interleaved: ${JSON.stringify(hit)}`);
  } else {
    gone++;
    console.log(
      `${m.padEnd(9)} NOT FOUND (element ${t.elementId ?? "?"} ${el === undefined ? "missing/not a box" : "exists"})`,
    );
  }
}
console.log({ interleaved, gone });
await db.$disconnect();
