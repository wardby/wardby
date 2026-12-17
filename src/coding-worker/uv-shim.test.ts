import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SHIM = new URL("./uv-shim.mjs", import.meta.url).pathname;
const LOCK = `version = 1
requires-python = ">=3.12"

[[package]]
name = "demo-app"
version = "0.1.0"
source = { editable = "." }
dependencies = [
    { name = "annotated-doc" },
]

[[package]]
name = "annotated-doc"
version = "0.0.5"
source = { registry = "https://pypi.example.test/simple" }
wheels = [
    { url = "https://files.example.test/annotated_doc-0.0.5-py3-none-any.whl", hash = "sha256:00" },
]
`;

describe("the uv shim on the tunnel route", () => {
  it("runs uv on the lock as the repository has it, and leaves it so", () => {
    const root = mkdtempSync(join(tmpdir(), "uv-shim-run-"));
    mkdirSync(join(root, ".git"));
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "uv.lock"), LOCK);
    // A fake uv: records the lock it was handed.
    writeFileSync(join(root, "bin", "uv"), `#!/bin/sh\ncp uv.lock seen.lock\n`);
    chmodSync(join(root, "bin", "uv"), 0o755);
    execFileSync(process.execPath, [SHIM, "sync", "--frozen"], {
      cwd: root,
      env: {
        PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
        UV_DEFAULT_INDEX: "http://wardby-proxy:8787/registry/pypi/simple/",
        HTTPS_PROXY: "http://run:tok@wardby-proxy:8789",
      },
      stdio: "pipe",
    });
    expect(readFileSync(join(root, "seen.lock"), "utf8")).toBe(LOCK);
    expect(readFileSync(join(root, "uv.lock"), "utf8")).toBe(LOCK);
  });
});
