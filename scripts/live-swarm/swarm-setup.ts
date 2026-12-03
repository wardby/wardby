// Swarm setup (throwaway): a fresh coffee design and six people with write access, each with a browser session.
import "../../src/env.js";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { createPrismaClient } from "../../src/core/db.js";
import { createDocument } from "../../src/core/documents/service.js";
import { buildSecretCipher } from "../../src/providers/secrets/index.js";
import { createWebSession } from "../../src/web/session.js";

import { ensureOut, requireOwner, guardTarget } from "./config.js";
guardTarget();
const OUT = ensureOut();
/**
 * SWARM_BR=1: test data only. Puts a line break into text boxes inside <main> (after the first ", " or ". " of each
 * h1/h2/h3/p/li that has one), alternating <br> and <br/>, so markers get typed into boxes with a line break.
 */
const withBreaks = (html: string) => {
  if (process.env.SWARM_BR !== "1") return html;
  let k = 0;
  return html.replace(/<main[\s\S]*<\/main>/, (main) =>
    main.replace(
      /(<(h1|h2|h3|p|li)\b[^>]*>)([^<]*?)([,.]) ([^<]*<\/\2>)/g,
      (_m, open, _tag, a, punct, rest) => `${open}${a}${punct}${k++ % 2 ? "<br/>" : "<br>"}${rest}`,
    ),
  );
};
const fx = (p: string) =>
  readFileSync(new URL(`../../src/core/documents/boards/fixtures/coffee/${p}`, import.meta.url), "utf8");
const files = {
  "manifest.json": fx("manifest.json"),
  ...Object.fromEntries(
    ["home", "menu", "about", "visit"].map((id) => [`boards/${id}.html`, withBreaks(fx(`boards/${id}.html`))]),
  ),
};
const db = createPrismaClient();
const cipher = buildSecretCipher({ secrets: "app-key" } as never);
const owner = requireOwner();
const me = await db.principal.upsert({ where: { subject: owner }, update: {}, create: { subject: owner } });
const doc = await createDocument(db, cipher, { kind: "design", ownerId: me.id, title: "Coffee (swarm)", files });
const people: Record<string, string> = {};
for (let i = 1; i <= 6; i++) {
  const p = await db.principal.upsert({
    where: { subject: `swarm${i}@example.test` },
    update: {},
    create: { subject: `swarm${i}@example.test` },
  });
  await db.resourceGrant.create({
    data: {
      resourceType: "document",
      resourceId: doc.id,
      granteeKind: "principal",
      granteePrincipalId: p.id,
      granteeKey: `principal:${p.id}`,
      level: "write",
    },
  });
  people[`s${i}`] = (await createWebSession(db, { principalId: p.id }, { secure: false })).cookie.split(";")[0];
}
writeFileSync(`${OUT}/swarm.json`, JSON.stringify({ documentId: doc.id, people }));
chmodSync(`${OUT}/swarm.json`, 0o600);
console.log(JSON.stringify({ documentId: doc.id }));
await db.$disconnect();
