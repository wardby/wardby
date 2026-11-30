import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createNpmAdapter, npmAdapter } from "./npm.js";

const fixture = async () =>
  JSON.parse(await readFile(new URL("./fixtures/npm-left-pad.json", import.meta.url), "utf8"));
const upstream = async (body: unknown) => async () => Response.json(body);

describe("npmAdapter allowlist syntax", () => {
  it.each([
    ["react", { name: "react", wildcard: false }],
    ["react@^19", { name: "react", wildcard: false, range: "^19" }],
    ["@heroui/react@^3", { name: "@heroui/react", wildcard: false, range: "^3" }],
    ["@HeroUI/*", { name: "@heroui/", wildcard: true }],
    ["JSONStream", { name: "JSONStream", wildcard: false }],
    ["JSONStream@^1", { name: "JSONStream", wildcard: false, range: "^1" }],
  ])("parses %s", (raw, expected) => {
    expect(npmAdapter.parseAllowlistEntry(raw)).toEqual(expected);
  });
  it.each(["", "react@not-a-range", "../evil", "a b"])("rejects %j", (raw) => {
    expect(() => npmAdapter.parseAllowlistEntry(raw)).toThrow();
  });
});

describe("npmAdapter protocol", () => {
  it("routes packuments, scoped packuments and tarballs", () => {
    expect(npmAdapter.route("GET", "left-pad", new Headers())).toEqual({ kind: "metadata", name: "left-pad" });
    expect(npmAdapter.route("GET", "@heroui%2freact", new Headers())).toEqual({
      kind: "metadata",
      name: "@heroui/react",
    });
    expect(npmAdapter.route("GET", "-/tarball/%40heroui%2Freact/3.2.6", new Headers())).toEqual({
      kind: "download",
      name: "@heroui/react",
      version: "3.2.6",
      filename: "3.2.6.tgz",
    });
    expect(npmAdapter.route("POST", "left-pad", new Headers())).toBeNull();
  });

  it("keeps legacy capitalized names exact: JSONStream is not jsonstream", async () => {
    expect(npmAdapter.normalizeName("JSONStream")).toBe("JSONStream");
    expect(npmAdapter.route("GET", "JSONStream", new Headers())).toEqual({ kind: "metadata", name: "JSONStream" });
    expect(npmAdapter.route("GET", "-/tarball/JSONStream/1.3.5", new Headers())).toMatchObject({
      kind: "download",
      name: "JSONStream",
    });
    const urls: string[] = [];
    const meta = await npmAdapter.fetchMetadata("JSONStream", async (url) => {
      urls.push(url);
      return Response.json({
        name: "JSONStream",
        time: { "1.3.5": "2018-11-14T00:00:00.000Z" },
        versions: {
          "1.3.5": {
            dist: { tarball: "https://registry.npmjs.org/JSONStream/-/JSONStream-1.3.5.tgz" },
            dependencies: { jsonparse: "^1.2.0", Through: "^2.2.7" },
          },
        },
      });
    });
    expect(urls).toEqual(["https://registry.npmjs.org/JSONStream"]);
    expect(meta.name).toBe("JSONStream");
    expect(meta.versions.get("1.3.5")?.dependencies).toEqual(["jsonparse", "Through"]);
  });

  it("parses versions, dates, dependencies and integrity", async () => {
    const meta = await npmAdapter.fetchMetadata("left-pad", await upstream(await fixture()));
    const [first] = [...meta.versions.values()];
    expect(first.files[0].publishedAt).toBeInstanceOf(Date);
    expect(first.files[0].integrity?.algorithm).toBe("sha512");
    expect(first.files[0].upstreamUrl.startsWith("https://registry.npmjs.org/")).toBe(true);
  });

  it("renders only kept versions with tarballs rewritten to the proxy and latest repointed", async () => {
    const meta = await npmAdapter.fetchMetadata("left-pad", await upstream(await fixture()), { render: true });
    const versions = [...meta.versions.keys()];
    const keep = new Set([versions[0]]);
    const doc = JSON.parse(
      npmAdapter.renderMetadata(meta, keep, new Set([`${versions[0]}.tgz`]), "http://wardby-proxy:8787/registry/npm/")
        .body,
    );
    expect(Object.keys(doc.versions)).toEqual([versions[0]]);
    // The registry's usual path under the proxy: a client that records a
    // download URL only when it isn't the usual one (pnpm, yarn 2+)
    // records none.
    expect(doc.versions[versions[0]].dist.tarball).toBe(
      `http://wardby-proxy:8787/registry/npm/left-pad/-/left-pad-${versions[0]}.tgz`,
    );
    expect(doc["dist-tags"].latest).toBe(versions[0]);
  });

  it("keeps only the install manifest fields, not the raw packument", async () => {
    const doc = await fixture();
    doc.readme = "x".repeat(10_000);
    const first = Object.keys(doc.versions)[0];
    doc.versions[first].readme = "y".repeat(10_000);
    doc.versions[first].description = "a description";
    const meta = await npmAdapter.fetchMetadata("left-pad", await upstream(doc), { render: true });
    const raw = [...(meta.raw as { manifests: Map<string, string> }).manifests.values()].join("\n");
    expect(raw).not.toContain("xxxxxxxxxx");
    expect(raw).not.toContain("yyyyyyyyyy");
    expect(raw).not.toContain("a description");
    expect(raw).toContain('"dist"');
  });

  it("writes an npmrc with the registry token under the cache dir only", () => {
    const config = npmAdapter.workerConfig({
      registryUrl: "http://wardby-proxy:8787/registry/npm/",
      token: "rrg_example",
      cacheDir: "/workspace/.cache/npm",
    });
    expect(config.env.npm_config_ignore_scripts).toBe("true");
    expect(config.env.npm_config_userconfig).toBe("/workspace/.cache/npm/npmrc");
    expect(config.files).toEqual([
      {
        path: "/workspace/.cache/npm/npmrc",
        content: "//wardby-proxy:8787/registry/npm/:_authToken=rrg_example\n",
        mode: 0o600,
      },
    ]);
  });
});

