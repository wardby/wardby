import { describe, expect, it } from "vitest";
import {
  GEMINI_MCP_TOOL_NAME_MAX,
  geminiMcpNameCollisions,
  geminiMcpToolName,
  isGeminiMcpToolOf,
} from "./gemini-mcp-names.js";

describe("geminiMcpToolName (risk spike 9, gemini-cli 0.70.0)", () => {
  it("names a short tool mcp_<server>_<tool>", () => {
    expect(geminiMcpToolName("wardby_mcp", "echo")).toBe("mcp_wardby_mcp_echo");
    expect(geminiMcpToolName("wardby_mcp", "github__list_issues")).toBe("mcp_wardby_mcp_github__list_issues");
  });

  it("matches the spike's recorded long name: first 30 + ... + last 30", () => {
    const name = geminiMcpToolName("wardby_spike", `${"abcdefghij".repeat(7)}wxyz`);
    expect(name).toBe("mcp_wardby_spike_abcdefghijabc...efghijabcdefghijabcdefghijwxyz");
    expect(name).toHaveLength(GEMINI_MCP_TOOL_NAME_MAX);
  });

  it("keeps a name of exactly 63 characters whole", () => {
    const tool = "t".repeat(63 - "mcp_wardby_mcp_".length);
    expect(geminiMcpToolName("wardby_mcp", tool)).toBe(`mcp_wardby_mcp_${tool}`);
  });

  it("replaces characters outside [A-Za-z0-9_.:-] and adds mcp_ only when missing", () => {
    expect(geminiMcpToolName("my server", "get/item v2")).toBe("mcp_my_server_get_item_v2");
    expect(geminiMcpToolName("mcp_x", "t")).toBe("mcp_x_t");
    expect(geminiMcpToolName("a.b", "c:d-e")).toBe("mcp_a.b_c:d-e");
  });

  it("never starts with anything but mcp_, whatever the server and tool begin with", () => {
    expect(geminiMcpToolName("1server", "2tool")).toBe("mcp_1server_2tool");
    expect(geminiMcpToolName("", "")).toBe("mcp__");
  });

  it("replaces each UTF-16 unit outside the allowed set, so an emoji becomes two underscores", () => {
    expect(geminiMcpToolName("srv", "a\u{1F600}b")).toBe("mcp_srv_a__b");
    expect(geminiMcpToolName("srv", "caf\u00e9")).toBe("mcp_srv_caf_");
  });

  it("cuts a name of 64 characters, one over the limit", () => {
    const tool = "t".repeat(64 - "mcp_srv_".length);
    const name = geminiMcpToolName("srv", tool);
    expect(name).toHaveLength(GEMINI_MCP_TOOL_NAME_MAX);
    expect(name).toBe(`mcp_srv_${"t".repeat(22)}...${"t".repeat(30)}`);
  });

  it("recognises the server's tools, shortened ones included, and nothing else", () => {
    const long = geminiMcpToolName("wardby_mcp", `github__${"x".repeat(80)}`);
    expect(isGeminiMcpToolOf("wardby_mcp", long)).toBe(true);
    expect(isGeminiMcpToolOf("wardby_mcp", "mcp_wardby_mcp_echo")).toBe(true);
    expect(isGeminiMcpToolOf("wardby_mcp", "mcp_repomcp_echo")).toBe(false);
    expect(isGeminiMcpToolOf("wardby_mcp", "run_shell_command")).toBe(false);
  });

  it("finds tools whose CLI names collide (same first 15 and last 30 characters of the exposed name)", () => {
    const a = `srv__aaaaaaaaaa_ONE_${"z".repeat(40)}`;
    const b = `srv__aaaaaaaaaa_TWO_${"z".repeat(40)}`;
    expect(geminiMcpToolName("wardby_mcp", a)).toBe(geminiMcpToolName("wardby_mcp", b));
    expect(geminiMcpNameCollisions("wardby_mcp", [b, "echo", a])).toEqual([[a, b]]);
    expect(geminiMcpNameCollisions("wardby_mcp", ["echo", "github__list_issues"])).toEqual([]);
  });
});
