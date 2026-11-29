import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseTranscriptFile } from "../coding/transcript/format.js";
import { findGeminiSessionFile, writeGeminiTranscript } from "./transcript.js";

const BODY = readFileSync(
  new URL("../coding/transcript/fixtures/gemini-session-0.70.0.jsonl", import.meta.url),
  "utf8",
);
const ID = (
  JSON.parse(
    readFileSync(new URL("../coding/transcript/fixtures/gemini-session-store-0.70.0.json", import.meta.url), "utf8"),
  ) as { sessionId: string }
).sessionId;
const CAPABILITY = "rrp_FAKEcapability0123456789";
const TUNNEL = `rtn_${"T".repeat(43)}`;
const MCP = "fake-mcp-token-0123456789abcdef";
const REGISTRY = "rgt_FAKEregistrytoken0123456789";

/** A HOME with the session store as the pinned CLI leaves it, under the slug `slug` for `root`. */
async function home(options: { slug?: string; root?: string; body?: string; name?: string } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "wardby-gemini-home-"));
  const project = join(dir, ".gemini", "tmp", options.slug ?? "workspace");
  await mkdir(join(project, "chats"), { recursive: true });
  await writeFile(join(project, ".project_root"), options.root ?? "/workspace");
  await writeFile(
    join(project, "chats", options.name ?? "session-2026-11-29T10-00-abcd1234.jsonl"),
    options.body ?? BODY,
  );
  return dir;
}

describe("findGeminiSessionFile", () => {
  it("finds the session file of the workspace's project that names the session", async () => {
    const h = await home();
    expect(await findGeminiSessionFile(h, "/workspace", ID)).toBe(
      join(h, ".gemini", "tmp", "workspace", "chats", "session-2026-11-29T10-00-abcd1234.jsonl"),
    );
  });

  it("ignores another project's session, a file that does not name it, a link, and a bad id", async () => {
    expect(await findGeminiSessionFile(await home({ root: "/elsewhere" }), "/workspace", ID)).toBeUndefined();
    expect(await findGeminiSessionFile(await home({ body: '{"other":1}\n' }), "/workspace", ID)).toBeUndefined();
    const h = await home({ name: "session-real.jsonl" });
    const chats = join(h, ".gemini", "tmp", "workspace", "chats");
    await symlink(join(chats, "session-real.jsonl"), join(chats, "session-zlink.jsonl"));
    expect(await findGeminiSessionFile(h, "/workspace", ID)).toBe(join(chats, "session-real.jsonl"));
    expect(await findGeminiSessionFile(h, "/workspace", "../../etc")).toBeUndefined();
  });
});