describe("npmAdapter worker config for pnpm, yarn and corepack", () => {
  const config = npmAdapter.workerConfig({
    registryUrl: "http://wardby-proxy:8787/registry/npm/",
    token: "rrg_example",
    cacheDir: "/workspace/.cache/npm",
  });

  it("sets only npm_config_* settings npm itself knows: npm warns about any other on every command", () => {
    // pnpm's store and cache and yarn classic's cache folder are set by the
    // shim, for that tool only (npm-shim.mjs).
    const NPM_KNOWN = [
      "npm_config_registry",
      "npm_config_userconfig",
      "npm_config_ignore_scripts",
      "npm_config_cache",
      "npm_config_audit",
      "npm_config_fund",
      "npm_config_update_notifier",
    ];
    const npmSettings = Object.keys(config.env).filter((name) => name.toLowerCase().startsWith("npm_config_"));
    expect(npmSettings.sort()).toEqual([...NPM_KNOWN].sort());
  });

  it("gives pnpm 11, which reads no npm_config_* setting but the npmrc, the same registry, scripts, store and cache", () => {
    expect(config.env).toMatchObject({
      pnpm_config_registry: "http://wardby-proxy:8787/registry/npm/",
      pnpm_config_ignore_scripts: "true",
      pnpm_config_store_dir: "/workspace/.cache/npm/pnpm-store",
      pnpm_config_cache_dir: "/workspace/.cache/npm/pnpm-cache",
      // pnpm 11 still reads the token from the npmrc npm_config_userconfig names.
      npm_config_userconfig: "/workspace/.cache/npm/npmrc",
    });
  });

  it("turns yarn classic's install scripts off with its own switch", () => {
    // yarn classic ignores npm_config_ignore_scripts; YARN_IGNORE_SCRIPTS is its own.
    expect(config.env.YARN_IGNORE_SCRIPTS).toBe("true");
  });

  it("points yarn Berry at the proxy with the token, allows its http host, and turns off telemetry and scripts", () => {
    expect(config.env).toMatchObject({
      YARN_NPM_REGISTRY_SERVER: "http://wardby-proxy:8787/registry/npm",
      YARN_NPM_AUTH_TOKEN: "rrg_example",
      YARN_NPM_ALWAYS_AUTH: "true",
      YARN_UNSAFE_HTTP_WHITELIST: "wardby-proxy",
      YARN_ENABLE_TELEMETRY: "0",
      YARN_ENABLE_SCRIPTS: "false",
      YARN_GLOBAL_FOLDER: "/workspace/.cache/npm/yarn-berry",
    });
    // Never a setting yarn Berry rejects as unknown, or one that would move
    // a zero-install repository's committed cache.
    expect(Object.keys(config.env)).not.toContain("YARN_DISABLE_SELF_UPDATE_CHECK");
    expect(Object.keys(config.env)).not.toContain("YARN_CACHE_FOLDER");
  });

  it("allows no plain-http host for an https proxy", () => {
    const https = npmAdapter.workerConfig({
      registryUrl: "https://proxy.example/registry/npm/",
      token: "rrg_example",
      cacheDir: "/workspace/.cache/npm",
    });
    expect(https.env.YARN_UNSAFE_HTTP_WHITELIST).toBeUndefined();
  });

  it("lets corepack fetch pnpm and yarn from the proxy, without prompting or editing package.json", () => {
    expect(config.env).toMatchObject({
      COREPACK_NPM_REGISTRY: "http://wardby-proxy:8787/registry/npm",
      COREPACK_NPM_TOKEN: "rrg_example",
      COREPACK_HOME: "/workspace/.cache/npm/corepack",
      COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
      COREPACK_ENABLE_AUTO_PIN: "0",
      COREPACK_DEFAULT_TO_LATEST: "0",
    });
  });
});

