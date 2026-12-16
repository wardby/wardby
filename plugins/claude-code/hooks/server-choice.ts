// Pure: plain values in and out. No "claude-code" import and no I/O of its own.
//
// Which Wardby MCP server the plugin uses by default, how a server is named to the person, and the question that
// picks one: Claude's wardby_choose_server and /wardby-sync on ask it. The plugin offers only servers it found in
// the session's tool list; the names shown beside them are Claude's (a Claude Desktop connector is listed only by
// its id), and the person's pick is the only thing that changes a server.

/** The server name the installer registers and the `server` option starts as. */
export const DEFAULT_SERVER = "wardby-mcp";
/** The earlier default name: used while the option is unset and no `wardby-mcp` server is listed. */
export const OLD_DEFAULT_SERVER = "wardby";

/** The tools a Wardby server must have for the plugin to offer it: the runs pane can't do without them. */
const PANE_TOOLS = ["list_runs", "list_agents", "get_run"] as const;

/** A server's name as tool names and permission rules spell it. */
export function toolSpelling(server: string): string {
  return server.replace(/[^A-Za-z0-9_-]/g, "_");
}

/**
 * The tools the plugin registers itself. Claude Code lists them as `mcp__wardby__<name>`, under the plugin's own name,
 * which is also the earlier default server name: they are never a server's tools.
 */
export const OWN_TOOLS = ["wardby_sync_settings", "wardby_choose_server"] as const;

/** `server`'s tools among a session's tools, leaving out the plugin's own (OWN_TOOLS). */
export function toolsOfServer(toolNames: readonly string[], server: string): string[] {
  const prefix = `mcp__${toolSpelling(server)}__`;
  return toolNames.filter(
    (name) => name.startsWith(prefix) && !(OWN_TOOLS as readonly string[]).includes(name.slice(prefix.length)),
  );
}

/** The Wardby servers among a session's tools (those with all of PANE_TOOLS), by tool-name spelling, sorted. */
export function compatibleServers(toolNames: readonly string[]): string[] {
  const found = new Map<string, Set<string>>();
  for (const name of toolNames) {
    const match = /^mcp__(.+)__(list_runs|list_agents|get_run)$/.exec(name);
    if (match) found.set(match[1] as string, (found.get(match[1] as string) ?? new Set()).add(match[2] as string));
  }
  return [...found]
    .filter(([, tools]) => tools.size === PANE_TOOLS.length)
    .map(([server]) => server)
    .sort((a, b) => a.localeCompare(b));
}

/** Whether the tool list holds a Wardby tool of `server` (one the pane or Markdown sync calls). */
function isListed(toolNames: readonly string[], server: string): boolean {
  const prefix = `mcp__${toolSpelling(server)}__`;
  return toolNames.some(
    (name) => name.startsWith(prefix) && /__(list_runs|get_run|add_to_set|create_document)$/.test(name),
  );
}

/**
 * The server a folder with no choice of its own uses (R14): the `server` option when the person set one (anything
 * but the shipped `wardby-mcp`); else the only Wardby server connected; else `wardby-mcp`, falling back to a server
 * named `wardby` (the earlier default name) while no `wardby-mcp` server is listed.
 */
export function defaultServer(option: unknown, toolNames: readonly string[]): string {
  const set = optionSetting(option);
  if (set !== DEFAULT_SERVER) return set;
  const found = compatibleServers(toolNames);
  if (found.length === 1 && found[0] !== undefined) return found[0];
  return isListed(toolNames, DEFAULT_SERVER) ? DEFAULT_SERVER : OLD_DEFAULT_SERVER;
}

/**
 * The `server` option as a folder's choice is saved under (R11): what the person set, or `wardby-mcp` when unset. A
 * choice saved under another value is dropped, so only a /config change resets folders' choices.
 */
export function optionSetting(option: unknown): string {
  const set = typeof option === "string" ? option.trim() : "";
  return set === "" ? DEFAULT_SERVER : set;
}

/** Whether a folder's choice saved under `saved` still holds: the option is the same (an unset one, by any default name). */
export function isSameSetting(saved: unknown, setting: string): boolean {
  if (saved === setting) return true;
  return setting === DEFAULT_SERVER && (saved === OLD_DEFAULT_SERVER || saved === "");
}

/**
 * The command that makes `server` the default for every folder (R16), for the person to run, or Claude with their
 * OK: the plugin never runs it, and can't write its own option. Null when the name isn't plain enough to put in a
 * shell line as it is.
 */
export function defaultCommand(server: string): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(server)) return null;
  return `echo '{"server":"${server}"}' | claude plugin configure wardby@wardby --values-stdin`;
}

/** The line that offers `defaultCommand`, and what it does; empty when there is no command. */
export function defaultCommandLine(server: string): string {
  const command = defaultCommand(server);
  if (command === null) return "";
  return (
    `To make it the default for every folder, run \`${command}\` (if Claude Code finds no plugin with that id, use the wardby plugin's id as \`claude plugin list\` shows it, or wardby@inline for a copy loaded with --plugin-dir), then /reload-plugins. ` +
    "That also drops the server each folder chose."
  );
}

