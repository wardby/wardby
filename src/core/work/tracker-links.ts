/**
 * Linking an issue's Jira project or GitHub repository from the work page's Attach dialog, so a "not tracked" issue
 * is not a dead end. Both trackers share this module and its wording; who may link differs only where the MCP tools'
 * rules do:
 *
 * - The link goes on a live native agent with an owner, that everyone cannot write. A Jira project: the person acts
 *   for its owner or holds execute or write on it through their own or a Team's grant (a grant to everyone does not
 *   count). A GitHub repository: the person acts for its owner, since a repository link is an owner binding
 *   (link_repository, requireBindable), whatever grants others hold. Someone whose roles grant agents:admin may also
 *   link any native agent they can read, for either tracker.
 * - It is a read link with no triggers, stamped with the person as its approver: it lets the work be attached, and
 *   gives the agent read access to the project. Anything more is set with link_issue_project / link_repository,
 *   and an existing link is never replaced.
 * - A GitHub repository keeps link_repository's checks: the server-wide account boundary always, then either an admin's
 *   approval (authorizedVia "admin") or, for anyone else, the agent owner's linked GitHub account must read the
 *   repository (authorizedVia "host_permission").
 *
 * No tracker credential is read here and no issue is fetched: the GitHub checks go through repo-access.ts, which logs
 * fixed codes only. This module logs ids and codes, never titles.
 */
import { Prisma, type PrismaClient } from "#prisma";
import { permissionsOf } from "../../authz/roles.js";
import type { RepoAccessGate } from "../repo-access.js";
import { grantedAccessMap, atLeast, isPublicWritable, ownedByWhere } from "../grants.js";
import { LIVE_AGENT, liveAgentWhere } from "../live-agent.js";
import { logger } from "../logger.js";
import {
  GITHUB_ISSUE_KEY,
  ISSUE_KEY,
  projectOf,
  type IssueTrackerRegistry,
} from "../../providers/issue-tracker/types.js";
import { readableAgentWhere } from "./issue-links.js";
import type { WorkViewer } from "./loader.js";

const log = logger.child({ module: "work-tracker-links" });

/** At most this many agents are offered. */
export const LINK_AGENT_LIMIT = 50;

export type TrackerProvider = "jira" | "github";

export interface TrackerLinkOptions {
  provider: TrackerProvider;
  /** The Jira project key or GitHub owner/repo the issue key names. */
  project: string;
  /** The agents this person may link it to; empty when there are none (the dialog then says who can). */
  agents: { id: string; name: string }[];
}

export interface TrackerLinkDeps {
  trackers?: IssueTrackerRegistry;
  repoAccess?: RepoAccessGate;
}

interface LinkWho {
  viewer: WorkViewer;
  roles: readonly string[];
}

const isAdmin = (roles: readonly string[]): boolean => permissionsOf(roles).has("agents:admin");

/** The project an issue key names, or invalid_request when the key is not one the tracker could hold. */
function projectOfKey(provider: string, key: string): { provider: TrackerProvider; project: string } {
  if (provider === "jira" && ISSUE_KEY.test(key)) return { provider, project: projectOf(key) };
  if (provider === "github" && GITHUB_ISSUE_KEY.test(key)) return { provider, project: projectOf(key) };
  throw new Error("invalid_request");
}

/** The agents this person may link: see the module comment. Public-writable ones are filtered by the callers. */
async function linkableWhere(
  db: PrismaClient,
  who: LinkWho,
  provider: TrackerProvider,
): Promise<Prisma.AgentWhereInput> {
  const native: Prisma.AgentWhereInput = { kind: "native", ownerId: { not: null } };
  if (isAdmin(who.roles)) return { AND: [await readableAgentWhere(db, who.viewer), native] };
  // A repository link is the owner's alone (link_repository's owner binding).
  if (provider === "github") return { ...LIVE_AGENT, ...native, ...ownedByWhere(who.viewer.actsFor) };
  const granted = await grantedAccessMap(db, "agent", who.viewer.actsFor, { excludeEveryone: true });
  const ids = [...granted].filter(([, level]) => atLeast("agent", level, "execute")).map(([id]) => id);
  return { ...LIVE_AGENT, ...native, OR: [ownedByWhere(who.viewer.actsFor), { id: { in: ids } }] };
}

