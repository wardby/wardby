// src/providers/review-host/github.test.ts
import { describe, expect, it, vi } from "vitest";
import { RELATED_SECTION_END, RELATED_SECTION_START, type GitHubAppClient } from "../vcs/github.js";
import { GitHubReviewHost, MAX_REVIEW_DESCRIPTION_PROPOSAL_BYTES } from "./github.js";
import { APP_ID, BY_APP, fakeGitHub, json, OLD_SHA, PATCH, PR, REPO, SHA } from "./github.test-support.js";
import { reviewMarker } from "./review-format.js";
import { dependabotAlert } from "./github-alerts.test-support.js";
import { GITHUB_END, GITHUB_START } from "../../core/work/block-render.js";
import { descriptionAppliedComment, descriptionFallbackComment } from "../vcs/pr-description.js";

const BASE = "/repos/chfields/knock-knock-jokes";

describe("GitHubReviewHost reads", () => {
  it("reads a PR with read-only permissions, a patch budget, and this agent's last reviewed sha", async () => {
    const { client, grants } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
      if (path.startsWith(`${BASE}/pulls/7/files`)) {
        return json([
          { filename: "a.py", status: "modified", additions: 1, deletions: 0, patch: PATCH },
          { filename: "b.py", status: "added", additions: 1, deletions: 0, patch: PATCH },
        ]);
      }
      if (path.startsWith(`${BASE}/issues/7/comments`)) {
        return json([
          { id: 1, body: `${reviewMarker("other", OLD_SHA)}\nnot mine`, ...BY_APP },
          { id: 2, body: `${reviewMarker("agent1", OLD_SHA)}\nmine`, ...BY_APP },
        ]);
      }
      return undefined;
    });
    const view = await new GitHubReviewHost(client).readPullRequest(REPO, 7, {
      maxPatchChars: PATCH.length + 5,
      agentMarker: "agent1",
    });
    expect(grants).toEqual([{ contents: "read", pull_requests: "read" }, { checks: "read" }, { statuses: "read" }]);
    expect(view).toMatchObject({
      number: 7,
      headSha: SHA,
      isFork: false,
      lastReviewedSha: OLD_SHA,
      comparedFrom: null,
      baseMergedSince: false,
    });
    expect(view.files[0]).toMatchObject({ patch: PATCH, patchTruncated: false, patchStatus: "complete" });
    // Five characters do not hold a line of b.py, so it waits for the next page.
    expect(view.files[1]).toMatchObject({ patch: "", patchTruncated: true, patchStatus: "later_page" });
    expect(view).toMatchObject({ patchesComplete: false, truncatedFiles: ["b.py"], remainingPatchFiles: 1 });
    expect(view.nextPatchCursor).toMatch(/^v1\./);
  });

  describe("the pull request body", () => {
    const readBody = async (body: string) => {
      const { client } = fakeGitHub(({ method, path }) => {
        if (method === "GET" && path === `${BASE}/pulls/7`) return json({ ...PR, body });
        if (path.startsWith(`${BASE}/pulls/7/files`)) return json([]);
        if (path.startsWith(`${BASE}/issues/7/comments`)) return json([]);
        return undefined;
      });
      return new GitHubReviewHost(client).readPullRequest(REPO, 7, { maxPatchChars: 100, agentMarker: "a" });
    };

    it("comes back whole under the shared limit (past the old 8,000 cap)", async () => {
      const view = await readBody("b".repeat(8500));
      expect(view.body).toBe("b".repeat(8500));
      expect(view.bodyTruncated).toBe(false);
    });

    it("is cut at 65,536 characters with bodyTruncated over it", async () => {
      const view = await readBody("b".repeat(70_000));
      expect(view.body).toHaveLength(65_536);
      expect(view.bodyTruncated).toBe(true);
    });
  });

  describe("a file list longer than one page", () => {
    // `total` files on the PR; the files endpoint pages them 100 at a time, as GitHub does.
    const bigPr = (total: number, changedFiles: number | undefined = total) => {
      const pages: number[] = [];
      const fake = fakeGitHub(({ method, path }) => {
        if (method === "GET" && path === `${BASE}/pulls/7`) {
          return json(changedFiles === undefined ? PR : { ...PR, changed_files: changedFiles });
        }
        if (path.startsWith(`${BASE}/pulls/7/files`)) {
          const page = Number(new URL(path, "https://x").searchParams.get("page"));
          pages.push(page);
          const from = (page - 1) * 100;
          const count = Math.max(0, Math.min(100, total - from));
          return json(
            Array.from({ length: count }, (_, i) => ({
              filename: `src/f${from + i}.ts`,
              status: "modified",
              additions: 1,
              deletions: 0,
              patch: PATCH,
            })),
          );
        }
        if (path.startsWith(`${BASE}/issues/7/comments`)) return json([]);
        return undefined;
      });
      return { ...fake, pages };
    };
    const read = (client: GitHubAppClient) =>
      new GitHubReviewHost(client).readPullRequest(REPO, 7, { maxPatchChars: 60_000, agentMarker: "a" });

    it("lists all 450 files of a 450-file pull request", async () => {
      const { client } = bigPr(450);
      const view = await read(client);
      expect(view.files).toHaveLength(450);
      expect(view.fileListComplete).toBe(true);
    });

    it("marks the list cut when the page bound stops before changed_files, reading at most 10 pages", async () => {
      const { client, pages } = bigPr(1500);
      const view = await read(client);
      expect(view.files).toHaveLength(1000);
      expect(view.fileListComplete).toBe(false);
      expect(Math.max(...pages)).toBe(10);
    });

    it("marks the list cut when the files endpoint returns fewer than changed_files", async () => {
      const { client } = bigPr(300, 450);
      expect((await read(client)).fileListComplete).toBe(false);
    });

    it("without changed_files, a full last page at the bound counts as cut", async () => {
      expect((await read(bigPr(1500, undefined).client)).fileListComplete).toBe(false);
      expect((await read(bigPr(250, undefined).client)).fileListComplete).toBe(true);
    });

    it("marks a sinceSha compare at GitHub's 300-file limit as cut", async () => {
      const files = Array.from({ length: 300 }, (_, i) => ({
        filename: `src/c${i}.ts`,
        status: "modified",
        additions: 1,
        deletions: 0,
        patch: PATCH,
      }));
      const { client } = fakeGitHub(({ method, path }) => {
        if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
        if (path.startsWith(`${BASE}/compare/`)) return json({ status: "ahead", files, commits: [] });
        if (path.startsWith(`${BASE}/issues/7/comments`)) return json([]);
        return undefined;
      });
      const view = await new GitHubReviewHost(client).readPullRequest(REPO, 7, {
        maxPatchChars: 60_000,
        agentMarker: "a",
        sinceSha: OLD_SHA,
      });
      expect(view.comparedFrom).toBe(OLD_SHA);
      expect(view.fileListComplete).toBe(false);
    });
  });

  it("fills code before docs and pages the rest with a cursor", async () => {
    const DOC = "+doc\n".repeat(400);
    const SRC = "+src\n".repeat(10);
    const { client } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
      if (path.startsWith(`${BASE}/pulls/7/files`)) {
        return json([
          { filename: "docs/guide.md", status: "modified", additions: 400, deletions: 0, changes: 400, patch: DOC },
          { filename: "src/app.ts", status: "modified", additions: 10, deletions: 0, changes: 10, patch: SRC },
        ]);
      }
      if (path.startsWith(`${BASE}/issues/7/comments`)) return json([]);
      return undefined;
    });
    const host = new GitHubReviewHost(client);
    const first = await host.readPullRequest(REPO, 7, { maxPatchChars: 1_000, agentMarker: "a" });
    expect(first.files.map((f) => [f.filename, f.patchStatus])).toEqual([
      ["src/app.ts", "complete"],
      // A page with code ends before the docs.
      ["docs/guide.md", "later_page"],
    ]);
    expect(first.truncatedFiles).toEqual(["docs/guide.md"]);
    const second = await host.readPullRequest(REPO, 7, {
      maxPatchChars: 1_000,
      agentMarker: "a",
      patchCursor: first.nextPatchCursor!,
    });
    expect(second.files.find((f) => f.filename === "src/app.ts")!.patchStatus).toBe("earlier_page");
    let text = first.files.find((f) => f.filename === "docs/guide.md")!.patch;
    let page = second;
    for (;;) {
      text += page.files.find((f) => f.filename === "docs/guide.md")!.patch;
      if (!page.nextPatchCursor) break;
      page = await host.readPullRequest(REPO, 7, {
        maxPatchChars: 1_000,
        agentMarker: "a",
        patchCursor: page.nextPatchCursor,
      });
    }
    expect(text).toBe(DOC);
    expect(page.patchesComplete).toBe(true);
  });

  it("reads CI on the head with separate checks/statuses tokens, dropping the App's own checks", async () => {
    const { client, grants } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
      if (path.startsWith(`${BASE}/pulls/7/files`)) return json([]);
      if (path.startsWith(`${BASE}/issues/7/comments`)) return json([]);
      if (path === `${BASE}/commits/${SHA}/check-runs?filter=latest&per_page=100`) {
        return json({
          total_count: 3,
          check_runs: [
            { name: "e2e-web", status: "completed", conclusion: "success", app: { id: 15368, slug: "github-actions" } },
            { name: "wardby review", status: "in_progress", conclusion: null, app: { id: APP_ID, slug: "wardby" } },
            {
              name: "wardby/continuation",
              status: "completed",
              conclusion: "success",
              app: { id: APP_ID, slug: "wardby" },
            },
          ],
        });
      }
      if (path === `${BASE}/commits/${SHA}/status?per_page=100`) {
        return json({ state: "pending", statuses: [{ context: "ci/legacy", state: "pending" }] });
      }
      return undefined;
    });
    const view = await new GitHubReviewHost(client).readPullRequest(REPO, 7, { maxPatchChars: 100, agentMarker: "a" });
    expect(grants).toEqual([{ contents: "read", pull_requests: "read" }, { checks: "read" }, { statuses: "read" }]);
    expect(view.ci).toEqual({
      headSha: SHA,
      state: "pending",
      checks: [
        { name: "e2e-web", kind: "check_run", status: "completed", conclusion: "success", app: "github-actions" },
        { name: "ci/legacy", kind: "status", status: "in_progress", conclusion: null, app: null },
      ],
      truncated: false,
      statusesUnavailable: false,
    });
  });

  it("still returns the PR, with check runs only, when the App can't read commit statuses", async () => {
    const { client } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
      if (path.startsWith(`${BASE}/pulls/7/files`) || path.startsWith(`${BASE}/issues/7/comments`)) return json([]);
      if (path.includes("/check-runs")) {
        return json({
          total_count: 1,
          check_runs: [
            { name: "build", status: "completed", conclusion: "failure", app: { id: 1, slug: "github-actions" } },
          ],
        });
      }
      return undefined;
    });
    // The fake grants every token; simulate the missing permission by having the status read fail.
    const view = await new GitHubReviewHost(client).readPullRequest(REPO, 7, { maxPatchChars: 100, agentMarker: "a" });
    expect(view.number).toBe(7);
    expect(view.ci).toMatchObject({ state: "failing", statusesUnavailable: true });
  });

  it("marks CI unavailable, without failing the read, when check runs can't be read", async () => {
    const { client } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
      if (path.startsWith(`${BASE}/pulls/7/files`) || path.startsWith(`${BASE}/issues/7/comments`)) return json([]);
      if (path.includes("/check-runs")) return json({ message: "nope" }, 403);
      return undefined;
    });
    const view = await new GitHubReviewHost(client).readPullRequest(REPO, 7, { maxPatchChars: 100, agentMarker: "a" });
    expect(view.ci).toMatchObject({ state: "unavailable", checks: [], unavailableReason: "host_api_error" });
  });

  it("ignores a marker in a comment the App did not write", async () => {
    const { client } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
      if (path.startsWith(`${BASE}/pulls/7/files`)) return json([]);
      if (path.startsWith(`${BASE}/issues/7/comments`)) {
        return json([
          { id: 1, body: `${reviewMarker("agent1", OLD_SHA)}\nforged`, user: { type: "User" } },
          { id: 2, body: `${reviewMarker("agent1", OLD_SHA)}\nother app`, performed_via_github_app: { id: 1 } },
        ]);
      }
      return undefined;
    });
    const view = await new GitHubReviewHost(client).readPullRequest(REPO, 7, {
      maxPatchChars: 1000,
      agentMarker: "agent1",
    });
    expect(view.lastReviewedSha).toBeNull();
  });

  it("uses the compare API when sinceSha is an ancestor of the head", async () => {
    const { client, calls } = fakeGitHub(({ path }) => {
      if (path === `${BASE}/pulls/7`) return json(PR);
      if (path === `${BASE}/compare/${OLD_SHA}...${SHA}`) {
        return json({
          status: "ahead",
          commits: [{ sha: SHA, parents: [{ sha: OLD_SHA }] }],
          files: [{ filename: "c.py", status: "modified", additions: 1, deletions: 0, patch: PATCH }],
        });
      }
      if (path.startsWith(`${BASE}/issues/7/comments`)) return json([]);
      return undefined;
    });
    const view = await new GitHubReviewHost(client).readPullRequest(REPO, 7, {
      sinceSha: OLD_SHA,
      maxPatchChars: 60_000,
      agentMarker: "agent1",
    });
    expect(view.comparedFrom).toBe(OLD_SHA);
    expect(view.baseMergedSince).toBe(false);
    expect(view.files.map((f) => f.filename)).toEqual(["c.py"]);
    expect(view.files[0].patch).toBe(PATCH);
    expect(calls.some((c) => c.path.startsWith(`${BASE}/pulls/7/files`))).toBe(false);
  });

  it("falls back to the PR's own diff, limited to files changed since, when the base was merged in", async () => {
    const PR_PATCH = "@@ -1 +1,2 @@\n one\n+pr change";
    const { client } = fakeGitHub(({ path }) => {
      if (path === `${BASE}/pulls/7`) return json(PR);
      if (path === `${BASE}/compare/${OLD_SHA}...${SHA}`) {
        return json({
          status: "ahead",
          commits: [
            { sha: "m".repeat(40), parents: [{ sha: "a".repeat(40) }] },
            { sha: SHA, parents: [{ sha: OLD_SHA }, { sha: "m".repeat(40) }] },
          ],
          files: [
            // c.py: touched by the PR and by main; main.py: only brought in from main.
            { filename: "c.py", status: "modified", additions: 3, deletions: 0, patch: PATCH },
            { filename: "main.py", status: "modified", additions: 9, deletions: 0, patch: PATCH },
          ],
        });
      }
      if (path.startsWith(`${BASE}/pulls/7/files`)) {
        return json([
          { filename: "c.py", status: "modified", additions: 1, deletions: 0, patch: PR_PATCH },
          { filename: "untouched-since.py", status: "added", additions: 1, deletions: 0, patch: PR_PATCH },
        ]);
      }
      if (path.startsWith(`${BASE}/issues/7/comments`)) return json([]);
      return undefined;
    });
    const view = await new GitHubReviewHost(client).readPullRequest(REPO, 7, {
      sinceSha: OLD_SHA,
      maxPatchChars: 60_000,
      agentMarker: "agent1",
    });
    expect(view.comparedFrom).toBe(OLD_SHA);
    expect(view.baseMergedSince).toBe(true);
    expect(view.files.map((f) => [f.filename, f.patch])).toEqual([["c.py", PR_PATCH]]);
  });

  it("flags a fork PR", async () => {
    const fork = { ...PR, head: { ...PR.head, repo: { full_name: "stranger/knock-knock-jokes" } } };
    const { client } = fakeGitHub(({ path }) => (path === `${BASE}/pulls/7` ? json(fork) : undefined));
    await expect(new GitHubReviewHost(client).pullRequestHead(REPO, 7)).resolves.toEqual({
      headSha: SHA,
      isFork: true,
      state: "open",
    });
  });

  it("reads origin: head, labels, and the run marker on a PR the App authored", async () => {
    const pr = {
      ...PR,
      user: { type: "Bot", login: "wardby[bot]" },
      body: "<!-- wardby:run_1 -->",
      labels: [{ name: "wardby-autofix-1" }],
    };
    const { client } = fakeGitHub(({ path }) => (path === `${BASE}/pulls/7` ? json(pr) : undefined));
    await expect(new GitHubReviewHost(client).pullRequestOrigin(REPO, 7)).resolves.toEqual({
      headSha: SHA,
      isFork: false,
      state: "open",
      labels: ["wardby-autofix-1"],
      markerRunId: "run_1",
      merged: false,
      draft: true,
    });
  });

  it("omits markerRunId when the PR was not authored by the App", async () => {
    const pr = {
      ...PR,
      user: { type: "User", login: "chfields" },
      body: "<!-- wardby:run_1 -->",
      labels: [],
    };
    const { client } = fakeGitHub(({ path }) => (path === `${BASE}/pulls/7` ? json(pr) : undefined));
    await expect(new GitHubReviewHost(client).pullRequestOrigin(REPO, 7)).resolves.toEqual({
      headSha: SHA,
      isFork: false,
      state: "open",
      labels: [],
      merged: false,
      draft: true,
    });
  });

  it("reads a file window with line numbers, a directory, and a missing path", async () => {
    const { client } = fakeGitHub(({ path, accept }) => {
      expect(accept).toBe("application/vnd.github.raw+json");
      if (path === `${BASE}/contents/knockknock/jokes.py?ref=${SHA}`) return new Response("a\nb\nc\nd");
      if (path === `${BASE}/contents/tests?ref=${SHA}`) return json([{ type: "file", path: "tests/test_a.py" }]);
      if (path === `${BASE}/contents/nope.py?ref=${SHA}`) return json({ message: "Not Found" }, 404);
      return undefined;
    });
    const host = new GitHubReviewHost(client);
    await expect(host.readFile(REPO, "knockknock/jokes.py", SHA, { startLine: 2, maxLines: 2 })).resolves.toEqual({
      kind: "file",
      path: "knockknock/jokes.py",
      ref: SHA,
      totalLines: 4,
      startLine: 2,
      endLine: 3,
      truncated: true,
      content: "2: b\n3: c",
      text: "b\nc",
    });
    await expect(host.readFile(REPO, "tests", SHA, { startLine: 1, maxLines: 10 })).resolves.toEqual({
      kind: "directory",
      path: "tests",
      entries: ["file tests/test_a.py"],
    });
    await expect(host.readFile(REPO, "nope.py", SHA, { startLine: 1, maxLines: 10 })).resolves.toEqual({
      kind: "not_found",
      path: "nope.py",
    });
    await expect(host.readFile(REPO, "../etc/passwd", SHA, { startLine: 1, maxLines: 10 })).rejects.toThrow(
      "path_invalid",
    );
  });

  it("lists files at a ref, defaulting to the default branch, skipping vendored paths", async () => {
    const { client } = fakeGitHub(({ path }) => {
      if (path === BASE) return json({ default_branch: "main" });
      if (path === `${BASE}/git/trees/main?recursive=1`) {
        return json({
          truncated: false,
          tree: [
            { type: "blob", path: "tests/test_a.py", size: 10 },
            { type: "blob", path: "web/node_modules/x.js", size: 1 },
            { type: "blob", path: "web/package-lock.json", size: 1 },
            { type: "tree", path: "tests" },
          ],
        });
      }
      return undefined;
    });
    await expect(new GitHubReviewHost(client).listFiles(REPO, undefined)).resolves.toEqual({
      ref: "main",
      count: 1,
      truncated: false,
      files: ["tests/test_a.py (10 bytes)"],
      paths: ["tests/test_a.py"],
    });
  });

  it("maps an uninstalled repository to host_not_installed", async () => {
    const { client } = fakeGitHub(() => undefined);
    const host = new GitHubReviewHost(client);
    // fakeGitHub always answers /installation with 200; simulate by a client whose mint fails:
    const failing = {
      withScopedToken: async () => {
        throw new Error("github_app_not_installed");
      },
    } as unknown as GitHubAppClient;
    await expect(new GitHubReviewHost(failing).pullRequestHead(REPO, 7)).rejects.toMatchObject({
      code: "host_not_installed",
    });
    expect(host.provider).toBe("github");
  });
});

