import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildMarketplace,
  chosenServers,
  commandOutputs,
  contentHash,
  deepLink,
  projectFiles,
  PROMPT,
  transcriptDir,
} from "./plugin-desktop-check.mjs";

function fakePlugin() {
  const dir = mkdtempSync(join(tmpdir(), "desk-test-"));
  mkdirSync(join(dir, ".claude-plugin/types"), { recursive: true });
  mkdirSync(join(dir, "hooks"));
  mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, ".claude-plugin/plugin.json"), JSON.stringify({ name: "wardby", version: "1.2.3" }));
  writeFileSync(join(dir, ".claude-plugin/types/generated.d.ts"), "x");
  writeFileSync(join(dir, "hooks/register.tsx"), "one");
  writeFileSync(join(dir, "tests/a.test.tsx"), "t");
  return dir;
}

describe("plugin desktop check", () => {
  it("builds a link that carries the folder and the prompt, escaped, and no q without one", () => {
    const link = new URL(deepLink("/tmp/a b/c", "write & say done"));
    expect(link.protocol).toBe("claude:");
    expect(link.host).toBe("code");
    expect(link.pathname).toBe("/new");
    expect(link.searchParams.get("folder")).toBe("/tmp/a b/c");
    expect(link.searchParams.get("q")).toBe("write & say done");
    expect(new URL(deepLink("/tmp/x")).searchParams.has("q")).toBe(false);
    expect(PROMPT).toContain(".agents/artifacts/desktop-check/plan.md");
  });

  it("names a plugin copy by what it holds: a changed file changes the hash, generated files and tests do not", () => {
    const dir = fakePlugin();
    const first = contentHash(dir);
    writeFileSync(join(dir, "tests/a.test.tsx"), "changed");
    writeFileSync(join(dir, ".claude-plugin/types/generated.d.ts"), "changed");
    expect(contentHash(dir)).toBe(first);
    writeFileSync(join(dir, "hooks/register.tsx"), "two");
    expect(contentHash(dir)).not.toBe(first);
  });

  it("copies the plugin into a marketplace under a version made from the hash, without tests or generated files", () => {
    const plugin = fakePlugin();
    const out = mkdtempSync(join(tmpdir(), "desk-market-"));
    const market = buildMarketplace(out, plugin);
    expect(market.name).toBe(`wardby-dev-${contentHash(plugin)}`);
    expect(market.version).toBe(`1.2.3-dev.${contentHash(plugin)}`);
    expect(JSON.parse(readFileSync(join(out, ".claude-plugin/marketplace.json"), "utf8")).plugins[0].name).toBe(
      "wardby",
    );
    expect(JSON.parse(readFileSync(join(out, "plugin/.claude-plugin/plugin.json"), "utf8")).version).toBe(
      market.version,
    );
    expect(readFileSync(join(out, "plugin/hooks/register.tsx"), "utf8")).toBe("one");
    expect(() => readFileSync(join(out, "plugin/tests/a.test.tsx"))).toThrow();
    // The copy hashes the same as the source, which is how the check proves the app loaded this checkout.
    expect(contentHash(join(out, "plugin"))).toBe(market.hash);
  });

  it("enables the copy and turns the installed plugin off; a server only when there is a database", () => {
    const withDb = projectFiles({
      marketplace: "m",
      marketplacePath: "/m",
      databaseUrl: "postgresql://x/y",
      root: "/repo",
    });
    const settings = JSON.parse(withDb[".claude/settings.json"]);
    expect(settings.enabledPlugins).toEqual({ "wardby@m": true, "wardby@wardby": false });
    expect(settings.extraKnownMarketplaces.m.source).toEqual({ source: "directory", path: "/m" });
    const mcp = JSON.parse(withDb[".mcp.json"]);
    expect(mcp.mcpServers["wardby-mcp"].args).toContain("/repo/src/wardby-bin.ts");
    expect(mcp.mcpServers["wardby-mcp"].env.DATABASE_URL).toBe("postgresql://x/y");
    expect(projectFiles({ marketplace: "m", marketplacePath: "/m" })).not.toHaveProperty([".mcp.json"]);
  });

  it("finds a transcript by the folder's path, and reads what slash commands printed", () => {
    expect(transcriptDir("/private/var/f.o/T/wardby-desktop-check-4AS3xG", "/h")).toBe(
      "/h/projects/-private-var-f-o-T-wardby-desktop-check-4AS3xG",
    );
    const jsonl = [
      JSON.stringify({
        type: "user",
        message: { role: "user", content: "<local-command-stdout>no</local-command-stdout>" },
      }),
      JSON.stringify({
        type: "system",
        subtype: "local_command",
        content: "<local-command-stdout>wardby: Markdown sync is on.</local-command-stdout>",
      }),
      "not json local-command-stdout",
    ].join("\n");
    expect(commandOutputs(jsonl)).toEqual(["wardby: Markdown sync is on."]);
  });

  it("finds the server a person chose, named with its short id", () => {
    const line = JSON.stringify({
      message: {
        content: [
          {
            type: "tool_result",
            content: [
              { type: "text", text: "The person chose wardby-staging (8db9c29f) (8db9c29f-471d) as the Wardby server" },
            ],
          },
        ],
      },
    });
    expect(chosenServers(`${line}\nnot json`)).toEqual(["wardby-staging (8db9c29f)"]);
  });
});
