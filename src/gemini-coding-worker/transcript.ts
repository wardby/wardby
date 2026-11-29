import { constants } from "node:fs";
import { lstat, open, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readBoundedRegularFile } from "../coding-worker/artifact.js";
import {
  formatTranscriptFile,
  MAX_RAW_TRANSCRIPT_BYTES,
  MAX_TRANSCRIPT_BYTES,
  type TranscriptHeader,
} from "../coding/transcript/format.js";
import { sanitizeGeminiTranscript } from "../coding/transcript/gemini-cli.js";
import { redactJsonLine } from "../coding/transcript/redact-json.js";
import { withEscapedForms } from "../core/secret-spans.js";
import { GEMINI_CLI_VERSION } from "./cli.js";

/** Where the worker leaves the transcript for the launcher (the Claude worker's path). */
export const TRANSCRIPT_OUTPUT_PATH = "/run/wardby/output/session.jsonl";

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The CLI's session file names (session-store.docker.test.ts). */
const SESSION_FILE = /^session-[A-Za-z0-9._-]{1,200}\.jsonl$/;
const MAX_PROJECTS = 64;
const MAX_SESSION_FILES = 64;
const MAX_PROJECT_ROOT_BYTES = 4096;

/** The session header is one short JSON line; a candidate is judged by it alone and never read further. */
const MAX_HEADER_BYTES = 64 * 1024;

/** `path` as a real directory (never a link); false when it is missing or anything else. */
const isRealDirectory = async (path: string): Promise<boolean> =>
  (await lstat(path).catch(() => undefined))?.isDirectory() === true;

const realDirs = async (path: string) =>
  (await readdir(path, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory());

/**
 * The header line of a session file and its mtime, from one handle: never a link (O_NOFOLLOW), a regular
 * file, and no more than MAX_HEADER_BYTES read whatever its size. Undefined for anything else, never throws.
 */
async function readSessionHeader(path: string): Promise<{ sessionId: unknown; mtime: number } | undefined> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0), 0o600);
    const info = await handle.stat();
    if (!info.isFile()) return undefined;
    const buffer = Buffer.alloc(Math.min(MAX_HEADER_BYTES, info.size));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    const end = text.indexOf("\n");
    if (end === -1 && bytesRead >= MAX_HEADER_BYTES) return undefined;
    const header = JSON.parse(end === -1 ? text : text.slice(0, end)) as unknown;
    if (header === null || typeof header !== "object") return undefined;
    return { sessionId: (header as { sessionId?: unknown }).sessionId, mtime: info.mtimeMs };
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/**
 * The CLI's file for this session (0.70.0, session-store.docker.test.ts): under ~/.gemini/tmp/<project>,
 * the project whose .project_root is the workspace, a chats/session-*.jsonl regular file (never a link,
 * and never through a linked tmp or chats folder) whose header line names the session; the newest when
 * several do. Candidates are judged by their header line alone (bounded read, whatever their size). Never throws.
 */
export async function findGeminiSessionFile(
  home: string,
  workspace: string,
  sessionId: string,
): Promise<string | undefined> {
  if (!SESSION_ID.test(sessionId)) return undefined;
  const tmp = join(home, ".gemini", "tmp");
  if (!(await isRealDirectory(tmp))) return undefined;
  let best: { path: string; mtime: number } | undefined;
  for (const project of (await realDirs(tmp)).slice(0, MAX_PROJECTS)) {
    const root = await readBoundedRegularFile(
      join(tmp, project.name, ".project_root"),
      MAX_PROJECT_ROOT_BYTES,
      "gemini_session_file_invalid",
    ).catch(() => undefined);
    if (root?.trim() !== workspace) continue;
    const chats = join(tmp, project.name, "chats");
    if (!(await isRealDirectory(chats))) continue;
    const files = (await readdir(chats, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isFile() && SESSION_FILE.test(entry.name))
      .slice(0, MAX_SESSION_FILES);
    for (const file of files) {
      const path = join(chats, file.name);
      const header = await readSessionHeader(path);
      if (header?.sessionId !== sessionId) continue;
      if (!best || header.mtime > best.mtime) best = { path, mtime: header.mtime };
    }
  }
  return best?.path;
}

/**
 * The run's transcript next to its result (session resume): the CLI's session file, sanitised (whole records,
 * gemini-cli.ts) and every JSON string redacted by exact value against the run's own secrets (the capability,
 * the registry, tunnel and MCP tokens) and their JSON-escaped forms. The control plane sanitises and redacts
 * again before storing anything. Writes nothing when the CLI left no session file. Throws only fixed codes.
 */
export async function writeGeminiTranscript(options: {
  home: string;
  workspace: string;
  sessionId: string;
  outputPath: string;
  secrets: readonly string[];
  maxBytes?: number;
  /** Tests only: the raw session file limit (default MAX_RAW_TRANSCRIPT_BYTES). */
  maxRawBytes?: number;
}): Promise<void> {
  const source = await findGeminiSessionFile(options.home, options.workspace, options.sessionId);
  if (!source) return;
  const header = (status: TranscriptHeader["status"]): TranscriptHeader => ({
    type: "wardby-transcript",
    version: 1,
    provider: "gemini-cli",
    sessionId: options.sessionId,
    status,
    agentVersion: GEMINI_CLI_VERSION,
  });
  let file: string;
  try {
    const raw = await readBoundedRegularFile(
      source,
      options.maxRawBytes ?? MAX_RAW_TRANSCRIPT_BYTES,
      "transcript_too_large",
    );
    const sanitized = sanitizeGeminiTranscript(raw, options.sessionId);
    const secrets = withEscapedForms(options.secrets.filter((value) => value.length > 0));
    file = sanitized
      ? formatTranscriptFile(
          header("ok"),
          sanitized.lines.map((line) => redactJsonLine(line, secrets)),
        )
      : formatTranscriptFile(header("no_complete_turn"), []);
  } catch (error) {
    if (!(error instanceof Error && error.message === "transcript_too_large")) {
      throw new Error("transcript_capture_failed", { cause: error });
    }
    file = formatTranscriptFile(header("too_large"), []);
  }
  if (Buffer.byteLength(file) > (options.maxBytes ?? MAX_TRANSCRIPT_BYTES)) {
    file = formatTranscriptFile(header("too_large"), []);
  }
  const temporary = `${options.outputPath}.tmp`;
  await writeFile(temporary, file, { mode: 0o600 });
  await rename(temporary, options.outputPath);
}