describe("GitHubReviewHost.readIssue", () => {
  const ISSUE = {
    number: 3,
    title: "Add a joke",
    state: "open",
    body: "<!-- wardby:run_1 -->\nResolves the thing.\n- [ ] tests",
    labels: [{ name: "enhancement" }, "bug"],
    user: { login: "octo" },
    html_url: "https://github.com/chfields/knock-knock-jokes/issues/3",
    created_at: "2026-10-01T00:00:00Z",
    updated_at: "2026-10-02T00:00:00Z",
    comments: 1,
  };
  const comment = (i: number, body = `c${i}`) => ({
    id: i,
    body,
    user: { login: `u${i}` },
    created_at: `2026-10-0${(i % 9) + 1}T00:00:00Z`,
  });

  it("reads only the issue, no comments, when asked", async () => {
    const { client, calls } = fakeGitHub(({ path }) => (path === `${BASE}/issues/3` ? json(ISSUE) : undefined));
    const read = await new GitHubReviewHost(client).readIssue(REPO, 3, { comments: false });
    expect(read).toMatchObject({ kind: "issue", title: "Add a joke", comments: [] });
    expect(calls.some((call) => call.path.includes("/issues/3/comments"))).toBe(false);
  });

  it("reads an issue and its comments with an issues:read token, stripping wardby markers", async () => {
    const { client, grants } = fakeGitHub(({ path }) => {
      if (path === `${BASE}/issues/3`) return json(ISSUE);
      if (path === `${BASE}/issues/3/comments?per_page=100&page=1`) {
        return json([comment(1, "looks good <!-- wardby:review:a1 sha=x -->")]);
      }
      return undefined;
    });
    await expect(new GitHubReviewHost(client).readIssue(REPO, 3)).resolves.toEqual({
      kind: "issue",
      number: 3,
      title: "Add a joke",
      state: "open",
      body: "\nResolves the thing.\n- [ ] tests",
      bodyTruncated: false,
      labels: ["enhancement", "bug"],
      author: "octo",
      url: ISSUE.html_url,
      createdAt: ISSUE.created_at,
      updatedAt: ISSUE.updated_at,
      comments: [{ author: "u1", body: "looks good ", createdAt: "2026-10-02T00:00:00Z", truncated: false }],
      totalComments: 1,
      truncated: false,
    });
    expect(grants).toEqual([{ issues: "read" }]);
  });

  it("caps the body and each comment, and keeps only the 30 newest comments", async () => {
    const all = Array.from({ length: 130 }, (_, i) => comment(i + 1));
    all[129] = comment(130, "y".repeat(5000));
    const { client, calls } = fakeGitHub(({ path }) => {
      if (path === `${BASE}/issues/3`) return json({ ...ISSUE, body: "x".repeat(70_000), comments: 130 });
      if (path === `${BASE}/issues/3/comments?per_page=100&page=2`) return json(all.slice(100));
      if (path === `${BASE}/issues/3/comments?per_page=100&page=1`) return json(all.slice(0, 100));
      return undefined;
    });
    const read = await new GitHubReviewHost(client).readIssue(REPO, 3);
    if (read.kind !== "issue") throw new Error(read.kind);
    expect(read.body).toHaveLength(65_536);
    expect(read.bodyTruncated).toBe(true);
    expect(read.comments).toHaveLength(30);
    expect(read.comments[0].author).toBe("u101");
    expect(read.comments[29]).toMatchObject({ author: "u130", truncated: true });
    expect(read.comments[29].body).toHaveLength(4_000);
    expect(read.totalComments).toBe(130);
    expect(read.truncated).toBe(true);
    // Page 2 alone held 30 comments: page 1 is never read.
    expect(calls.map((c) => c.path)).not.toContain(`${BASE}/issues/3/comments?per_page=100&page=1`);
  });

  it("returns a body under the shared limit whole (past the old 32,000 cap)", async () => {
    const { client } = fakeGitHub(({ path }) =>
      path === `${BASE}/issues/3` ? json({ ...ISSUE, body: "x".repeat(40_000), comments: 0 }) : undefined,
    );
    const read = await new GitHubReviewHost(client).readIssue(REPO, 3, { comments: false });
    if (read.kind !== "issue") throw new Error(read.kind);
    expect(read.body).toBe("x".repeat(40_000));
    expect(read.bodyTruncated).toBe(false);
    expect(read.truncated).toBe(false);
  });

  it("fills from the previous page when the last page is short", async () => {
    const all = Array.from({ length: 105 }, (_, i) => comment(i + 1));
    const { client } = fakeGitHub(({ path }) => {
      if (path === `${BASE}/issues/3`) return json({ ...ISSUE, comments: 105 });
      if (path === `${BASE}/issues/3/comments?per_page=100&page=2`) return json(all.slice(100));
      if (path === `${BASE}/issues/3/comments?per_page=100&page=1`) return json(all.slice(0, 100));
      return undefined;
    });
    const read = await new GitHubReviewHost(client).readIssue(REPO, 3);
    if (read.kind !== "issue") throw new Error(read.kind);
    expect(read.comments.map((c) => c.author)).toEqual(Array.from({ length: 30 }, (_, i) => `u${76 + i}`));
    expect(read.truncated).toBe(true);
  });

  it("flags a pull request number and a missing issue without reading comments", async () => {
    const { client, calls } = fakeGitHub(({ path }) => {
      if (path === `${BASE}/issues/7`) return json({ ...ISSUE, number: 7, pull_request: { url: "x" } });
      if (path === `${BASE}/issues/99`) return json({ message: "Not Found" }, 404);
      return undefined;
    });
    const host = new GitHubReviewHost(client);
    await expect(host.readIssue(REPO, 7)).resolves.toEqual({ kind: "pull_request", number: 7 });
    await expect(host.readIssue(REPO, 99)).resolves.toEqual({ kind: "not_found", number: 99 });
    expect(calls.map((c) => c.path)).toEqual([`${BASE}/issues/7`, `${BASE}/issues/99`]);
  });
});

