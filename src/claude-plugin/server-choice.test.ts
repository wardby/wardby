// The Claude Code plugin's choice of its Wardby server (plugins/claude-code/hooks/server-choice.ts): which servers
// it finds, its default name and fallback, how a server is named, and the question that picks one. The question's
// flow through the plugin is tested by the plugin's own tests (`claude plugin test plugins/claude-code`).
import { describe, expect, it } from "vitest";

import {
  cleanName,
  compatibleServers,
  defaultCommand,
  defaultCommandLine,
  defaultServer,
  isSameSetting,
  optionSetting,
  extrasLine,
  otherServersHint,
  readName,
  serverLabel,
  serverNamed,
  serverQuestion,
  shortId,
  unnamedLine,
  toolMissingToast,
  toolsOfServer,
} from "../../plugins/claude-code/hooks/server-choice.js";
import { serverWaitNotice, syncOnText } from "../../plugins/claude-code/hooks/doc-sync/messages.js";
import { MCP_SERVER } from "./command.js";

const STAGING = "8db9c29f-471d-49b4-b11a-615345b7899d";
const PROD = "1c2d4e5f-0000-4000-8000-000000000001";
const tools = (...servers: string[]) =>
  servers.flatMap((s) => ["list_runs", "list_agents", "get_run"].map((t) => `mcp__${s}__${t}`));
const NAMES = new Map([
  [STAGING, "wardby-staging"],
  [PROD, "wardby"],
]);

describe("which servers the plugin finds and uses", () => {
  it("finds a server only with all three of the pane's tools, by its tool-name spelling", () => {
    expect(compatibleServers([...tools(STAGING, "claude_ai_Wardby"), "mcp__x__list_runs", "Bash"])).toEqual(
      [STAGING, "claude_ai_Wardby"].sort((a, b) => a.localeCompare(b)),
    );
  });

  it("with no folder choice: a set option, else the only server connected, else wardby-mcp, else wardby (R14)", () => {
    expect(defaultServer(` ${STAGING} `, tools("wardby-mcp"))).toBe(STAGING);
    expect(defaultServer(undefined, tools(STAGING))).toBe(STAGING);
    expect(defaultServer("wardby-mcp", tools(STAGING))).toBe(STAGING);
    expect(defaultServer(undefined, tools("wardby-mcp", "wardby"))).toBe("wardby-mcp");
    expect(defaultServer("wardby-mcp", ["mcp__wardby-mcp__add_to_set"])).toBe("wardby-mcp");
    expect(defaultServer(undefined, tools("wardby", STAGING))).toBe("wardby");
    expect(defaultServer("", [])).toBe("wardby");
  });

  it("counts a server's tools without the plugin's own, which Claude Code lists under the name wardby", () => {
    const own = ["mcp__wardby__wardby_sync_settings", "mcp__wardby__wardby_choose_server"];
    expect(toolsOfServer([...own, ...tools(STAGING)], "wardby")).toEqual([]);
    expect(toolsOfServer([...own, ...tools("wardby")], "wardby")).toEqual(tools("wardby"));
    expect(toolsOfServer([...own, ...tools(STAGING)], STAGING)).toEqual(tools(STAGING));
  });

  it("keeps folder choices under the option's value; an unset option matches any default name (R11)", () => {
    expect(optionSetting(undefined)).toBe("wardby-mcp");
    expect(optionSetting(" wardby-stage ")).toBe("wardby-stage");
    expect(isSameSetting("wardby", "wardby-mcp")).toBe(true);
    expect(isSameSetting("wardby-mcp", "wardby-mcp")).toBe(true);
    expect(isSameSetting("wardby", "wardby-stage")).toBe(false);
    expect(isSameSetting("wardby-old", "wardby-mcp")).toBe(false);
  });

  it("gives the command that makes a server every folder's default only for a plain name (R16)", () => {
    expect(defaultCommand(STAGING)).toBe(
      `echo '{"server":"${STAGING}"}' | claude plugin configure wardby@wardby --values-stdin`,
    );
    for (const odd of ["a'b", 'x"y', "x;rm -rf ~", "$(id)", "_lead", "", "a b"]) expect(defaultCommand(odd)).toBeNull();
    expect(defaultCommandLine("a'b")).toBe("");
    expect(defaultCommandLine("wardby-mcp")).toContain("then /reload-plugins");
  });

  it("matches the name the installer registers", () => {
    expect(defaultServer(undefined, tools(MCP_SERVER))).toBe(MCP_SERVER);
  });
});

