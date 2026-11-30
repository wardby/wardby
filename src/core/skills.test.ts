import { describe, expect, it } from "vitest";
import { assertSkillName, fetchSkills, parseSkillSource, registeredSkillFiles, SkillError } from "./skills.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const source = { owner: "acme", repo: "skills", sha: SHA };

interface Entry {
  path: string;
  size?: number;
  mode?: string;
  content?: string | Uint8Array;
}

/** A fetch stub for the GitHub tree API and raw content, keyed by URL. */
function githubStub(entries: Entry[], options: { treeStatus?: number; truncated?: boolean } = {}): typeof fetch {
  return async (input: Parameters<typeof fetch>[0]) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith("https://api.github.com/repos/acme/skills/git/trees/")) {
      if (options.treeStatus && options.treeStatus !== 200) return new Response("no", { status: options.treeStatus });
      const tree = entries.map((e) => ({
        path: e.path,
        type: "blob",
        mode: e.mode ?? "100644",
        size: e.size ?? (typeof e.content === "string" ? Buffer.byteLength(e.content) : (e.content?.length ?? 0)),
      }));
      return Response.json({ tree, truncated: options.truncated ?? false });
    }
    const prefix = `https://raw.githubusercontent.com/acme/skills/${SHA}/`;
    if (url.startsWith(prefix)) {
      const entry = entries.find((e) => e.path === url.slice(prefix.length));
      if (!entry) return new Response("missing", { status: 404 });
      return new Response(new Blob([entry.content ?? ""]));
    }
    throw new Error(`unexpected url ${url}`);
  };
}

async function codeOf(promise: Promise<unknown> | (() => unknown)): Promise<string> {
  try {
    await (typeof promise === "function" ? promise() : promise);
  } catch (error) {
    if (error instanceof SkillError) return error.code;
    throw error;
  }
  return "no error";
}

describe("assertSkillName", () => {
  it("accepts lower-case letters, digits, _ and -", () => {
    expect(() => assertSkillName("okf-skills_2")).not.toThrow();
  });

  it.each(["Bad Name", "", "UPPER", "a".repeat(33), "dot.name", "../x"])("refuses %j", async (name) => {
    expect(await codeOf(() => assertSkillName(name))).toBe("invalid_name");
  });
});

describe("parseSkillSource", () => {
  it("accepts a github.com repository URL and a 40-hex sha", () => {
    expect(parseSkillSource("https://github.com/acme/skills", SHA)).toEqual(source);
    expect(parseSkillSource("https://github.com/acme/skills.git", SHA)).toEqual(source);
  });

  it.each([
    ["http://github.com/acme/skills", SHA],
    ["https://gitlab.com/acme/skills", SHA],
    ["https://github.com/acme", SHA],
    ["https://github.com/acme/skills/tree/main", SHA],
    ["https://user@github.com/acme/skills", SHA],
    ["https://github.com/acme/skills?x=1", SHA],
    ["https://github.com/acme/skills", "main"],
    ["https://github.com/acme/skills", SHA.slice(0, 7)],
    ["https://github.com/acme/skills", SHA.toUpperCase()],
  ])("refuses %s @ %s", async (url, sha) => {
    expect(await codeOf(() => parseSkillSource(url, sha))).toBe("invalid_source");
  });
});

