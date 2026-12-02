import { describe, expect, it } from "vitest";
import { clientSupportsMcpApps, MCP_APP_MIME, MCP_APPS_EXTENSION_ID } from "./capabilities.js";

describe("clientSupportsMcpApps", () => {
  it("needs the extension with the mcp-app mime type", () => {
    expect(clientSupportsMcpApps(undefined)).toBe(false);
    expect(clientSupportsMcpApps({ extensions: {} })).toBe(false);
    expect(clientSupportsMcpApps({ extensions: { [MCP_APPS_EXTENSION_ID]: {} } })).toBe(false);
    expect(clientSupportsMcpApps({ extensions: { [MCP_APPS_EXTENSION_ID]: { mimeTypes: ["text/html"] } } })).toBe(
      false,
    );
    expect(clientSupportsMcpApps({ extensions: { [MCP_APPS_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME] } } })).toBe(
      true,
    );
  });
});