describe("how a server is named", () => {
  it("shows Claude's name beside a short id, or the short id (a name) alone", () => {
    expect(shortId(STAGING)).toBe("8db9c29f");
    expect(shortId("wardby-mcp")).toBe("wardby-mcp");
    expect(serverLabel(STAGING, NAMES)).toBe("wardby-staging (8db9c29f)");
    expect(serverLabel(STAGING, new Map())).toBe("connector 8db9c29f");
    expect(serverLabel("wardby", new Map([["wardby", "wardby"]]))).toBe("wardby");
  });

  it("keeps a name to one short line, and reads only a stored name", () => {
    expect(cleanName("  staging\n\tconnector ")).toBe("staging connector");
    expect(cleanName("x".repeat(60))).toHaveLength(40);
    expect(cleanName("\u0007")).toBeNull();
    expect(cleanName(3)).toBeNull();
    expect(readName({ name: "wardby-staging", at: 1 })).toBe("wardby-staging");
    expect(readName("wardby-staging")).toBeNull();
  });

  it("reads a typed answer by name, spelling, label, Claude's name or short id; an ambiguous one is none", () => {
    const found = [STAGING, PROD, "claude_ai_Wardby"];
    expect(serverNamed("8DB9C29F", found, NAMES)).toBe(STAGING);
    expect(serverNamed("wardby-staging", found, NAMES)).toBe(STAGING);
    expect(serverNamed("wardby (1c2d4e5f)", found, NAMES)).toBe(PROD);
    expect(serverNamed("claude.ai Wardby", found, NAMES)).toBeNull();
    expect(serverNamed("claude_ai_Wardby", found, NAMES)).toBe("claude_ai_Wardby");
    expect(
      serverNamed(
        "wardby",
        found,
        new Map([
          [STAGING, "wardby"],
          [PROD, "wardby"],
        ]),
      ),
    ).toBeNull();
    expect(serverNamed("", found, NAMES)).toBeNull();
  });
});

describe("the server question", () => {
  it("puts the suggestion first, named servers before the rest, Keep last; at most four", () => {
    const q = serverQuestion({
      found: ["a1b2c3d4-0000-4000-8000-000000000009", PROD, STAGING, "f9e8d7c6-0000-4000-8000-000000000008"],
      names: NAMES,
      first: STAGING,
      note: "Claude's suggestion",
      keep: { server: "wardby-mcp", isFound: false, isSuggested: false },
    });
    expect(q.options).toEqual([
      "wardby-staging (8db9c29f) — Claude's suggestion",
      "wardby (1c2d4e5f)",
      "connector a1b2c3d4",
      "Keep wardby-mcp (not connected)",
    ]);
    expect(q.picks.get("wardby (1c2d4e5f)")).toBe(PROD);
    expect(q.picks.get("Keep wardby-mcp (not connected)")).toBe("keep");
    expect(q.extras).toEqual(["f9e8d7c6-0000-4000-8000-000000000008"]);
    expect(extrasLine(q.extras, NAMES)).toBe(" Also connected (type one under Other): connector f9e8d7c6.");
    expect(unnamedLine(q.extras, NAMES)).toContain("A connector shows by its id");
    expect(unnamedLine([STAGING, PROD], NAMES)).toBe("");
  });

  it("offers the kept server only as Keep, marked when Claude suggested it", () => {
    const q = serverQuestion({
      found: [STAGING, PROD],
      names: NAMES,
      first: PROD,
      note: "Claude's suggestion",
      keep: { server: PROD, isFound: true, isSuggested: true },
    });
    expect(q.options).toEqual(["wardby-staging (8db9c29f)", "Keep wardby (1c2d4e5f) (Claude's suggestion)"]);
  });
});

describe("what the person and Claude are told", () => {
  it("names the other servers when one is missing, in the same words in the pane and in sync", () => {
    expect(otherServersHint([], NAMES)).toBeNull();
    const hint = otherServersHint([STAGING], NAMES, ", or press s");
    expect(hint).toBe(
      "Other Wardby servers are connected: wardby-staging (8db9c29f). Ask Claude to choose your Wardby server, or press s.",
    );
    expect(serverWaitNotice("wardby (1c2d4e5f)", otherServersHint([STAGING], NAMES))).toBe(
      "wardby: Markdown sync: the Wardby server wardby (1c2d4e5f) isn't connected, so files in its document sets wait and sync once it is. A set stays on the server it was made on. Other Wardby servers are connected: wardby-staging (8db9c29f). Ask Claude to choose your Wardby server.",
    );
  });

  it("names the server clash, and shows any other refusal in the engine's words", () => {
    expect(toolMissingToast('already has an MCP server named "wardby"', "choose the Wardby server", "x")).toContain(
      "Rename it to wardby-mcp",
    );
    expect(toolMissingToast("off", "choose the Wardby server", "Set it in /config (wardby).")).toBe(
      "Wardby: Claude can't choose the Wardby server in this session (off). Set it in /config (wardby).",
    );
  });

  it("says where new sets go once sync is on", () => {
    expect(syncOnText({ owner: "you", writerAgent: null, problems: [], server: "wardby-mcp" })).toContain(
      "New sets go to the Wardby server wardby-mcp.",
    );
  });
});