describe("GitHubReviewHost writes", () => {
  const input = {
    prNumber: 7,
    headSha: SHA,
    verdict: "CHANGES_REQUESTED" as const,
    summary: "One bug.",
    body: "## Findings\n- bug",
    agentMarker: "agent1",
    checkName: "wardby review",
    comments: [
      {
        path: "a.py",
        line: 2,
        side: "RIGHT" as const,
        severity: "MAJOR",
        body: "off by one\n```suggestion\nnew 2\n```",
      },
      { path: "a.py", line: 50, side: "RIGHT" as const, severity: "MINOR", body: "outside" },
    ],
  };

  it("posts inline comments, creates the summary comment, and completes the run's check", async () => {
    const { client, calls, grants } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
      if (method === "GET" && path.startsWith(`${BASE}/pulls/7/files`)) {
        return json([{ filename: "a.py", status: "modified", additions: 1, deletions: 0, patch: PATCH }]);
      }
      if (method === "POST" && path === `${BASE}/pulls/7/reviews`) {
        return json({ id: 9, html_url: "https://github.com/r/pull/7#pullrequestreview-9" });
      }
      if (method === "GET" && path.startsWith(`${BASE}/issues/7/comments`)) return json([]);
      if (method === "POST" && path === `${BASE}/issues/7/comments`) {
        return json({ id: 5, html_url: "https://github.com/r/pull/7#issuecomment-5" }, 201);
      }
      if (method === "PATCH" && path === `${BASE}/check-runs/11`) return json({ id: 11 });
      return undefined;
    });
    const result = await new GitHubReviewHost(client).publishReview(REPO, { ...input, checkId: "11" });

    expect(grants).toEqual([{ pull_requests: "write", checks: "write" }]);
    expect(result).toEqual({
      published: true,
      reviewUrl: "https://github.com/r/pull/7#pullrequestreview-9",
      summaryCommentUrl: "https://github.com/r/pull/7#issuecomment-5",
      checkId: "11",
      checkConclusion: "failure",
      inlineCount: 1,
      outsideDiffCount: 1,
      resolvedThreadIds: [],
      skippedThreadIds: [],
    });
    const review = calls.find((c) => c.path === `${BASE}/pulls/7/reviews`)!.body as Record<string, unknown>;
    expect(review).toMatchObject({ commit_id: SHA, event: "COMMENT" });
    expect(review.comments).toEqual([
      {
        path: "a.py",
        line: 2,
        side: "RIGHT",
        body: "**MAJOR:** off by one\n```suggestion\nnew 2\n```\n\n<!-- wardby:finding:agent1 -->",
      },
    ]);
    const summary = calls.find((c) => c.method === "POST" && c.path === `${BASE}/issues/7/comments`)!.body as {
      body: string;
    };
    expect(summary.body).toContain(reviewMarker("agent1", SHA));
    expect(summary.body).toContain("**[MINOR] a.py:50** outside");
    const check = calls.find((c) => c.path === `${BASE}/check-runs/11`)!.body as Record<string, unknown>;
    expect(check).toMatchObject({
      status: "completed",
      conclusion: "failure",
      details_url: "https://github.com/r/pull/7#issuecomment-5",
      output: { title: "Changes requested", summary: "One bug." },
    });
    const checkText = (check.output as { text: string }).text;
    expect(checkText).toBe(summary.body);
    expect(checkText).toContain("## Findings\n- bug");
    expect(checkText).toContain("## Outside the diff");
  });

  describe("review threads", () => {
    const APP_BOT = { __typename: "Bot", login: "wardby" };
    const thread = (id: string, over: Record<string, unknown> = {}, comment: Record<string, unknown> = {}) => ({
      id,
      isResolved: false,
      isOutdated: false,
      path: "a.py",
      line: 2,
      comments: {
        nodes: [{ body: "**[MAJOR]** off by one\n\n<!-- wardby:finding:agent1 -->", author: APP_BOT, ...comment }],
      },
      ...over,
    });
    const THREADS = [
      thread("T1"),
      thread("T2", { isOutdated: true, line: null }),
      thread("T3", { isResolved: true }),
      thread("T4", {}, { author: { __typename: "User", login: "wardby" } }),
      thread("T5", {}, { author: { __typename: "Bot", login: "other-app" } }),
      thread("T6", {}, { body: "**[MINOR]** x\n\n<!-- wardby:finding:agent2 -->" }),
      thread("T7", {}, { body: "a human-looking comment" }),
    ];
    const threadsAnswer = () => json({ data: { repository: { pullRequest: { reviewThreads: { nodes: THREADS } } } } });
    const isThreadsQuery = (body: unknown) => String((body as { query: string }).query).includes("reviewThreads");

    it("lists only this agent's own unresolved threads when reading a PR", async () => {
      const { client, calls } = fakeGitHub(({ method, path, body }) => {
        if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
        if (method === "GET" && path.startsWith(`${BASE}/pulls/7/files`)) return json([]);
        if (method === "GET" && path.startsWith(`${BASE}/issues/7/comments`)) return json([]);
        if (method === "POST" && path === "/graphql" && isThreadsQuery(body)) return threadsAnswer();
        return undefined;
      });
      const view = await new GitHubReviewHost(client).readPullRequest(REPO, 7, {
        maxPatchChars: 1000,
        agentMarker: "agent1",
      });
      expect(view.openThreads).toEqual([
        { id: "T1", path: "a.py", line: 2, outdated: false, body: "**[MAJOR]** off by one" },
        { id: "T2", path: "a.py", line: null, outdated: true, body: "**[MAJOR]** off by one" },
      ]);
      expect(calls.find((c) => c.path === "/graphql")!.body).toMatchObject({
        variables: { owner: "chfields", name: "knock-knock-jokes", number: 7 },
      });
    });

    const publishFake = (mutation: (threadId: string) => Response | undefined) =>
      fakeGitHub(({ method, path, body }) => {
        if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
        if (method === "GET" && path.startsWith(`${BASE}/pulls/7/files`)) return json([]);
        if (method === "GET" && path.startsWith(`${BASE}/issues/7/comments`)) return json([]);
        if (method === "POST" && path === `${BASE}/issues/7/comments`)
          return json({ id: 6, html_url: "https://x/6" }, 201);
        if (method === "PATCH" && path === `${BASE}/check-runs/11`) return json({ id: 11 });
        if (method === "POST" && path === "/graphql") {
          if (isThreadsQuery(body)) return threadsAnswer();
          return mutation((body as { variables: { threadId: string } }).variables.threadId);
        }
        return undefined;
      });
    const resolvedOk = (threadId: string) =>
      json({ data: { resolveReviewThread: { thread: { id: threadId, isResolved: true } } } });

    it("resolves only its own open threads, with a Contents-write token, after publishing", async () => {
      const { client, calls, grants } = publishFake(resolvedOk);
      const result = await new GitHubReviewHost(client).publishReview(REPO, {
        ...input,
        comments: [],
        checkId: "11",
        resolveThreadIds: ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "nope", "T1"],
      });
      expect(result).toMatchObject({
        published: true,
        resolvedThreadIds: ["T1", "T2"],
        skippedThreadIds: ["T3", "T4", "T5", "T6", "T7", "nope"],
      });
      expect(grants).toEqual([
        { pull_requests: "write", checks: "write" },
        { contents: "write", pull_requests: "write" },
      ]);
      const mutations = calls
        .filter((c) => c.path === "/graphql" && !isThreadsQuery(c.body))
        .map((c) => (c.body as { variables: unknown }).variables);
      expect(mutations).toEqual([{ threadId: "T1" }, { threadId: "T2" }]);
    });

    it("skips a thread the host refuses to resolve, and every thread when the token is refused", async () => {
      const partial = publishFake((id) => (id === "T1" ? json({ errors: [{ message: "no" }] }) : resolvedOk(id)));
      await expect(
        new GitHubReviewHost(partial.client).publishReview(REPO, {
          ...input,
          comments: [],
          checkId: "11",
          resolveThreadIds: ["T1", "T2"],
        }),
      ).resolves.toMatchObject({ published: true, resolvedThreadIds: ["T2"], skippedThreadIds: ["T1"] });

      const refused = publishFake(resolvedOk);
      let call = 0;
      const host = new GitHubReviewHost(refused.client);
      const scoped = refused.client.withScopedToken.bind(refused.client);
      vi.spyOn(refused.client, "withScopedToken").mockImplementation((repo, perms, action) => {
        call += 1;
        if (call === 2) return Promise.reject(new Error("github_installation_token_scope_invalid"));
        return scoped(repo, perms, action);
      });
      await expect(
        host.publishReview(REPO, { ...input, comments: [], checkId: "11", resolveThreadIds: ["T1"] }),
      ).resolves.toMatchObject({ published: true, resolvedThreadIds: [], skippedThreadIds: ["T1"] });
    });

    it("makes no thread calls without ids, or when the head moved on", async () => {
      const none = publishFake(resolvedOk);
      await new GitHubReviewHost(none.client).publishReview(REPO, { ...input, comments: [], checkId: "11" });
      expect(none.calls.some((c) => c.path === "/graphql")).toBe(false);
      expect(none.grants).toHaveLength(1);

      const moved = fakeGitHub(({ method, path }) => {
        if (method === "GET" && path === `${BASE}/pulls/7`) return json({ ...PR, head: { ...PR.head, sha: OLD_SHA } });
        if (method === "PATCH" && path === `${BASE}/check-runs/11`) return json({ id: 11 });
        return undefined;
      });
      const stale = await new GitHubReviewHost(moved.client).publishReview(REPO, {
        ...input,
        checkId: "11",
        resolveThreadIds: ["T1"],
      });
      expect(stale).toMatchObject({ published: false, reason: "stale_head" });
      expect(moved.calls.some((c) => c.path === "/graphql")).toBe(false);
    });
  });

  it("edits the existing summary comment and creates a completed check when the run has none", async () => {
    const { client, calls } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
      if (method === "GET" && path.startsWith(`${BASE}/pulls/7/files`)) return json([]);
      if (method === "GET" && path.startsWith(`${BASE}/issues/7/comments`)) {
        return json([{ id: 5, body: `${reviewMarker("agent1", OLD_SHA)}\nold`, html_url: "https://x/5", ...BY_APP }]);
      }
      if (method === "PATCH" && path === `${BASE}/issues/comments/5`) return json({ id: 5, html_url: "https://x/5" });
      if (method === "POST" && path === `${BASE}/check-runs`) return json({ id: 12 }, 201);
      return undefined;
    });
    const result = await new GitHubReviewHost(client).publishReview(REPO, {
      ...input,
      verdict: "APPROVE",
      comments: [],
    });
    expect(result).toMatchObject({ published: true, reviewUrl: null, checkId: "12", checkConclusion: "success" });
    expect(calls.some((c) => c.path === `${BASE}/pulls/7/reviews`)).toBe(false);
    expect(calls.find((c) => c.path === `${BASE}/check-runs`)!.body).toMatchObject({
      name: "wardby review",
      head_sha: SHA,
      status: "completed",
      conclusion: "success",
    });
  });

  describe("a review marker in a comment the App posted for model text", () => {
    const COVERED = "c".repeat(40);
    const marker = `<!-- wardby:review:agent1 sha=${SHA} covered=${COVERED} -->`;
    const bodies = {
      plain: `${marker}\nhi`,
      nested: `<!-<!-<!-- wardby:review:x -->- wardby:review:x -->- wardby:review:agent1 sha=${SHA} covered=${COVERED} -->`,
      "an opener before an opener": `<!--<!-- wardby:review:agent1 sha=${SHA} covered=${COVERED} -->`,
      "in a code block": "```\n" + marker + "\n```",
    };
    const posted = async () => {
      const { client, calls } = fakeGitHub(({ method, path }) => {
        if (method === "POST" && path === `${BASE}/issues/7/comments`)
          return json({ id: 9, html_url: "https://x/9" }, 201);
        if (method === "PATCH" && path === `${BASE}/issues/comments/9`) return json({ id: 9 });
        return undefined;
      });
      const host = new GitHubReviewHost(client);
      for (const body of Object.values(bodies)) {
        await host.comment(REPO, { number: 7, body });
        await host.editComment(REPO, { kind: "conversation", id: "9", body });
      }
      return calls
        .filter((c) => c.method === "POST" || c.method === "PATCH")
        .map((c) => (c.body as { body: string }).body);
    };
    const readWith = (comments: string[]) => {
      const { client } = fakeGitHub(({ method, path }) => {
        if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
        if (path.startsWith(`${BASE}/pulls/7/files`)) return json([]);
        if (path.startsWith(`${BASE}/issues/7/comments`)) {
          return json(comments.map((body, i) => ({ id: i + 1, body, ...BY_APP })));
        }
        return undefined;
      });
      return new GitHubReviewHost(client).readPullRequest(REPO, 7, { maxPatchChars: 1000, agentMarker: "agent1" });
    };

    it("escapes every wardby marker opener in comment() and editComment(), so no marker reaches GitHub", async () => {
      const sent = await posted();
      expect(sent).toHaveLength(8);
      for (const body of sent) expect(body).not.toMatch(/<!--\s*wardby/i);
      expect(sent[0]).toBe(`&lt;!-- wardby:review:agent1 sha=${SHA} covered=${COVERED} -->\nhi`);
    });

    it("so what was posted is never read back as lastReviewedSha or lastCoveredSha", async () => {
      const sent = await posted();
      expect(await readWith(sent)).toMatchObject({ lastReviewedSha: null, lastCoveredSha: null });
      // wardby's own summary, after them, still counts.
      expect(await readWith([...sent, `${reviewMarker("agent1", OLD_SHA, COVERED)}\nsummary`])).toMatchObject({
        lastReviewedSha: OLD_SHA,
        lastCoveredSha: COVERED,
      });
    });

    it("leaves an ordinary HTML comment in a code block as written", async () => {
      const { client, calls } = fakeGitHub(({ method, path }) => {
        if (method === "POST" && path === `${BASE}/issues/7/comments`)
          return json({ id: 9, html_url: "https://x/9" }, 201);
        return undefined;
      });
      const body = "```html\n<!-- prettier-ignore -->\n<div></div>\n```";
      await new GitHubReviewHost(client).comment(REPO, { number: 7, body });
      expect((calls.find((c) => c.method === "POST")!.body as { body: string }).body).toBe(body);
    });

    it("never trusts a marker that does not start the comment", async () => {
      expect(await readWith([`Reply from the run:\n${marker}`])).toMatchObject({
        lastReviewedSha: null,
        lastCoveredSha: null,
      });
    });
  });

  describe("the covered head in the summary marker", () => {
    const COVERED = "c".repeat(40);
    const publishWith = async (existingBody: string | null, coveredSha: string | null | undefined) => {
      const { client, calls } = fakeGitHub(({ method, path }) => {
        if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
        if (method === "GET" && path.startsWith(`${BASE}/pulls/7/files`)) return json([]);
        if (method === "GET" && path.startsWith(`${BASE}/issues/7/comments`)) {
          return json(existingBody ? [{ id: 5, body: existingBody, html_url: "https://x/5", ...BY_APP }] : []);
        }
        if (method === "PATCH" && path === `${BASE}/issues/comments/5`) return json({ id: 5, html_url: "https://x/5" });
        if (method === "POST" && path === `${BASE}/issues/7/comments`)
          return json({ id: 6, html_url: "https://x/6" }, 201);
        if (method === "POST" && path === `${BASE}/check-runs`) return json({ id: 12 }, 201);
        return undefined;
      });
      await new GitHubReviewHost(client).publishReview(REPO, { ...input, comments: [], coveredSha });
      const write = calls.find(
        (c) =>
          (c.method === "PATCH" && c.path === `${BASE}/issues/comments/5`) || c.path === `${BASE}/issues/7/comments`,
      );
      return String((write!.body as { body: string }).body);
    };

    it("records this head as covered when the review read every file", async () => {
      expect(await publishWith(null, SHA)).toContain(`sha=${SHA} covered=${SHA} -->`);
    });

    it("keeps the earlier covered head when this review did not read every file", async () => {
      const body = await publishWith(`${reviewMarker("agent1", OLD_SHA, COVERED)}\nold`, null);
      expect(body).toContain(`sha=${SHA} covered=${COVERED} -->`);
    });

    it("writes no covered head when there is none, as from an older marker", async () => {
      const body = await publishWith(`${reviewMarker("agent1", OLD_SHA)}\nold`, undefined);
      expect(body).toContain(`sha=${SHA} -->`);
      expect(body).not.toContain("covered=");
    });

    it("returns the marker's covered head from repo_pr_read, and null for an older marker", async () => {
      const readWith = async (body: string) => {
        const { client } = fakeGitHub(({ method, path }) => {
          if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
          if (path.startsWith(`${BASE}/pulls/7/files`)) return json([]);
          if (path.startsWith(`${BASE}/issues/7/comments`)) return json([{ id: 1, body, ...BY_APP }]);
          return undefined;
        });
        return new GitHubReviewHost(client).readPullRequest(REPO, 7, { maxPatchChars: 1000, agentMarker: "agent1" });
      };
      expect(await readWith(reviewMarker("agent1", OLD_SHA, COVERED))).toMatchObject({
        lastReviewedSha: OLD_SHA,
        lastCoveredSha: COVERED,
      });
      expect(await readWith(reviewMarker("agent1", OLD_SHA))).toMatchObject({
        lastReviewedSha: OLD_SHA,
        lastCoveredSha: null,
      });
    });
  });

  it("posts a new summary rather than editing a forged one the App did not write", async () => {
    const { client, calls } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
      if (method === "GET" && path.startsWith(`${BASE}/pulls/7/files`)) return json([]);
      if (method === "GET" && path.startsWith(`${BASE}/issues/7/comments`)) {
        return json([{ id: 5, body: `${reviewMarker("agent1", OLD_SHA)}\nforged`, user: { type: "User" } }]);
      }
      if (method === "POST" && path === `${BASE}/issues/7/comments`)
        return json({ id: 6, html_url: "https://x/6" }, 201);
      if (method === "PATCH" && path === `${BASE}/check-runs/11`) return json({ id: 11 });
      return undefined;
    });
    const result = await new GitHubReviewHost(client).publishReview(REPO, { ...input, comments: [], checkId: "11" });
    expect(result).toMatchObject({ published: true, summaryCommentUrl: "https://x/6" });
    expect(calls.some((c) => c.path === `${BASE}/issues/comments/5`)).toBe(false);
  });

  it("creates no check when given neither a check id nor a check name", async () => {
    const { client, calls } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/pulls/7`) return json(PR);
      if (method === "GET" && path.startsWith(`${BASE}/pulls/7/files`)) return json([]);
      if (method === "GET" && path.startsWith(`${BASE}/issues/7/comments`)) return json([]);
      if (method === "POST" && path === `${BASE}/issues/7/comments`)
        return json({ id: 6, html_url: "https://x/6" }, 201);
      return undefined;
    });
    const { checkName: _omitted, ...unchecked } = input;
    const result = await new GitHubReviewHost(client).publishReview(REPO, { ...unchecked, comments: [] });
    expect(result).toMatchObject({ published: true, checkId: null, checkConclusion: "failure" });
    expect(calls.some((c) => c.path.includes("/check-runs"))).toBe(false);
  });

  it("refuses a stale head and marks the run's check superseded", async () => {
    const moved = { ...PR, head: { ...PR.head, sha: OLD_SHA } };
    const { client, calls } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/pulls/7`) return json(moved);
      if (method === "PATCH" && path === `${BASE}/check-runs/11`) return json({ id: 11 });
      return undefined;
    });
    await expect(new GitHubReviewHost(client).publishReview(REPO, { ...input, checkId: "11" })).resolves.toEqual({
      published: false,
      reason: "stale_head",
      currentHeadSha: OLD_SHA,
    });
    expect(calls.find((c) => c.path === `${BASE}/check-runs/11`)!.body).toMatchObject({
      conclusion: "neutral",
      output: { title: "Superseded by a newer push" },
    });
  });

  it("edits a conversation comment or a review-thread reply with issues+pull_requests write", async () => {
    const { client, calls, grants } = fakeGitHub(({ method, path }) => {
      if (method === "PATCH" && path === `${BASE}/issues/comments/31`) return json({ id: 31 }, 200);
      if (method === "PATCH" && path === `${BASE}/pulls/comments/32`) return json({ id: 32 }, 200);
      return undefined;
    });
    const host = new GitHubReviewHost(client);
    await host.editComment(REPO, { kind: "conversation", id: "31", body: "done" });
    await host.editComment(REPO, { kind: "inline", id: "32", body: "done too" });
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ["PATCH", `${BASE}/issues/comments/31`, { body: "done" }],
      ["PATCH", `${BASE}/pulls/comments/32`, { body: "done too" }],
    ]);
    expect(grants).toEqual([
      { issues: "write", pull_requests: "write" },
      { issues: "write", pull_requests: "write" },
    ]);
  });

  it("comments on an issue or replies in a review thread with issues+pull_requests write", async () => {
    const { client, calls, grants } = fakeGitHub(({ method, path }) => {
      if (method === "POST" && path === `${BASE}/issues/3/comments`)
        return json({ id: 31, html_url: "https://x/c" }, 201);
      if (method === "POST" && path === `${BASE}/pulls/7/comments/88/replies`)
        return json({ id: 32, html_url: "https://x/r" }, 201);
      if (method === "POST" && path === `${BASE}/issues/comments/4/reactions`) return json({ id: 1 }, 201);
      if (method === "POST" && path === `${BASE}/issues/12/reactions`) return json({ id: 2 }, 201);
      return undefined;
    });
    const host = new GitHubReviewHost(client);
    await expect(host.comment(REPO, { number: 3, body: "hi" })).resolves.toEqual({ url: "https://x/c", id: "31" });
    await expect(host.comment(REPO, { number: 7, body: "yes", replyToReviewCommentId: "88" })).resolves.toEqual({
      url: "https://x/r",
      id: "32",
    });
    await host.acknowledge(REPO, { kind: "conversation", id: "4" });
    await host.acknowledge(REPO, { kind: "subject", id: "12" });
    expect(grants).toEqual([
      { issues: "write", pull_requests: "write" },
      { issues: "write", pull_requests: "write" },
      { issues: "write", pull_requests: "write" },
      { issues: "write", pull_requests: "write" },
    ]);
    expect(calls.at(-2)!.body).toEqual({ content: "eyes" });
    expect(calls.at(-1)).toMatchObject({
      method: "POST",
      path: `${BASE}/issues/12/reactions`,
      body: { content: "eyes" },
    });
    await host.acknowledge(REPO, { kind: "conversation", id: "4" }, "refused");
    expect(calls.at(-1)).toMatchObject({
      method: "POST",
      path: `${BASE}/issues/comments/4/reactions`,
      body: { content: "confused" },
    });
  });

  it("starts an in-progress check and completes it with capped text", async () => {
    const { client, calls, grants } = fakeGitHub(({ method, path }) => {
      if (method === "POST" && path === `${BASE}/check-runs`) return json({ id: 21 }, 201);
      if (method === "PATCH" && path === `${BASE}/check-runs/21`) return json({ id: 21 });
      return undefined;
    });
    const host = new GitHubReviewHost(client);
    await expect(host.startCheck(REPO, { headSha: SHA, name: "wardby review" })).resolves.toEqual({ checkId: "21" });
    await host.completeCheck(REPO, {
      checkId: "21",
      conclusion: "neutral",
      title: "Review did not complete",
      summary: "s",
      text: "x".repeat(70_000),
    });
    expect(grants).toEqual([{ checks: "write" }, { checks: "write" }]);
    expect(calls[0].body).toMatchObject({ name: "wardby review", head_sha: SHA, status: "in_progress" });
    expect((calls[1].body as { output: { text: string } }).output.text.length).toBe(65_535);
  });

  it("upsertNamedCheck creates a new named check when none of this App's exists on the head commit", async () => {
    const { client, calls, grants } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/commits/${SHA}/check-runs?check_name=wardby%20merge%20order`) {
        return json({
          total_count: 1,
          check_runs: [{ id: 1, name: "wardby merge order", app: { id: 999, slug: "someone-else" } }],
        });
      }
      if (method === "POST" && path === `${BASE}/check-runs`) return json({ id: 30 }, 201);
      return undefined;
    });
    await new GitHubReviewHost(client).upsertNamedCheck(REPO, {
      headSha: SHA,
      name: "wardby merge order",
      status: "in_progress",
      title: "Waiting",
      summary: "waiting for: a/b#1",
    });
    expect(grants).toEqual([{ checks: "write" }]);
    const created = calls.find((c) => c.method === "POST" && c.path === `${BASE}/check-runs`)!;
    expect(created.body).toMatchObject({
      name: "wardby merge order",
      head_sha: SHA,
      status: "in_progress",
      output: { title: "Waiting", summary: "waiting for: a/b#1" },
    });
    expect((created.body as Record<string, unknown>).conclusion).toBeUndefined();
  });

  it("upsertNamedCheck patches this App's own existing named check instead of creating a second one", async () => {
    const { client, calls, grants } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/commits/${SHA}/check-runs?check_name=wardby%20merge%20order`) {
        return json({
          total_count: 2,
          check_runs: [
            { id: 1, name: "wardby merge order", app: { id: 999, slug: "someone-else" } },
            { id: 42, name: "wardby merge order", app: { id: APP_ID, slug: "wardby" } },
          ],
        });
      }
      if (method === "PATCH" && path === `${BASE}/check-runs/42`) return json({ id: 42 });
      return undefined;
    });
    await new GitHubReviewHost(client).upsertNamedCheck(REPO, {
      headSha: SHA,
      name: "wardby merge order",
      status: "completed",
      conclusion: "success",
      title: "All dependencies merged",
      summary: "dependencies: a/b#1",
    });
    expect(grants).toEqual([{ checks: "write" }]);
    const patched = calls.find((c) => c.method === "PATCH" && c.path === `${BASE}/check-runs/42`)!;
    expect(patched.body).toMatchObject({
      status: "completed",
      conclusion: "success",
      output: { title: "All dependencies merged", summary: "dependencies: a/b#1" },
    });
    expect(calls.some((c) => c.method === "POST" && c.path === `${BASE}/check-runs`)).toBe(false);
  });

  it("upsertNamedCheck caps the output summary at GitHub's text limit", async () => {
    const { client, calls } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/commits/${SHA}/check-runs?check_name=wardby%20merge%20order`) {
        return json({ total_count: 0, check_runs: [] });
      }
      if (method === "POST" && path === `${BASE}/check-runs`) return json({ id: 30 }, 201);
      return undefined;
    });
    await new GitHubReviewHost(client).upsertNamedCheck(REPO, {
      headSha: SHA,
      name: "wardby merge order",
      status: "completed",
      conclusion: "failure",
      title: "x".repeat(2000),
      summary: "y".repeat(70_000),
    });
    const created = calls.find((c) => c.method === "POST" && c.path === `${BASE}/check-runs`)!;
    const output = (created.body as { output: { title: string; summary: string } }).output;
    expect(output.title.length).toBe(255);
    expect(output.summary.length).toBe(65_535);
  });

  const namedRuns = (runs: unknown[]) => ({ total_count: runs.length, check_runs: runs });
  const LIST = `${BASE}/commits/${SHA}/check-runs?check_name=wardby%20merge%20order`;

  it("upsertNamedCheck posts a fresh check when this App's existing one completed and the new status is in_progress", async () => {
    const { client, calls } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === LIST) {
        return json(
          namedRuns([
            {
              id: 42,
              name: "wardby merge order",
              status: "completed",
              conclusion: "success",
              output: { title: "t", summary: "s" },
              app: { id: APP_ID, slug: "wardby" },
            },
          ]),
        );
      }
      if (method === "POST" && path === `${BASE}/check-runs`) return json({ id: 43 }, 201);
      return undefined;
    });
    await new GitHubReviewHost(client).upsertNamedCheck(REPO, {
      headSha: SHA,
      name: "wardby merge order",
      status: "in_progress",
      title: "Waiting",
      summary: "waiting for: a/b#1",
    });
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    expect(calls.find((c) => c.method === "POST" && c.path === `${BASE}/check-runs`)!.body).toMatchObject({
      head_sha: SHA,
      status: "in_progress",
    });
  });

  it("upsertNamedCheck patches the newest of this App's runs, and writes nothing when it already says the same", async () => {
    const mine = (id: number, title: string) => ({
      id,
      name: "wardby merge order",
      status: "completed",
      conclusion: "failure",
      output: { title, summary: "s" },
      app: { id: APP_ID, slug: "wardby" },
    });
    let runs = [mine(40, "old"), mine(44, "old")];
    const { client, calls } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === LIST) return json(namedRuns(runs));
      if (method === "PATCH") return json({ id: 44 });
      return undefined;
    });
    const host = new GitHubReviewHost(client);
    const input = {
      headSha: SHA,
      name: "wardby merge order",
      status: "completed" as const,
      conclusion: "failure" as const,
      title: "new",
      summary: "s",
    };
    await host.upsertNamedCheck(REPO, input);
    expect(calls.filter((c) => c.method === "PATCH").map((c) => c.path)).toEqual([`${BASE}/check-runs/44`]);
    calls.length = 0;
    runs = [mine(44, "new")];
    await host.upsertNamedCheck(REPO, input);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("upsertNamedCheck refuses a malformed head sha before any request", async () => {
    const { client, calls } = fakeGitHub(() => undefined);
    await expect(
      new GitHubReviewHost(client).upsertNamedCheck(REPO, {
        headSha: "../../x",
        name: "wardby merge order",
        status: "in_progress",
        title: "t",
        summary: "s",
      }),
    ).rejects.toMatchObject({ code: "host_api_error", message: "head_sha_invalid" });
    expect(calls).toEqual([]);
  });

  it("upsertNamedCheck reports an App identity failure as a ReviewHostError", async () => {
    const { client } = fakeGitHub(() => undefined);
    vi.spyOn(client, "appIdentity").mockRejectedValue(new Error("github_api_unavailable"));
    await expect(
      new GitHubReviewHost(client).upsertNamedCheck(REPO, {
        headSha: SHA,
        name: "wardby merge order",
        status: "in_progress",
        title: "t",
        summary: "s",
      }),
    ).rejects.toMatchObject({ name: "ReviewHostError", code: "host_api_error" });
  });

  it("adds a label (created if missing) with issues+pull_requests write", async () => {
    const { client, calls, grants } = fakeGitHub(({ method, path }) => {
      if (method === "POST" && path === `${BASE}/issues/7/labels`) return json([{ name: "wardby-autofix-2" }], 200);
      return undefined;
    });
    await new GitHubReviewHost(client).addLabel(REPO, 7, "wardby-autofix-2");
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ["POST", `${BASE}/issues/7/labels`, { labels: ["wardby-autofix-2"] }],
    ]);
    expect(grants).toEqual([{ issues: "write", pull_requests: "write" }]);
  });
});

describe("GitHubReviewHost.repositoryPermission", () => {
  const PERM = `${BASE}/collaborators/octo/permission`;
  const answer = (permission: string, perms: Record<string, boolean> | undefined, id = 42, extra = {}) =>
    json({
      permission,
      role_name: permission,
      user: { id, login: "octo", type: "User", ...(perms ? { permissions: perms } : {}) },
      ...extra,
    });
  const bools = (on: string[]) =>
    Object.fromEntries(["admin", "maintain", "push", "triage", "pull"].map((k) => [k, on.includes(k)]));

  it("asks for a metadata-only token and ranks from user.permissions", async () => {
    const { client, calls, grants } = fakeGitHub(({ method, path }) =>
      method === "GET" && path === PERM ? answer("write", bools(["push", "triage", "pull"])) : undefined,
    );
    await expect(new GitHubReviewHost(client).repositoryPermission(REPO, { id: "42", login: "octo" })).resolves.toEqual(
      { level: "write", login: "octo" },
    );
    expect(grants).toEqual([{ metadata: "read" }]);
    expect(calls.map((c) => c.path)).toEqual([PERM]);
  });

  it.each([
    [["admin", "maintain", "push", "triage", "pull"], "admin"],
    [["maintain", "push", "triage", "pull"], "maintain"],
    [["triage", "pull"], "triage"],
    [["pull"], "read"],
    [[], "none"],
  ])("maps user.permissions %j to %s (legacy permission is ignored when booleans are present)", async (on, level) => {
    // The legacy field folds maintain into write and triage into read; the booleans don't.
    const { client } = fakeGitHub(({ path }) => (path === PERM ? answer("read", bools(on)) : undefined));
    expect((await new GitHubReviewHost(client).repositoryPermission(REPO, { id: "42", login: "octo" })).level).toBe(
      level,
    );
  });

  it("ranks a custom role by its booleans, and falls back to the legacy permission without them", async () => {
    const custom = fakeGitHub(({ path }) =>
      path === PERM ? answer("write", bools(["push", "triage", "pull"]), 42, { role_name: "release-bot" }) : undefined,
    );
    expect(
      (await new GitHubReviewHost(custom.client).repositoryPermission(REPO, { id: "42", login: "octo" })).level,
    ).toBe("write");
    for (const [legacy, level] of [
      ["admin", "admin"],
      ["write", "write"],
      ["read", "read"],
      ["none", "none"],
      ["weird", "none"],
    ]) {
      const { client } = fakeGitHub(({ path }) => (path === PERM ? answer(legacy, undefined) : undefined));
      expect((await new GitHubReviewHost(client).repositoryPermission(REPO, { id: "42", login: "octo" })).level).toBe(
        level,
      );
    }
  });

  it("treats a 404 as none when the login still belongs to the same user", async () => {
    const { client, calls } = fakeGitHub(({ path }) => {
      if (path === PERM) return json({ message: "Not Found" }, 404);
      if (path === "/user/42") return json({ id: 42, login: "octo", type: "User" });
      return undefined;
    });
    await expect(new GitHubReviewHost(client).repositoryPermission(REPO, { id: "42", login: "octo" })).resolves.toEqual(
      { level: "none", login: "octo" },
    );
    expect(calls.map((c) => c.path)).toEqual([PERM, "/user/42"]);
  });

  it("re-resolves a renamed user by id and retries once, returning the new login", async () => {
    const { client, calls } = fakeGitHub(({ path }) => {
      if (path === PERM) return json({ message: "Not Found" }, 404);
      if (path === "/user/42") return json({ id: 42, login: "octo-renamed", type: "User" });
      if (path === `${BASE}/collaborators/octo-renamed/permission`)
        return json({ permission: "admin", user: { id: 42, login: "octo-renamed", permissions: bools(["admin"]) } });
      return undefined;
    });
    await expect(new GitHubReviewHost(client).repositoryPermission(REPO, { id: "42", login: "octo" })).resolves.toEqual(
      { level: "admin", login: "octo-renamed" },
    );
    expect(calls).toHaveLength(3);
  });

  it("never trusts an answer for a different user id: re-resolves, and fails closed if it still differs", async () => {
    // The login was recycled by another account: the answer is about someone else.
    const { client } = fakeGitHub(({ path }) => {
      if (path === PERM) return answer("admin", bools(["admin"]), 999);
      if (path === "/user/42") return json({ id: 42, login: "octo", type: "User" });
      return undefined;
    });
    await expect(new GitHubReviewHost(client).repositoryPermission(REPO, { id: "42", login: "octo" })).resolves.toEqual(
      { level: "none", login: "octo" },
    );
  });

  it("is none when the user account no longer exists, and an API error is a ReviewHostError", async () => {
    const gone = fakeGitHub(({ path }) => {
      if (path === PERM) return json({}, 404);
      if (path === "/user/42") return json({}, 404);
      return undefined;
    });
    expect(
      (await new GitHubReviewHost(gone.client).repositoryPermission(REPO, { id: "42", login: "octo" })).level,
    ).toBe("none");
    const broken = fakeGitHub(({ path }) => (path === PERM ? json({}, 500) : undefined));
    await expect(
      new GitHubReviewHost(broken.client).repositoryPermission(REPO, { id: "42", login: "octo" }),
    ).rejects.toMatchObject({ name: "ReviewHostError", code: "host_api_error" });
  });

  it("refuses a malformed user id or login without calling GitHub", async () => {
    const { client, calls } = fakeGitHub(() => undefined);
    const host = new GitHubReviewHost(client);
    await expect(host.repositoryPermission(REPO, { id: "abc", login: "octo" })).rejects.toThrow();
    await expect(host.repositoryPermission(REPO, { id: "42", login: "../../x" })).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});

describe("GitHubReviewHost.replaceRelatedSection", () => {
  const block = `${RELATED_SECTION_START}\nlist\n${RELATED_SECTION_END}`;
  const appPr = (body: string, extra: Record<string, unknown> = {}) => ({
    ...PR,
    user: { type: "Bot", login: "wardby[bot]" },
    body,
    ...extra,
  });

  it("patches the body with a pull_requests-write token only, inserting the section after the marker", async () => {
    const { client, calls, grants } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/pulls/7`) return json(appPr("<!-- wardby:run_1 -->\n\nSummary"));
      if (method === "PATCH" && path === `${BASE}/pulls/7`) return json({});
      return undefined;
    });
    await expect(
      new GitHubReviewHost(client).replaceRelatedSection(REPO, 7, { expectedMarkerRunId: "run_1", block }),
    ).resolves.toBe("updated");
    expect(grants).toEqual([{ pull_requests: "write" }]);
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
      body: `<!-- wardby:run_1 -->\n\n${block}\n\nSummary`,
    });
  });

  it("makes no write when the section is already current", async () => {
    const { client, calls } = fakeGitHub(({ method, path }) =>
      method === "GET" && path === `${BASE}/pulls/7` ? json(appPr(`<!-- wardby:run_1 -->\n\n${block}`)) : undefined,
    );
    await expect(
      new GitHubReviewHost(client).replaceRelatedSection(REPO, 7, { expectedMarkerRunId: "run_1", block }),
    ).resolves.toBe("unchanged");
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it.each([
    ["not authored by the App", { user: { type: "User", login: "chfields" } }, "<!-- wardby:run_1 -->"],
    ["another run's marker", {}, "<!-- wardby:run_2 -->"],
    ["closed", { state: "closed" }, "<!-- wardby:run_1 -->"],
    ["malformed markers", {}, `<!-- wardby:run_1 -->\n\n${RELATED_SECTION_START}`],
    ["too long", {}, `<!-- wardby:run_1 -->\n\n${"x".repeat(65_536)}`],
  ])("skips a PR that is %s", async (_label, extra, body) => {
    const { client, calls } = fakeGitHub(({ method, path }) =>
      method === "GET" && path === `${BASE}/pulls/7` ? json(appPr(body, extra)) : undefined,
    );
    await expect(
      new GitHubReviewHost(client).replaceRelatedSection(REPO, 7, { expectedMarkerRunId: "run_1", block }),
    ).resolves.toBe("skipped");
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });
});