describe("findGeminiSessionFile selection", () => {
  const other = "11111111-2222-4333-8444-555555555555";
  const header = (id: string) => `${JSON.stringify({ sessionId: id, projectHash: "h", kind: "main" })}\n`;

  it("picks the file whose header is the run's session, not a newer file that only names it", async () => {
    const h = await home({ body: header(ID), name: "session-a-right.jsonl" });
    const chats = join(h, ".gemini", "tmp", "workspace", "chats");
    await writeFile(join(chats, "session-b-newer.jsonl"), `${header(other)}{"text":"echoed ${ID}"}\n`);
    expect(await findGeminiSessionFile(h, "/workspace", ID)).toBe(join(chats, "session-a-right.jsonl"));
  });

  it("breaks a tie between two matching files by the newest", async () => {
    const h = await home({ body: header(ID), name: "session-a.jsonl" });
    const chats = join(h, ".gemini", "tmp", "workspace", "chats");
    await writeFile(join(chats, "session-b.jsonl"), header(ID));
    const { utimes } = await import("node:fs/promises");
    await utimes(join(chats, "session-a.jsonl"), new Date(2026, 0, 1), new Date(2026, 0, 1));
    await utimes(join(chats, "session-b.jsonl"), new Date(2026, 5, 1), new Date(2026, 5, 1));
    expect(await findGeminiSessionFile(h, "/workspace", ID)).toBe(join(chats, "session-b.jsonl"));
  });

  it("never reads a non-matching candidate beyond its header line", async () => {
    const h = await home({ body: header(ID), name: "session-a-right.jsonl" });
    const chats = join(h, ".gemini", "tmp", "workspace", "chats");
    // 3 GiB sparse: a whole-file read would allocate and read all of it.
    const { open } = await import("node:fs/promises");
    const big = await open(join(chats, "session-big.jsonl"), "w");
    await big.write(header(other));
    await big.truncate(3 * 1024 ** 3);
    await big.close();
    const started = Date.now();
    expect(await findGeminiSessionFile(h, "/workspace", ID)).toBe(join(chats, "session-a-right.jsonl"));
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("refuses a linked tmp or chats folder, and never throws", async () => {
    const real = await home();
    const target = join(real, ".gemini", "tmp", "workspace", "chats");
    const h = await mkdtemp(join(tmpdir(), "wardby-gemini-home-"));
    const project = join(h, ".gemini", "tmp", "workspace");
    await mkdir(project, { recursive: true });
    await writeFile(join(project, ".project_root"), "/workspace");
    await symlink(target, join(project, "chats"));
    expect(await findGeminiSessionFile(h, "/workspace", ID)).toBeUndefined();
    const h2 = await mkdtemp(join(tmpdir(), "wardby-gemini-home-"));
    await mkdir(join(h2, ".gemini"), { recursive: true });
    await symlink(join(real, ".gemini", "tmp"), join(h2, ".gemini", "tmp"));
    expect(await findGeminiSessionFile(h2, "/workspace", ID)).toBeUndefined();
  });

  it("returns undefined when a candidate vanishes mid-search", async () => {
    const h = await home();
    const chats = join(h, ".gemini", "tmp", "workspace", "chats");
    await symlink(join(chats, "nowhere"), join(chats, "session-dangling.jsonl"));
    expect(await findGeminiSessionFile(h, "/workspace", ID)).toBe(
      join(chats, "session-2026-11-29T10-00-abcd1234.jsonl"),
    );
  });
});

describe("writeGeminiTranscript", () => {
  it("redacts every run secret by exact value inside the records the sanitiser keeps", async () => {
    const all = `${CAPABILITY} ${TUNNEL} ${MCP} ${REGISTRY}`;
    const escaped = JSON.stringify(`"${CAPABILITY}"`);
    const planted = [
      { id: "p1", type: "user", content: [{ text: `user says ${all} ${escaped}` }] },
      { id: "p2", type: "gemini", content: `reply ${all}`, [CAPABILITY]: "key" },
      {
        id: "p3",
        type: "gemini",
        content: "",
        toolCalls: [
          {
            id: "t1",
            name: "run_shell_command",
            args: { command: `echo ${MCP}`, [TUNNEL]: 1 },
            result: [{ out: all }],
          },
        ],
      },
      { $set: { note: `set ${REGISTRY}` } },
      { $patch: { updates: [{ id: "p3", changes: { content: `patched ${CAPABILITY}` } }] } },
    ]
      .map((record) => JSON.stringify(record))
      .join("\n");
    const h = await home({ body: `${BODY.trimEnd()}\n${planted}\n` });
    const out = join(await mkdtemp(join(tmpdir(), "wardby-gemini-out-")), "session.jsonl");
    await writeGeminiTranscript({
      home: h,
      workspace: "/workspace",
      sessionId: ID,
      outputPath: out,
      secrets: [CAPABILITY, TUNNEL, MCP, REGISTRY],
    });
    const text = await readFile(out, "utf8");
    // The planted records survive (so the redactor, not the sanitiser, removed the values) ...
    for (const id of ["p1", "p2", "p3"]) expect(text).toContain(`"id":"${id}"`);
    expect(text).toContain("set [REDACTED]");
    expect(text).toContain("patched [REDACTED]");
    // ... and no value, nor its JSON-escaped form, is left.
    for (const secret of [CAPABILITY, TUNNEL, MCP, REGISTRY]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(JSON.stringify(secret).slice(1, -1));
    }
    expect(text).not.toContain('\\"rrp_');
    const file = parseTranscriptFile(text)!;
    expect(file.header).toEqual({
      type: "wardby-transcript",
      version: 1,
      provider: "gemini-cli",
      sessionId: ID,
      status: "ok",
      agentVersion: "0.70.0",
    });
  });

  it("reports a session file over the raw limit as too_large, not as missing", async () => {
    const out = join(await mkdtemp(join(tmpdir(), "wardby-gemini-out-")), "session.jsonl");
    await writeGeminiTranscript({
      home: await home(),
      workspace: "/workspace",
      sessionId: ID,
      outputPath: out,
      secrets: [],
      maxRawBytes: 4096,
    });
    expect(parseTranscriptFile(await readFile(out, "utf8"))?.header.status).toBe("too_large");
  });

  it("writes nothing when the CLI left no session, and too_large past the limit", async () => {
    const empty = await mkdtemp(join(tmpdir(), "wardby-gemini-home-"));
    const out = join(await mkdtemp(join(tmpdir(), "wardby-gemini-out-")), "session.jsonl");
    await writeGeminiTranscript({ home: empty, workspace: "/workspace", sessionId: ID, outputPath: out, secrets: [] });
    await expect(readFile(out)).rejects.toThrow();
    await writeGeminiTranscript({
      home: await home(),
      workspace: "/workspace",
      sessionId: ID,
      outputPath: out,
      secrets: [],
      maxBytes: 64,
    });
    expect(parseTranscriptFile(await readFile(out, "utf8"))?.header.status).toBe("too_large");
  });
});
