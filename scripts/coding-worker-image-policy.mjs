import { readFile } from "node:fs/promises";
import { lockedDirectDependency, parsePnpmLock } from "./pnpm-lock.mjs";

const positional = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const kindArg = process.argv.slice(2).find((arg) => arg.startsWith("--kind="));
const kind = kindArg ? kindArg.slice("--kind=".length) : "runtime";
if (kind !== "runtime" && kind !== "driver") {
  process.stderr.write(`unknown --kind "${kind}" (expected "runtime" or "driver")\n`);
  process.exitCode = 1;
  process.exit();
}
const dockerfilePath = positional[0] ?? "../src/coding-worker/Dockerfile";
const dockerfile = await readFile(new URL(dockerfilePath, import.meta.url), "utf8");
const workerPackage = JSON.parse(await readFile(new URL("../src/coding-worker/package.json", import.meta.url), "utf8"));
const workerLock = parsePnpmLock(
  await readFile(new URL("../src/coding-worker/pnpm-lock.yaml", import.meta.url), "utf8"),
);
const fromLines = dockerfile.split("\n").filter((line) => /^FROM\s/i.test(line));
const failures = [];
if (!fromLines.length || fromLines.some((line) => !/@sha256:[0-9a-f]{64}(?:\s|$)/i.test(line))) {
  failures.push("every FROM image must be pinned by sha256 digest");
}
const sdkVersion = workerPackage.dependencies?.["@openai/codex-sdk"];
const lockedSdk = lockedDirectDependency(workerLock, "@openai/codex-sdk");
// An exact version (no range), matched by the lockfile with integrity. Which version is reviewed is
// pinned elsewhere: codex-compatibility.test.ts requires a request fixture recorded from it.
if (
  typeof sdkVersion !== "string" ||
  !/^\d+\.\d+\.\d+$/.test(sdkVersion) ||
  lockedSdk?.version !== sdkVersion ||
  !lockedSdk?.integrity
) {
  failures.push("Codex SDK must be exactly pinned with lockfile integrity");
}
// The driver image is an intermediate layer other Dockerfiles build on top
// of — it never sets USER/ENTRYPOINT itself (those depend on whatever
// language toolchain and hardening checks the derived Dockerfile adds). A
// runtime Dockerfile that FROMs the driver by digest inherits its
// pnpm install --frozen-lockfile --prod already (checked when the driver itself was policy-checked at
// --kind=driver) and may have no apt-get install of its own at all — only
// check for controls this specific file is actually responsible for.
const fromsDriverImage = fromLines.some((line) => /wardby-coding-worker-driver@sha256:/i.test(line));
const installsAptPackages = /apt-get install/i.test(dockerfile);
const requiredControls = [];
if (installsAptPackages) requiredControls.push("--no-install-recommends");
if (kind === "driver" || !fromsDriverImage) requiredControls.push("pnpm install --frozen-lockfile --prod");
if (kind === "driver") requiredControls.push("npm install --global --omit=dev npm@12.0.2");
if (kind !== "driver") requiredControls.push("USER 10001:10001", 'ENTRYPOINT ["node"');
for (const required of requiredControls) {
  if (!dockerfile.includes(required)) failures.push(`missing image control: ${required}`);
}
for (const mutable of [
  /^FROM\s+[^\s@]+:[^\s@]+\s/im,
  /\bnpm install\s+(?!.*--global --omit=dev npm@12\.0\.2)/i,
  /pnpm (?:install|add)\s+(?!.*--frozen-lockfile)/i,
]) {
  if (mutable.test(dockerfile)) failures.push(`mutable production input matched ${mutable}`);
}
if (failures.length) {
  for (const failure of failures) process.stderr.write(`${failure}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`coding worker image policy passed (${dockerfilePath})\n`);
}
