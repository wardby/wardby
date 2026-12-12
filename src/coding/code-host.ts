/**
 * Which code host owns a repository, from the form of its id: `owner/name` is
 * GitHub, `local:/abs/path` a local folder, `<provider>:<workspace>/<repo>` a
 * registered host provider. Control-plane only: coding/protocol.ts ships in the
 * worker images, so this stays out of it.
 */
import { LOCAL_REPO_PREFIX, normalizeGitHubRepository } from "./protocol.js";

const HOSTED_REPOSITORY =
  /^([a-z][a-z0-9-]{1,30}):([A-Za-z0-9][A-Za-z0-9._-]{0,99})\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})$/;
const HOST_PROVIDER_NAME = /^[a-z][a-z0-9-]{1,30}$/;
/** Never a registered provider: built-ins, URL schemes a repository string could start with, and an Object.prototype key. */
const RESERVED_PREFIXES: ReadonlySet<string> = new Set([
  "github",
  "local",
  "http",
  "https",
  "ssh",
  "git",
  "file",
  "constructor",
]);

/** Whether `name` may be registered: it must also be what a `<name>:<workspace>/<repo>` id resolves to. */
export function isValidHostProviderName(name: string): boolean {
  return HOST_PROVIDER_NAME.test(name) && !RESERVED_PREFIXES.has(name);
}

/** `a..b` could walk a path and `web.git` is a second name for `web`, so neither is a repository id. */
function isCanonicalPart(part: string): boolean {
  return !part.endsWith(".") && !part.includes("..") && !part.toLowerCase().endsWith(".git");
}

function hostedParts(value: string): { provider: string; workspace: string; repository: string } | null {
  const match = HOSTED_REPOSITORY.exec(value);
  if (!match || RESERVED_PREFIXES.has(match[1])) return null;
  const [, provider, workspace, repository] = match;
  return isCanonicalPart(workspace) && isCanonicalPart(repository) ? { provider, workspace, repository } : null;
}

/** The provider that owns an already-normalized repository id. */
export function codeProviderOf(repository: string): string {
  if (repository.startsWith(LOCAL_REPO_PREFIX)) return "local";
  return hostedParts(repository)?.provider ?? "github";
}

/**
 * The canonical id of a repository on a host with pull requests: GitHub names,
 * or `<provider>:<workspace>/<repo>` lower-cased. Throws for anything else,
 * local repositories included, as normalizeGitHubRepository always has.
 */
export function normalizeHostedRepository(value: string): string {
  const hosted = hostedParts(value);
  if (hosted) return `${hosted.provider}:${hosted.workspace.toLowerCase()}/${hosted.repository.toLowerCase()}`;
  return normalizeGitHubRepository(value);
}

/**
 * A pull request's web link, known here only for GitHub. A GitHub name never
 * has a ":": anything that does gets no link, so no other host's id, valid or
 * not, reaches a github.com URL.
 */
/** A repository's web link, known here only for GitHub (same rule as pullRequestWebUrl). */
export function repositoryWebUrl(provider: string, repository: string): string | null {
  return provider === "github" && !repository.includes(":") ? `https://github.com/${repository}` : null;
}

export function pullRequestWebUrl(provider: string, repository: string, number: number): string | null {
  return provider === "github" && !repository.includes(":") ? `https://github.com/${repository}/pull/${number}` : null;
}