/** The store key of the name Claude gave a server (R8): one key per server, as /mcp names it. */
export const nameKey = (server: string): string => `servername:${server}`;

/** The longest name kept for a server. */
const MAX_NAME = 40;

/**
 * A name Claude gave a server, as the plugin keeps and shows it: one line, no control characters, at most
 * MAX_NAME characters; null when nothing is left.
 */
export function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const line = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (line === "") return null;
  return line.length > MAX_NAME ? `${line.slice(0, MAX_NAME - 1)}…` : line;
}

/** A stored name read back: null when it isn't one. */
export function readName(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  return cleanName((value as { name?: unknown }).name);
}

/** A server named by an id the person can't read (a Claude Desktop connector's UUID). */
const isIdLike = (server: string): boolean => /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(server);

/** A server's short id: the first 8 characters of an id-like name, else the name itself. */
export function shortId(server: string): string {
  return isIdLike(server) ? server.slice(0, 8) : server;
}

/**
 * How a server is shown: `name (short id)` when Claude named it; else `connector <short id>` for a Claude Desktop
 * connector, whose id alone says nothing; else the name alone.
 */
export function serverLabel(server: string, names: ReadonlyMap<string, string>): string {
  const name = names.get(server) ?? names.get(toolSpelling(server));
  if (name && name !== server && name !== shortId(server)) return `${name} (${shortId(server)})`;
  return isIdLike(server) ? `connector ${shortId(server)}` : server;
}

/** The server among `found` that `text` names: by its name, its tool-name spelling, its label, its name or short id. */
export function serverNamed(text: string, found: readonly string[], names: ReadonlyMap<string, string>): string | null {
  const typed = text.trim().replace(/\s+/g, " ").toLowerCase();
  if (typed === "") return null;
  const matches = found.filter((server) => {
    const name = names.get(server)?.toLowerCase();
    return (
      server.toLowerCase() === typed ||
      toolSpelling(server).toLowerCase() === typed ||
      shortId(server).toLowerCase() === typed ||
      serverLabel(server, names).toLowerCase() === typed ||
      name === typed
    );
  });
  return matches.length === 1 ? (matches[0] as string) : null;
}

/** The most choices a question holds ($.ui.ask takes 2 to 4). */
const MAX_CHOICES = 4;

/** What a server question offers: its labels in order, what each picks, and the found servers it had no room for. */
export type ServerQuestion = {
  options: string[];
  picks: Map<string, string | "keep">;
  extras: string[];
};

/**
 * The choices of a server question (R7): `first` (Claude's suggestion, or the default) when found, marked with
 * `note`; then the other found servers, those with a name first, then by name; then "Keep <current>" when `keep` is
 * given. At most four: the rest are `extras`, which the person can type under Other. `keep`'s server is offered only
 * as Keep.
 */
export function serverQuestion(input: {
  found: readonly string[];
  names: ReadonlyMap<string, string>;
  first: string | null;
  note: string;
  keep?: { server: string; isFound: boolean; isSuggested: boolean };
}): ServerQuestion {
  const { found, names, keep } = input;
  const offered = found.filter((server) => server !== keep?.server);
  const first = input.first !== null && offered.includes(input.first) ? input.first : null;
  const named = (server: string) => names.has(server) || names.has(toolSpelling(server));
  const rest = offered
    .filter((server) => server !== first)
    .sort((a, b) => Number(named(b)) - Number(named(a)) || serverLabel(a, names).localeCompare(serverLabel(b, names)));
  const ordered = [...(first !== null ? [first] : []), ...rest];
  const room = MAX_CHOICES - (keep ? 1 : 0);
  const shown = ordered.slice(0, room);
  const picks = new Map<string, string | "keep">();
  const options: string[] = [];
  for (const server of shown) {
    let label = serverLabel(server, names);
    // Two servers shown alike (the same name and short id): the full name tells them apart.
    if (picks.has(label)) label = server;
    if (server === first) label = `${label} — ${input.note}`;
    options.push(label);
    picks.set(label, server);
  }
  if (keep) {
    const marks = [...(keep.isFound ? [] : ["not connected"]), ...(keep.isSuggested ? [input.note] : [])];
    const label = `Keep ${serverLabel(keep.server, names)}${marks.length ? ` (${marks.join(", ")})` : ""}`;
    options.push(label);
    picks.set(label, "keep");
  }
  return { options, picks, extras: ordered.slice(room) };
}

/** The sentence of a server question that says how to name the connectors it shows only by id; empty when none. */
export function unnamedLine(found: readonly string[], names: ReadonlyMap<string, string>): string {
  const unnamed = found.some((server) => serverLabel(server, names).startsWith("connector "));
  return unnamed
    ? " A connector shows by its id until you ask Claude to choose your Wardby server, which names it."
    : "";
}

/** The sentence of a server question that names the servers with no room among its choices. */
export function extrasLine(extras: readonly string[], names: ReadonlyMap<string, string>): string {
  if (extras.length === 0) return "";
  return ` Also connected (type one under Other): ${extras.map((server) => serverLabel(server, names)).join(", ")}.`;
}

