/**
 * Restores a downloaded Gemini CLI transcript where the user's own `gemini` resumes it for a local checkout,
 * in the session store layout the pinned CLI was seen to use (session-store.docker.test.ts):
 *
 *   ~/.gemini/projects.json                     { "projects": { "<absolute path>": "<slug>" } }
 *   ~/.gemini/tmp/<slug>/.project_root          the absolute path
 *   ~/.gemini/tmp/<slug>/chats/session-wardby-<runId>.jsonl
 *
 * The checkout keeps the slug it already has; otherwise it gets `wardby-run-<runId>`. Nothing else in
 * ~/.gemini is touched: other projects' entries and sessions stay as they are, and the session file's name
 * is one the CLI never gives its own files. Every write is atomic (temp file, sync, rename) and 0600.
 * Refuses, with nothing changed: a projects.json in another shape, a slug whose root names another folder,
 * wardby's slug already used by another folder, and a symbolic link anywhere in the parts it reads or writes.
 * Never writes the link anywhere; the session body is the already-redacted stored transcript.
 */
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { parseTranscriptFile } from "../format.js";
import { ResumeError, type DownloadedTranscript } from "./download.js";
import { writeSessionBody, type SessionFile } from "./session-file.js";

const gunzipAsync = promisify(gunzip);
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RUN_ID = /^[a-z0-9]{8,64}$/i;
const SLUG = /^[A-Za-z0-9._-]{1,128}$/;
/** A project name usable as one folder under ~/.gemini/tmp: never ".", "..", or any other all-dots name. */
const usableSlug = (slug: string) => SLUG.test(slug) && !/^\.+$/.test(slug);
const MAX_BODY_BYTES = 64 * 1024 * 1024;
const MAX_PROJECTS_BYTES = 4 * 1024 * 1024;

/** How the pinned CLI resumes a session by its id (bound to the recording by gemini-session.test.ts). */
export const GEMINI_RESUME_FLAG = "--resume" as const;

export interface GeminiSessionRestore {
  path: string;
  slug: string;
  outcome: SessionFile["outcome"];
  /** The CLI version the run recorded the session with, when the transcript says. */
  agentVersion?: string;
}

/** Throws when `path` is a symbolic link, or is there but is not a `kind`; a missing path is fine. */
async function refuseLink(path: string, kind: "directory" | "file"): Promise<void> {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (info.isSymbolicLink()) {
    throw new ResumeError(`${path} is a symbolic link, which wardby resume does not follow; nothing was changed.`);
  }
  if (kind === "directory" ? !info.isDirectory() : !info.isFile()) {
    throw new ResumeError(`${path} is not a ${kind}; nothing was changed.`);
  }
}

