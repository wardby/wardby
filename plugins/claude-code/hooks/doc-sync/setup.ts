// The questions Markdown sync asks the person. They live here with their dependencies handed in (like
// createDocSync), so register.tsx binds `$.ui.ask` one call at a time and the tests pass a fake. This module
// asks and writes the person's answer to the store; the engine only applies it. What it shows and stores is
// names the person chose or Wardby listed and ids, never anything else a listing returned.
import {
  choiceKey,
  listsFrom,
  ownerChoices,
  readFolderChoice,
  readOwner,
  readWriterAgent,
  writerAgentChoices,
  type FolderChoice,
  type Lists,
} from "./choice.ts";
import { readIssue, readSetName } from "./folder-config.ts";
import { keepsNameText } from "./messages.ts";
import { readSessionRoot, sessionRootKey, withSessionChoice } from "./session-sets.ts";
import type { Remote } from "./remote.ts";
import { updateEntry, type VersionedStore } from "./state.ts";
import type { Named } from "./switch.ts";

/**
 * A set the settings question can change: the task folder's (or this session's by-session) set name and issue, who
 * owns it, and when its files last changed (ms).
 */
export type SetFolder = {
  folder: string;
  relpath: string;
  set: string;
  issue: string | null;
  /** Who owns the set, as shown ("you" for the person). */
  owner: string;
  /** The owner's id; null: the person. */
  ownerId: string | null;
  /** The set's writer agent, as shown; null: none. */
  writerAgent: string | null;
  changedAt: number;
  session?: string;
};

export type SetupDeps = {
  /** $.ui.ask: the label chosen, or the text typed under "Other"; rejects when dismissed, or nobody can answer. */
  ask: (question: string, options: { options: readonly string[]; header?: string }) => Promise<string>;
  store: VersionedStore;
  /** Who the person is, their teams and the writer agents they can run: what a question offers. */
  remote: Pick<Remote, "whoami" | "listTeams" | "listWriterAgents">;
  /** The plugin's options, changed as the person did in /config: true once written. */
  config: { set: (key: "defaultOwner" | "defaultWriterAgent", value: string) => Promise<boolean> };
  sync: {
    /** The task folders that have a set, and this session's by-session sets (`session` is set for those). */
    folders: () => Promise<SetFolder[]>;
    /** How many documents of the set Wardby holds locked, and their states: such a set keeps its name. */
    locked: (folder: string, session?: string) => Promise<{ count: number; states: readonly string[] }>;
    /** The stored choice applies now, or at the leader's next tick; resolves the lines for Claude. */
    applyChoice: (folder: string, session?: string) => Promise<string[]>;
    /** The set's writer agent, and whether its documents differ among themselves ("mixed"). */
    writerAgents: (folder: string, session?: string) => Promise<{ set: Named | null; isMixed: boolean }>;
    /** What a model suggests for the set from its files now: a name and an issue, each null when none came. */
    suggest: (folder: string, session?: string) => Promise<{ name: string | null; issue: { ref: string } | null }>;
  };
};

/**
 * What Claude proposes with wardby_sync_settings: a set's name, issue, owner or writer agent; or, with `defaults`,
 * the owner and writer agent new sets get (the plugin's two options).
 */
export type Proposal = {
  path?: string;
  set?: string;
  issue?: string;
  owner?: string;
  writerAgent?: string;
  defaults?: true;
};

/** What /wardby-sync settings, or a proposal of Claude's, came to. */
export type SettingsResult =
  /** The person answered: `what` says what changed; `lines` are for Claude. */
  | { kind: "changed"; what: string; lines: string[] }
  /** The person answered No, or chose to keep what is there. */
  | { kind: "kept" }
  /** A proposal that can't be put to the person (an unknown set, a locked set): `what` says why. */
  | { kind: "refused"; what: string }
  /** The person typed an answer to a proposal that isn't a value the setting takes: `answer` is what they typed. */
  | { kind: "unread"; answer: string }
  /** The question was dismissed (Esc), or nobody could answer it. */
  | { kind: "dismissed" }
  /** Sync is off: there is nothing to change. */
  | { kind: "off" }
  /** No set exists yet. */
  | { kind: "nothing" }
  /** Wardby didn't answer: `code` is a fixed word. */
  | { kind: "failed"; code: string };

