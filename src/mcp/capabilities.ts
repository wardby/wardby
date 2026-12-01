/**
 * Tasks extension identity + per-request client-capability inspection.
 * `io.modelcontextprotocol/tasks` capabilities have no settings of their
 * own (an empty object means "supported"), per the extension's own spec.
 */
export const TASKS_EXTENSION_ID = "io.modelcontextprotocol/tasks";

export interface ClientCapabilitiesLike {
  extensions?: Record<string, unknown>;
}

/** Whether a request's declared client capabilities include the Tasks extension. */
export function clientSupportsTasks(clientCapabilities: ClientCapabilitiesLike | undefined): boolean {
  return Boolean(clientCapabilities?.extensions?.[TASKS_EXTENSION_ID]);
}

/** MCP Apps (spec 2026-01-26): a client that can show a ui:// view declares this extension with the view mime type. */
export const MCP_APPS_EXTENSION_ID = "io.modelcontextprotocol/ui";
export const MCP_APP_MIME = "text/html;profile=mcp-app";

/** Whether a client declared MCP Apps with the `text/html;profile=mcp-app` view mime type. */
export function clientSupportsMcpApps(clientCapabilities: ClientCapabilitiesLike | undefined): boolean {
  const ext = clientCapabilities?.extensions?.[MCP_APPS_EXTENSION_ID] as { mimeTypes?: unknown } | undefined;
  return Array.isArray(ext?.mimeTypes) && ext.mimeTypes.includes(MCP_APP_MIME);
}