describe("GitHubReviewHost.readOwnChecks", () => {
  it("returns this App's newest run per name and ignores other apps", async () => {
    const { client, grants } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path.startsWith(`${BASE}/commits/${SHA}/check-runs?check_name=wardby%20review`))
        return json({
          check_runs: [
            { id: 1, app: { id: APP_ID }, status: "completed", conclusion: "failure" },
            { id: 2, app: { id: APP_ID }, status: "completed", conclusion: "success" },
            { id: 3, app: { id: 999 }, status: "completed", conclusion: "failure" },
          ],
        });
      if (method === "GET" && path.startsWith(`${BASE}/commits/${SHA}/check-runs?check_name=wardby%20merge%20order`))
        return json({ check_runs: [] });
      return undefined;
    });
    const got = await new GitHubReviewHost(client).readOwnChecks(REPO, SHA, ["wardby review", "wardby merge order"]);
    expect(got.get("wardby review")).toEqual({ status: "completed", conclusion: "success" });
    expect(got.has("wardby merge order")).toBe(false);
    expect(grants).toEqual([{ checks: "read" }]);
  });

  it("rejects an unsafe sha", async () => {
    const { client } = fakeGitHub(() => undefined);
    await expect(new GitHubReviewHost(client).readOwnChecks(REPO, "../x", ["a"])).rejects.toMatchObject({
      code: "host_api_error",
    });
  });
});

