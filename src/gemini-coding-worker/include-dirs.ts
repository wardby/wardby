import { lstat } from "node:fs/promises";

/**
 * The run's extra repositories, where the launcher mounts them (/repos/<name>), are the CLI's trusted
 * roots besides the workspace. The CLI exits on a missing one (coding_stream_agent_exited, which says
 * nothing useful), so the driver checks each before every CLI start and fails the run with one fixed
 * code. A missing repository is never left out silently. The message carries no path.
 */
export const REPOSITORY_MISSING = "worker_repository_missing";

export async function assertIncludedDirectories(paths: readonly string[]): Promise<void> {
  for (const path of paths) {
    const info = await lstat(path).catch(() => undefined);
    if (!info?.isDirectory()) throw new Error(REPOSITORY_MISSING);
  }
}
