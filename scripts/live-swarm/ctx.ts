import "../../src/env.js";
import * as Y from "yjs";
import { createPrismaClient } from "../../src/core/db.js";
import { boardMaps } from "../../src/core/documents/boards/live/model.js";
import { writeBoard } from "../../src/core/documents/boards/live/writer.js";
import { escapeRegExp } from "./config.js";
const db = createPrismaClient();
const row = await db.documentLiveState.findUniqueOrThrow({ where: { documentId: process.argv[2] } });
const live = new Y.Doc();
Y.applyUpdate(live, new Uint8Array(row.state as Buffer));
const body = writeBoard(boardMaps(live, process.argv[3])).body.replace(/\s+/g, " ");
for (const m of process.argv.slice(4)) {
  const re = new RegExp(`${escapeRegExp(m)}(?!\\d)`, "g");
  let x: RegExpExecArray | null;
  while ((x = re.exec(body))) console.log(m, "…" + body.slice(Math.max(0, x.index - 40), x.index + 30) + "…");
}
await db.$disconnect();