/**
 * The line that tells the person which other Wardby servers are connected while theirs is missing (R10), in the
 * runs pane and in Markdown sync alike; `also` adds what the pane offers ("or press s"). Null when there are none.
 */
export function otherServersHint(
  others: readonly string[],
  names: ReadonlyMap<string, string>,
  also = "",
): string | null {
  if (others.length === 0) return null;
  const list = others.map((server) => serverLabel(server, names)).join(", ");
  return `Other Wardby servers are connected: ${list}. Ask Claude to choose your Wardby server${also}.`;
}

/** What wardby_choose_server tells Claude about itself: the model reads it. */
export const SERVER_TOOL_DESCRIPTION =
  "Propose the Wardby MCP server this folder uses (the Wardby runs pane here, and the first server /wardby-sync on offers), when the person asks to set up, choose or change the Wardby server. " +
  'server: the one you suggest, by its MCP server name (as /mcp lists it, or a Claude Desktop connector\'s id such as "8db9c29f-…"). ' +
  "labels: always pass them: for every MCP server whose tools include list_runs, list_agents and get_run, the name you know it by " +
  "(a Claude Desktop connector's display name), keyed by its MCP server name or id. Without them the person sees only short ids. " +
  "The plugin offers only the Wardby servers it finds connected, and the person picks one in a question: nothing changes without their pick. " +
  "A pick applies to this folder, as the pane's server switch does; document sets already syncing stay on their server. " +
  "After a pick the answer gives a command that makes it the default for every folder: offer it to the person, and run it only with their OK.";

/** What wardby_choose_server gives Claude when nobody is there to answer. */
export const SERVER_TOOL_NOBODY_TEXT =
  "Nobody is here to choose. Ask the person to pick the Wardby server with /wardby-runs server, or to ask you again in a session they work in.";

/** What wardby_choose_server gives Claude when no Wardby server is connected. */
export const SERVER_TOOL_NONE_TEXT =
  "No Wardby MCP server is connected (one with the list_runs, list_agents and get_run tools). Ask the person to add or connect one, then propose again.";

/** What came of a server question Claude asked for. */
export type ServerToolResult =
  | { kind: "chosen"; server: string }
  | { kind: "kept"; server: string }
  | { kind: "unread"; answer: string }
  | { kind: "none" }
  | { kind: "only"; server: string }
  | { kind: "current"; server: string }
  | { kind: "busy"; server: string };

/** The answer wardby_choose_server gives Claude. */
export function serverToolAnswer(result: ServerToolResult, names: ReadonlyMap<string, string>): string {
  switch (result.kind) {
    case "chosen": {
      const offer = defaultCommandLine(result.server);
      return (
        `The person chose ${serverLabel(result.server, names)} (${result.server}) as the Wardby server for this folder: the runs pane here uses it, ` +
        "and /wardby-sync on offers it first for this workspace's new document sets. Sets already syncing stay on their server." +
        (offer
          ? ` ${offer} Show the person that command exactly as written, with the full id, and offer to run it; don't run it without their OK.`
          : "")
      );
    }
    case "kept":
      return `The person kept ${serverLabel(result.server, names)} as the Wardby server for this folder. Nothing changed.`;
    case "unread":
      return `The person answered: "${result.answer.slice(0, 60)}". That names no connected Wardby server. You may propose again.`;
    case "none":
      return SERVER_TOOL_NONE_TEXT;
    case "only":
      return `${serverLabel(result.server, names)} is the only Wardby server connected, and this folder already uses it. Nothing changed.`;
    case "current":
      return `This folder already uses ${serverLabel(result.server, names)}, the server you suggested. Nothing was asked and nothing changed. To let the person pick another, call again without server.`;
    case "busy":
      return `The person chose ${serverLabel(result.server, names)}, but the runs pane is importing a run (Continue locally), so the folder's server wasn't changed. Propose again once it is done.`;
  }
}

/**
 * A Claude tool of the plugin couldn't be offered. The engine refuses a plugin's tool when an MCP server has the
 * plugin's own name (wardby, the earlier default server name): that case is named once for both tools, any other
 * shows the engine's own words (never a value of ours).
 */
export function toolMissingToast(reason: string, what: string, instead: string): string {
  return isNameClash(reason)
    ? `Wardby: Claude can't use the plugin's tools (choosing the Wardby server, Markdown sync settings): your MCP server is also named ${OLD_DEFAULT_SERVER}. Rename it to ${DEFAULT_SERVER} (claude mcp remove ${OLD_DEFAULT_SERVER}, then claude mcp add it again as ${DEFAULT_SERVER}) and run wardby claude-plugin install again for its allow rules.`
    : `Wardby: Claude can't ${what} in this session (${reason.slice(0, 160)}). ${instead}`;
}

/** Whether the engine refused a plugin tool because an MCP server has the plugin's name. */
export const isNameClash = (reason: string): boolean => /already has an MCP server named/.test(reason);