describe("npmAdapter download URLs for versions the usual path can't spell", () => {
  it("renders a version with build metadata at a URL the adapter routes back to that version", () => {
    const proxyBase = "http://wardby-proxy:8787/registry/npm/";
    const manifests = new Map(
      ["1.0.0", "1.0.0+build.5"].map((version) => [
        version,
        JSON.stringify({
          name: "pkg",
          version,
          dist: { tarball: `https://registry.npmjs.org/pkg/-/pkg-${version}.tgz` },
        }),
      ]),
    );
    const meta = {
      name: "pkg",
      versions: new Map(),
      raw: { name: "pkg", distTags: { latest: "1.0.0" }, manifests, times: new Map() },
    };
    const keep = new Set(["1.0.0", "1.0.0+build.5"]);
    const doc = JSON.parse(
      npmAdapter.renderMetadata(meta, keep, new Set(["1.0.0.tgz", "1.0.0+build.5.tgz"]), proxyBase).body,
    ) as { versions: Record<string, { dist: { tarball: string } }> };
    for (const version of keep) {
      const url = doc.versions[version].dist.tarball;
      expect(url.startsWith(proxyBase), url).toBe(true);
      expect(npmAdapter.route("GET", url.slice(proxyBase.length), new Headers()), url).toEqual({
        kind: "download",
        name: "pkg",
        version,
        filename: `${version}.tgz`,
      });
    }
    // The usual path wherever it can spell the version.
    expect(doc.versions["1.0.0"].dist.tarball).toBe(`${proxyBase}pkg/-/pkg-1.0.0.tgz`);
    const single = npmAdapter.renderVersion!(meta, "1.0.0+build.5", new Set(["1.0.0+build.5.tgz"]), proxyBase)!;
    const url = (JSON.parse(single.body) as { dist: { tarball: string } }).dist.tarball;
    expect(npmAdapter.route("GET", url.slice(proxyBase.length), new Headers())).toMatchObject({
      version: "1.0.0+build.5",
    });
  });
});

