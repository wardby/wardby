#!/usr/bin/env node
// A guided check of the Claude Code plugin in the real Claude desktop app (macOS), running THIS checkout's
// plugin, not the one you have installed. The end-to-end tests (src/claude-plugin/e2e) cannot reach what only
// the desktop app does, so this covers it:
//
//   - the plugin under test: the checkout's plugins/claude-code is copied into a throwaway marketplace under a
//     version made from a hash of its files (so the app's plugin cache cannot serve an older copy), the project
//     enables it and turns your installed wardby plugin off. The check proves it ran by finding that
//     marketplace's own plugin-store file and the cached copy equal to the checkout.
//   - sync from a desktop session: a real session writes a Markdown file and the plugin syncs it to a database
//     the project's own `wardby mcp` uses. The app pre-starts a session in a spare folder and moves it to the
//     folder you open; sync that follows the move is what makes this pass (an engine fixed to the spare folder
//     would switch on the wrong folder and never sync).
//   - connector names: in a second folder with no server of its own, /wardby-sync on must show your Claude
//     connector by its short id, since a connector is named by a UUID.
//   - the pane: /wardby-runs, then a screenshot of the screen is read with macOS text recognition for the
//     pane's buttons. It is skipped, not failed, when the terminal has no Screen Recording permission.
//
// What the plugin printed is read from the app's own session transcripts (~/.claude/projects). It cannot click
// for you: you confirm the folder, approve the server and the plugin, and type the slash commands (only a person
// can run them). It uses your signed-in app and its model, so it makes a few real model calls on your account.
//
// Needs macOS, the Claude desktop app signed in, and DATABASE_URL (a local Postgres: `npm run db:up`). Run it from
// your own terminal: `open` does not work in the sandbox.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const PLUGIN = join(ROOT, "plugins/claude-code");
const CLAUDE_HOME = join(homedir(), ".claude");
export const TASK = ".agents/artifacts/desktop-check";
export const FILE_TEXT = "# Desktop check\n\nwritten by the Claude desktop app\n";

/** The prompt the first folder is opened with: one Write the sync has to pick up. */
export const PROMPT = [
  "This session is part 1 of 2 of the Wardby plugin's desktop check. Do nothing yet except show the person who started it these steps, as a short numbered list:",
  "1. Approve the project's MCP server wardby-mcp and the wardby plugin if the app asks.",
  "2. Type /wardby-sync on and press Return (only a person can run it). It should ask 'Which Wardby server should this folder use?': choose wardby-mcp. If it does not ask, go to step 3.",
  "3. Read its output after the question: it must say 'New sets go to the Wardby server wardby-mcp'. That project server is the one under test. If it names another server (for example a short id such as 8db9c29f, one of your own connectors), do NOT go on: ask me 'use the wardby-mcp server for this folder', then type /wardby-sync on again, and repeat until it names wardby-mcp.",
  '4. Only when it names wardby-mcp, reply "go" here. I then write a small file, which the plugin should sync to that server.',
  "5. When I say done, type /wardby-runs and press Return, and leave the pane on screen for a few seconds.",
  "6. That finishes part 1. Go back to where you started the test (the terminal tab running npm run test:plugin-desktop); it opens part 2 as a new session. Nothing more is needed in this session.",
  `Only after they reply "go" (and never before; if they mention a server other than wardby-mcp, help them choose wardby-mcp for this folder first), create the file ${TASK}/plan.md with exactly this content and nothing else, then say "Done. Now step 5: type /wardby-runs. After that, go back to where you started the test (the terminal tab running npm run test:plugin-desktop); it opens part 2.":\n${FILE_TEXT}`,
].join("\n");