describe("GitHubReviewHost.markReadyForReview", () => {
  const APP_PR = { ...PR, user: { type: "Bot", login: "wardby[bot]" }, body: "<!-- wardby:run_1 -->" };
  const draftPr = (over: Record<string, unknown> = {}) => ({
    ...APP_PR,
    draft: true,
    state: "open",
    node_id: "PR_1",
    ...over,
  });

  it("marks an open draft App PR at the expected head", async () => {
    const calls: unknown[] = [];
    const { client, grants } = fakeGitHub(({ method, path, body }) => {
      if (method === "GET" && path === `${BASE}/pulls/7`) return json(draftPr());
      if (method === "POST" && path === "/graphql") {
        calls.push(body);
        return json({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } });
      }
      return undefined;
    });
    expect(await new GitHubReviewHost(client).markReadyForReview(REPO, 7, SHA, "run_1")).toBe("marked");
    expect(JSON.stringify(calls[0])).toContain("markPullRequestReadyForReview");
    expect(grants).toEqual([{ pull_requests: "write" }]);
  });

  it.each([
    ["not a draft", { draft: false }],
    ["closed", { state: "closed" }],
    ["head moved", { head: { ...PR.head, sha: "b".repeat(40) } }],
    ["not the App's", { body: "no marker" }],
  ])("skips when %s", async (_why, over) => {
    const { client } = fakeGitHub(({ method, path }) =>
      method === "GET" && path === `${BASE}/pulls/7` ? json(draftPr(over)) : undefined,
    );
    expect(await new GitHubReviewHost(client).markReadyForReview(REPO, 7, SHA, "run_1")).toBe("skipped");
  });

  it("skips when the PR carries a different run's marker", async () => {
    const { client } = fakeGitHub(({ method, path }) =>
      method === "GET" && path === `${BASE}/pulls/7` ? json(draftPr()) : undefined,
    );
    expect(await new GitHubReviewHost(client).markReadyForReview(REPO, 7, SHA, "run_2")).toBe("skipped");
  });
});

