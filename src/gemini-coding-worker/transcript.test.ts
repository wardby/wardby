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

describe("writeGeminiTranscript", () => {
  it("writes the wardby transcript file, every run secret removed by exact value, escaped forms included", async () => {
    const planted = JSON.stringify({
      text: `env says ${CAPABILITY} and ${TUNNEL} and ${MCP} and ${REGISTRY} and "${CAPABILITY}"`,
      [CAPABILITY]: 1,
    });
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
    for (const secret of [CAPABILITY, TUNNEL, MCP, REGISTRY]) expect(text).not.toContain(secret);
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