/** The prompt for the second folder: steps for the person, no file to write. */
export const CONNECTOR_PROMPT = [
  "This session is part 2 of 2, the last part, of the Wardby plugin's desktop check of connector names. Do nothing except show the person who started it these steps, as a short numbered list:",
  "1. Approve the wardby plugin if the app asks.",
  "2. Ask me: 'choose the Wardby server for this folder'. Pick the entry that is a Claude connector (named with a short id of 8 letters and digits, for example wardby-staging (8db9c29f)), not wardby-mcp. A plugin default may name wardby-mcp otherwise.",
  "3. That is the whole check: once you have picked it, the test is complete: go back to where you started the test (the terminal tab running npm run test:plugin-desktop) to read the verdict. Nothing else is needed here, and this session can be closed.",
].join("\n");

/** The link that opens `folder` in a new Claude desktop Code session, with `prompt` filled in when given. */
export function deepLink(folder, prompt) {
  const query = `folder=${encodeURIComponent(folder)}${prompt ? `&q=${encodeURIComponent(prompt)}` : ""}`;
  return `claude://code/new?${query}`;
}

/** Files of the plugin that the desktop app would load: not the tests and not what Claude Code generates. */
const EXCLUDED = ["tests", "tsconfig.json", ".claude-plugin/types"];
const included = (dir, path) => !EXCLUDED.includes(relative(dir, path));

function filesOf(dir, current = dir) {
  return readdirSync(current, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(current, entry.name);
      if (!included(dir, path)) return [];
      return entry.isDirectory() ? filesOf(dir, path) : [path];
    })
    .sort();
}

/** A hash of the plugin's files (paths and contents), so a copy of it is named by what it holds. */
export function contentHash(dir = PLUGIN) {
  const hash = createHash("sha256");
  for (const file of filesOf(dir)) {
    const path = relative(dir, file);
    let bytes = readFileSync(file);
    // The copy's version carries the hash, so the version is left out: a copy hashes the same as its source.
    if (path === ".claude-plugin/plugin.json") {
      const manifest = JSON.parse(bytes.toString("utf8"));
      delete manifest.version;
      bytes = Buffer.from(JSON.stringify(manifest));
    }
    hash.update(path).update("\0").update(bytes);
  }
  return hash.digest("hex").slice(0, 12);
}

/**
 * A marketplace holding a copy of the plugin, to enable it in a project: the marketplace is named and the
 * plugin versioned by the hash, so Claude Code's plugin cache (keyed by version) cannot hold an older copy.
 */
export function buildMarketplace(outDir, pluginDir = PLUGIN) {
  const hash = contentHash(pluginDir);
  const name = `wardby-dev-${hash}`;
  const copy = join(outDir, "plugin");
  cpSync(pluginDir, copy, { recursive: true, filter: (source) => included(pluginDir, source) });
  const manifestPath = join(copy, ".claude-plugin/plugin.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.version = `${manifest.version}-dev.${hash}`;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  mkdirSync(join(outDir, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(outDir, ".claude-plugin/marketplace.json"),
    JSON.stringify({
      name,
      owner: { name: "wardby" },
      plugins: [{ name: "wardby", source: "./plugin", description: "wardby plugin under test" }],
    }),
  );
  return { name, hash, version: manifest.version, plugin: copy };
}

/**
 * The project folder's files: the checkout's plugin enabled from the throwaway marketplace, the installed one
 * (wardby@wardby) turned off for this project, and the tools the check uses allowed. With a database, the real
 * `wardby mcp` on it is the project's MCP server; without, the folder has no server of its own.
 */
