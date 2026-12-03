// Document swarm setup: a Markdown document and six people with write access, each with a browser
// session (written to out/doc-swarm.json: keep out/ private).
import "../../src/env.js";
import { chmodSync, writeFileSync } from "node:fs";
import { createPrismaClient } from "../../src/core/db.js";
import { createDocument } from "../../src/core/documents/service.js";
import { buildSecretCipher } from "../../src/providers/secrets/index.js";
import { createWebSession } from "../../src/web/session.js";

import { ensureOut, requireOwner, guardTarget } from "./config.js";
guardTarget();
const OUT = ensureOut();
const markdown = `# Nook opening plan

We open the second Nook in March. This page is the plan for the first month, and everyone adds to it.

## Hours

- Weekdays from seven
- Weekends from eight
- Closed on the first Monday

## Menu

The menu stays small: espresso, filter, two teas and three pastries. We test one seasonal drink a month.

## Staffing

Two people on the morning shift, one in the afternoon. Training runs the week before we open.

## Open questions

Who runs the morning shift in the first week? Do we take card only, or cash too?
`;
const db = createPrismaClient();
const cipher = buildSecretCipher({ secrets: "app-key" } as never);
const owner = requireOwner();
const me = await db.principal.upsert({ where: { subject: owner }, update: {}, create: { subject: owner } });
const doc = await createDocument(db, cipher, { ownerId: me.id, title: "Nook plan (doc swarm)", markdown });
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
writeFileSync(`${OUT}/doc-swarm.json`, JSON.stringify({ documentId: doc.id, people }));
chmodSync(`${OUT}/doc-swarm.json`, 0o600);
console.log(JSON.stringify({ documentId: doc.id }));
await db.$disconnect();
