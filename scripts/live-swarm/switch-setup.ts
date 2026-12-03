// Page-switch swarm setup: a plan set with two Markdown documents and two coffee designs, and six
// people (swarm1..6@example.test) with write access to all four, each with a browser session. Written to
// <SWARM_OUT>/switch.json (session cookies: keep the folder private). Run it again for each swarm run.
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
const designFiles = () => ({
  "manifest.json": fx("manifest.json"),
  ...Object.fromEntries(
    ["home", "menu", "about", "visit"].map((id) => [`boards/${id}.html`, withBreaks(fx(`boards/${id}.html`))]),
  ),
});
const stamp = Date.now().toString(36);
const docA = `# Nook opening plan ${stamp}

We open the second Nook in March. This page is the plan for the first month, and everyone adds to it.

## Hours

- Weekdays from seven
- Weekends from eight
- Closed on the first Monday

## Menu

The menu stays small: espresso, filter, two teas and three pastries. We test one seasonal drink a month.

## Staffing

Two people on the morning shift, one in the afternoon. Training runs the week before we open.
`;
const docB = `# Supplier notes ${stamp}

Beans come from two roasters, one local and one for the decaf. Milk is delivered on weekday mornings.

## Roasters

- The local roaster delivers every Tuesday
- The decaf comes by post once a month

## Pastries

A bakery two streets away brings pastries at half past six. We order the day before by five.

## Packaging

Cups and lids are compostable. Bags for beans are printed with the shop name.
`;

const db = createPrismaClient();
const cipher = buildSecretCipher({ secrets: "app-key" } as never);
const owner = requireOwner();
const me = await db.principal.upsert({ where: { subject: owner }, update: {}, create: { subject: owner } });
const planner = await db.agent.upsert({
  where: { name: "swarm-page-switch-planner" },
  update: {},
  create: {
    name: "swarm-page-switch-planner",
    systemPrompt: "p",
    model: "m",
    budgetUsd: 1,
    ownerId: me.id,
    kind: "coding",
  },
});
const number = (await db.planSet.count({ where: { agentId: planner.id } })) + 1;
const set = await db.planSet.create({
  data: {
    agentId: planner.id,
    repository: "swarm/page-switch",
    number,
    store: "wardby",
    createdByRunId: `swarm-${stamp}`,
  },
});
const members: { path: string; kind: "document" | "design"; title: string; markdown?: string }[] = [
  { path: "a-opening.md", kind: "document", title: `Opening plan (switch ${stamp})`, markdown: docA },
  { path: "b-suppliers.md", kind: "document", title: `Suppliers (switch ${stamp})`, markdown: docB },
  { path: "c-coffee-site", kind: "design", title: `Coffee site (switch ${stamp})` },
  { path: "d-coffee-menu", kind: "design", title: `Coffee menu (switch ${stamp})` },
];
const pages: { id: string; kind: string; title: string; path: string }[] = [];
for (const m of members) {
  const doc = await createDocument(db, cipher, {
    kind: m.kind,
    ownerId: me.id,
    title: m.title,
    ...(m.kind === "document" ? { markdown: m.markdown } : { files: designFiles() }),
  });
  await db.document.update({ where: { id: doc.id }, data: { planSetId: set.id, planPath: m.path } });
  pages.push({ id: doc.id, kind: m.kind, title: m.title, path: m.path });
}
const people: Record<string, string> = {};
for (let i = 1; i <= 6; i++) {
  const p = await db.principal.upsert({
    where: { subject: `swarm${i}@example.test` },
    update: {},
    create: { subject: `swarm${i}@example.test` },
  });
  for (const page of pages)
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: page.id,
        granteeKind: "principal",
        granteePrincipalId: p.id,
        granteeKey: `principal:${p.id}`,
        level: "write",
      },
    });
  people[`s${i}`] = (await createWebSession(db, { principalId: p.id }, { secure: false })).cookie.split(";")[0];
}
writeFileSync(`${OUT}/switch.json`, JSON.stringify({ planSetId: set.id, pages, people }));
chmodSync(`${OUT}/switch.json`, 0o600);
console.log(JSON.stringify({ planSetId: set.id, pages: pages.map((p) => `${p.kind} ${p.id}`) }));
await db.$disconnect();