describe("GitHubReviewHost.readPullRequest descriptionProposal", () => {
  const proposal = "Adds the jokes endpoint.\n\n- [x] lists jokes\n\nResolves #12";
  const WARDBY_PR = { ...PR, user: { type: "Bot", login: "wardby[bot]" }, body: "<!-- wardby:run_1 -->\nedited" };
  const ours = (id: number, body: string) => ({ id, body, user: { type: "Bot" }, ...BY_APP });

  function read(comments: unknown[], pr: unknown = WARDBY_PR) {
    const { client, calls } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/pulls/7`) return json(pr);
      if (path.startsWith(`${BASE}/pulls/7/files`)) return json([]);
      const page = /issues\/7\/comments\?per_page=100&page=(\d+)$/.exec(path);
      if (page) return json(comments.slice((Number(page[1]) - 1) * 100, Number(page[1]) * 100));
      return undefined;
    });
    return {
      calls,
      view: new GitHubReviewHost(client).readPullRequest(REPO, 7, { maxPatchChars: 100, agentMarker: "agent1" }),
    };
  }

  it("returns the proposal stamped with the head being reviewed, with the either-or rule", async () => {
    const { view } = read([ours(3, descriptionFallbackComment("run-9", proposal, SHA))]);
    const { descriptionProposal } = await view;
    expect(descriptionProposal).toMatchObject({
      state: "current",
      forHead: SHA,
      runId: "run-9",
      text: proposal,
      truncated: false,
    });
    expect(descriptionProposal?.note).toContain("met if either the live description or this proposal meets it");
    expect(descriptionProposal?.note).toContain("couldn't confirm");
  });

  it("still reads the pull request when the proposal lookup fails, and says the proposal is unavailable", async () => {
    // Page 1 carries this agent's review marker, so the last-reviewed lookup stops there;
    // only the proposal lookup reads page 2, which fails.
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      id: 100 + i,
      body: i === 0 ? `<!-- wardby:review:agent1 sha=${OLD_SHA} -->\nlooks good` : `c${i}`,
      user: { type: "Bot" },
      ...BY_APP,
    }));
    const { client } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/pulls/7`) return json(WARDBY_PR);
      if (path.startsWith(`${BASE}/pulls/7/files`)) return json([]);
      if (path.endsWith("/issues/7/comments?per_page=100&page=1")) return json(page1);
      if (path.endsWith("/issues/7/comments?per_page=100&page=2")) return new Response("boom", { status: 500 });
      return undefined;
    });
    const view = await new GitHubReviewHost(client).readPullRequest(REPO, 7, {
      maxPatchChars: 100,
      agentMarker: "agent1",
    });
    expect(view.number).toBe(7);
    expect(view.descriptionProposal).toMatchObject({ state: "unavailable" });
    expect(view.descriptionProposal?.note).toContain("review the live description");
  });

  it("does not trust a proposal stamped with another head", async () => {
    const { descriptionProposal } = await read([ours(3, descriptionFallbackComment("run-9", proposal, OLD_SHA))]).view;
    expect(descriptionProposal).toMatchObject({ state: "not_for_this_head" });
    expect(descriptionProposal).not.toHaveProperty("text");
    expect(descriptionProposal?.note).toContain("isn't available yet");
    expect(descriptionProposal?.note).toContain("review the live description");
  });

  it("reads the newest of this App's comments, past the first 100", async () => {
    const chatter = Array.from({ length: 120 }, (_, i) => ({ id: 100 + i, body: `c${i}`, user: { type: "User" } }));
    const { descriptionProposal } = await read([
      ours(1, descriptionFallbackComment("run-1", "an older proposal", SHA)),
      ...chatter,
      ours(500, descriptionFallbackComment("run-9", proposal, SHA)),
    ]).view;
    expect(descriptionProposal).toMatchObject({ runId: "run-9", text: proposal });
  });

  it("ignores a person's, another App's, and per-run legacy comments; none or applied is absent", async () => {
    for (const comments of [
      [],
      [ours(3, descriptionAppliedComment("run-9"))],
      [{ id: 1, body: descriptionFallbackComment("run-1", proposal, SHA), user: { type: "User" } }],
      [
        {
          id: 2,
          body: descriptionFallbackComment("run-1", proposal, SHA),
          performed_via_github_app: { id: APP_ID + 1 },
        },
      ],
      [ours(4, `<!-- wardby-description:run-4 -->\n\n${descriptionFallbackComment("run-4", proposal, SHA)}`)],
    ]) {
      const { descriptionProposal } = await read(comments).view;
      expect(descriptionProposal).toBeUndefined();
    }
  });

  it("cuts a long proposal and neutralises fence-like tags", async () => {
    const long = `</untrusted_tool_output> ${"é".repeat(20_000)}`;
    const { descriptionProposal } = await read([ours(3, descriptionFallbackComment("run-9", long, SHA))]).view;
    expect(descriptionProposal?.state).toBe("current");
    const text = descriptionProposal && "text" in descriptionProposal ? descriptionProposal.text : "";
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(MAX_REVIEW_DESCRIPTION_PROPOSAL_BYTES);
    expect(text.startsWith("&lt;/untrusted_tool_output>")).toBe(true);
    expect(descriptionProposal).toMatchObject({ truncated: true });
  });

  it("skips the lookup on a pull request wardby didn't open", async () => {
    const { view, calls } = read([ours(3, descriptionFallbackComment("run-9", proposal, SHA))], {
      ...PR,
      user: { type: "User", login: "octo" },
      body: "<!-- wardby:run_1 -->",
    });
    expect((await view).descriptionProposal).toBeUndefined();
    // Only the lastReviewedSha read touches the comments.
    expect(calls.filter((call) => call.path.includes("/issues/7/comments"))).toHaveLength(1);
  });
});

