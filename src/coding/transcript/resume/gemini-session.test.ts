import { mkdtemp, readFile, stat, writeFile, mkdir, symlink, readdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { GEMINI_RESUME_FLAG, restoreGeminiSession } from "./gemini-session.js";
import { geminiArgs } from "./launch.js";
import { meta, RUN_ID, transcriptGzip } from "./resume.test-support.js";

const STORE = JSON.parse(
  readFileSync(new URL("../fixtures/gemini-session-store-0.70.0.json", import.meta.url), "utf8"),
) as { sessionId: string; projects: unknown; resumeFlag: string };
const BODY = readFileSync(new URL("../fixtures/gemini-session-0.70.0.jsonl", import.meta.url), "utf8");
const ID = STORE.sessionId;
const transcript = (body = BODY) => {
  const header = {
    type: "wardby-transcript",
    version: 1,
    provider: "gemini-cli",
    sessionId: ID,
    status: "ok",
    agentVersion: "0.70.0",
  };
  return {
    meta: meta({ provider: "gemini-cli", sessionId: ID }),
    gzip: gzipSync(Buffer.from(`${JSON.stringify(header)}\n${body}`)),
  };
};
const checkout = "/home/someone/src/your-repo-run-1";

describe("restoreGeminiSession", () => {
  it("uses the flag the pinned CLI resumed a session by id with (session-store.docker.test.ts)", () => {
    expect(GEMINI_RESUME_FLAG).toBe(STORE.resumeFlag);
    expect(geminiArgs(ID)).toEqual([STORE.resumeFlag, ID]);
  });

  it("writes the project entry, its root and the session where the CLI looks, mode 0600", async () => {
    const home = await mkdtemp(join(tmpdir(), "wardby-gemini-home-"));
    const restored = await restoreGeminiSession(transcript(), { home, checkout });
    expect(restored).toMatchObject({ slug: `wardby-run-${RUN_ID}`, outcome: "written", agentVersion: "0.70.0" });
    const projects = JSON.parse(await readFile(join(home, ".gemini", "projects.json"), "utf8"));
    expect(projects).toEqual({ projects: { [checkout]: `wardby-run-${RUN_ID}` } });
    const dir = join(home, ".gemini", "tmp", `wardby-run-${RUN_ID}`);
    expect(await readFile(join(dir, ".project_root"), "utf8")).toBe(checkout);
    expect(restored.path).toBe(join(dir, "chats", `session-wardby-${RUN_ID}.jsonl`));
    expect(await readFile(restored.path, "utf8")).toBe(BODY);
    for (const file of [restored.path, join(dir, ".project_root"), join(home, ".gemini", "projects.json")]) {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    }
    // No temp files left behind.
    expect((await readdir(join(home, ".gemini"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("keeps the user's other projects and reuses the slug the checkout already has", async () => {
    const home = await mkdtemp(join(tmpdir(), "wardby-gemini-home-"));
    await mkdir(join(home, ".gemini"), { recursive: true });
    await writeFile(
      join(home, ".gemini", "projects.json"),
      JSON.stringify({ projects: { "/other": "other", [checkout]: "mine" } }),
    );
    const restored = await restoreGeminiSession(transcript(), { home, checkout });
    expect(restored.slug).toBe("mine");
    expect(JSON.parse(await readFile(join(home, ".gemini", "projects.json"), "utf8"))).toEqual({
      projects: { "/other": "other", [checkout]: "mine" },
    });
  });

  it("adds its entry next to the user's other projects, keeping them and any other keys", async () => {
    const home = await mkdtemp(join(tmpdir(), "wardby-gemini-home-"));
    await mkdir(join(home, ".gemini", "tmp", "other", "chats"), { recursive: true });
    await writeFile(join(home, ".gemini", "tmp", "other", "chats", "session-x.jsonl"), "theirs\n");
    await writeFile(
      join(home, ".gemini", "projects.json"),
      JSON.stringify({ projects: { "/other": "other" }, extra: 1 }),
    );
    await restoreGeminiSession(transcript(), { home, checkout });
    expect(JSON.parse(await readFile(join(home, ".gemini", "projects.json"), "utf8"))).toEqual({
      projects: { "/other": "other", [checkout]: `wardby-run-${RUN_ID}` },
      extra: 1,
    });
    expect(await readFile(join(home, ".gemini", "tmp", "other", "chats", "session-x.jsonl"), "utf8")).toBe("theirs\n");
  });

  it("writes its entry again when the user's gemini rewrote projects.json without it, once", async () => {
    const home = await mkdtemp(join(tmpdir(), "wardby-gemini-home-"));
    const projectsPath = join(home, ".gemini", "projects.json");
    let rewrites = 0;
    const restored = await restoreGeminiSession(transcript(), {
      home,
      checkout,
      afterRegistryWrite: async () => {
        // The first write is overwritten by a gemini that held the old copy plus one of its own projects.
        if (rewrites++ === 0) await writeFile(projectsPath, JSON.stringify({ projects: { "/theirs": "theirs" } }));
      },
    });
    expect(restored.slug).toBe(`wardby-run-${RUN_ID}`);
    expect(rewrites).toBe(2);
    expect(JSON.parse(await readFile(projectsPath, "utf8"))).toEqual({
      projects: { "/theirs": "theirs", [checkout]: `wardby-run-${RUN_ID}` },
    });
  });

  it("stops with a message when projects.json keeps losing its entry", async () => {
    const home = await mkdtemp(join(tmpdir(), "wardby-gemini-home-"));
    const projectsPath = join(home, ".gemini", "projects.json");
    await expect(
      restoreGeminiSession(transcript(), {
        home,
        checkout,
        afterRegistryWrite: () => writeFile(projectsPath, JSON.stringify({ projects: {} })),
      }),
    ).rejects.toThrow(/lost the entry for this checkout twice/);
  });

  it("is idempotent, keeps a local continuation, and replaces a different session only with force", async () => {
    const home = await mkdtemp(join(tmpdir(), "wardby-gemini-home-"));
    await restoreGeminiSession(transcript(), { home, checkout });
    expect((await restoreGeminiSession(transcript(), { home, checkout })).outcome).toBe("same");
    const path = join(home, ".gemini", "tmp", `wardby-run-${RUN_ID}`, "chats", `session-wardby-${RUN_ID}.jsonl`);
    await writeFile(path, `${BODY}{"local":1}\n`);
    expect((await restoreGeminiSession(transcript(), { home, checkout })).outcome).toBe("continued");
    await writeFile(path, '{"different":1}\n');
    await expect(restoreGeminiSession(transcript(), { home, checkout })).rejects.toThrow("Pass --force");
    expect((await restoreGeminiSession(transcript(), { home, checkout, force: true })).outcome).toBe("replaced");
  });

  it("changes nothing when projects.json is not the CLI's shape, or the slug's root names another folder", async () => {
    const home = await mkdtemp(join(tmpdir(), "wardby-gemini-home-"));
    await mkdir(join(home, ".gemini"), { recursive: true });
    await writeFile(join(home, ".gemini", "projects.json"), "[1]");
    await expect(restoreGeminiSession(transcript(), { home, checkout })).rejects.toThrow("projects.json");
    await writeFile(join(home, ".gemini", "projects.json"), JSON.stringify({ projects: { [checkout]: "taken" } }));
    await mkdir(join(home, ".gemini", "tmp", "taken"), { recursive: true });
    await writeFile(join(home, ".gemini", "tmp", "taken", ".project_root"), "/somewhere/else");
    await expect(restoreGeminiSession(transcript(), { home, checkout })).rejects.toThrow("another folder");
    expect(await readdir(join(home, ".gemini", "tmp", "taken"))).toEqual([".project_root"]);
  });

  it("changes nothing when another folder already uses wardby's project name", async () => {
    const home = await mkdtemp(join(tmpdir(), "wardby-gemini-home-"));
    await mkdir(join(home, ".gemini"), { recursive: true });
    const registry = JSON.stringify({ projects: { "/other": `wardby-run-${RUN_ID}` } });
    await writeFile(join(home, ".gemini", "projects.json"), registry);
    await expect(restoreGeminiSession(transcript(), { home, checkout })).rejects.toThrow("another folder");
    expect(await readFile(join(home, ".gemini", "projects.json"), "utf8")).toBe(registry);
    expect(await readdir(join(home, ".gemini"))).toEqual(["projects.json"]);
  });

  it.each([".", "..", "..."])("refuses %j as the checkout's existing project name, writing nothing", async (bad) => {
    const home = await mkdtemp(join(tmpdir(), "wardby-gemini-home-"));
    await mkdir(join(home, ".gemini"), { recursive: true });
    const registry = JSON.stringify({ projects: { [checkout]: bad } });
    await writeFile(join(home, ".gemini", "projects.json"), registry);
    await expect(restoreGeminiSession(transcript(), { home, checkout })).rejects.toThrow(
      "names the checkout with a project name wardby will not use",
    );
    expect(await readFile(join(home, ".gemini", "projects.json"), "utf8")).toBe(registry);
    expect(await readdir(join(home, ".gemini"))).toEqual(["projects.json"]);
  });

  it("refuses symbolic links in the parts of ~/.gemini it writes, with nothing changed", async () => {
    const parts = [
      [".gemini"],
      [".gemini", "projects.json"],
      [".gemini", "tmp"],
      [".gemini", "tmp", `wardby-run-${RUN_ID}`],
      [".gemini", "tmp", `wardby-run-${RUN_ID}`, ".project_root"],
      [".gemini", "tmp", `wardby-run-${RUN_ID}`, "chats"],
      [".gemini", "tmp", `wardby-run-${RUN_ID}`, "chats", `session-wardby-${RUN_ID}.jsonl`],
    ];
    for (const part of parts) {
      const home = await mkdtemp(join(tmpdir(), "wardby-gemini-home-"));
      const elsewhere = await mkdtemp(join(tmpdir(), "wardby-gemini-elsewhere-"));
      await mkdir(join(home, ...part.slice(0, -1)), { recursive: true });
      const target = part.at(-1)!.includes(".") && part.length > 1 ? join(elsewhere, "file") : elsewhere;
      if (target !== elsewhere) await writeFile(target, part.at(-1) === "projects.json" ? '{"projects":{}}' : "x");
      await symlink(target, join(home, ...part));
      await expect(restoreGeminiSession(transcript(), { home, checkout }), part.join("/")).rejects.toThrow(
        "symbolic link",
      );
      expect(await readdir(elsewhere), part.join("/")).toEqual(target === elsewhere ? [] : ["file"]);
    }
  });

  it("refuses a Claude Code transcript or invalid ids", async () => {
    const home = await mkdtemp(join(tmpdir(), "wardby-gemini-home-"));
    // transcriptGzip's default header is a Claude Code one.
    const claude = { meta: meta({ provider: "gemini-cli", sessionId: ID }), gzip: transcriptGzip(BODY, ID) };
    await expect(restoreGeminiSession(claude, { home, checkout })).rejects.toThrow("not one wardby resume can load");
    await expect(
      restoreGeminiSession(
        { ...transcript(), meta: meta({ provider: "gemini-cli", sessionId: "../x" }) },
        { home, checkout },
      ),
    ).rejects.toThrow("invalid run details");
  });
});
