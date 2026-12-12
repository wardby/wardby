import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { appMarkerRunId, normalizeGitHubEvent, verifyGitHubSignature } from "./github-events.js";
import { dependabotAlert } from "./github-alerts.test-support.js";

const APP = { id: 777, slug: "wardby" };
const SHA = "0123456789abcdef0123456789abcdef01234567";
const repository = { full_name: "ChFields/Knock-Knock-Jokes" };

describe("verifyGitHubSignature", () => {
  const body = '{"a":1}';
  const sig = `sha256=${createHmac("sha256", "s3cret").update(body).digest("hex")}`;
  it("accepts the exact body and rejects a re-serialised one, a wrong secret, and a missing header", () => {
    expect(verifyGitHubSignature(body, sig, "s3cret")).toBe(true);
    expect(verifyGitHubSignature('{"a": 1}', sig, "s3cret")).toBe(false);
    expect(verifyGitHubSignature(body, sig, "other")).toBe(false);
    expect(verifyGitHubSignature(body, undefined, "s3cret")).toBe(false);
    expect(verifyGitHubSignature(body, "sha256=zz", "s3cret")).toBe(false);
  });
});

describe("appMarkerRunId", () => {
  const bot = { type: "Bot", login: "wardby[bot]" };
  it("reads the marker only from a PR the App authored, open or not", () => {
    expect(appMarkerRunId({ user: bot, state: "closed", body: "<!-- wardby:run_1 -->\n\nx" }, "wardby")).toBe("run_1");
    expect(
      appMarkerRunId({ user: { type: "User", login: "x" }, body: "<!-- wardby:run_1 -->" }, "wardby"),
    ).toBeUndefined();
    expect(appMarkerRunId({ user: bot, body: "no marker" }, "wardby")).toBeUndefined();
    expect(appMarkerRunId({ user: bot, body: "<!-- wardby:../bad -->" }, "wardby")).toBeUndefined();
  });
});