describe("npmAdapter version documents (corepack)", () => {
  const route = (subpath: string) => npmAdapter.route("GET", subpath, new Headers());

  it.each([
    ["pnpm/10.4.1", "pnpm", "10.4.1"],
    ["@yarnpkg/cli-dist/4.18.1", "@yarnpkg/cli-dist", "4.18.1"],
    ["@yarnpkg%2fcli-dist/4.18.1", "@yarnpkg/cli-dist", "4.18.1"],
    ["yarn/1.22.22", "yarn", "1.22.22"],
  ])("routes %s as the metadata of %s %s alone", (subpath, name, version) => {
    expect(route(subpath)).toEqual({ kind: "metadata", name, version });
  });

  it("keeps a scoped name a whole-package document, and routes no dist-tag or range", () => {
    expect(route("@yarnpkg/cli-dist")).toEqual({ kind: "metadata", name: "@yarnpkg/cli-dist" });
    expect(route("pnpm/latest")).toBeNull();
    expect(route("pnpm/^10.0.0")).toBeNull();
  });

  it("renders one kept version's manifest, its download pointing at the proxy", () => {
    const meta = {
      name: "pnpm",
      versions: new Map(),
      raw: {
        name: "pnpm",
        distTags: { latest: "10.4.1" },
        manifests: new Map([
          [
            "10.4.1",
            JSON.stringify({
              name: "pnpm",
              version: "10.4.1",
              dist: { tarball: "https://registry.npmjs.org/pnpm/-/pnpm-10.4.1.tgz", integrity: "sha512-x" },
            }),
          ],
        ]),
        times: new Map(),
      },
    };
    const proxyBase = "http://wardby-proxy:8787/registry/npm/";
    const rendered = npmAdapter.renderVersion!(meta, "10.4.1", new Set(["10.4.1.tgz"]), proxyBase);
    expect(rendered && JSON.parse(rendered.body)).toEqual({
      name: "pnpm",
      version: "10.4.1",
      dist: { tarball: `${proxyBase}pnpm/-/pnpm-10.4.1.tgz`, integrity: "sha512-x" },
    });
    const scoped = { ...meta, name: "@yarnpkg/cli-dist" };
    expect(
      JSON.parse(npmAdapter.renderVersion!(scoped, "10.4.1", new Set(["10.4.1.tgz"]), proxyBase)!.body).dist.tarball,
    ).toBe(`${proxyBase}@yarnpkg/cli-dist/-/cli-dist-10.4.1.tgz`);
    expect(npmAdapter.renderVersion!(meta, "10.4.1", new Set(), proxyBase)).toBeNull();
    expect(npmAdapter.renderVersion!(meta, "9.0.0", new Set(["9.0.0.tgz"]), proxyBase)).toBeNull();
  });
});

