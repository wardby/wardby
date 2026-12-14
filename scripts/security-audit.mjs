import { spawnSync } from "node:child_process";

// No accepted exceptions. Any advisory fails CI.
//
// The Prisma CLI (a devDependency since Prisma 7) pins two flagged packages
// exactly; `overrides` in pnpm-workspace.yaml forces patched versions, reviewed and
// tested against generate, validate, the migration drift check and the
// migration image (docs/security-deployment.md):
// - deepmerge-ts 8.0.2 (GHSA-ggr8-5vv4-36mx, via @prisma/config), 2026-09-24;
// - mysql2 3.24.4 (GHSA-3f6p-5ww8-9rcr, GHSA-rgwj-5xj2-c3m3; Prisma Studio's
//   MySQL executor only), 2026-09-25;
// - effect 3.22.5 (GHSA-7589-6fvf-x4pw, via @prisma/config), 2026-11-19.
// css-what (via node-html-parser → css-select 5, a runtime dependency) is
// overridden to 8.1.0 here and in src/native-worker for GHSA-4x64-245j-54h4,
// GHSA-2xp8-p559-r942 and GHSA-9j36-46c5-8qff, 2026-12-10: same API and parse
// output as 6.2.2 (ESM only, loaded by require on Node 24). Installs of the
// published package still resolve 6.2.2 until css-select moves to it; wardby
// parses only its own fixed selectors with it (docs/security-deployment.md).
// No allowlist entry backs them up on purpose: if a lockfile change ever
// dropped an override, the advisory would reappear here and fail the job.
const acceptedException = null;

function auditPassesPolicy(output, status) {
  let report;
  try {
    report = JSON.parse(output);
  } catch {
    return false;
  }

  // pnpm audit --json: { advisories: { <id>: { module_name, url, ... } }, metadata: { vulnerabilities: {...} } }
  if (
    typeof report.advisories !== "object" ||
    report.advisories === null ||
    typeof report.metadata?.vulnerabilities !== "object"
  )
    return false;
  const advisories = Object.values(report.advisories);
  const packages = advisories.map((advisory) => advisory.module_name);
  if (packages.length === 0) return status === 0;
  if (
    acceptedException === null ||
    Date.now() >= acceptedException.expires ||
    packages.some((name) => !acceptedException.packages.has(name))
  )
    return false;

  const advisoryUrls = advisories.flatMap((advisory) => (typeof advisory.url === "string" ? [advisory.url] : []));
  return advisoryUrls.length > 0 && advisoryUrls.every((url) => url.endsWith("/" + acceptedException.advisory));
}

const results = [];
for (const args of [
  ["audit", "--prod", "--json"],
  ["audit", "--json"],
]) {
  const result = spawnSync("pnpm", args, { encoding: "utf8" });
  console.log(result.stdout);
  if (result.stderr) console.error(result.stderr);
  const passed = auditPassesPolicy(result.stdout, result.status ?? 1);
  if (result.status !== 0 && passed) {
    console.warn(
      `${args.join(" ")}: accepted ${acceptedException.advisory} (${acceptedException.accepted} owner approval).`,
    );
  }
  results.push(passed ? 0 : (result.status ?? 1));
}
process.exitCode = results.some((code) => code !== 0) ? 1 : 0;
