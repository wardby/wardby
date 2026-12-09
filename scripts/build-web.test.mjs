// Builds the browser bundles into a temp dir: seven outputs (the mermaid bundle has no stylesheet), the licence banner on each script,
// and every npm package esbuild bundled is named in NOTICE.
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildWeb } from "./build-web.mjs";

describe("scripts/build-web.mjs", () => {
  const dirs = [];
  afterAll(async () => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

  it("bundles documents, designs, work and mermaid and names every bundled package in NOTICE", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "build-web-"));
    dirs.push(outDir);
    const { manifest, packages } = await buildWeb({ outDir });
    expect(Object.keys(manifest).sort()).toEqual([
      "designs.css",
      "designs.js",
      "documents.css",
      "documents.js",
      "mermaid.js",
      "work.css",
      "work.js",
    ]);
    const notice = await readFile(new URL("../NOTICE", import.meta.url), "utf8");
    expect(packages).toContain("grapesjs");
    expect(packages).toContain("grapesjs-parser-postcss");
    // Packages nested under another are named too (d3's own d3-format; elkjs inside mermaid).
    expect(packages).toContain("d3-format");
    expect(packages).toContain("elkjs");
    for (const name of packages) expect(notice, `NOTICE must name ${name}`).toContain(name);
    const designs = await readFile(join(outDir, manifest["designs.js"]), "utf8");
    expect(designs.startsWith("/*!")).toBe(true);
    expect(designs).toContain("BSD 3-Clause");
    const documents = await readFile(join(outDir, manifest["documents.js"]), "utf8");
    expect(documents).not.toContain("grapesjs.com"); // GrapesJS only in the designs bundle
    // Mermaid only in its own bundle, which runs in the diagram frame: the document page never loads it itself.
    expect(documents).not.toContain("flowchart-v2");
    const mermaid = await readFile(join(outDir, manifest["mermaid.js"]), "utf8");
    expect(mermaid.startsWith("/*!")).toBe(true);
    expect(mermaid).toContain("flowchart-v2");
    const work = await readFile(join(outDir, manifest["work.js"]), "utf8");
    expect(work.startsWith("/*!")).toBe(true);
    expect(work).not.toContain("grapesjs.com");
    // Subresource Integrity: integrity.json beside the manifest, keyed like it, sha384 of each output's bytes.
    const integrity = JSON.parse(await readFile(join(outDir, "integrity.json"), "utf8"));
    expect(Object.keys(integrity).sort()).toEqual(Object.keys(manifest).sort());
    for (const [key, file] of Object.entries(manifest)) {
      const digest = createHash("sha384")
        .update(await readFile(join(outDir, file)))
        .digest("base64");
      expect(integrity[key]).toBe(`sha384-${digest}`);
    }
    // The manifest itself stays exactly the seven file names (static.ts serves only those).
    const onDisk = JSON.parse(await readFile(join(outDir, "manifest.json"), "utf8"));
    expect(onDisk).toEqual(manifest);
  }, 120_000);
});