describe("npmAdapter standard tarball path (lockfile resolved URLs)", () => {
  const route = (subpath: string) => npmAdapter.route("GET", subpath, new Headers());

  it.each([
    ["react/-/react-19.1.0.tgz", "react", "19.1.0"],
    ["JSONStream/-/JSONStream-1.3.5.tgz", "JSONStream", "1.3.5"],
    ["@scope/pkg/-/pkg-1.2.3.tgz", "@scope/pkg", "1.2.3"],
    ["@scope%2fpkg/-/pkg-1.2.3.tgz", "@scope/pkg", "1.2.3"],
    ["@scope%2Fpkg/-/pkg-1.2.3.tgz", "@scope/pkg", "1.2.3"],
    ["react/-/react-19.0.0-rc.1.tgz", "react", "19.0.0-rc.1"],
    ["xmlchars/-/xmlchars-2.2.0.tgz", "xmlchars", "2.2.0"],
  ])("routes %s as a download of %s %s", (subpath, name, version) => {
    expect(route(subpath)).toEqual({ kind: "download", name, version, filename: `${version}.tgz` });
  });

  it("answers HEAD like GET and refuses other methods", () => {
    expect(npmAdapter.route("HEAD", "react/-/react-19.1.0.tgz", new Headers())).toMatchObject({ kind: "download" });
    expect(npmAdapter.route("PUT", "react/-/react-19.1.0.tgz", new Headers())).toBeNull();
  });

  it.each([
    "react/-/preact-10.0.0.tgz", // filename names another package
    "react/-/React-19.1.0.tgz", // case differs: npm names are exact
    "@scope/pkg/-/scope-pkg-1.2.3.tgz",
    "@scope/pkg/-/other-1.2.3.tgz",
    "react/-/react-latest.tgz", // not a version
    "react/-/react-1.2.tgz",
    "react/-/react-v1.2.3.tgz", // loose spelling, not the exact version
    "react/-/react-1.2.3.tar.gz",
    "react/-/react-1.2.3",
    "react/-/react-.tgz",
    "react/-/..",
    "react/-/react-1.2.3%2F..%2F..%2Fx.tgz", // encoded slashes in the filename
    "react/-/react-1.2.3%2fx.tgz",
    "react/-/..%2Freact-1.2.3.tgz",
    "../react/-/react-1.2.3.tgz",
    "react/../-/react-1.2.3.tgz",
    "a/b/-/b-1.0.0.tgz", // unscoped names have no slash
    "@scope/pkg/extra/-/extra-1.0.0.tgz",
    "react/-/react-1.2.3.tgz/extra",
  ])("returns null for %s", (subpath) => {
    expect(route(subpath)).toBeNull();
  });
});

describe("npmAdapter dependency specs", () => {
  const depsOf = async (dependencies: Record<string, string>, extra: Record<string, unknown> = {}) => {
    const meta = await npmAdapter.fetchMetadata("app", async () =>
      Response.json({
        name: "app",
        time: { "1.0.0": "2020-01-01T00:00:00.000Z" },
        versions: {
          "1.0.0": { dist: { tarball: "https://registry.npmjs.org/app/-/app-1.0.0.tgz" }, dependencies, ...extra },
        },
      }),
    );
    return meta.versions.get("1.0.0")?.dependencies;
  };

  it("follows an npm: alias to the package it names, not the alias key", async () => {
    await expect(
      depsOf({
        "string-width-cjs": "npm:string-width@^4.2.0",
        "strip-ansi-cjs": "npm:strip-ansi",
        "scoped-alias": "npm:@scope/pkg@^1",
        "@types/x-alias": "npm:@types/x@1.0.0",
        plain: "^1.0.0",
      }),
    ).resolves.toEqual(["string-width", "strip-ansi", "@scope/pkg", "@types/x", "plain"]);
  });

  it("applies the same rules to optional and peer dependencies", async () => {
    await expect(
      depsOf({}, { optionalDependencies: { a: "npm:b@1" }, peerDependencies: { c: "git+https://example.com/c.git" } }),
    ).resolves.toEqual(["b"]);
  });

  it.each([
    "file:../local",
    "link:../local",
    "./local",
    "../local",
    "~/local",
    "/abs/local",
    "git://github.com/u/r.git",
    "git+ssh://git@github.com/u/r.git",
    "git+https://github.com/u/r.git",
    "http://example.com/r.tgz",
    "https://example.com/r.tgz",
    "github:u/r",
    "gitlab:u/r",
    "bitbucket:u/r",
    "gist:abc",
    "u/r",
    "u/r#main",
    "workspace:*",
    "npm:",
    "npm:@scope",
    "npm:../evil@1",
  ])("skips the non-registry spec %s", async (spec) => {
    await expect(depsOf({ local: spec, kept: "*" })).resolves.toEqual(["kept"]);
  });

  it("keeps registry specs: ranges, exact versions, tags and empty", async () => {
    await expect(depsOf({ a: "^1", b: "1.2.3", c: "latest", d: "", e: "*", f: ">=1 <2 || 3.x" })).resolves.toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
    ]);
  });
});