describe("normalizeGitHubEvent", () => {
  const pr = (action: string, headRepo = "chfields/knock-knock-jokes") => ({
    action,
    repository,
    pull_request: { number: 7, head: { sha: SHA, repo: { full_name: headRepo } } },
  });

  it("maps PR opened/synchronize/reopened/ready_for_review and flags forks", () => {
    for (const action of ["opened", "synchronize", "reopened", "ready_for_review"]) {
      expect(normalizeGitHubEvent("pull_request", pr(action), APP)).toEqual({
        kind: "pr_updated",
        provider: "github",
        repository: "chfields/knock-knock-jokes",
        prNumber: 7,
        headSha: SHA,
        isFork: false,
        isDraft: false,
        isPush: action === "synchronize",
      });
    }
    expect(
      normalizeGitHubEvent(
        "pull_request",
        { ...pr("opened"), pull_request: { ...pr("opened").pull_request, draft: true } },
        APP,
      ),
    ).toMatchObject({ kind: "pr_updated", isDraft: true });
    expect(normalizeGitHubEvent("pull_request", pr("opened", "stranger/x"), APP)).toMatchObject({ isFork: true });
    for (const action of ["edited", "labeled", "assigned", "converted_to_draft"]) {
      expect(normalizeGitHubEvent("pull_request", pr(action), APP)).toBeNull();
    }
  });

  it("normalizeGitHubEvent ignores a pull_request edited event (description update by the bot)", () => {
    // A description PATCH by wardby fires `edited`; it must never be a review trigger.
    const edited = { ...pr("edited"), changes: { body: { from: "old" } }, sender: { login: "wardby[bot]" } };
    expect(normalizeGitHubEvent("pull_request", edited, APP)).toBeNull();
  });

  it("maps a closed PR to pr_closed, merged or not", () => {
    const closed = (merged: unknown) => ({ ...pr("closed"), pull_request: { ...pr("closed").pull_request, merged } });
    expect(normalizeGitHubEvent("pull_request", closed(true), APP)).toEqual({
      kind: "pr_closed",
      provider: "github",
      repository: "chfields/knock-knock-jokes",
      prNumber: 7,
      merged: true,
    });
    expect(normalizeGitHubEvent("pull_request", closed(false), APP)).toMatchObject({
      kind: "pr_closed",
      merged: false,
    });
    // Anything but a literal true is "not merged".
    expect(normalizeGitHubEvent("pull_request", closed("true"), APP)).toMatchObject({ merged: false });
    expect(normalizeGitHubEvent("pull_request", pr("closed"), APP)).toMatchObject({ merged: false });
    // A fork's PR closing still counts: the event only drives bookkeeping on rows wardby wrote.
    expect(normalizeGitHubEvent("pull_request", { ...closed(true), pull_request: { number: 7 } }, APP)).toMatchObject({
      kind: "pr_closed",
    });
    expect(normalizeGitHubEvent("pull_request", { action: "closed", repository, pull_request: {} }, APP)).toBeNull();
  });

  it("maps a rerequested check only when our App owns it", () => {
    const check = (appId: number) => ({
      action: "rerequested",
      repository,
      check_run: { name: "wardby review", head_sha: SHA, app: { id: appId }, pull_requests: [{ number: 7 }] },
    });
    expect(normalizeGitHubEvent("check_run", check(777), APP)).toEqual({
      kind: "check_rerun",
      provider: "github",
      repository: "chfields/knock-knock-jokes",
      prNumber: 7,
      headSha: SHA,
      checkName: "wardby review",
    });
    expect(normalizeGitHubEvent("check_run", check(1), APP)).toBeNull();
  });

  it("maps a finished CI check suite, never wardby's own", () => {
    const suite = (appId: number, action = "completed", pull_requests: unknown[] = [{ number: 7 }, { number: 7 }]) => ({
      action,
      repository,
      check_suite: { head_sha: SHA, app: { id: appId }, pull_requests },
    });
    expect(normalizeGitHubEvent("check_suite", suite(15368), APP)).toEqual({
      kind: "ci_completed",
      provider: "github",
      repository: "chfields/knock-knock-jokes",
      headSha: SHA,
      prNumbers: [7],
    });
    expect(normalizeGitHubEvent("check_suite", suite(777), APP)).toBeNull();
    expect(normalizeGitHubEvent("check_suite", suite(15368, "requested"), APP)).toBeNull();
    expect(normalizeGitHubEvent("check_suite", suite(15368, "completed", []), APP)).toBeNull();
  });

  it("maps mentions from trusted humans only", () => {
    const comment = (body: string, association = "OWNER", type = "User") => ({
      action: "created",
      repository,
      issue: { number: 7, pull_request: { url: "x" } },
      comment: { id: 4, body, author_association: association, user: { id: 1001, login: "chfields", type } },
    });
    expect(normalizeGitHubEvent("issue_comment", comment("@wardby review"), APP)).toEqual({
      kind: "mention",
      provider: "github",
      repository: "chfields/knock-knock-jokes",
      number: 7,
      isPullRequest: true,
      comment: { kind: "conversation", id: "4" },
      body: "@wardby review",
      author: "chfields",
      authorId: "1001",
      authorAssociation: "OWNER",
    });
    expect(normalizeGitHubEvent("issue_comment", comment("no mention"), APP)).toBeNull();
    expect(normalizeGitHubEvent("issue_comment", comment("email me@wardby.com"), APP)).toBeNull();
    // A private org member is CONTRIBUTOR or NONE; the live permission check in core/host-events.ts decides.
    expect(normalizeGitHubEvent("issue_comment", comment("@wardby hi", "NONE"), APP)).toMatchObject({
      kind: "mention",
    });
    expect(normalizeGitHubEvent("issue_comment", comment("@wardby hi", "CONTRIBUTOR"), APP)).toMatchObject({
      kind: "mention",
    });
    // The association and repository visibility travel with the event, for every source of a mention.
    const privateRepo = { full_name: "Org/Repo", private: true };
    expect(
      normalizeGitHubEvent("issue_comment", { ...comment("@wardby hi", "NONE"), repository: privateRepo }, APP),
    ).toMatchObject({ authorAssociation: "NONE", repositoryPrivate: true });
    expect(
      normalizeGitHubEvent(
        "pull_request_review_comment",
        {
          action: "created",
          repository: privateRepo,
          pull_request: { number: 7 },
          comment: {
            id: 4,
            body: "@wardby hi",
            author_association: "CONTRIBUTOR",
            user: { id: 1, login: "x", type: "User" },
          },
        },
        APP,
      ),
    ).toMatchObject({ authorAssociation: "CONTRIBUTOR", repositoryPrivate: true });
    expect(
      normalizeGitHubEvent(
        "issues",
        {
          action: "opened",
          repository: { full_name: "Org/Repo", private: false },
          issue: {
            number: 3,
            title: "t",
            body: "@wardby hi",
            author_association: "NONE",
            user: { id: 1, login: "x", type: "User" },
          },
        },
        APP,
      ),
    ).toMatchObject({ authorAssociation: "NONE", repositoryPrivate: false });
    for (const association of ["FIRST_TIME_CONTRIBUTOR", "FIRST_TIMER", "MANNEQUIN"]) {
      expect(normalizeGitHubEvent("issue_comment", comment("@wardby hi", association), APP)).toBeNull();
    }
    expect(normalizeGitHubEvent("issue_comment", comment("@wardby hi", "OWNER", "Bot"), APP)).toBeNull();

    const reviewComment = {
      action: "created",
      repository,
      pull_request: { number: 7 },
      comment: {
        id: 88,
        body: "@wardby is this safe?",
        author_association: "COLLABORATOR",
        user: { id: 2002, login: "dev", type: "User" },
      },
    };
    expect(normalizeGitHubEvent("pull_request_review_comment", reviewComment, APP)).toMatchObject({
      kind: "mention",
      isPullRequest: true,
      comment: { kind: "inline", id: "88" },
      replyToReviewCommentId: "88",
    });
  });

  it("carries the parent issue/PR title and body with a comment mention", () => {
    const onIssue = {
      action: "created",
      repository,
      issue: { number: 3, title: "Add a joke", body: "Please add one about cats." },
      comment: {
        id: 4,
        body: "@wardby take this",
        author_association: "MEMBER",
        user: { id: 2002, login: "dev", type: "User" },
      },
    };
    expect(normalizeGitHubEvent("issue_comment", onIssue, APP)).toEqual({
      kind: "mention",
      provider: "github",
      repository: "chfields/knock-knock-jokes",
      number: 3,
      isPullRequest: false,
      comment: { kind: "conversation", id: "4" },
      body: "@wardby take this",
      author: "dev",
      authorId: "2002",
      authorAssociation: "MEMBER",
      subject: { title: "Add a joke", body: "Please add one about cats." },
    });
    const inline = {
      action: "created",
      repository,
      pull_request: { number: 7, title: "Cats", body: null },
      comment: {
        id: 88,
        body: "@wardby why?",
        author_association: "OWNER",
        user: { id: 2002, login: "dev", type: "User" },
      },
    };
    expect(normalizeGitHubEvent("pull_request_review_comment", inline, APP)).toMatchObject({
      subject: { title: "Cats", body: "" },
    });
  });

  describe("continuation of a PR a coding run opened", () => {
    const APP_BOT = { login: "wardby[bot]", type: "Bot" };
    const onPr = (
      prBody: string,
      event: "issue_comment" | "pull_request_review_comment" = "issue_comment",
      prAuthor: { login: string; type: string } = APP_BOT,
    ) => {
      const comment = {
        id: 4,
        body: "@wardby fix it",
        author_association: "OWNER",
        user: { id: 2002, login: "dev", type: "User" },
      };
      const pr = { number: 7, title: "T", body: prBody, user: prAuthor, state: "open" };
      return event === "issue_comment"
        ? { action: "created", repository, issue: { ...pr, pull_request: {} }, comment }
        : { action: "created", repository, pull_request: pr, comment };
    };

    it("only trusts the marker on a PR the App itself opened", () => {
      const marker = "<!-- wardby:r1 -->\nbody";
      expect(
        normalizeGitHubEvent(
          "issue_comment",
          onPr(marker, "issue_comment", { login: "Wardby[BOT]", type: "Bot" }),
          APP,
        ),
      ).toMatchObject({ priorRunId: "r1" });
      for (const author of [
        { login: "chfields", type: "User" },
        { login: "stranger", type: "User" },
        { login: "wardby[bot]", type: "User" },
        { login: "other-app[bot]", type: "Bot" },
        { login: "wardby", type: "Bot" },
      ]) {
        for (const event of ["issue_comment", "pull_request_review_comment"] as const) {
          const result = normalizeGitHubEvent(event, onPr(marker, event, author), APP);
          expect(result).toMatchObject({ kind: "mention", number: 7 });
          expect(result).not.toHaveProperty("priorRunId");
        }
      }
      // A fork-style PR (head in another repository) by a human carries no hint either.
      const fork = onPr(marker, "pull_request_review_comment", { login: "stranger", type: "User" });
      (fork.pull_request as Record<string, unknown>).head = { repo: { full_name: "stranger/knock-knock-jokes" } };
      expect(normalizeGitHubEvent("pull_request_review_comment", fork, APP)).not.toHaveProperty("priorRunId");
      const noAuthor = onPr(marker);
      delete (noAuthor.issue as { user?: unknown }).user;
      expect(normalizeGitHubEvent("issue_comment", noAuthor, APP)).not.toHaveProperty("priorRunId");
    });

    it("reads the run id from the wardby marker at the top of the PR body", () => {
      expect(
        normalizeGitHubEvent("issue_comment", onPr("<!-- wardby:run_Abc-123 -->\n\n## Summary"), APP),
      ).toMatchObject({
        priorRunId: "run_Abc-123",
      });
      expect(
        normalizeGitHubEvent(
          "pull_request_review_comment",
          onPr("<!-- wardby:r1 -->\nbody", "pull_request_review_comment"),
          APP,
        ),
      ).toMatchObject({ priorRunId: "r1" });
    });

    it("only continues a PR that is still open", () => {
      // A merged or closed PR's branch is stale (a squash merge leaves its commits
      // behind), so a follow-up there starts fresh instead of reusing that branch.
      for (const event of ["issue_comment", "pull_request_review_comment"] as const) {
        for (const merged of [true, false]) {
          const payload = onPr("<!-- wardby:r1 -->\nbody", event);
          const pr = (event === "issue_comment" ? payload.issue : payload.pull_request) as Record<string, unknown>;
          pr.state = "closed";
          if (merged) pr.merged_at = "2026-09-26T18:07:55Z";
          const result = normalizeGitHubEvent(event, payload, APP);
          expect(result).toMatchObject({ kind: "mention", number: 7 });
          expect(result).not.toHaveProperty("priorRunId");
        }
        const missing = onPr("<!-- wardby:r1 -->\nbody", event);
        delete ((event === "issue_comment" ? missing.issue : missing.pull_request) as { state?: unknown }).state;
        expect(normalizeGitHubEvent(event, missing, APP)).not.toHaveProperty("priorRunId");
      }
    });

    it("accepts the legacy marker", () => {
      expect(normalizeGitHubEvent("issue_comment", onPr("<!-- reevo-run:legacy42 -->\nx"), APP)).toMatchObject({
        priorRunId: "legacy42",
      });
    });

    it("ignores an invalid, misplaced, or issue-only marker", () => {
      for (const body of [
        "<!-- wardby:../../etc -->",
        "<!-- wardby:-leading -->",
        `<!-- wardby:${"a".repeat(129)} -->`,
        "text first\n<!-- wardby:r1 -->",
        "<!-- wardby: r1 -->",
      ]) {
        expect(normalizeGitHubEvent("issue_comment", onPr(body), APP)).not.toHaveProperty("priorRunId");
      }
      const onIssue = onPr("<!-- wardby:r1 -->");
      delete (onIssue.issue as { pull_request?: unknown }).pull_request;
      expect(normalizeGitHubEvent("issue_comment", onIssue, APP)).not.toHaveProperty("priorRunId");
    });
  });

  describe("issues opened/edited", () => {
    const issue = (
      action: string,
      title: string,
      body: string | null,
      extra: { changes?: unknown; association?: string; type?: string; sender?: string } = {},
    ) => ({
      action,
      repository,
      issue: {
        number: 12,
        title,
        body,
        author_association: extra.association ?? "OWNER",
        user: { id: 1001, login: "chfields", type: extra.type ?? "User" },
      },
      sender: { login: extra.sender ?? "chfields", type: extra.type ?? "User" },
      ...(extra.changes ? { changes: extra.changes } : {}),
    });

    it("maps an issue opened with a mention in its body or title, acknowledged on the issue itself", () => {
      expect(normalizeGitHubEvent("issues", issue("opened", "Jokes", "@wardby please add a joke"), APP)).toEqual({
        kind: "mention",
        provider: "github",
        repository: "chfields/knock-knock-jokes",
        number: 12,
        isPullRequest: false,
        comment: { kind: "subject", id: "12" },
        body: "@wardby please add a joke",
        author: "chfields",
        authorId: "1001",
        authorAssociation: "OWNER",
        subject: { title: "Jokes", body: "@wardby please add a joke" },
      });
      expect(normalizeGitHubEvent("issues", issue("opened", "@wardby add a joke", null), APP)).toMatchObject({
        comment: { kind: "subject", id: "12" },
        body: "",
        subject: { title: "@wardby add a joke", body: "" },
      });
      expect(normalizeGitHubEvent("issues", issue("opened", "Jokes", "no mention"), APP)).toBeNull();
      expect(normalizeGitHubEvent("issues", issue("closed", "Jokes", "@wardby hi"), APP)).toBeNull();
    });

    it("maps an edit only when it newly adds the mention", () => {
      const added = issue("edited", "Jokes", "@wardby go", { changes: { body: { from: "go" } } });
      expect(normalizeGitHubEvent("issues", added, APP)).toMatchObject({ kind: "mention", number: 12 });
      const titleAdded = issue("edited", "@wardby Jokes", "go", { changes: { title: { from: "Jokes" } } });
      expect(normalizeGitHubEvent("issues", titleAdded, APP)).toMatchObject({ kind: "mention" });

      const already = issue("edited", "Jokes", "@wardby go now", { changes: { body: { from: "@wardby go" } } });
      expect(normalizeGitHubEvent("issues", already, APP)).toBeNull();
      const titleOnlyEdit = issue("edited", "Jokes v2", "@wardby go", { changes: { title: { from: "Jokes" } } });
      expect(normalizeGitHubEvent("issues", titleOnlyEdit, APP)).toBeNull();
      const noChanges = issue("edited", "Jokes", "@wardby go");
      expect(normalizeGitHubEvent("issues", noChanges, APP)).toBeNull();
    });

    it("routes a private org member's issue (CONTRIBUTOR or NONE) to the live permission check", () => {
      for (const association of ["CONTRIBUTOR", "NONE"]) {
        expect(normalizeGitHubEvent("issues", issue("opened", "J", "@wardby hi", { association }), APP)).toMatchObject({
          kind: "mention",
          comment: { kind: "subject" },
        });
        const added = issue("edited", "J", "@wardby hi", { association, changes: { body: { from: "hi" } } });
        expect(normalizeGitHubEvent("issues", added, APP)).toMatchObject({ kind: "mention" });
      }
    });

    it("ignores first-time, bot, and other-user edits", () => {
      expect(
        normalizeGitHubEvent(
          "issues",
          issue("opened", "J", "@wardby hi", { association: "FIRST_TIME_CONTRIBUTOR" }),
          APP,
        ),
      ).toBeNull();
      expect(normalizeGitHubEvent("issues", issue("opened", "J", "@wardby hi", { type: "Bot" }), APP)).toBeNull();
      const bySomeoneElse = issue("edited", "J", "@wardby hi", { changes: { body: { from: "hi" } }, sender: "other" });
      expect(normalizeGitHubEvent("issues", bySomeoneElse, APP)).toBeNull();
    });
  });

  it("ignores a mention that appears only in code, in comments, issue bodies and titles", () => {
    const comment = (body: string) => ({
      action: "created",
      repository,
      issue: { number: 7 },
      comment: { id: 4, body, author_association: "OWNER", user: { id: 1001, login: "chfields", type: "User" } },
    });
    expect(normalizeGitHubEvent("issue_comment", comment("a comment mentioning `@wardby` continues"), APP)).toBeNull();
    expect(normalizeGitHubEvent("issue_comment", comment("Example:\n\n```\n@wardby fix it\n```"), APP)).toBeNull();
    expect(normalizeGitHubEvent("issue_comment", comment("`@wardby` is the App. @wardby fix it"), APP)).toMatchObject({
      kind: "mention",
    });
    const opened = (title: string, body: string) => ({
      action: "opened",
      repository,
      issue: {
        number: 12,
        title,
        body,
        author_association: "MEMBER",
        user: { id: 1001, login: "chfields", type: "User" },
      },
      sender: { login: "chfields", type: "User" },
    });
    expect(normalizeGitHubEvent("issues", opened("Docs for `@wardby`", "Say `@wardby` to start."), APP)).toBeNull();
    // An edit that newly adds a real mention counts, though the old body quoted it in code.
    const edited = {
      ...opened("Docs", "@wardby please do it"),
      action: "edited",
      changes: { body: { from: "Say `@wardby` to start." } },
    };
    expect(normalizeGitHubEvent("issues", edited, APP)).toMatchObject({ kind: "mention" });
  });

  it("reports a mention the author pre-filter drops, without its body", () => {
    const dropped: unknown[] = [];
    const comment = (body: string, association: string, type = "User") => ({
      action: "created",
      repository,
      issue: { number: 7 },
      comment: { id: 4, body, author_association: association, user: { id: 1001, login: "someone", type } },
    });
    const onDropped = (d: unknown) => dropped.push(d);
    expect(normalizeGitHubEvent("issue_comment", comment("@wardby hi", "FIRST_TIMER"), APP, onDropped)).toBeNull();
    expect(normalizeGitHubEvent("issue_comment", comment("@wardby hi", "OWNER", "Bot"), APP, onDropped)).toBeNull();
    // No mention, nothing to report.
    expect(normalizeGitHubEvent("issue_comment", comment("hello", "FIRST_TIMER"), APP, onDropped)).toBeNull();
    expect(dropped).toEqual([
      {
        eventName: "issue_comment",
        repository: "chfields/knock-knock-jokes",
        association: "FIRST_TIMER",
        reason: "author_association",
      },
      {
        eventName: "issue_comment",
        repository: "chfields/knock-knock-jokes",
        association: "OWNER",
        reason: "not_a_user",
      },
    ]);
  });

  it("drops a mention whose author has no positive integer id (H5-3: permission is checked by id)", () => {
    const comment = (user: Record<string, unknown>) => ({
      action: "created",
      repository,
      issue: { number: 7 },
      comment: {
        id: 4,
        body: "@wardby hi",
        author_association: "OWNER",
        user: { login: "chfields", type: "User", ...user },
      },
    });
    for (const id of [undefined, 0, -1, "1001", 1.5]) {
      expect(normalizeGitHubEvent("issue_comment", comment({ id }), APP)).toBeNull();
    }
    expect(normalizeGitHubEvent("issue_comment", comment({ id: 1001 }), APP)).toMatchObject({ authorId: "1001" });
  });

  it("ignores unknown events and malformed payloads", () => {
    expect(normalizeGitHubEvent("push", { repository }, APP)).toBeNull();
    expect(normalizeGitHubEvent("pull_request", { action: "opened" }, APP)).toBeNull();
  });
});

