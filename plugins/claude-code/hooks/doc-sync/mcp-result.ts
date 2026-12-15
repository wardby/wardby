// What an MCP tool result says: the pane and the doc sync both read results through this one function, and the
// database test of the sync's Wardby calls reads them the same way.

/** The first text block of an MCP result, parsed as JSON; an error result throws its text. */
export function parseResult(
  tool: string,
  result: { content: { type: string; text?: string }[]; isError: boolean },
): unknown {
  const text = result.content.find((block) => block.type === "text")?.text ?? "";
  if (result.isError) throw new Error(`${tool}: ${text.slice(0, 200) || "the wardby server reported an error"}`);
  try {
    return JSON.parse(text);
  } catch {
    // An error the server or client sent back as plain text: show it, not the parse failure.
    throw new Error(`${tool}: ${text.slice(0, 200) || "empty reply"}`);
  }
}