const HEADER = "Wardby sync";
const KEEP = "Keep as is";
const FIELD_SET = "Name";
const FIELD_ISSUE = "Issue";
const FIELD_OWNER = "Owner";
const FIELD_WRITER = "Writer agent";
const NO_WRITER = "No writer agent";
/** The second choice of a question that would otherwise offer one (or none): the dialog takes 2 to 4. */
const CANCEL = "Cancel";
const NO_ISSUE = "No issue";
const YES = "Yes";
const NO = "No";
/** The most sets one question offers: a question holds at most four choices. */
const MAX_SET_CHOICES = 4;
/** The longest a typed answer is repeated back in a question. */
const ECHO_LIMIT = 60;

/** What `ask` throws when the question was dismissed or nobody could answer it; any other throw is a real failure. */
class Dismissed extends Error {}

export function createSetup(deps: SetupDeps) {
  /** `deps.ask`, with only its rejection read as a dismissal: a failure elsewhere is not an Esc. */
  const ask: SetupDeps["ask"] = async (question, options) => {
    try {
      return await deps.ask(question, options);
    } catch {
      throw new Dismissed();
    }
  };
  const echo = (answer: string): string => (answer.length > ECHO_LIMIT ? `${answer.slice(0, ECHO_LIMIT)}…` : answer);

  /**
   * Writes the choice of a task folder, or of this session's by-session set, after `change`; a choice left empty is
   * stored as `{}`, which reads as none.
   */
  async function writeChoice(
    target: { folder: string; session?: string },
    change: (choice: FolderChoice) => FolderChoice,
  ): Promise<boolean> {
    const session = target.session;
    if (session !== undefined) {
      return (
        (await updateEntry<unknown>(
          deps.store,
          sessionRootKey(target.folder),
          () => null,
          (stored) => {
            const root = readSessionRoot(stored);
            const record = root?.sessions[session];
            // No record to hold the choice (the root's entry was pruned): nothing is written.
            if (!root || !record) throw new Error("session_record_missing");
            return withSessionChoice(root, session, change(record.choice ?? {}));
          },
        )) !== null
      );
    }
    return (
      (await updateEntry<unknown>(
        deps.store,
        choiceKey(target.folder),
        () => ({}),
        (stored) => change(readFolderChoice(stored) ?? {}),
      )) !== null
    );
  }

  /** The choices of a question, kept to the dialog's 2 to 4: "Keep as is" (and "Cancel") fill in when fewer. */
  const withKeep = (labels: readonly string[]): string[] =>
    labels.length >= 2 ? [...labels] : labels.length === 1 ? [...labels, KEEP] : [KEEP, CANCEL];
  const isKept = (answer: string): boolean => answer === KEEP || answer === CANCEL;

  /** The ticket as the person knows it: the key, without its "jira:" or "github:" source. */
  const issueKey = (ref: string): string => ref.replace(/^[a-z]+:/i, "");
  const issueNow = (set: SetFolder): string => (set.issue === null ? "no issue" : issueKey(set.issue));

  /**
   * The set the person names. One set: no question. Several: the four changed last are offered by set name, and the
   * rest are typed as a set name or a folder path.
   */
  async function askSet(sets: SetFolder[]): Promise<SetFolder> {
    const [only] = sets;
    if (sets.length === 1 && only) return only;
    const recent = [...sets]
      .sort((a, b) => b.changedAt - a.changedAt || (a.relpath < b.relpath ? -1 : a.relpath > b.relpath ? 1 : 0))
      .slice(0, MAX_SET_CHOICES);
    // Two shown sets with one name are told apart by their folder.
    const label = (set: SetFolder): string =>
      recent.filter((other) => other.set === set.set).length > 1 ? `${set.set} (${set.relpath})` : set.set;
    let note = "";
    for (;;) {
      const answer = await ask(`${note}Which set? Pick one, or type a set name or folder path.`, {
        header: HEADER,
        options: recent.map(label),
      });
      const typed = answer.trim();
      const shown = recent.find((set) => label(set) === answer);
      if (shown) return shown;
      const lower = typed.toLowerCase();
      const byName = sets.filter((set) => set.set.toLowerCase() === lower);
      const byPath = sets.filter((set) => set.relpath === typed || set.relpath.endsWith(`/${typed}`));
      const found =
        byName.length === 1 ? byName[0] : byName.length === 0 && byPath.length === 1 ? byPath[0] : undefined;
      if (found) return found;
      note = `Couldn't find "${echo(answer)}" among the sets: pick one, or type a set name or folder path.\n\n`;
    }
  }

  /** What a set's writer agent reads as: its name, none, or mixed when its documents differ. */
  const writerNow = (set: SetFolder, writer: { set: Named | null; isMixed: boolean } | null): string => {
    if (writer?.isMixed) return "writer agent mixed";
    const name = writer ? (writer.set?.name ?? null) : set.writerAgent;
    return name === null ? "no writer agent" : `writer agent ${name}`;
  };

  /** The question that opens a set's settings. */
  const summary = (set: SetFolder, writer: { set: Named | null; isMixed: boolean } | null): string =>
    `Set "${set.set}" is on ${issueNow(set)}, owned by ${set.owner}, ${writerNow(set, writer)}. Change what?`;

  /** /wardby-sync settings: which set (when there are several), then what to change on it, then its new value. */
  async function setSetting(): Promise<SettingsResult> {
    const sets = await deps.sync.folders();
    if (sets.length === 0) return { kind: "nothing" };
    const target = await askSet(sets);
    const writer = await deps.sync.writerAgents(target.folder, target.session).catch(() => null);
    for (let note = ""; ;) {
      const answer = await ask(`${note}${summary(target, writer)}`, {
        header: HEADER,
        options: [FIELD_SET, FIELD_ISSUE, FIELD_OWNER, FIELD_WRITER],
      });
      const lower = answer.trim().toLowerCase();
      if (lower === FIELD_SET.toLowerCase() || lower === "set name" || lower === "set") return renameSet(target);
      if (lower === FIELD_ISSUE.toLowerCase()) return moveToIssue(target);
      if (lower === FIELD_OWNER.toLowerCase()) return changeOwner(target, writer);
      if (lower === FIELD_WRITER.toLowerCase() || lower === "writer" || lower === "writer agent") {
        return changeWriterAgent(target, writer);
      }
      note = `Couldn't read "${echo(answer)}": pick one of the choices.\n\n`;
    }
  }

  /** A fresh suggestion for the set from its files now; none when the model didn't answer. */
  const suggestion = (target: SetFolder) =>
    deps.sync.suggest(target.folder, target.session).catch(() => ({ name: null, issue: null }));

  /** A set's name: the one the files suggest now when it differs from the current one, or a typed name. */
  async function renameSet(target: SetFolder): Promise<SettingsResult> {
    // Locked documents can't change sets, so a renamed set would be split: refused before the name is asked.
    const locked = await deps.sync.locked(target.folder, target.session);
    if (locked.count > 0) return { kind: "refused", what: keepsNameText(target.set, locked.count, locked.states) };
    const found = (await suggestion(target)).name;
    const suggested = found !== null && found !== target.set && found !== KEEP && found !== CANCEL ? found : null;
    let value: string | null = null;
    for (let note = ""; ;) {
      const answer = await ask(
        `${note}New name for set "${target.set}"? ${suggested !== null ? "Pick the name the files suggest, or type" : "Type"} the name under Other.`,
        { header: HEADER, options: withKeep(suggested !== null ? [suggested] : []) },
      );
      if (isKept(answer)) return { kind: "kept" };
      const name = readSetName(answer);
      if (name !== "unread") {
        if (name === target.set) return { kind: "kept" };
        value = name;
        break;
      }
      note = `Couldn't use "${echo(answer)}" as a set name: it must be 1 to 100 characters.\n\n`;
    }
    const named = value;
    // The name is the person's now, not the suggestion.
    if (!(await writeChoice(target, ({ isSuggested: _s, ...c }) => ({ ...c, set: named })))) {
      return { kind: "failed", code: "error" };
    }
    const lines = await deps.sync.applyChoice(target.folder, target.session);
    return { kind: "changed", what: `The set of ${target.relpath} is now named "${value}".`, lines };
  }

  /** A set's issue: no issue, the one the files name as the goal when it is another, or a typed one. */
  async function moveToIssue(target: SetFolder): Promise<SettingsResult> {
    const found = (await suggestion(target)).issue;
    const suggested = found !== null && found.ref !== target.issue ? found.ref : null;
    const label = suggested === null ? null : issueKey(suggested);
    let issue: { ref: string } | "none" | null = null;
    for (let note = ""; ;) {
      const answer = await ask(
        `${note}Set "${target.set}" is on ${issueNow(target)}. Which issue should it go on?${label !== null ? ` The files name ${label} as the goal.` : ""} Type a Jira key or GitHub issue under Other.`,
        { header: HEADER, options: withKeep(label === null ? [NO_ISSUE] : [NO_ISSUE, label]) },
      );
      if (isKept(answer)) return { kind: "kept" };
      if (answer === NO_ISSUE) {
        issue = "none";
        break;
      }
      const read = readIssue(answer);
      if (read !== "unread" && read !== "none") {
        issue = read;
        break;
      }
      if (read === "none") {
        issue = "none";
        break;
      }
      note = `Couldn't read "${echo(answer)}" as an issue: type a Jira key like PROJ-1, github:owner/repo#1 or none.\n\n`;
    }
    if (issue === "none" ? target.issue === null : issue !== null && issue.ref === target.issue)
      return { kind: "kept" };
    const chosen = issue;
    if (!(await writeChoice(target, (c) => ({ ...c, issue: chosen })))) {
      return { kind: "failed", code: "error" };
    }
    const lines = await deps.sync.applyChoice(target.folder, target.session);
    return {
      kind: "changed",
      what: `The set of ${target.relpath} goes on ${issue === "none" ? "no issue" : (issue as { ref: string }).ref}.`,
      lines,
    };
  }

  /** What Wardby lists for the person: who they are, their teams and the writer agents they can run. */
  async function listed(): Promise<Lists> {
    const [me, teams, agents] = await Promise.all([
      deps.remote.whoami(),
      deps.remote.listTeams(),
      deps.remote.listWriterAgents(),
    ]);
    return listsFrom(me, teams, agents);
  }

  /**
   * A set's writer agent, for all its documents: the set owner's writer agents first, then others the person can
   * run, "No writer agent", or a typed name. Stored for the leader, which links every document.
   */
  async function changeWriterAgent(
    target: SetFolder,
    writer: { set: Named | null; isMixed: boolean } | null,
  ): Promise<SettingsResult> {
    let lists: Lists;
    try {
      lists = await listed();
    } catch (error) {
      return { kind: "failed", code: (error as { code?: string }).code ?? "error" };
    }
    const offered = writerAgentChoices(lists, target.ownerId);
    const now = writer ? writer.set : null;
    let agent: Named | null = null;
    for (let note = ""; ;) {
      const answer = await ask(
        `${note}Set "${target.set}" has ${writerNow(target, writer)}. Which writer agent should all its documents have? Pick one, or type a name under Other.`,
        { header: HEADER, options: withKeep([...offered.map((a) => a.name), NO_WRITER]) },
      );
      if (isKept(answer)) return { kind: "kept" };
      if (answer === NO_WRITER) {
        agent = null;
        break;
      }
      const read = readWriterAgent(answer, lists);
      if (read === "none") {
        agent = null;
        break;
      }
      if (read !== null) {
        agent = read;
        break;
      }
      note = `Couldn't find a writer agent named "${echo(answer)}" among the ones you can run: pick one, or type its name.\n\n`;
    }
    const chosen: Named | null = agent;
    // The same writer agent on every document: nothing to change.
    if (writer && !writer.isMixed && (now?.id ?? null) === (chosen?.id ?? null)) return { kind: "kept" };
    if (!(await writeChoice(target, (c) => ({ ...c, writerAgent: chosen })))) {
      return { kind: "failed", code: "error" };
    }
    const lines = await deps.sync.applyChoice(target.folder, target.session);
    return {
      kind: "changed",
      what:
        chosen === null
          ? `The set of ${target.relpath} has no writer agent now.`
          : `The writer agent of the set of ${target.relpath} is now ${chosen.name}.`,
      lines,
    };
  }

  /**
   * A set's owner: the person or one of their teams, then a question that says what moves. A writer agent the new
   * owner doesn't own is asked about right away (the move would refuse it otherwise, or drop it). Both are stored for
   * the leader, which moves the set and then links the writer agent.
   */
  async function changeOwner(
    target: SetFolder,
    writer: { set: Named | null; isMixed: boolean } | null,
  ): Promise<SettingsResult> {
    let lists: Lists;
    try {
      lists = await listed();
    } catch (error) {
      return { kind: "failed", code: (error as { code?: string }).code ?? "error" };
    }
    const offered = ownerChoices(lists);
    let owner: Named | null = null;
    for (let note = ""; owner === null;) {
      const answer = await ask(
        `${note}Set "${target.set}" is owned by ${target.owner}. Who should own it? Pick one, or type a team's name under Other.`,
        { header: HEADER, options: withKeep(offered.map((o) => o.name)) },
      );
      if (isKept(answer)) return { kind: "kept" };
      owner = readOwner(answer, lists);
      if (owner === null) {
        note = `Couldn't find "${echo(answer)}" among you and your teams: pick one, or type a team's name.\n\n`;
      }
    }
    const newOwner: Named = owner;
    if (newOwner.id === (target.ownerId ?? lists.me.id)) return { kind: "kept" };
    const who = newOwner.id === lists.me.id ? "you" : newOwner.name;
    const confirmed = await ask(
      `Move set "${target.set}" to ${who}? All its documents move with it${newOwner.id === lists.me.id ? "" : `, and everyone in ${newOwner.name} can manage them`}.`,
      { header: HEADER, options: [YES, NO] },
    );
    if (confirmed !== YES) return { kind: "kept" };
    // The set's writer agent: kept when the new owner owns it; otherwise the person says which one the set has now.
    const current = writer?.set ?? null;
    const agentOwner = current ? lists.writerAgents.find((agent) => agent.id === current.id)?.ownerId : undefined;
    let agent: Named | null | undefined;
    if (current !== null && agentOwner !== newOwner.id) {
      const offeredAgents = writerAgentChoices(lists, newOwner.id).slice(0, 2);
      for (let note = ""; ;) {
        const answer = await ask(
          `${note}Writer agent ${current.name} isn't ${who}'s. Which writer agent should the set's documents have after the move? Pick one, or type a name under Other. Keep as is tries ${current.name} and removes it if ${who} can't run it.`,
          { header: HEADER, options: [...offeredAgents.map((a) => a.name), NO_WRITER, KEEP] },
        );
        if (answer === KEEP || answer === CANCEL) break;
        if (answer === NO_WRITER) {
          agent = null;
          break;
        }
        const read = readWriterAgent(answer, lists);
        if (read === "none") {
          agent = null;
          break;
        }
        if (read !== null) {
          agent = read.id === current.id ? undefined : read;
          break;
        }
        note = `Couldn't find a writer agent named "${echo(answer)}" among the ones you can run: pick one, or type its name.\n\n`;
      }
    }
    const chosenAgent = agent;
    if (
      !(await writeChoice(target, (c) => ({
        ...c,
        owner: newOwner,
        ...(chosenAgent !== undefined ? { writerAgent: chosenAgent } : {}),
      })))
    ) {
      return { kind: "failed", code: "error" };
    }
    const lines = await deps.sync.applyChoice(target.folder, target.session);
    const agentText =
      chosenAgent === undefined
        ? ""
        : chosenAgent === null
          ? " It has no writer agent."
          : ` Its writer agent is now ${chosenAgent.name}.`;
    return { kind: "changed", what: `The set of ${target.relpath} moves to ${who}.${agentText}`, lines };
  }

  const text = (value: unknown): string | undefined =>
    typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  const refused = (what: string): SettingsResult => ({ kind: "refused", what });

  /** The set Claude's `path` names: the one whose folder holds it; the only set when no path is given. */
  function setOfPath(sets: SetFolder[], path: string | undefined): SetFolder | SettingsResult {
    const [only] = sets;
    if (path === undefined) {
      return sets.length === 1 && only
        ? only
        : refused("This workspace has several sets: give the path of a file or folder of the one to change.");
    }
    const clean = path.replace(/\/+$/, "");
    const holds = (base: string): boolean => clean === base || clean.startsWith(`${base}/`);
    const found = sets
      .filter((s) => holds(s.folder) || holds(s.relpath.replace(/ \(this session\)$/, "")))
      .sort((a, b) => b.folder.length - a.folder.length)[0];
    return (
      found ??
      refused(
        `No set of Markdown sync holds "${echo(path)}": it is outside the sync roots, or its folder has no set yet.`,
      )
    );
  }

  /** What Claude proposes, as the question to the person. */
  async function propose(input: unknown): Promise<SettingsResult> {
    const raw = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const p: Proposal = {};
    for (const key of ["path", "set", "issue", "owner", "writerAgent"] as const) {
      const value = text(raw[key]);
      if (value !== undefined) p[key] = value;
    }
    if (raw.defaults === true) {
      if (p.path !== undefined || p.set !== undefined || p.issue !== undefined) {
        return refused("Defaults apply to new sets: give owner and writerAgent only, without path, set or issue.");
      }
      if (p.owner === undefined && p.writerAgent === undefined) {
        return refused("Say which default to change: owner or writerAgent.");
      }
      return proposeDefaults(p);
    }
    if (p.set === undefined && p.issue === undefined && p.owner === undefined && p.writerAgent === undefined) {
      return refused("Say what to change: a set's name, issue, owner or writer agent.");
    }
    return proposeSet(p);
  }

  /** What a proposed value is, once read: the person's pick, or the one thing it is not. */
  const ownerWord = (owner: Named, lists: Lists): string => (owner.id === lists.me.id ? "you" : owner.name);

  /** The defaults new sets get, put to the person as one question; Yes writes the plugin's options. */
  async function proposeDefaults(p: Proposal): Promise<SettingsResult> {
    let lists: Lists;
    try {
      lists = await listed();
    } catch (error) {
      return { kind: "failed", code: (error as { code?: string }).code ?? "error" };
    }
    let owner: Named | undefined;
    let agent: Named | "none" | undefined;
    const read = (): SettingsResult | null => {
      if (p.owner !== undefined) {
        const found = readOwner(p.owner, lists);
        if (found === null) return refused(`"${echo(p.owner)}" is not you or one of your teams.`);
        owner = found;
      }
      if (p.writerAgent !== undefined) {
        const found = readWriterAgent(p.writerAgent, lists);
        if (found === null) return refused(`"${echo(p.writerAgent)}" is not a writer agent you can run.`);
        agent = found;
      }
      return null;
    };
    const problem = read();
    if (problem) return problem;
    const phrase = (): string => {
      const parts: string[] = [];
      if (owner !== undefined) parts.push(`${ownerWord(owner, lists)} the default owner`);
      if (agent !== undefined)
        parts.push(agent === "none" ? "no default writer agent" : `${agent.name} the default writer agent`);
      return parts.join(" and ");
    };
    const answer = await ask(`Claude proposes to make ${phrase()} for new sets. Go ahead?`, {
      header: HEADER,
      options: [YES, NO],
    });
    if (answer === NO) return { kind: "kept" };
    if (answer !== YES) {
      // Typed under Other: read as the value of the one thing proposed, or not at all.
      if (owner !== undefined && agent === undefined) {
        const typed = readOwner(answer, lists);
        if (typed === null) return { kind: "unread", answer: echo(answer) };
        owner = typed;
      } else if (agent !== undefined && owner === undefined) {
        const typed = readWriterAgent(answer, lists);
        if (typed === null) return { kind: "unread", answer: echo(answer) };
        agent = typed;
      } else return { kind: "unread", answer: echo(answer) };
    }
    // The options hold names: a team's name, or empty for the person; a writer agent's name, or empty for none.
    if (owner !== undefined) {
      const value = owner.id === lists.me.id ? "" : owner.name;
      if (!(await deps.config.set("defaultOwner", value))) return { kind: "failed", code: "config_refused" };
    }
    if (agent !== undefined) {
      if (!(await deps.config.set("defaultWriterAgent", agent === "none" ? "" : agent.name))) {
        return { kind: "failed", code: "config_refused" };
      }
    }
    const said: string[] = [];
    if (owner !== undefined) said.push(`owner ${ownerWord(owner, lists)}`);
    if (agent !== undefined) said.push(agent === "none" ? "no writer agent" : `writer agent ${agent.name}`);
    return { kind: "changed", what: `New sets now get ${said.join(" and ")}.`, lines: [] };
  }

  /** The proposal for one set's name, issue, owner or writer agent: put to the person as one question. */
  async function proposeSet(p: Proposal): Promise<SettingsResult> {
    const sets = await deps.sync.folders();
    if (sets.length === 0) return { kind: "nothing" };
    const target = setOfPath(sets, p.path);
    if (!("folder" in target)) return target;
    let name: string | undefined;
    if (p.set !== undefined) {
      const read = readSetName(p.set);
      if (read === "unread") return refused("A set name is 1 to 100 characters, on one line.");
      name = read;
      const locked = await deps.sync.locked(target.folder, target.session);
      if (locked.count > 0) return refused(keepsNameText(target.set, locked.count, locked.states));
      if (name === target.set && p.issue === undefined && p.owner === undefined && p.writerAgent === undefined) {
        return { kind: "kept" };
      }
    }
    let issue: { ref: string } | "none" | undefined;
    if (p.issue !== undefined) {
      const read = readIssue(p.issue);
      if (read === "unread") {
        return refused(`"${echo(p.issue)}" is not an issue: use a Jira key like PROJ-1, github:owner/repo#1 or none.`);
      }
      issue = read;
    }
    let lists: Lists | null = null;
    let owner: Named | undefined;
    let agent: Named | "none" | undefined;
    if (p.owner !== undefined || p.writerAgent !== undefined) {
      try {
        lists = await listed();
      } catch (error) {
        return { kind: "failed", code: (error as { code?: string }).code ?? "error" };
      }
      if (p.owner !== undefined) {
        const found = readOwner(p.owner, lists);
        if (found === null) return refused(`"${echo(p.owner)}" is not you or one of your teams.`);
        owner = found;
      }
      if (p.writerAgent !== undefined) {
        const found = readWriterAgent(p.writerAgent, lists);
        if (found === null) return refused(`"${echo(p.writerAgent)}" is not a writer agent you can run.`);
        agent = found;
      }
    }
    const parts: string[] = [];
    if (name !== undefined) parts.push(`rename the set of ${target.relpath} to "${name}"`);
    if (issue !== undefined) {
      parts.push(`put the set of ${target.relpath} on ${issue === "none" ? "no issue" : issue.ref}`);
    }
    const who = (o: Named): string => (lists ? ownerWord(o, lists) : o.name);
    if (owner !== undefined) parts.push(`move the set of ${target.relpath} to ${who(owner)}`);
    if (agent !== undefined) {
      parts.push(
        agent === "none"
          ? `take the writer agent off the set of ${target.relpath}`
          : `put the set of ${target.relpath} on writer agent ${agent.name}`,
      );
    }
    const notes = [
      name !== undefined ? " Its documents move to a set with that name." : "",
      owner !== undefined ? " Its documents move with it." : "",
    ].join("");
    const answer = await ask(`Claude proposes to ${parts.join(" and ")}.${notes} Go ahead?`, {
      header: HEADER,
      options: [YES, NO],
    });
    if (answer === NO) return { kind: "kept" };
    if (answer !== YES) {
      // Typed under Other: read as the value of the one thing proposed, or not at all.
      const count = [name, issue, owner, agent].filter((v) => v !== undefined).length;
      if (count !== 1) return { kind: "unread", answer: echo(answer) };
      if (name !== undefined) {
        const typed = readSetName(answer);
        if (typed === "unread") return { kind: "unread", answer: echo(answer) };
        const locked = await deps.sync.locked(target.folder, target.session);
        if (locked.count > 0) return refused(keepsNameText(target.set, locked.count, locked.states));
        name = typed;
      } else if (issue !== undefined) {
        const typed = readIssue(answer);
        if (typed === "unread") return { kind: "unread", answer: echo(answer) };
        issue = typed;
      } else if (owner !== undefined && lists) {
        const typed = readOwner(answer, lists);
        if (typed === null) return { kind: "unread", answer: echo(answer) };
        owner = typed;
      } else if (agent !== undefined && lists) {
        const typed = readWriterAgent(answer, lists);
        if (typed === null) return { kind: "unread", answer: echo(answer) };
        agent = typed;
      }
    }
    const nameNow = name;
    const issueChosen = issue;
    const ownerNow = owner;
    const agentNow = agent;
    if (
      !(await writeChoice(target, ({ isSuggested, ...c }) => ({
        ...c,
        ...(nameNow !== undefined ? { set: nameNow } : isSuggested ? { isSuggested } : {}),
        ...(issueChosen !== undefined ? { issue: issueChosen } : {}),
        ...(ownerNow !== undefined ? { owner: ownerNow } : {}),
        ...(agentNow !== undefined ? { writerAgent: agentNow === "none" ? null : agentNow } : {}),
      })))
    ) {
      return { kind: "failed", code: "error" };
    }
    const lines = await deps.sync.applyChoice(target.folder, target.session);
    const said: string[] = [];
    if (nameNow !== undefined) said.push(`The set of ${target.relpath} is now named "${nameNow}".`);
    if (issueChosen !== undefined) {
      said.push(`The set of ${target.relpath} goes on ${issueChosen === "none" ? "no issue" : issueChosen.ref}.`);
    }
    if (ownerNow !== undefined) said.push(`The set of ${target.relpath} moves to ${who(ownerNow)}.`);
    if (agentNow !== undefined) {
      said.push(
        agentNow === "none"
          ? `The set of ${target.relpath} has no writer agent now.`
          : `The writer agent of the set of ${target.relpath} is now ${agentNow.name}.`,
      );
    }
    return { kind: "changed", what: said.join(" "), lines };
  }

  return {
    /**
     * /wardby-sync settings: asks which set (when there are several) and what to change on it, and stores the answer
     * for the leader's next sync, which applies it. Esc, or nobody to ask, changes nothing.
     */
    async settings(proposal?: unknown): Promise<SettingsResult> {
      try {
        if (proposal !== undefined) return await propose(proposal);
        return await setSetting();
      } catch (error) {
        if (error instanceof Dismissed) return { kind: "dismissed" };
        // Never the error's text: a fixed word, as a failed Wardby call gives.
        const code = (error as { code?: unknown } | null)?.code;
        return { kind: "failed", code: typeof code === "string" && /^[a-z0-9_]{1,48}$/i.test(code) ? code : "error" };
      }
    },
  };
}

export type Setup = ReturnType<typeof createSetup>;
