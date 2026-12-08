import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import semver from "semver";
import { buildHelpCatalog, HELP_GROUPS } from "./catalog.js";
import { searchHelp } from "./search.js";
import { SERVICE_REFUSAL_CODES, SERVICE_UNREADY_CATEGORY } from "../coding/services/wording.js";
import { PROTECTED_PATH_CATEGORY } from "../coding/protected-path-wording.js";
import { MERGE_CONFLICT_CATEGORY, TARGET_MERGE_CATEGORY } from "../coding/merge-wording.js";

const roots: string[] = [];

async function corpus(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "wardby-help-"));
  roots.push(root);
  await Promise.all(
    Object.entries(files).map(async ([path, content]) => {
      const target = join(root, path);
      await mkdir(join(target, ".."), { recursive: true });
      await writeFile(target, content, "utf8");
    }),
  );
  return root;
}

function page(fields = "", body = "# Heading\n\nUseful text.\n"): string {
  return `---\nid: getting-started\ntitle: Getting started\nsummary: Start Wardby safely.\naudience: operator\ntags: [setup, operator]\nappliesTo: >=0.2.1\n${fields}---\n${body}`;
}

function versionedPage(id: string, appliesTo: string, body = `# ${id}\n`): string {
  return `---\nid: ${id}\ntitle: ${id}\nsummary: ${id} help.\naudience: operator\ntags: [setup]\nappliesTo: ${appliesTo}\n---\n${body}`;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("buildHelpCatalog", () => {
  it("builds a stable catalog with searchable text and headings", async () => {
    const root = await corpus({
      "getting-started.md": page(
        "",
        "# Start here\n\nRun [the guide](#start-here).\n\n`wardby doctor` verifies the setup.\n",
      ),
    });

    await expect(buildHelpCatalog(root)).resolves.toEqual({
      schemaVersion: 1,
      pages: [
        expect.objectContaining({
          id: "getting-started",
          sourcePath: "getting-started.md",
          headings: [{ level: 1, text: "Start here", slug: "start-here" }],
          plainText: "Start here Run the guide. wardby doctor verifies the setup.",
        }),
      ],
    });
  });

  it("an optional group names the help index's heading for the article (#721 e4)", async () => {
    const root = await corpus({ "getting-started.md": page('group: "Getting started"\n') });
    const [grouped] = (await buildHelpCatalog(root)).pages;
    expect(grouped.group).toBe("Getting started");
    const plain = await corpus({ "getting-started.md": page() });
    expect((await buildHelpCatalog(plain)).pages[0]).not.toHaveProperty("group");
  });

  it("rejects duplicate ids and invalid internal links", async () => {
    const duplicate = await corpus({ "a.md": page(), "b.md": page("", "# Another\n") });
    await expect(buildHelpCatalog(duplicate)).rejects.toThrow('duplicate page id "getting-started"');

    const badLink = await corpus({ "getting-started.md": page("", "# Heading\n\n[Missing](missing.md)\n") });
    await expect(buildHelpCatalog(badLink)).rejects.toThrow('unknown help link "missing.md"');
  });

  it("rejects unknown metadata and missing required fields", async () => {
    const unknownField = await corpus({ "getting-started.md": page("owner: platform\n") });
    await expect(buildHelpCatalog(unknownField)).rejects.toThrow('unknown frontmatter field "owner"');

    const missingField = await corpus({
      "getting-started.md":
        "---\nid: getting-started\ntitle: Getting started\nsummary: Start Wardby safely.\naudience: operator\ntags: [setup]\n---\n# Heading\n",
    });
    await expect(buildHelpCatalog(missingField)).rejects.toThrow('missing frontmatter field "appliesTo"');
  });

  it("reads tags in the inline form and in the multi-line form Prettier wraps a long list into", async () => {
    const wrapped = (tags: string) =>
      `---\nid: getting-started\ntitle: Getting started\nsummary: Start Wardby safely.\naudience: operator\n${tags}\nappliesTo: ">=0.2.1"\n---\n# Heading\n`;
    const root = await corpus({
      "getting-started.md": wrapped("tags:\n  [\n    setup,\n    comment trigger,\n    merge,\n  ]"),
    });
    const [p] = (await buildHelpCatalog(root)).pages;
    expect(p.tags).toEqual(["setup", "comment trigger", "merge"]);
    expect(p.appliesTo).toBe(">=0.2.1");

    // Still one list: an unclosed list, a list with nothing in it, or a stray indented line is refused.
    for (const bad of ["tags:\n  [\n    setup,", "tags:\n  [\n  ]", "tags: [setup]\n  [\n    merge,\n  ]"]) {
      const broken = await corpus({ "getting-started.md": wrapped(bad) });
      await expect(buildHelpCatalog(broken)).rejects.toThrow(/frontmatter|tags/);
    }
  });

  it.each(["pins", "comment trigger", "merge comment threads"])(
    "finds the comment threads and agents article for %s",
    async (query) => {
      const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
      expect(
        searchHelp(catalog, query)
          .slice(0, 5)
          .map((r) => r.page.id),
      ).toContain("comment-threads-and-agents");
    },
  );

  it("includes only articles available in the target release and normalizes quoted versions", async () => {
    const root = await corpus({
      "current.md": versionedPage("current", ">=0.5.3"),
      "future.md": versionedPage("future", '">=0.6.0"'),
    });

    const current = await buildHelpCatalog(root, "0.5.3");
    expect(current.pages.map((entry) => entry.id)).toEqual(["current"]);
    expect((await buildHelpCatalog(root, "0.6.0")).pages.map((entry) => entry.id)).toEqual(["current", "future"]);
    expect((await buildHelpCatalog(root, "0.6.0")).pages[1].appliesTo).toBe(">=0.6.0");
  });

  it.each(["help://future", "future.md"])(
    "rejects a current article linking to future help through %s",
    async (href) => {
      const root = await corpus({
        "current.md": versionedPage("current", ">=0.5.3", `# current\n\n[Future](${href})\n`),
        "future.md": versionedPage("future", ">=0.6.0"),
      });

      await expect(buildHelpCatalog(root, "0.5.3")).rejects.toThrow(`help link "${href}" requires >=0.6.0`);
      await expect(buildHelpCatalog(root, "0.6.0")).resolves.toHaveProperty("pages", expect.any(Array));
    },
  );

  it("rejects invalid release metadata and target versions", async () => {
    const root = await corpus({ "current.md": versionedPage("current", ">=soon") });
    await expect(buildHelpCatalog(root)).rejects.toThrow("appliesTo must be a minimum release");
    await expect(buildHelpCatalog(root, "latest")).rejects.toThrow('Invalid help release version "latest"');
  });

  it("has no article id with an underscore, so findHelpPage can read underscores as hyphens", async () => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    expect(catalog.pages.map((entry) => entry.id).filter((id) => id.includes("_"))).toEqual([]);
  });

  it("finds the wardby_owner role and the owner:all scope in the checked-in corpus", async () => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    for (const query of ["wardby_owner", "owner:all"]) {
      expect(searchHelp(catalog, query).map((r) => r.page.id)).toContain("identity-and-access");
    }
  });

  it("builds the checked-in corpus with a page for coding services and each of their errors", async () => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    const ids = new Set(catalog.pages.map((entry) => entry.id));

    expect(ids).toContain("coding-services");
    for (const code of [
      ...SERVICE_REFUSAL_CODES,
      SERVICE_UNREADY_CATEGORY,
      PROTECTED_PATH_CATEGORY,
      MERGE_CONFLICT_CATEGORY,
      TARGET_MERGE_CATEGORY,
    ]) {
      const id = `errors/${code.replaceAll("_", "-")}`;
      expect(ids, id).toContain(id);
      expect(catalog.pages.find((entry) => entry.id === id)?.markdown).toContain(`\`${code}`);
    }
  });

  it("builds a release-compatible catalog from the checked-in corpus", async () => {
    const version = (
      JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }
    ).version;
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)), version);
    expect(catalog.pages.length).toBeGreaterThan(0);
    expect(catalog.pages.every((entry) => semver.satisfies(version, entry.appliesTo))).toBe(true);
  });

  it.each(["mcp", "mcp server", "attach_mcp_server", "register_mcp_server"])(
    "ranks the remote MCP servers article first for %s",
    async (query) => {
      const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
      expect(searchHelp(catalog, query)[0]?.page.id).toBe("mcp-servers");
    },
  );

  it("ranks the MCP client article in the top 3 for 'mcp client'", async () => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    expect(
      searchHelp(catalog, "mcp client")
        .slice(0, 3)
        .map((r) => r.page.id),
    ).toContain("mcp-access");
  });

  it.each([
    "mcp_server_unreachable",
    "mcp_server_auth_failed",
    "mcp_server_credentials_unavailable",
    "mcp_server_error",
    "mcp_tool_not_allowed",
    "mcp_tool_removed",
    "mcp_call_timeout",
    "mcp_servers_off",
    "mcp_call_limit",
    "mcp_unavailable",
  ])("ranks the article for %s first", async (code) => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    expect(searchHelp(catalog, code)[0]?.page.id).toBe(`errors/${code.replaceAll("_", "-")}`);
  });

  it("ranks the MCP servers article first for coding agent MCP queries", async () => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    for (const query of ["coding agent mcp", "readOnlyHint codex", "codex mcp tools", "mcp server"]) {
      expect(searchHelp(catalog, query)[0]?.page.id, query).toBe("mcp-servers");
    }
  });

  it("ranks the pin-load failure article first for its run error code", async () => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    for (const query of ["coding_failure_mcp_pins_unavailable", "coding_mcp_pins_unavailable"]) {
      expect(searchHelp(catalog, query)[0]?.page.id, query).toBe("errors/coding-mcp-pins-unavailable");
    }
  });

  it("ranks the gateway-wake failure article first for its run error code", async () => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    for (const query of ["coding_failure_mcp_gateway_unavailable", "coding_mcp_gateway_unavailable"]) {
      expect(searchHelp(catalog, query)[0]?.page.id, query).toBe("errors/coding-mcp-gateway-unavailable");
    }
  });

  it("ranks the MCP-unreachable article first for its run error code and the obvious query (#710)", async () => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    for (const query of ["coding_failure_mcp_unreachable", "coding_mcp_unreachable", "wardby_mcp not connected"]) {
      expect(searchHelp(catalog, query)[0]?.page.id, query).toBe("errors/coding-mcp-unreachable");
    }
  });

  it("leaves invalid_arguments (shared by many built-in tools) out of the MCP error articles", async () => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    for (const page of catalog.pages.filter((entry) => entry.id.startsWith("errors/mcp-"))) {
      expect(page.markdown, page.id).not.toMatch(/invalid_arguments\b/);
    }
  });

  it("has a page for each MCP server error code", async () => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    for (const code of [
      "mcp_server_unreachable",
      "mcp_server_auth_failed",
      "mcp_server_credentials_unavailable",
      "mcp_server_error",
      "mcp_tool_not_allowed",
      "mcp_tool_removed",
      "mcp_call_timeout",
      "mcp_servers_off",
      "mcp_call_limit",
      "mcp_unavailable",
    ]) {
      const id = `errors/${code.replaceAll("_", "-")}`;
      expect(catalog.pages.find((entry) => entry.id === id)?.markdown, id).toContain(`\`${code}`);
    }
  });

  it.each([
    "get_run_steps",
    "run steps",
    "WARDBY_RUN_STEPS",
    "RUN_STEP_RETENTION_DAYS",
    "lastStep",
    "what is my run doing",
    "coding run steps",
    "codex run steps",
    "claude code run steps",
    "viewer step event",
    "WARDBY_RUN_STEPS_LISTEN",
    "WARDBY_RUN_STEPS_URL",
  ])("ranks the run steps article first for %s", async (query) => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    expect(searchHelp(catalog, query)[0]?.page.id).toBe("run-steps");
  });

  it.each([
    "join_run",
    "send_to_run",
    "leave_run",
    "join a run",
    "talk to a running agent",
    "interrupt a run",
    "wardby join",
    "join from a terminal",
    "join native agent",
    "join a native agent run",
  ])("finds the join article for %s", async (query) => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    expect(
      searchHelp(catalog, query)
        .slice(0, 3)
        .map((r) => r.page.id),
    ).toContain("join-runs");
  });

  it.each([
    ["mcp app", "documents-in-claude"],
    ["claude card", "documents-in-claude"],
    ["get_document card", "documents-in-claude"],
    ["publish merge", "design-boards-format"],
  ])("finds the MCP Apps card and merge articles for %s", async (query, id) => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    expect(
      searchHelp(catalog, query)
        .slice(0, 5)
        .map((r) => r.page.id),
    ).toContain(id);
  });

  it.each(["native_run_timeout", "timeoutSec native"])("finds the native run time limit for %s", async (query) => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    expect(
      searchHelp(catalog, query)
        .slice(0, 3)
        .map((r) => r.page.id),
    ).toContain("errors/native-run-timeout");
  });

  it.each(["join_not_supported", "join_unavailable", "run_not_joined", "run_not_running", "native_run_timeout"])(
    "has an error page for %s",
    async (code) => {
      const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
      const id = `errors/${code.replaceAll("_", "-")}`;
      expect(catalog.pages.find((entry) => entry.id === id)?.markdown, id).toContain(`\`${code}`);
    },
  );

  it.each(["get_run_text", "get_run_packages", "packageCount"])(
    "finds the run debugging article for %s",
    async (query) => {
      const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
      expect(
        searchHelp(catalog, query)
          .slice(0, 3)
          .map((r) => r.page.id),
      ).toContain("troubleshooting/debugging-agent-runs");
    },
  );

  it("finds the run pane article for get_run_text", async () => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    expect(
      searchHelp(catalog, "get_run_text pane")
        .slice(0, 3)
        .map((r) => r.page.id),
    ).toContain("claude-code-run-pane");
  });

  it.each(["pane steps", "recent steps pane"])("finds the run pane article for %s", async (query) => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    expect(
      searchHelp(catalog, query)
        .slice(0, 2)
        .map((r) => r.page.id),
    ).toContain("claude-code-run-pane");
  });

  it.each([
    "wait_for_review",
    "submit_for_review",
    "review_document",
    "force approve",
    "review states",
    "approved document locked",
  ])("finds the document review article for %s", async (query) => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    expect(
      searchHelp(catalog, query)
        .slice(0, 3)
        .map((r) => r.page.id),
    ).toContain("document-review");
  });

  it.each(["document_locked", "document_review_forbidden", "document_review_state_invalid"])(
    "ranks the error article for %s first",
    async (code) => {
      const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
      expect(searchHelp(catalog, code)[0]?.page.id).toBe(`errors/${code.replaceAll("_", "-")}`);
    },
  );
  it.each(["dry run", "dryRun", "publish dry run", "preview a publish"])(
    "finds the publish dry run in the board format article for %s",
    async (query) => {
      const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
      expect(
        searchHelp(catalog, query)
          .slice(0, 3)
          .map((r) => r.page.id),
      ).toContain("design-boards-format");
    },
  );
  it.each(["diff", "publish diff", "what a publish changes", "publish_version diff"])(
    "finds the publish diff article for %s",
    async (query) => {
      const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
      expect(
        searchHelp(catalog, query)
          .slice(0, 3)
          .map((r) => r.page.id),
      ).toContain("publish-diff");
    },
  );
  it("finds the outline article and the section error articles", async () => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    for (const code of ["document_section_not_found", "document_section_ambiguous"]) {
      expect(searchHelp(catalog, code)[0]?.page.id, code).toBe(`errors/${code.replaceAll("_", "-")}`);
    }
    for (const query of ["outline", "read one section", "document outline", "get_document section"]) {
      expect(
        searchHelp(catalog, query)
          .slice(0, 3)
          .map((r) => r.page.id),
        query,
      ).toContain("document-outline");
    }
  });
  it("finds publish patch mode (edits) and its error articles", async () => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    for (const code of ["edit_not_found", "edit_ambiguous"]) {
      expect(searchHelp(catalog, code)[0]?.page.id, code).toBe(`errors/${code.replaceAll("_", "-")}`);
    }
    for (const query of ["publish edits", "publish_version edits", "patch mode"]) {
      const top = searchHelp(catalog, query)
        .slice(0, 3)
        .map((r) => r.page.id);
      expect(top, query).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^(design-boards-format|errors\/edit-not-found|errors\/edit-ambiguous)$/),
        ]),
      );
    }
  });

  it("an article named in code (article `id`) is a link wherever the release allows one (#721 e7)", async () => {
    const version = (
      JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }
    ).version;
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    const byId = new Map(catalog.pages.map((p) => [p.id, p]));
    const inRelease = (appliesTo: string) => semver.satisfies(version, appliesTo);
    const shouldLink: string[] = [];
    for (const page of catalog.pages)
      for (const m of page.markdown.matchAll(/article `([a-z0-9/_-]+)`/g)) {
        const target = byId.get(m[1]);
        // A page in this release may not link one that is not (the build refuses it): that one stays in code.
        if (target && !(inRelease(page.appliesTo) && !inRelease(target.appliesTo)))
          shouldLink.push(`${page.sourcePath}: ${m[1]}`);
      }
    expect(shouldLink).toEqual([]);
  });

  it("every article outside errors/ names one of the help index's groups (#721 step B)", async () => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    const wrong = catalog.pages
      .filter((p) => !p.id.startsWith("errors/") && !(HELP_GROUPS as readonly string[]).includes(p.group ?? ""))
      .map((p) => `${p.id}: ${p.group ?? "(none)"}`);
    expect(wrong).toEqual([]);
  });

  it("help uses roles, never the test personas' names (#721 e8)", async () => {
    const catalog = await buildHelpCatalog(fileURLToPath(new URL("../../help/", import.meta.url)));
    const persona = /\b(Dana|Priya|Sam|Lee|Frank|Frankie|Marla|Charli|Angie)\b/;
    const named = catalog.pages.flatMap((p) =>
      p.markdown
        .split("\n")
        .map((line, i) => ({ line, i }))
        .filter(({ line }) => persona.test(line))
        .map(({ i, line }) => `${p.sourcePath}:${i + 1}: ${line.match(persona)![0]}`),
    );
    expect(named).toEqual([]);
  });
});