/** Agents with no link to this project yet (a GitHub link not yet authorized would only be left as it is). */
function unlinkedWhere(provider: TrackerProvider, project: string): Prisma.AgentWhereInput {
  return provider === "jira"
    ? { issueProjects: { none: { provider, projectKey: project } } }
    : { repositories: { none: { provider, repository: project } } };
}

/**
 * What the Attach dialog offers after issue_not_tracked: the issue's project and the agents this person may link it
 * to. It never says whether anyone else's agent links the project.
 */
export async function trackerLinkOptions(
  db: PrismaClient,
  input: { provider: string; key: string } & LinkWho,
): Promise<TrackerLinkOptions> {
  const { provider, project } = projectOfKey(input.provider, input.key);
  const rows = await db.agent.findMany({
    where: liveAgentWhere({ AND: [await linkableWhere(db, input, provider), unlinkedWhere(provider, project)] }),
    select: { id: true, name: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: LINK_AGENT_LIMIT * 2,
  });
  const agents: { id: string; name: string }[] = [];
  for (const a of rows) {
    if (agents.length >= LINK_AGENT_LIMIT) break;
    if (!(await isPublicWritable(db, a.id))) agents.push(a);
  }
  return { provider, project, agents };
}

/** How a GitHub link is authorized, or the refusal code (link_repository's checks, as codes). */
async function authorizeRepository(
  deps: TrackerLinkDeps,
  input: { repository: string; ownerId: string; admin: boolean },
): Promise<"admin" | "host_permission"> {
  // A server-wide boundary that no approval reaches past.
  const denied = await deps.repoAccess?.checkAccount?.("github", input.repository);
  if (denied && !denied.ok) {
    throw new Error(denied.reason === "github_account_not_allowed" ? denied.reason : "issue_link_unavailable");
  }
  if (input.admin) return "admin";
  if (!deps.repoAccess) throw new Error("issue_link_unavailable");
  const decision = await deps.repoAccess.authorizePrincipal({
    principalId: input.ownerId,
    provider: "github",
    repository: input.repository,
    required: "read",
    fresh: true,
  });
  if (decision.ok) return "host_permission";
  if (decision.reason === "github_account_not_allowed") throw new Error(decision.reason);
  if (decision.reason === "identity_not_linked" || decision.reason === "insufficient_permission") {
    throw new Error("issue_link_repo_access_denied");
  }
  throw new Error("issue_link_unavailable");
}

/**
 * Links the issue's project or repository to `agentId` as a read link approved by this person. Refusals:
 * issue_link_forbidden (not an agent they may link), issue_link_repo_access_denied (GitHub: the agent owner's linked
 * account cannot read the repository, or none is linked), github_account_not_allowed (the GitHub App does not serve
 * the repository's account), issue_link_unavailable (Jira is not configured, or a GitHub check could not run).
 */
export async function linkTrackerProject(
  db: PrismaClient,
  deps: TrackerLinkDeps,
  input: { provider: string; key: string; agentId: string } & LinkWho,
): Promise<{ provider: TrackerProvider; project: string; linked: boolean }> {
  const { provider, project } = projectOfKey(input.provider, input.key);
  const agent = await db.agent.findFirst({
    where: liveAgentWhere({ AND: [await linkableWhere(db, input, provider), { id: input.agentId }] }),
    select: { id: true, ownerId: true },
  });
  if (!agent?.ownerId || (await isPublicWritable(db, agent.id))) throw new Error("issue_link_forbidden");
  const approval = { authorizedById: input.viewer.principalId, authorizedAt: new Date() };
  let linked = true;
  try {
    if (provider === "jira") {
      if (!deps.trackers?.jira) throw new Error("issue_link_unavailable");
      await db.agentIssueProject.create({
        data: { agentId: agent.id, provider, projectKey: project, access: "read", ...approval },
      });
    } else {
      const authorizedVia = await authorizeRepository(deps, {
        repository: project,
        ownerId: agent.ownerId,
        admin: isAdmin(input.roles),
      });
      await db.agentRepository.create({
        data: {
          agentId: agent.id,
          provider,
          repository: project,
          name: `${provider}:${project}`,
          access: "read",
          authorizedVia,
          ...approval,
        },
      });
    }
  } catch (err) {
    // Already linked (an existing link, or a concurrent one): kept as it is.
    if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
    linked = false;
  }
  log.info(
    { agentId: agent.id, provider, principalId: input.viewer.principalId },
    linked ? "tracker project linked" : "tracker project already linked",
  );
  return { provider, project, linked };
}