export function projectFiles({ marketplace, marketplacePath, databaseUrl, root = ROOT }) {
  const files = {
    ".claude/settings.json": JSON.stringify({
      extraKnownMarketplaces: { [marketplace]: { source: { source: "directory", path: marketplacePath } } },
      enabledPlugins: { [`wardby@${marketplace}`]: true, "wardby@wardby": false },
      permissions: { allow: ["Write", "Edit", "Read", "mcp__wardby-mcp"] },
      // Without this the app waits for an approval of the project's server, the plugin finds only your connector
      // and syncs to that instead of the check's database.
      ...(databaseUrl ? { enabledMcpjsonServers: ["wardby-mcp"], enableAllProjectMcpServers: true } : {}),
    }),
  };
  if (databaseUrl) {
    files[".mcp.json"] = JSON.stringify({
      mcpServers: {
        "wardby-mcp": {
          command: join(root, "node_modules/.bin/tsx"),
          args: ["--conditions=wardby-source", join(root, "src/wardby-bin.ts"), "mcp"],
          env: {
            MCP_TRANSPORT: "stdio",
            DATABASE_URL: databaseUrl,
            SECRET_APP_KEY: "a".repeat(64),
            // The server refuses to start with no model credentials; it never calls a model here.
            ANTHROPIC_API_KEY: "sk-ant-api03-desktop-check-not-a-real-key",
            LOG_LEVEL: "warn",
          },
        },
      },
    });
  }
  return files;
}

/** Where Claude Code keeps the transcripts of sessions opened in `folder`. */
export function transcriptDir(folder, home = CLAUDE_HOME) {
  return join(home, "projects", folder.replace(/[^a-zA-Z0-9]/g, "-"));
}

/** What the plugin's slash commands printed, from a transcript's lines (its `local_command` records). */
export function commandOutputs(jsonl) {
  const outputs = [];
  for (const line of jsonl.split("\n")) {
    if (!line.includes("local-command-stdout")) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const match = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(String(record.content ?? ""));
    if (record.subtype === "local_command" && match) outputs.push(match[1]);
  }
  return outputs;
}

/**
 * What the person chose when Claude asked which Wardby server a folder uses (the plugin's wardby_choose_server tool):
 * its answer names the choice as `name (short id)`, which is how a Desktop connector (a UUID) is shown.
 */
export function chosenServers(jsonl) {
  const chosen = [];
  for (const line of jsonl.split("\n")) {
    if (!line.includes("The person chose")) continue;
    for (const match of line.matchAll(/The person chose ([^\\"]*?\([0-9a-f]{8}\))/g)) chosen.push(match[1]);
  }
  return chosen;
}

function chosenIn(folder) {
  const dir = transcriptDir(folder);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) => chosenServers(readFileSync(join(dir, name), "utf8")));
}

function outputsIn(folder) {
  const dir = transcriptDir(folder);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) => commandOutputs(readFileSync(join(dir, name), "utf8")));
}

const say = (text) => process.stdout.write(`${text}\n`);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitFor(what, read, minutes = 10) {
  const deadline = Date.now() + minutes * 60_000;
  for (;;) {
    const found = await read();
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(2000);
  }
}

function openLink(url) {
  spawn("open", [url], { stdio: "ignore" }).on("error", (error) => {
    throw new Error(`could not open the link: ${error.message}`);
  });
}

/** The pane check: a screenshot read by macOS text recognition. "skipped" when the screen could not be read. */
async function paneCheck(folder) {
  const png = join(tmpdir(), `wardby-desktop-check-${process.pid}.png`);
  try {
    await run("screencapture", ["-x", png]);
    const { stdout } = await run("swift", [join(ROOT, "scripts/plugin-desktop-ocr.swift"), png], { timeout: 180_000 });
    const text = stdout.toLowerCase();
    // The app's own chrome shows the folder's name: if it is missing the screenshot did not see the app window
    // (no Screen Recording permission for this terminal, or the app is on another screen).
    if (!text.includes(folder.split("/").at(-1).toLowerCase().slice(0, 20))) return { state: "skipped", text: stdout };
    const missing = ["refresh", "agents"].filter((word) => !text.includes(word));
    return missing.length ? { state: "failed", text: stdout, missing } : { state: "passed", text: stdout };
  } finally {
    rmSync(png, { force: true });
  }
}

