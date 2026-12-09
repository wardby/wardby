// Work-pages swarm setup: an issue (a Jira-shaped WorkItem, no tracker needed) with four sets linked to it, each with
// four documents, under a review router that declares loopStages (each set carries a stage). Some documents wait for
// review (each by one of the people), one set's latest run failed (Run failed, Resume stage), and one document links
// an input that has a newer version (Input changed). Six people (ws-swarm1..6@example.test) get write access to every
// document and execute on the sets' agent and router, each with a browser session. Written to <SWARM_OUT>/work-swarm.json
// (session cookies: keep the folder private). Run it again for each swarm run.
import "../../src/env.js";
import { chmodSync, writeFileSync } from "node:fs";
import { createPrismaClient } from "../../src/core/db.js";
import { submitForReview } from "../../src/core/documents/review.js";
import { createDocument, publishVersion } from "../../src/core/documents/service.js";
import { buildSecretCipher } from "../../src/providers/secrets/index.js";
import { createWebSession } from "../../src/web/session.js";

import { ensureOut, requireOwner, guardTarget } from "./config.js";
guardTarget();
const OUT = ensureOut();
const stamp = Date.now().toString(36);
// A Jira key of capital letters only: WS plus the stamp's letters (digits become letters).
const projectKey = `WS${stamp.toUpperCase().replace(/[0-9]/g, (d) => "ABCDEFGHIJ"[Number(d)])}`;
const db = createPrismaClient();
const cipher = buildSecretCipher({ secrets: "app-key" } as never);
const owner = requireOwner();
const me = await db.principal.upsert({ where: { subject: owner }, update: {}, create: { subject: owner } });
const STAGES = ["Research", "Design", "Build", "QA"];
// The model names no real model: a resumed run fails at once and calls no provider.
const writer = await db.agent.create({
  data: { name: `ws-writer-${stamp}`, systemPrompt: "p", model: "swarm-none", budgetUsd: 1, ownerId: me.id },
});
const router = await db.agent.create({
  data: {
    name: `ws-router-${stamp}`,
    systemPrompt: "p",
    model: "swarm-none",
    budgetUsd: 1,
    ownerId: me.id,
    router: true,
    description: "work swarm router",
    loopStages: STAGES,
  },
});
const issue = await db.workItem.create({
  data: { provider: "jira", key: `${projectKey}-1`, scopeKey: projectKey, title: `ws expense hub ${stamp}` },
});
const input = await createDocument(db, cipher, {
  ownerId: me.id,
  title: `ws brief ${stamp}`,
  markdown: `# Brief ${stamp}\n\nWhat the hub is for.\n`,
});

const people: { id: string; cookie: string }[] = [];
for (let i = 1; i <= 6; i++) {
  const p = await db.principal.upsert({
    where: { subject: `ws-swarm${i}@example.test` },
    update: {},
    create: { subject: `ws-swarm${i}@example.test` },
  });
  people.push({ id: p.id, cookie: "" });
}
const grant = (resourceType: string, resourceId: string, principalId: string, level: string) =>
  db.resourceGrant.create({
    data: {
      resourceType,
      resourceId,
      granteeKind: "principal",
      granteePrincipalId: principalId,
      granteeKey: `principal:${principalId}`,
      level,
    },
  });
for (const p of people) {
  // Execute on both agents: each park, stop or reopen tells the router, whose run (failing at once here) can become
  // the set's latest failed run, and Resume stage is offered only to someone who may run that run's agent.
  await grant("agent", writer.id, p.id, "execute");
  await grant("agent", router.id, p.id, "execute");
  await grant("document", input.id, p.id, "read");
}

const sets: { id: string; stage: string; name: string; documents: string[]; waiting: Record<string, string> }[] = [];
let failedSetId = "";
let failedRunId = "";
let inputSetId = "";
let k = 0;
for (const stage of STAGES) {
  const name = `ws-${stamp}-${stage.toLowerCase()}`;
  let createdByRunId: string | null = null;
  if (stage === "Build") {
    // As the browser tests do: the set's latest run failed (Run failed, Resume stage).
    const failed = await db.run.create({
      data: { agentId: writer.id, status: "failed", startedAt: new Date(Date.now() - 60_000), trigger: "manual" },
    });
    createdByRunId = failedRunId = failed.id;
  }
  const set = await db.documentSet.create({
    data: { agentId: writer.id, ownerId: me.id, name, routerAgentId: router.id, stage, createdByRunId },
  });
  if (stage === "Build") failedSetId = set.id;
  const entry = { id: set.id, stage, name, documents: [] as string[], waiting: {} as Record<string, string> };
  for (let d = 1; d <= 4; d++) {
    const title = `${stage} ${d} ${stamp}`;
    const linksInput = stage === "Design" && d === 1;
    const doc = await createDocument(db, cipher, {
      ownerId: me.id,
      title,
      markdown: `# ${title}\n\nWork for the ${stage.toLowerCase()} stage.${linksInput ? ` Based on the [brief](/d/${input.id}).` : ""}\n`,
      agentId: writer.id,
      setId: set.id,
    });
    if (linksInput) inputSetId = set.id;
    for (const p of people) await grant("document", doc.id, p.id, "write");
    entry.documents.push(doc.id);
    // Two documents of each set wait for one person's review: people 1-4 (on the issue view) and 6 (on Waiting for
    // me), in turn.
    if (d <= 2) {
      const reviewer = people[[0, 1, 2, 3, 5][k++ % 5]];
      await submitForReview(db, cipher, {
        documentId: doc.id,
        viewer: { kind: "principal", principalId: me.id },
        reviewers: [reviewer.id],
      });
      entry.waiting[doc.id] = `s${people.indexOf(reviewer) + 1}`;
    }
  }
  await db.workIssueLink.create({ data: { workItemId: issue.id, setId: set.id, source: "person" } });
  sets.push(entry);
}
// The input's newer version: the Design set's first document is flagged Input changed.
await publishVersion(db, cipher, {
  documentId: input.id,
  markdown: `# Brief ${stamp}\n\nWhat the hub is for, and for whom.\n`,
  via: "editor",
  createdById: me.id,
});
const sessions: Record<string, string> = {};
for (let i = 0; i < people.length; i++)
  sessions[`s${i + 1}`] = (await createWebSession(db, { principalId: people[i].id }, { secure: false })).cookie.split(
    ";",
  )[0];
writeFileSync(
  `${OUT}/work-swarm.json`,
  JSON.stringify({
    workItemId: issue.id,
    issue: `jira:${issue.key}`,
    writerAgentId: writer.id,
    failedSetId,
    failedRunId,
    inputSetId,
    sets,
    principals: Object.fromEntries(people.map((p, i) => [`s${i + 1}`, p.id])),
    people: sessions,
  }),
);
chmodSync(`${OUT}/work-swarm.json`, 0o600);
console.log(JSON.stringify({ issue: `jira:${issue.key}`, sets: sets.map((s) => `${s.stage} ${s.id}`) }));
await db.$disconnect();