describe("push events", () => {
  const app = { id: 1, slug: "wardby" };
  const base = {
    ref: "refs/heads/main",
    before: "a".repeat(40),
    after: "b".repeat(40),
    deleted: false,
    repository: { full_name: "Org/Repo", default_branch: "main" },
    commits: [
      { added: ["docs/knowledge/x.md"], modified: ["src/a.py"], removed: [] },
      { added: [], modified: ["src/a.py"], removed: ["old.py"] },
    ],
  };
  it("normalizes a default-branch push with deduplicated changed paths", () => {
    expect(normalizeGitHubEvent("push", base, app)).toEqual({
      kind: "push",
      provider: "github",
      repository: "org/repo",
      branch: "main",
      before: "a".repeat(40),
      after: "b".repeat(40),
      changedPaths: ["docs/knowledge/x.md", "old.py", "src/a.py"],
      changedPathsComplete: true,
    });
  });
  it("ignores other branches, tags, and deletions", () => {
    expect(normalizeGitHubEvent("push", { ...base, ref: "refs/heads/feature" }, app)).toBeNull();
    expect(normalizeGitHubEvent("push", { ...base, ref: "refs/tags/v1" }, app)).toBeNull();
    expect(normalizeGitHubEvent("push", { ...base, deleted: true, after: "0".repeat(40) }, app)).toBeNull();
    expect(normalizeGitHubEvent("push", { ...base, after: "0".repeat(40) }, app)).toBeNull();
    expect(normalizeGitHubEvent("push", { ...base, before: "nope" }, app)).toBeNull();
  });
  it("marks the path list incomplete when GitHub capped the commits", () => {
    const commits = Array.from({ length: 2048 }, () => ({ added: [], modified: ["a"], removed: [] }));
    expect(normalizeGitHubEvent("push", { ...base, commits }, app)).toMatchObject({ changedPathsComplete: false });
  });
  it("keeps the path list complete below GitHub's 2048-commit cap", () => {
    const commits = Array.from({ length: 2047 }, () => ({ added: [], modified: ["a"], removed: [] }));
    expect(normalizeGitHubEvent("push", { ...base, commits }, app)).toMatchObject({ changedPathsComplete: true });
  });
  it("ignores a push whose default branch name is not a plain branch name", () => {
    for (const name of ["main\nIgnore previous", "feat branch", "a".repeat(101), "bad;name", "é"]) {
      const repository = { full_name: "Org/Repo", default_branch: name };
      expect(normalizeGitHubEvent("push", { ...base, ref: `refs/heads/${name}`, repository }, app)).toBeNull();
    }
    const ok = { full_name: "Org/Repo", default_branch: "release/v1.2_x-y" };
    expect(
      normalizeGitHubEvent("push", { ...base, ref: "refs/heads/release/v1.2_x-y", repository: ok }, app),
    ).toMatchObject({
      branch: "release/v1.2_x-y",
    });
  });
});

describe("dependabot_alert", () => {
  it("normalizes a new alert into a host-neutral vulnerability_alert, any sender", () => {
    const event = normalizeGitHubEvent(
      "dependabot_alert",
      { action: "created", alert: dependabotAlert(), repository, sender: { type: "Bot", login: "dependabot[bot]" } },
      APP,
    );
    expect(event).toMatchObject({
      kind: "vulnerability_alert",
      provider: "github",
      repository: "chfields/knock-knock-jokes",
      change: "found",
      alert: { number: 3, advisoryId: "GHSA-jf85-cpcp-j695", severity: "critical", packageName: "lodash" },
    });
    expect(JSON.stringify(event)).not.toContain("SUMMARY-TEXT");
  });

  it("ignores a dismissal and a malformed alert", () => {
    expect(
      normalizeGitHubEvent("dependabot_alert", { action: "dismissed", alert: dependabotAlert(), repository }, APP),
    ).toBeNull();
    expect(
      normalizeGitHubEvent("dependabot_alert", { action: "created", alert: { number: 1 }, repository }, APP),
    ).toBeNull();
  });
});