describe("fetchSkills", () => {
  it("returns every skills/<dir>/SKILL.md and .claude/skills/<dir>/SKILL.md", async () => {
    const fetchImpl = githubStub([
      { path: "skills/okf/SKILL.md", content: "# okf" },
      { path: ".claude/skills/validate/SKILL.md", content: "# validate" },
      { path: "skills/okf/scripts/run.py", content: "print()" },
      { path: "README.md", content: "readme" },
    ]);
    expect(await fetchSkills(source, fetchImpl)).toEqual([
      { name: "okf", content: "# okf" },
      { name: "validate", content: "# validate" },
    ]);
  });

  it("refuses a source with no SKILL.md", async () => {
    expect(await codeOf(fetchSkills(source, githubStub([{ path: "README.md", content: "x" }])))).toBe("no_skills");
  });

  it("refuses a skill file over 64 KiB", async () => {
    const big = "a".repeat(64 * 1024 + 1);
    expect(await codeOf(fetchSkills(source, githubStub([{ path: "skills/a/SKILL.md", content: big }])))).toBe(
      "too_large",
    );
  });

  it("refuses a set over 256 KiB in total", async () => {
    const part = "a".repeat(60 * 1024);
    const entries = ["a", "b", "c", "d", "e"].map((n) => ({ path: `skills/${n}/SKILL.md`, content: part }));
    expect(await codeOf(fetchSkills(source, githubStub(entries)))).toBe("too_large");
  });

  it("refuses more than 50 skills", async () => {
    const entries = Array.from({ length: 51 }, (_, i) => ({ path: `skills/s${i}/SKILL.md`, content: "x" }));
    expect(await codeOf(fetchSkills(source, githubStub(entries)))).toBe("too_large");
  });

  it("refuses a truncated tree", async () => {
    const stub = githubStub([{ path: "skills/a/SKILL.md", content: "x" }], { truncated: true });
    expect(await codeOf(fetchSkills(source, stub))).toBe("too_large");
  });

  it("refuses a symlink", async () => {
    const stub = githubStub([{ path: "skills/a/SKILL.md", content: "x", mode: "120000" }]);
    expect(await codeOf(fetchSkills(source, stub))).toBe("invalid_file");
  });

  it("refuses non-UTF-8 content", async () => {
    const stub = githubStub([{ path: "skills/a/SKILL.md", content: new Uint8Array([0xff, 0xfe, 0xfd]) }]);
    expect(await codeOf(fetchSkills(source, stub))).toBe("invalid_file");
  });

  it("refuses a skill directory whose name is not a valid skill name", async () => {
    const stub = githubStub([{ path: "skills/Bad Dir/SKILL.md", content: "x" }]);
    expect(await codeOf(fetchSkills(source, stub))).toBe("invalid_file");
  });

  it("refuses the same directory name under both roots", async () => {
    const stub = githubStub([
      { path: "skills/a/SKILL.md", content: "x" },
      { path: ".claude/skills/a/SKILL.md", content: "y" },
    ]);
    expect(await codeOf(fetchSkills(source, stub))).toBe("invalid_file");
  });

  it("reports an unreachable commit", async () => {
    expect(await codeOf(fetchSkills(source, githubStub([], { treeStatus: 404 })))).toBe("unreachable");
  });

  it("reports a network failure as unreachable", async () => {
    const failing = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(await codeOf(fetchSkills(source, failing))).toBe("unreachable");
  });
});

describe("registeredSkillFiles", () => {
  const skill = (name: string, dirs: string[]) => ({
    name,
    files: dirs.map((dir) => ({ name: dir, content: `# ${dir}` })),
  });

  it("prefixes each chosen skill directory with the registered name", () => {
    expect(
      registeredSkillFiles([{ skill: skill("okf", ["okf", "validate"]), skillNames: ["validate", "okf"] }]),
    ).toEqual([
      { path: ".claude/skills/okf-okf/SKILL.md", content: "# okf" },
      { path: ".claude/skills/okf-validate/SKILL.md", content: "# validate" },
    ]);
  });

  it("loads only the names the attachment chose", () => {
    expect(registeredSkillFiles([{ skill: skill("okf", ["okf", "validate"]), skillNames: ["validate"] }])).toEqual([
      { path: ".claude/skills/okf-validate/SKILL.md", content: "# validate" },
    ]);
  });

  it("drops a chosen name the source no longer holds and returns nothing for no attachments", () => {
    expect(registeredSkillFiles([{ skill: skill("okf", ["okf"]), skillNames: ["gone"] }])).toEqual([]);
    expect(registeredSkillFiles([])).toEqual([]);
  });

  it("keeps attachment order and de-duplicates a repeated path", () => {
    const files = registeredSkillFiles([
      { skill: skill("a", ["x"]), skillNames: ["x"] },
      { skill: skill("a", ["x"]), skillNames: ["x"] },
      { skill: skill("b", ["x"]), skillNames: ["x"] },
    ]);
    expect(files.map((f) => f.path)).toEqual([".claude/skills/a-x/SKILL.md", ".claude/skills/b-x/SKILL.md"]);
  });
});