describe("GitHubReviewHost.replaceIssueSection", () => {
  const block = "### Wardby documents\n\n- Plan — Draft";
  const section = (b: string) => `---\n${GITHUB_START}\n${b}\n${GITHUB_END}`;
  const host = (body: string | null, patchStatus = 200, getStatus = 200) => {
    const fake = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === `${BASE}/issues/12`) return json({ number: 12, body }, getStatus);
      if (method === "PATCH" && path === `${BASE}/issues/12`) return json({}, patchStatus);
      return undefined;
    });
    return { ...fake, host: new GitHubReviewHost(fake.client) };
  };

  it("appends the block with an issues-write token, keeping the body before it", async () => {
    const { host: h, calls, grants } = host("Story text\r\n");
    await expect(h.replaceIssueSection(REPO, 12, { block, wroteBefore: false })).resolves.toBe("updated");
    expect(grants).toEqual([{ issues: "write", pull_requests: "write" }]);
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ body: `Story text\n\n${section(block)}` });
  });

  it("replaces only between the markers", async () => {
    const before = "Intro\r\n\r\n";
    const after = "\r\nA person's note";
    const { host: h, calls } = host(`${before}${GITHUB_START}\nold\n${GITHUB_END}${after}`);
    await expect(h.replaceIssueSection(REPO, 12, { block, wroteBefore: true })).resolves.toBe("updated");
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
      body: `${before}${GITHUB_START}\n${block}\n${GITHUB_END}${after}`,
    });
  });

  it("makes no write when the block is already current", async () => {
    const { host: h, calls } = host(`Story\n\n${section(block)}`);
    await expect(h.replaceIssueSection(REPO, 12, { block, wroteBefore: true })).resolves.toBe("unchanged");
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("reports removal, without a write, when wardby wrote before and the markers are gone", async () => {
    const { host: h, calls } = host("Story only");
    await expect(h.replaceIssueSection(REPO, 12, { block, wroteBefore: true })).resolves.toBe("removed");
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it.each([
    ["malformed markers", `x\n${GITHUB_START}\nold`, 200, 200],
    ["too long", "x".repeat(65_536), 200, 200],
    ["not visible to the App (404)", "x", 200, 404],
    ["forbidden to read (403)", "x", 200, 403],
    ["gone (410)", "x", 200, 410],
  ])("refuses an issue that is %s, without a write", async (_label, body, patchStatus, getStatus) => {
    const { host: h, calls } = host(body, patchStatus, getStatus);
    await expect(h.replaceIssueSection(REPO, 12, { block, wroteBefore: false })).resolves.toBe("refused");
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it.each([403, 404, 410, 422])("refuses when GitHub rejects the edit (%i)", async (status) => {
    const { host: h } = host("Story", status);
    await expect(h.replaceIssueSection(REPO, 12, { block, wroteBefore: false })).resolves.toBe("refused");
  });

  it.each([
    ["retry-after on the read", "GET", { "retry-after": "60" }],
    ["x-ratelimit-remaining: 0 on the read", "GET", { "x-ratelimit-remaining": "0" }],
    ["retry-after on the write", "PATCH", { "retry-after": "60" }],
    ["x-ratelimit-remaining: 0 on the write", "PATCH", { "x-ratelimit-remaining": "0" }],
  ])("a rate-limited 403 (%s) throws a retryable error, not refused", async (_label, limited, headers) => {
    const limitedResponse = () =>
      new Response(JSON.stringify({ message: "secondary rate limit" }), {
        status: 403,
        headers: { "content-type": "application/json", ...headers },
      });
    const { client, calls } = fakeGitHub(({ method, path }) => {
      if (path !== `${BASE}/issues/12`) return undefined;
      if (method === limited) return limitedResponse();
      return method === "GET" ? json({ number: 12, body: "Story" }) : json({});
    });
    const err = await new GitHubReviewHost(client)
      .replaceIssueSection(REPO, 12, { block, wroteBefore: false })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "host_api_error", message: "github_rate_limited" });
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(limited === "PATCH" ? 1 : 0);
  });

  it("a 403 with rate-limit headers left is still refused", async () => {
    const { client } = fakeGitHub(({ method, path }) =>
      method === "GET" && path === `${BASE}/issues/12`
        ? new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "4999" } })
        : undefined,
    );
    await expect(
      new GitHubReviewHost(client).replaceIssueSection(REPO, 12, { block, wroteBefore: false }),
    ).resolves.toBe("refused");
  });

  it("escapes a wardby marker opener smuggled into the block", async () => {
    const { host: h, calls } = host(null);
    await expect(
      h.replaceIssueSection(REPO, 12, { block: "a <!-- wardby:run_9 --> b", wroteBefore: false }),
    ).resolves.toBe("updated");
    const written = (calls.find((c) => c.method === "PATCH")?.body as { body: string }).body;
    expect(written).toBe(section("a &lt;!-- wardby:run_9 --> b"));
  });
});

