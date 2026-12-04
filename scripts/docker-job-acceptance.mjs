import { execFileSync, spawnSync } from "node:child_process";

const requestedImage = process.env.WARDBY_WORKER_IMAGE ?? "wardby-coding-worker:phase5-smoke";
try {
  execFileSync("docker", ["image", "inspect", "--format", "{{.Id}}", requestedImage], {
    encoding: "utf8",
  }).trim();
} catch {
  process.stderr.write(`Worker image not found: ${requestedImage}\n`);
  process.exit(1);
}

const fixtureTag = `wardby-docker-job-fixture-${process.pid}`;
const keeper = "COPY scripts/docker-job-keeper-fixture.js /opt/wardby/coding-worker/keeper.js";
const fixtures = [
  {
    tag: fixtureTag,
    env: "WARDBY_DOCKER_JOB_FIXTURE_IMAGE",
    entrypoint:
      "ENTRYPOINT [\"node\", \"-e\", \"require('node:fs').writeFileSync('/run/wardby/output/result.json', JSON.stringify({schemaVersion:1,runId:'docker-smoke',outcome:'no_changes',summary:'fixture',tests:[]})); setTimeout(() => process.exit(0), 500)\"]",
  },
  // Out of memory (#326): the main process, or a child the worker outlives.
  { tag: `${fixtureTag}-oom`, env: "WARDBY_DOCKER_JOB_OOM_IMAGE", entrypoint: oomEntrypoint("main") },
  { tag: `${fixtureTag}-child-oom`, env: "WARDBY_DOCKER_JOB_CHILD_OOM_IMAGE", entrypoint: oomEntrypoint("child") },
];

function oomEntrypoint(mode) {
  return [
    "COPY scripts/docker-job-oom-fixture.js /opt/wardby/oom-fixture.js",
    `ENTRYPOINT ["node", "/opt/wardby/oom-fixture.js", "${mode}"]`,
  ].join("\n");
}

function removeFixtures() {
  for (const fixture of fixtures) spawnSync("docker", ["image", "rm", "--force", fixture.tag], { stdio: "ignore" });
}

const env = { ...process.env, WARDBY_DOCKER_JOB_TEST: "1" };
for (const fixture of fixtures) {
  const source = [`FROM ${requestedImage}`, "USER root", keeper, "USER 10001:10001", fixture.entrypoint].join("\n");
  const built = spawnSync("docker", ["build", "--quiet", "--tag", fixture.tag, "--file", "-", "."], {
    cwd: new URL("..", import.meta.url),
    input: source,
    encoding: "utf8",
  });
  if (built.status !== 0) {
    process.stderr.write(built.stderr || "Unable to build Docker job fixture image.\n");
    removeFixtures();
    process.exit(built.status ?? 1);
  }
  env[fixture.env] = execFileSync("docker", ["image", "inspect", "--format", "{{.Id}}", fixture.tag], {
    encoding: "utf8",
  }).trim();
}
const vitest = new URL("../node_modules/vitest/vitest.mjs", import.meta.url);
const result = spawnSync(
  process.execPath,
  [
    vitest.pathname,
    "run",
    "src/providers/jobs/docker.integration.test.ts",
    "src/providers/jobs/docker-oom.integration.test.ts",
  ],
  { cwd: new URL("..", import.meta.url), env, stdio: "inherit" },
);
removeFixtures();
process.exit(result.status ?? 1);
