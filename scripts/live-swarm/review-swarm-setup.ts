// Review-actions swarm setup: a Markdown document in a set with a review router, an input document it links to,
// six people with write access (rs-swarm1..6@example.test) and a reviewer (rs-reviewer@example.test), each with a
// browser session, and a session for the owner (SWARM_OWNER), who submits, finishes, publishes and reopens. Written
// to <SWARM_OUT>/review-swarm.json (session cookies and CSRF values: keep the folder private). Run it again for each
// swarm run.
import "../../src/env.js";
import { chmodSync, writeFileSync } from "node:fs";
import { createPrismaClient } from "../../src/core/db.js";
import { createDocument } from "../../src/core/documents/service.js";
import { buildSecretCipher } from "../../src/providers/secrets/index.js";
import { createWebSession } from "../../src/web/session.js";

import { ensureOut, requireOwner, guardTarget } from "./config.js";
guardTarget();
const OUT = ensureOut();
const stamp = Date.now().toString(36);
const db = createPrismaClient();
const cipher = buildSecretCipher({ secrets: "app-key" } as never);
const owner = requireOwner();
const me = await db.principal.upsert({ where: { subject: owner }, update: {}, create: { subject: owner } });
// The set's writer and its review router. The model names no real model: a run the router may be told to start
// fails at once and calls no provider.
const writer = await db.agent.create({
  data: { name: `rs-writer-${stamp}`, systemPrompt: "p", model: "swarm-none", budgetUsd: 1, ownerId: me.id },
});
const router = await db.agent.create({
  data: {
    name: `rs-router-${stamp}`,
    systemPrompt: "p",
    model: "swarm-none",
    budgetUsd: 1,
    ownerId: me.id,
    router: true,
    description: "review swarm router",
    loopStages: ["Draft", "Review"],
  },
});
const set = await db.documentSet.create({
  data: { agentId: writer.id, ownerId: me.id, name: `rs-${stamp}`, routerAgentId: router.id, stage: "Review" },
});
const input = await createDocument(db, cipher, {
  ownerId: me.id,
  title: `rs brief ${stamp}`,
  markdown: `# Brief ${stamp}\n\nThe second Nook opens in March.\n`,
});
const markdown = `# Nook opening plan ${stamp}

We open the second Nook in March. This page is the plan for the first month, and everyone adds to it. It follows
the [brief](/d/${input.id}).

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
const doc = await createDocument(db, cipher, {
  ownerId: me.id,
  title: `rs plan ${stamp}`,
  markdown,
  agentId: writer.id,
  setId: set.id,
});
const grant = (resourceId: string, principalId: string, level: string) =>
  db.resourceGrant.create({
    data: {
      resourceType: "document",
      resourceId,
      granteeKind: "principal",
      granteePrincipalId: principalId,
      granteeKey: `principal:${principalId}`,
      level,
    },
  });
const session = async (principalId: string) => {
  const s = await createWebSession(db, { principalId }, { secure: false });
  return { cookie: s.cookie.split(";")[0], csrf: s.csrf };
};
const people: Record<string, string> = {};
for (let i = 1; i <= 6; i++) {
  const p = await db.principal.upsert({
    where: { subject: `rs-swarm${i}@example.test` },
    update: {},
    create: { subject: `rs-swarm${i}@example.test` },
  });
  await grant(doc.id, p.id, "write");
  await grant(input.id, p.id, "read");
  people[`s${i}`] = (await session(p.id)).cookie;
}
const rv = await db.principal.upsert({
  where: { subject: "rs-reviewer@example.test" },
  update: {},
  create: { subject: "rs-reviewer@example.test" },
});
await grant(doc.id, rv.id, "comment");
const reviewer = { principalId: rv.id, ...(await session(rv.id)) };
const ownerSession = { principalId: me.id, ...(await session(me.id)) };
writeFileSync(
  `${OUT}/review-swarm.json`,
  JSON.stringify({
    documentId: doc.id,
    inputId: input.id,
    setId: set.id,
    writerAgentId: writer.id,
    people,
    reviewer,
    owner: ownerSession,
  }),
);
chmodSync(`${OUT}/review-swarm.json`, 0o600);
console.log(JSON.stringify({ documentId: doc.id, inputId: input.id, setId: set.id }));
await db.$disconnect();
