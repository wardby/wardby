// Pure: plain values in and out. No "claude-code" import, no I/O, and no runtime import of another file
// (src/claude-plugin/doc-sync.test.ts imports this under the repository's own tsconfig).
//
// What the plugin's two defaults (Default owner, Default writer agent) name, and what a set's settings question
// offers. The lists come from Wardby; the functions here only choose among what was listed, and read what the
// person typed against those names. Nothing is guessed, so a misread can't change a setting.
import type { Named } from "./switch.ts";

/**
 * What Wardby listed: the person, their teams (not the personal one), and the writer agents they can run. A writer
 * agent keeps its owner's id so a question can offer the new owner's agents first.
 */
export type Lists = { me: Named; teams: Named[]; writerAgents: (Named & { ownerId: string })[] };

/** How the person is named for their own sets: as owner, in toasts and in status. */
export const YOU = "you";

/**
 * The lists a question or a default reads, from whoami, list_teams and list_agents: the person (named "you"), the
 * teams they belong to (not the personal one; a team's owner id is its principalId), and the writer agents.
 */
export function listsFrom(
  me: { id: string; teamIds: readonly string[] },
  teams: readonly { id: string; principalId: string; name: string; personal: boolean }[],
  writerAgents: readonly { id: string; name: string; ownerId: string }[] = [],
): Lists {
  const mine = new Set(me.teamIds);
  return {
    me: { id: me.id, name: YOU },
    teams: teams
      .filter((team) => !team.personal && mine.has(team.id))
      .map((team) => ({ id: team.principalId, name: team.name })),
    writerAgents: writerAgents.map(({ id, name, ownerId }) => ({ id, name, ownerId })),
  };
}

/** A plugin option that names something Wardby doesn't list for the person, or won't take. */
export type DefaultProblem = { option: "owner" | "writerAgent"; value: string };

/**
 * What the two plugin options come to for a new set: who owns it (null: the person), its writer agent (null: none),
 * and what wasn't found.
 */
export type Defaults = { owner: Named | null; writerAgent: Named | null; problems: DefaultProblem[] };

/** No defaults: new sets are the person's. */
export const NO_DEFAULTS: Defaults = { owner: null, writerAgent: null, problems: [] };

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * The owner `text` names: "me" or "you", or a team's name (case-insensitive, exact); null when it names none, or
 * more than one team.
 */
export function readOwner(text: string, lists: Lists): Named | null {
  const typed = text.trim().replace(/\s+/g, " ");
  if (same(typed, "me") || same(typed, YOU)) return lists.me;
  const teams = lists.teams.filter((team) => same(team.name, typed));
  return teams.length === 1 ? (teams[0] as Named) : null;
}

/**
 * The writer agent `text` names: an agent's name (case-insensitive, exact); "none" for the answer "no writer
 * agent"; null when it names no agent, or more than one.
 */
export function readWriterAgent(text: string, lists: Lists): Named | "none" | null {
  const typed = text.trim().replace(/\s+/g, " ");
  if (same(typed, "none") || same(typed, "no writer agent")) return "none";
  const agents = lists.writerAgents.filter((agent) => same(agent.name, typed));
  return agents.length === 1 ? { id: (agents[0] as Named).id, name: (agents[0] as Named).name } : null;
}

/**
 * The defaults the plugin's options name, against what Wardby lists. An empty option is no default; a name Wardby
 * doesn't list for the person is a problem, and the default is none.
 */
export function readDefaults(options: { owner: string; writerAgent: string }, lists: Lists): Defaults {
  const problems: DefaultProblem[] = [];
  let owner: Named | null = null;
  const ownerText = options.owner.trim();
  if (ownerText !== "") {
    const team = lists.teams.filter((t) => same(t.name, ownerText));
    if (team.length === 1) owner = team[0] as Named;
    else problems.push({ option: "owner", value: ownerText });
  }
  let writerAgent: Named | null = null;
  const agentText = options.writerAgent.trim();
  if (agentText !== "" && !same(agentText, "none")) {
    const read = readWriterAgent(agentText, lists);
    if (read !== null && read !== "none") writerAgent = read;
    else problems.push({ option: "writerAgent", value: agentText });
  }
  return { owner, writerAgent, problems };
}

/** The owners a question offers: the person first, then up to two of their teams. */
export const ownerChoices = (lists: Lists): Named[] => [lists.me, ...lists.teams].slice(0, 3);

/** The most writer agents a question offers besides "No writer agent": it holds at most four choices. */
const MAX_WRITER_AGENT_CHOICES = 3;

/**
 * The writer agents a question offers for a set owned by `ownerId` (null: the person): the owner's own first, then
 * the others the person can run, three at most.
 */
export function writerAgentChoices(lists: Lists, ownerId: string | null): Named[] {
  const owner = ownerId ?? lists.me.id;
  const owned = lists.writerAgents.filter((agent) => agent.ownerId === owner);
  const others = lists.writerAgents.filter((agent) => agent.ownerId !== owner);
  return [...owned, ...others].slice(0, MAX_WRITER_AGENT_CHOICES).map(({ id, name }) => ({ id, name }));
}

/** The store key of a task folder's choice: its absolute path. Written only by the settings question. */
export const choiceKey = (folder: string): string => `docsync/v1/choice:${folder}`;

/**
 * What a task folder's set is asked to be: its name, and the issue it goes on ("none": no issue). A new set's choice
 * is its suggestion (`isSuggested`); the person's answer in the settings question replaces it. A field left out is
 * the set as it is now.
 */
export type FolderChoice = {
  set?: string;
  issue?: { ref: string } | "none";
  isSuggested?: true;
  /** The writer agent every document of the set is linked to; null: none. A field left out: as it is now. */
  writerAgent?: Named | null;
  /** The owner the set is to be moved to (the person, or a team): a request the leader drops once it is done. */
  owner?: Named;
};

/** A stored value read as a folder's choice; null when it holds neither field. */
export function readFolderChoice(value: unknown): FolderChoice | null {
  if (typeof value !== "object" || value === null) return null;
  const { set, issue, isSuggested, writerAgent, owner } = value as {
    set?: unknown;
    issue?: unknown;
    isSuggested?: unknown;
    writerAgent?: unknown;
    owner?: unknown;
  };
  const out: FolderChoice = {};
  if (typeof set === "string" && set !== "") out.set = set;
  if (issue === "none") out.issue = "none";
  else if (typeof issue === "object" && issue !== null) {
    const ref = (issue as { ref?: unknown }).ref;
    if (typeof ref === "string" && ref !== "") out.issue = { ref };
  }
  if (writerAgent === null) out.writerAgent = null;
  else if (typeof writerAgent === "object") {
    const { id, name } = writerAgent as { id?: unknown; name?: unknown };
    if (typeof id === "string" && id !== "" && typeof name === "string" && name !== "") {
      out.writerAgent = { id, name };
    }
  }
  if (typeof owner === "object" && owner !== null) {
    const { id, name } = owner as { id?: unknown; name?: unknown };
    if (typeof id === "string" && id !== "" && typeof name === "string" && name !== "") out.owner = { id, name };
  }
  if (out.set === undefined && out.issue === undefined && out.writerAgent === undefined && out.owner === undefined) {
    return null;
  }
  if (isSuggested === true) out.isSuggested = true;
  return out;
}
