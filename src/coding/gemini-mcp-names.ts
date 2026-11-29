/**
 * How the pinned Gemini CLI (0.70.0) names an MCP server's tools, as the risk spike observed it (§9) and
 * the driver compatibility test checks against the CLI itself: `mcp_` before `<server>_<tool>` unless it is
 * already there, every character outside [A-Za-z0-9_.:-] replaced with `_`, and a name over 63 characters
 * cut to its first 30 + `...` + its last 30. (A name always starts with `mcp_`, so a leading digit or
 * other bad first character cannot occur.) Written from that description, not from the CLI's code.
 *
 * wardby uses it wherever it must match a name the CLI shows: run steps (the proxy maps a shortened name
 * back to its tool), the worker's progress kinds, and the run-start refusal of two pinned tools the CLI
 * would show under one name. Import-free: it ships in the Gemini worker image.
 */
export const GEMINI_MCP_TOOL_NAME_MAX = 63;
const KEPT_EACH_SIDE = 30;

export function geminiMcpToolName(server: string, tool: string): string {
  let name = `${server}_${tool}`;
  if (!name.startsWith("mcp_")) name = `mcp_${name}`;
  name = name.replace(/[^A-Za-z0-9_.:-]/g, "_");
  return name.length > GEMINI_MCP_TOOL_NAME_MAX
    ? `${name.slice(0, KEPT_EACH_SIDE)}...${name.slice(-KEPT_EACH_SIDE)}`
    : name;
}

/**
 * Whether a tool name the CLI shows belongs to `server`. A PREFIX test, so it is approximate: servers whose
 * names overlap (`a` and `a_b`) match each other's tools, and a shortened name is matched on its first 30
 * characters only. Use it only where a wrong match is harmless; where one would mislabel a step or miss a
 * collision, map names exactly with `geminiMcpToolName` per pinned tool.
 */
export function isGeminiMcpToolOf(server: string, name: string): boolean {
  const prefix = geminiMcpToolName(server, "x").slice(0, -1);
  return name.startsWith(prefix.length > KEPT_EACH_SIDE ? prefix.slice(0, KEPT_EACH_SIDE) : prefix);
}

/** Tool names that the CLI would show under one name, grouped; empty when every name is distinct. */
export function geminiMcpNameCollisions(server: string, tools: readonly string[]): string[][] {
  const byName = new Map<string, string[]>();
  for (const tool of new Set(tools)) {
    const name = geminiMcpToolName(server, tool);
    byName.set(name, [...(byName.get(name) ?? []), tool]);
  }
  return [...byName.values()]
    .filter((group) => group.length > 1)
    .map((group) => [...group].sort())
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