describe("npmAdapter dependency ranges", () => {
  it("records each dependency's declared range, an alias's own range, and * for non-ranges", async () => {
    const meta = await npmAdapter.fetchMetadata("app", async () =>
      Response.json({
        name: "app",
        time: { "1.0.0": "2020-01-01T00:00:00.000Z" },
        versions: {
          "1.0.0": {
            dist: { tarball: "https://registry.npmjs.org/app/-/app-1.0.0.tgz" },
            dependencies: {
              plain: "^1.2.0",
              "string-width-cjs": "npm:string-width@^4.2.0",
              bare: "npm:strip-ansi",
              tag: "latest",
              empty: "",
              local: "file:../x",
            },
            peerDependencies: { plain: ">=1" },
          },
        },
      }),
    );
    expect(meta.versions.get("1.0.0")?.dependencySpecs).toEqual([
      { name: "plain", range: "^1.2.0" },
      { name: "string-width", range: "^4.2.0" },
      { name: "strip-ansi", range: "*" },
      { name: "tag", range: "*" },
      { name: "empty", range: "*" },
      { name: "plain", range: ">=1" },
    ]);
    expect(meta.versions.get("1.0.0")?.dependencies).toEqual(["plain", "string-width", "strip-ansi", "tag", "empty"]);
  });
});

describe("npmAdapter security placeholders", () => {
  // The shape of npm's real holding packages (fs@0.0.1-security, http@0.0.1-security).
  const holder = {
    name: "fs",
    version: "0.0.1-security",
    description: "security holding package",
    repository: { type: "git", url: "git+https://github.com/npm/security-holder.git" },
    scripts: { test: 'echo "Error: no test specified" && exit 1' },
    _npmUser: { name: "npm-staff", email: "staff@npmjs.com" },
    dist: { tarball: "https://registry.npmjs.org/fs/-/fs-0.0.1-security.tgz", fileCount: 2 },
  };
  const placeholderOf = async (version: Record<string, unknown>, adapter = npmAdapter, name = "fs") => {
    const v = String(version.version);
    const meta = await adapter.fetchMetadata(name, async () =>
      Response.json({ name, time: { [v]: "2016-01-01T00:00:00.000Z" }, versions: { [v]: version } }),
    );
    return meta.versions.get(v)?.securityPlaceholder === true;
  };

  it("marks npm's own holding package", async () => {
    expect(await placeholderOf(holder)).toBe(true);
    const { fileCount: _omitted, ...dist } = holder.dist;
    expect(await placeholderOf({ ...holder, dist })).toBe(true);
  });

  it.each([
    ["another version", { version: "0.0.2-security" }],
    ["a publisher outside npm", { _npmUser: { name: "x", email: "x@example.com" } }],
    ["a look-alike npm address", { _npmUser: { name: "x", email: "x@npmjs.com.evil.test" } }],
    ["another repository", { repository: { url: "git+https://github.com/someone/security-holder.git" } }],
    ["a dependency", { dependencies: { "left-pad": "1.0.0" } }],
    ["an install script", { scripts: { postinstall: "node x.js" } }],
    ["a native build", { gypfile: true }],
    ["a binary", { bin: { fs: "x.js" } }],
    ["more files", { dist: { ...holder.dist, fileCount: 3 } }],
  ])("does not mark a version with %s", async (_label, change) => {
    expect(await placeholderOf({ ...holder, ...change })).toBe(false);
  });

  it("never marks a version served by a private registry", async () => {
    const jfrog = {
      url: "https://acme.jfrog.io/artifactory",
      host: "acme.jfrog.io",
      npm: { repo: "npm", scopes: ["@acme"] },
    };
    const version = { ...holder, name: "@acme/fs", dist: { ...holder.dist, tarball: "https://acme.jfrog.io/x.tgz" } };
    expect(await placeholderOf(version, createNpmAdapter(jfrog), "@acme/fs")).toBe(false);
  });
});