/** Writes `text` as `path` through a temp file in the same folder (0600, synced, then renamed). */
async function writeAtomic(path: string, text: string): Promise<void> {
  const temp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`);
  const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    await handle.writeFile(text);
    await handle.sync();
  } catch (error) {
    await handle.close();
    await rm(temp, { force: true });
    throw error;
  }
  await handle.close();
  await rename(temp, path);
}

/** Reads a regular file without following a link; undefined when it is not there. */
async function readText(path: string, maxBytes: number): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return undefined;
    if (code === "ELOOP") {
      throw new ResumeError(`${path} is a symbolic link, which wardby resume does not follow; nothing was changed.`);
    }
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new ResumeError(`${path} is not a file; nothing was changed.`);
    if (info.size > maxBytes) throw new ResumeError(`${path} is too large to read; nothing was changed.`);
    return (await handle.readFile()).toString("utf8");
  } finally {
    await handle.close();
  }
}

function parseRegistry(raw: string, path: string): { projects: Record<string, string> } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const projects = (parsed as { projects?: unknown } | undefined)?.projects;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    typeof projects !== "object" ||
    projects === null ||
    Array.isArray(projects) ||
    !Object.values(projects).every((slug) => typeof slug === "string")
  ) {
    throw new ResumeError(`${path} is not in the shape Gemini CLI writes; nothing was changed.`);
  }
  return parsed as { projects: Record<string, string> };
}

/**
 * Adds the checkout's entry to projects.json, then reads the file back: the user's own gemini may rewrite it
 * from its own copy between our read and our write (it is not locked), which would drop the entry. When the
 * entry is gone the file is read again and written once more; if it is gone after that, the import stops
 * with a message rather than leave a session the CLI cannot find.
 */
async function registerProject(
  projectsPath: string,
  checkout: string,
  slug: string,
  first: { projects: Record<string, string> },
  afterWrite?: () => Promise<void>,
): Promise<void> {
  let registry = first;
  for (let attempt = 0; attempt < 2; attempt++) {
    await writeAtomic(
      projectsPath,
      `${JSON.stringify({ ...registry, projects: { ...registry.projects, [checkout]: slug } }, null, 2)}\n`,
    );
    await afterWrite?.();
    const raw = await readText(projectsPath, MAX_PROJECTS_BYTES);
    registry = raw === undefined ? { projects: {} } : parseRegistry(raw, projectsPath);
    if (registry.projects[checkout] === slug) return;
  }
  throw new ResumeError(
    `${projectsPath} lost the entry for this checkout twice, which usually means gemini is writing it right now. Close gemini and run wardby resume again.`,
  );
}

export async function restoreGeminiSession(
  transcript: DownloadedTranscript,
  opts: {
    home?: string;
    checkout: string;
    force?: boolean;
    /** Test seam: runs right after each write of projects.json, to simulate the user's own gemini rewriting it. */
    afterRegistryWrite?: () => Promise<void>;
  },
): Promise<GeminiSessionRestore> {
  const { meta } = transcript;
  // Re-checked here: these name a path.
  if (!RUN_ID.test(meta.runId) || !SESSION_ID.test(meta.sessionId)) {
    throw new ResumeError("The server's response has invalid run details.");
  }
  let text: string;
  try {
    text = (await gunzipAsync(transcript.gzip, { maxOutputLength: MAX_BODY_BYTES + 1024 * 1024 })).toString("utf8");
  } catch {
    throw new ResumeError("The downloaded transcript could not be decompressed.");
  }
  const file = parseTranscriptFile(text);
  if (
    !file ||
    file.header.provider !== "gemini-cli" ||
    file.header.sessionId !== meta.sessionId ||
    file.header.status !== "ok" ||
    !file.body
  ) {
    throw new ResumeError("The downloaded transcript is not one wardby resume can load.");
  }

  // Every check runs before the first write, so a refusal leaves ~/.gemini as it was.
  const gemini = join(opts.home ?? homedir(), ".gemini");
  const projectsPath = join(gemini, "projects.json");
  await refuseLink(gemini, "directory");
  await refuseLink(projectsPath, "file");
  const raw = await readText(projectsPath, MAX_PROJECTS_BYTES);
  const registry = raw === undefined ? { projects: {} as Record<string, string> } : parseRegistry(raw, projectsPath);
  const known = Object.prototype.hasOwnProperty.call(registry.projects, opts.checkout);
  const slug = known ? registry.projects[opts.checkout] : `wardby-run-${meta.runId}`;
  if (!usableSlug(slug)) {
    throw new ResumeError(`${projectsPath} names the checkout with a project name wardby will not use.`);
  }
  if (Object.entries(registry.projects).some(([path, other]) => other === slug && path !== opts.checkout)) {
    throw new ResumeError(`${projectsPath} gives the project name ${slug} to another folder; nothing was changed.`);
  }
  const tmp = join(gemini, "tmp");
  const project = join(tmp, slug);
  const rootPath = join(project, ".project_root");
  const chats = join(project, "chats");
  const name = `session-wardby-${meta.runId}.jsonl`;
  await refuseLink(tmp, "directory");
  await refuseLink(project, "directory");
  await refuseLink(rootPath, "file");
  await refuseLink(chats, "directory");
  await refuseLink(join(chats, name), "file");
  const root = await readText(rootPath, 4096);
  if (root !== undefined && root.trim() !== opts.checkout) {
    throw new ResumeError(`${rootPath} names another folder; nothing was changed.`);
  }

  // The folders above were checked for links one by one just before this; between a check and its use a
  // process running as the same user could swap one, which only a user who can already write ~/.gemini can do.
  await mkdir(chats, { recursive: true, mode: 0o700 });
  // The session first: a different session already there refuses before the project is registered.
  const written = await writeSessionBody(chats, name, Buffer.from(file.body, "utf8"), opts.force);
  if (root === undefined) await writeAtomic(rootPath, opts.checkout);
  if (!known) await registerProject(projectsPath, opts.checkout, slug, registry, opts.afterRegistryWrite);
  return { ...written, slug, ...(file.header.agentVersion ? { agentVersion: file.header.agentVersion } : {}) };
}