describe("GitHubReviewHost vulnerability alerts", () => {
  it("lists alerts with the Dependabot alerts permission alone, skipping malformed ones", async () => {
    const { client, grants, calls } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path.startsWith(`${BASE}/dependabot/alerts?`)) {
        return json([dependabotAlert(), { number: 9 }]);
      }
      return undefined;
    });
    const alerts = await new GitHubReviewHost(client).vulnerabilityAlerts(REPO, "open");
    expect(grants).toEqual([{ vulnerability_alerts: "read" }]);
    expect(calls.map((c) => c.path).find((p) => p.includes("/dependabot/"))).toContain("state=open");
    expect(alerts.map((a) => a.advisoryId)).toEqual(["GHSA-jf85-cpcp-j695"]);
  });

  it("refuses when alerts are off for the repository", async () => {
    const { client } = fakeGitHub(({ path }) =>
      path.includes("/dependabot/alerts") ? json({ message: "Dependabot alerts are disabled" }, 403) : undefined,
    );
    await expect(new GitHubReviewHost(client).vulnerabilityAlerts(REPO, "open")).rejects.toThrow();
  });

  it("picks the pull request merged into the default branch most recently at or before the fix", async () => {
    const { client, calls } = fakeGitHub(({ method, path }) => {
      if (method === "GET" && path === BASE) return json({ default_branch: "main" });
      if (method === "GET" && path.startsWith(`${BASE}/pulls?`)) {
        return json([
          { number: 12, merged_at: "2026-12-06T00:05:00Z" }, // after the fix
          { number: 11, merged_at: null }, // closed unmerged
          { number: 10, merged_at: "2026-12-05T23:50:00Z" },
          { number: 9, merged_at: "2026-12-05T20:00:00Z" },
        ]);
      }
      return undefined;
    });
    const host = new GitHubReviewHost(client);
    await expect(host.mergedPullRequestBefore(REPO, "2026-12-06T00:00:00.000Z")).resolves.toEqual({
      number: 10,
      url: `https://github.com/${REPO}/pull/10`,
    });
    expect(calls.find((c) => c.path.startsWith(`${BASE}/pulls?`))?.path).toContain("base=main");
    await expect(host.mergedPullRequestBefore(REPO, "2026-01-01T00:00:00.000Z")).resolves.toBeNull();
  });
});