async function main() {
  const adminUrl = process.env.DATABASE_URL;
  if (!adminUrl) throw new Error("DATABASE_URL is not set (a local Postgres: npm run db:up)");
  if (process.platform !== "darwin") throw new Error("this check drives the macOS desktop app");

  const { default: pg } = await import("pg");
  const base = decodeURIComponent(new URL(adminUrl).pathname.slice(1));
  const name = `${base}_pdesk_${process.pid}`;
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const databaseUrl = url.toString();

  const temp = realpathSync(mkdtempSync(join(tmpdir(), "wardby-desktop-check-")));
  const marketplacePath = join(temp, "marketplace");
  mkdirSync(marketplacePath);
  const market = buildMarketplace(marketplacePath);
  const folderA = join(temp, "with-server");
  const folderB = join(temp, "connector-only");
  const results = [];
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  let db;
  let marketplaceAdded = false;
  let pluginInstalled = false;
  let cleaned;
  const cleanup = () =>
    (cleaned ??= (async () => {
      await db?.end().catch(() => {});
      if (pluginInstalled)
        for (const folder of [folderA, folderB])
          await run("claude", ["plugin", "uninstall", `wardby@${market.name}`, "--scope", "project"], {
            cwd: folder,
          }).catch(() => {});
      if (marketplaceAdded) await run("claude", ["plugin", "marketplace", "remove", market.name]).catch(() => {});
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => {});
      await admin.end().catch(() => {});
      rmSync(temp, { recursive: true, force: true });
    })());
  const interrupted = () => void cleanup().finally(() => process.exit(130));
  process.on("SIGINT", interrupted);
  try {
    say("Migrating a throwaway database...");
    await run("npx", ["prisma", "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: databaseUrl },
    });
    db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    for (const [folder, files] of [
      [folderA, projectFiles({ marketplace: market.name, marketplacePath, databaseUrl })],
      [folderB, projectFiles({ marketplace: market.name, marketplacePath })],
    ]) {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(folder, path, ".."), { recursive: true });
        writeFileSync(join(folder, path), text);
      }
    }

    // The app does not install a project-declared marketplace by itself, so install the throwaway plugin with the
    // CLI at project scope in each folder (the app reads the same plugin store). Removed again in `finally`.
    await run("claude", ["plugin", "marketplace", "add", marketplacePath]);
    marketplaceAdded = true;
    for (const folder of [folderA, folderB])
      await run("claude", ["plugin", "install", `wardby@${market.name}`, "--scope", "project"], { cwd: folder });
    pluginInstalled = true;

    say(`\nPlugin under test: this checkout, as ${market.version} (marketplace ${market.name}).`);
    say("\n== 1. Sync from a desktop session, with the checkout's plugin ==");
    say(`Opening ${folderA} in the Claude desktop app. In the app:`);
    say("  - Confirm the folder; approve the project's MCP server wardby-mcp and the plugin/marketplace if it asks.");
    say(
      "  - Type /wardby-sync on and press Return. If it asks which Wardby server to use, choose wardby-mcp; its output must name wardby-mcp.",
    );
    say(
      "  - The new session lists these steps for you; press Return to send its prompt if it was not sent, and reply 'go' once sync is on, then follow its step 5.",
    );
    openLink(deepLink(folderA, PROMPT));
    let hinted = false;
    await waitFor("/wardby-sync on to name wardby-mcp", () => {
      const outs = outputsIn(folderA);
      if (!hinted && outs.some((out) => /Markdown sync is on/.test(out) && !/Wardby server wardby-mcp/.test(out))) {
        hinted = true;
        say(
          "  /wardby-sync on named another server. In the session ask Claude: use the wardby-mcp server for this folder, then type /wardby-sync on again.",
        );
      }
      return outs.some((out) => /Markdown sync is on/.test(out) && /Wardby server wardby-mcp/.test(out));
    });
    say("  sync is on, naming wardby-mcp");
    const document = await waitFor("a document in the database", async () => {
      const { rows } = await db.query('SELECT id, title FROM "Document" ORDER BY "createdAt" LIMIT 1');
      return rows[0];
    });
    const { rows: versions } = await db.query(
      'SELECT number, markdown FROM "DocumentVersion" WHERE "documentId" = $1 ORDER BY number',
      [document.id],
    );
    const latest = versions.at(-1);
    if (document.title !== "plan" || !latest?.markdown.includes("Desktop check")) {
      throw new Error(`the document is not the file written: ${JSON.stringify({ document, latest })}`);
    }
    results.push(
      `PASS sync: a desktop session wrote ${TASK}/plan.md and the plugin synced it (document ${document.id}).`,
    );
    results.push(
      "PASS spare folder: sync turned on and synced in the folder you opened, not the one the app pre-started in.",
    );

    // Which plugin ran: its own store file, the cached copy equal to the checkout, nothing of the project in the
    // installed plugin's store.
    const storeDir = join(CLAUDE_HOME, "plugins/store");
    const devStore = readdirSync(storeDir).find((file) => file.startsWith(`wardby_${market.name}-`));
    const installedStore = readdirSync(storeDir).filter(
      // The installed plugin's marketplace is exactly "wardby"; throwaway ones are named "wardby-dev-<hash>".
      (file) => file.startsWith("wardby_wardby-") && !file.startsWith("wardby_wardby-dev-"),
    );
    if (!devStore) throw new Error(`the checkout's plugin never ran: no plugin-store file for ${market.name}`);
    const leaked = installedStore.filter((file) => readFileSync(join(storeDir, file), "utf8").includes(folderA));
    if (leaked.length) throw new Error(`the installed wardby plugin also ran in the project (${leaked.join(", ")})`);
    const installed = JSON.parse(readFileSync(join(CLAUDE_HOME, "plugins/installed_plugins.json"), "utf8")).plugins;
    const entry = installed[`wardby@${market.name}`]?.[0];
    if (!entry) throw new Error(`wardby@${market.name} is not in installed_plugins.json`);
    if (contentHash(entry.installPath) !== market.hash)
      throw new Error(`the cached plugin differs from the checkout (${entry.installPath})`);
    results.push(
      `PASS plugin under test: ${market.version} ran (store ${devStore}); its cached copy equals the checkout; the installed wardby plugin did not run.`,
    );

    say("\n== 2. The pane ==");
    say("In the same session type /wardby-runs and press Return, and leave the pane on screen.");
    await waitFor("the pane to open", () => outputsIn(folderA).some((out) => /pane opened/i.test(out)));
    await sleep(5000);
    const pane = await paneCheck(folderA);
    if (pane.state === "passed") results.push("PASS pane: the pane's buttons (Refresh, Agents) are on screen.");
    else if (pane.state === "failed")
      throw new Error(
        `the pane was opened but not drawn: missing ${pane.missing.join(", ")}\nOn screen:\n${pane.text}`,
      );
    else
      results.push(
        "SKIP pane: the screenshot did not show the app window (give this terminal Screen Recording permission, keep the app visible).",
      );

    say("\n== 3. A Claude connector ==");
    say(
      `Opening ${folderB}, which has no server of its own, so the plugin sees only your connectors and servers. In the app:`,
    );
    say(
      "  - Approve the plugin if it asks, ask Claude to choose the Wardby server for this folder and pick your Claude connector (shown with a short id). That is all.",
    );
    openLink(deepLink(folderB, CONNECTOR_PROMPT));
    const [choice] = await waitFor("the server choice in the second folder", () => {
      const found = chosenIn(folderB);
      return found.length ? found : undefined;
    });
    results.push(`PASS connector names: a connector (a UUID) was offered and shown as "${choice}".`);
  } finally {
    process.off("SIGINT", interrupted);
    await cleanup();
  }
  say("");
  for (const line of results) say(line);
  if (results.every((line) => line.startsWith("PASS") || line.startsWith("SKIP"))) say("\nPASS");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`FAIL: ${error.message}\n`);
    process.exit(1);
  });
}
