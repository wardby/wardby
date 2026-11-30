/**
 * Registered agent skills: read the `SKILL.md` files of a public GitHub repository at one pinned
 * commit. Only api.github.com and raw.githubusercontent.com are ever contacted (the source URL
 * is parsed, never fetched), so a source cannot point the control plane at another host. The
 * result is saved at register time and never fetched again, so a run cannot fail on the network.
 *
 * shortcut: public repositories only (no credentials are sent); private sources need a brokered
 * secret, add it when someone asks for one.
 */
import { CLAUDE_CONTEXT_LIMITS } from "../coding/protocol.js";

export type SkillErrorCode =
  "invalid_name" | "invalid_source" | "unreachable" | "no_skills" | "too_large" | "invalid_file";

export class SkillError extends Error {
  constructor(
    readonly code: SkillErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SkillError";
  }
}

export interface SkillSource {
  owner: string;
  repo: string;
  sha: string;
}

export interface SkillFile {
  /** The skill's directory name in the source (also the name Claude Code lists it by). */
  name: string;
  content: string;
}

const NAME = /^[a-z0-9_-]{1,32}$/;
const SHA = /^[0-9a-f]{40}$/;
const SEGMENT = /^[A-Za-z0-9._-]+$/;
const SKILL_PATH = /^(?:\.claude\/)?skills\/([^/]+)\/SKILL\.md$/;
const MAX_SKILLS = 50;
const FETCH_TIMEOUT_MS = 15_000;

/** Lower-case letters, digits, `_` or `-`, 1-32 characters. */
export function assertSkillName(name: string): void {
  if (!NAME.test(name)) {
    throw new SkillError("invalid_name", "Names use lower-case letters, digits, _ or -, 1-32 characters.");
  }
}

/** `https://github.com/<owner>/<repo>` (optionally `.git`) at a 40-hex commit; nothing else. */
export function parseSkillSource(url: string, commitSha: string): SkillSource {
  const bad = (reason: string) => new SkillError("invalid_source", reason);
  if (!SHA.test(commitSha)) throw bad("commitSha must be a full 40-character lower-case hex commit.");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw bad("url must be https://github.com/<owner>/<repo>.");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== "github.com" ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw bad("url must be https://github.com/<owner>/<repo>.");
  }
  const segments = parsed.pathname.split("/").filter((s) => s !== "");
  if (segments.length !== 2) throw bad("url must be https://github.com/<owner>/<repo>.");
  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/, "");
  for (const segment of [owner, repo]) {
    if (!SEGMENT.test(segment) || segment === "." || segment === "..") throw bad("url has an invalid owner or repo.");
  }
  return { owner, repo, sha: commitSha };
}

interface TreeEntry {
  path: string;
  type: string;
  mode: string;
  size?: number;
}

async function get(fetchImpl: typeof fetch, url: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: "error" });
  } catch {
    throw new SkillError("unreachable", "The source could not be reached.");
  }
  if (!response.ok) throw new SkillError("unreachable", `The source answered ${response.status}.`);
  return response;
}

/**
 * The context files an agent's attached skills become: `.claude/skills/<skill>-<dir>/SKILL.md` for each
 * chosen directory, in the source's order. The registered name prefixes the directory so two sources
 * cannot collide. A chosen name the source no longer holds is dropped; a repeated path keeps its first.
 */
export function registeredSkillFiles(
  attachments: ReadonlyArray<{ skill: { name: string; files: unknown }; skillNames: readonly string[] }>,
): Array<{ path: string; content: string }> {
  const out = new Map<string, string>();
  for (const { skill, skillNames } of attachments) {
    for (const file of skill.files as SkillFile[]) {
      const path = `.claude/skills/${skill.name}-${file.name}/SKILL.md`;
      if (skillNames.includes(file.name) && !out.has(path)) out.set(path, file.content);
    }
  }
  return [...out].map(([path, content]) => ({ path, content }));
}

/**
 * Every `skills/<dir>/SKILL.md` and `.claude/skills/<dir>/SKILL.md` at the pinned commit, sorted by
 * name. Any violation throws, so a source is saved whole or not at all: no symlinks, UTF-8 only,
 * at most 64 KiB a file, 256 KiB in all, 50 skills.
 */
export async function fetchSkills(source: SkillSource, fetchImpl: typeof fetch = fetch): Promise<SkillFile[]> {
  const { owner, repo, sha } = source;
  const treeUrl = `https://api.github.com/repos/${owner}/${repo}/git/trees/${sha}?recursive=1`;
  let tree: { tree?: TreeEntry[]; truncated?: boolean };
  try {
    tree = (await (await get(fetchImpl, treeUrl)).json()) as typeof tree;
  } catch (error) {
    if (error instanceof SkillError) throw error;
    throw new SkillError("unreachable", "The source's file list could not be read.");
  }
  if (tree.truncated) throw new SkillError("too_large", "The source has too many files to list.");

  const found: Array<{ name: string; path: string; size: number }> = [];
  const seen = new Set<string>();
  for (const entry of tree.tree ?? []) {
    const match = entry.type === "blob" ? SKILL_PATH.exec(entry.path) : null;
    if (!match) continue;
    const name = match[1];
    if (entry.mode === "120000") throw new SkillError("invalid_file", `${entry.path} is a symlink.`);
    if (!NAME.test(name))
      throw new SkillError("invalid_file", `${entry.path}: the directory is not a valid skill name.`);
    if (seen.has(name)) throw new SkillError("invalid_file", `Two SKILL.md files for "${name}".`);
    seen.add(name);
    found.push({ name, path: entry.path, size: entry.size ?? 0 });
  }
  if (found.length === 0) throw new SkillError("no_skills", "No skills/<name>/SKILL.md found at that commit.");
  if (found.length > MAX_SKILLS) throw new SkillError("too_large", `More than ${MAX_SKILLS} skills.`);
  let total = 0;
  for (const file of found) {
    if (file.size > CLAUDE_CONTEXT_LIMITS.maxFileBytes)
      throw new SkillError("too_large", `${file.path} is over 64 KiB.`);
    total += file.size;
  }
  if (total > CLAUDE_CONTEXT_LIMITS.maxTotalBytes)
    throw new SkillError("too_large", "The skills are over 256 KiB together.");

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const skills: SkillFile[] = [];
  let fetched = 0;
  for (const file of found.sort((a, b) => a.name.localeCompare(b.name))) {
    const bytes = new Uint8Array(
      await (
        await get(fetchImpl, `https://raw.githubusercontent.com/${owner}/${repo}/${sha}/${encodeURI(file.path)}`)
      ).arrayBuffer(),
    );
    fetched += bytes.length;
    if (bytes.length > CLAUDE_CONTEXT_LIMITS.maxFileBytes || fetched > CLAUDE_CONTEXT_LIMITS.maxTotalBytes) {
      throw new SkillError("too_large", `${file.path} is larger than the tree said.`);
    }
    try {
      skills.push({ name: file.name, content: decoder.decode(bytes) });
    } catch {
      throw new SkillError("invalid_file", `${file.path} is not valid UTF-8.`);
    }
  }
  return skills;
}
