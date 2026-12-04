// Fixture entrypoint for the Docker out-of-memory acceptance (#326), run in place of the worker.
//   main:  the container's main process fills memory until the kernel kills it.
//   child: a child process fills memory and is killed; the main process lives on, writes its own
//          worker diagnostic, and exits 1, as a worker whose command was killed would.
const { spawnSync } = require("node:child_process");

const fill = "const held = []; for (;;) held.push(Buffer.alloc(8 << 20, 1));";
// The child makes itself the kernel's first choice, so the memory kill never lands on the main
// process instead (any process may raise its own oom_score_adj).
const childFill = `require("node:fs").writeFileSync("/proc/self/oom_score_adj", "1000"); ${fill}`;

if (process.argv[2] === "child") {
  spawnSync(process.execPath, ["-e", childFill], { stdio: "ignore" });
  process.stdout.write(`${JSON.stringify({ error: "worker_execution_failed" })}\n`);
  process.exit(1);
}
const held = [];
for (;;) held.push(Buffer.alloc(8 << 20, 1));
