// Builds the memory-kill fixture images for `npm run test:kubernetes` (#326), pushes them to the
// kind registry, and prints the variables that turn the "memory kills" cases on.
//
//   node scripts/kind-oom-fixtures.mjs
//
// Bases default to the kind registry's `dev` worker images; override with WARDBY_OOM_FIXTURE_REGISTRY,
// WARDBY_OOM_FIXTURE_WORKER_BASE, WARDBY_OOM_FIXTURE_CLAUDE_WORKER_BASE, WARDBY_OOM_FIXTURE_TOOL_BASE.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const registry = process.env.WARDBY_OOM_FIXTURE_REGISTRY ?? "localhost:5001";
const workerBase = process.env.WARDBY_OOM_FIXTURE_WORKER_BASE ?? `${registry}/wardby-coding-worker:dev`;
const claudeWorkerBase =
  process.env.WARDBY_OOM_FIXTURE_CLAUDE_WORKER_BASE ?? `${registry}/wardby-claude-coding-worker:dev`;
const toolBase = process.env.WARDBY_OOM_FIXTURE_TOOL_BASE ?? `${registry}/wardby-claude-tool-runner:dev`;
const repository = `${registry}/wardby-oom-fixture`;

// A Claude worker that only waits: the run fails on its tool runner first.
const claudeWorker = "setTimeout(() => process.exit(0), 180000);\n";
// A tool runner that becomes ready on its socket, as the real one does, then fills memory.
const toolRunner = [
  'import { rmSync } from "node:fs";',
  'import net from "node:net";',
  'const socket = "/run/wardby/tool/runner.sock";',
  "rmSync(socket, { force: true });",
  "net.createServer().listen(socket, () => {",
  "  setTimeout(() => {",
  "    const held = [];",
  "    for (;;) held.push(Buffer.alloc(8 << 20, 1));",
  "  }, 5000);",
  "});",
  "",
].join("\n");

const fixtures = [
  {
    tag: "main",
    env: "WARDBY_K8S_OOM_IMAGE",
    base: workerBase,
    files: { "main.js": 'require("/opt/wardby/oom-fixture.js");\n' },
    target: "/opt/wardby/coding-worker/main.js",
  },
  {
    tag: "child",
    env: "WARDBY_K8S_CHILD_OOM_IMAGE",
    base: workerBase,
    files: { "main.js": 'process.argv[2] = "child";\nrequire("/opt/wardby/oom-fixture.js");\n' },
    target: "/opt/wardby/coding-worker/main.js",
  },
  {
    tag: "tool",
    env: "WARDBY_K8S_TOOL_OOM_IMAGE",
    base: toolBase,
    files: { "main.js": toolRunner },
    target: "/opt/wardby/claude-tool-runner/main.mjs",
  },
  {
    tag: "claude-worker",
    env: "WARDBY_K8S_CLAUDE_WAIT_IMAGE",
    base: claudeWorkerBase,
    files: { "main.js": claudeWorker },
    target: "/opt/wardby/claude-coding-worker/main.js",
  },
];

const context = mkdtempSync(join(tmpdir(), "wardby-oom-fixture-"));
const lines = [];
try {
  copyFileSync(new URL("./docker-job-oom-fixture.js", import.meta.url), join(context, "oom-fixture.js"));
  for (const fixture of fixtures) {
    for (const [name, text] of Object.entries(fixture.files)) writeFileSync(join(context, name), text);
    const dockerfile = [
      `FROM ${fixture.base}`,
      "USER root",
      "COPY oom-fixture.js /opt/wardby/oom-fixture.js",
      `COPY main.js ${fixture.target}`,
      "USER 10001:10001",
      "",
    ].join("\n");
    const image = `${repository}:${fixture.tag}`;
    const built = spawnSync("docker", ["build", "--quiet", "--tag", image, "--file", "-", context], {
      input: dockerfile,
      encoding: "utf8",
    });
    if (built.status !== 0) throw new Error(built.stderr || `docker build failed for ${image}`);
    execFileSync("docker", ["push", "--quiet", image], { stdio: "ignore" });
    const digest = execFileSync("docker", ["image", "inspect", "--format", "{{index .RepoDigests 0}}", image], {
      encoding: "utf8",
    }).trim();
    lines.push(`${fixture.env}=${digest}`);
  }
} finally {
  rmSync(context, { recursive: true, force: true });
}
process.stdout.write(`${lines.join("\n")}\n`);
