import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { safeWorkerErrorCode } from "../coding-worker/errors.js";
import { assertIncludedDirectories, REPOSITORY_MISSING } from "./include-dirs.js";

describe("assertIncludedDirectories", () => {
  it("passes real directories and refuses a missing one, a file and a symlink, with one safe code", async () => {
    const root = await mkdtemp(join(tmpdir(), "wardby-include-"));
    await mkdir(join(root, "api"));
    await writeFile(join(root, "file"), "x");
    await symlink(join(root, "api"), join(root, "link"));
    await expect(assertIncludedDirectories([join(root, "api")])).resolves.toBeUndefined();
    for (const bad of ["missing", "file", "link"]) {
      const error = await assertIncludedDirectories([join(root, "api"), join(root, bad)]).catch((e: unknown) => e);
      expect((error as Error).message).toBe(REPOSITORY_MISSING);
      expect(safeWorkerErrorCode(error)).toBe("worker_repository_missing");
      expect((error as Error).message).not.toContain(root);
    }
  });
});
