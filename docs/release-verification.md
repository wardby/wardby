# Release verification

Run release checks against the exact commit and dependency lockfile that will
be published. Database-backed checks require a disposable, migrated PostgreSQL
database through `DATABASE_URL`.

```sh
npm ci
npm run prisma:generate
npm run prisma:migrate
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build
npm run test:production-boundary
npm run test:package
node scripts/security-audit.mjs
```

For coding-agent releases, also run:

```sh
npm run test:phase5:database
npm run worker:image:local
npm run test:docker-isolation
npm run test:docker-job
npm run verify:claude-code
```

The GitHub `Security checks` workflow builds the worker-image matrix, creates
SPDX SBOMs, scans images, replays migrations, and exercises the database and
browser-backed suites. A release is acceptable only when required checks pass
on the release commit and its production images are addressed by immutable
digest.

Live coding smoke tests are opt-in because they spend provider credit and
create a branch and draft pull request. Use a dedicated fixture repository, a
repository-scoped GitHub App installation, and a deliberately small budget.
Verify the requested diff, terminal outcome, cost, resource cleanup, and branch
cleanup. See [local coding-agent setup](coding-agent-setup.md).

The bundled help catalog is built for the version in `package.json`.
`appliesTo` on each help article must name its minimum release; later articles
stay in source but are omitted from that release's CLI and MCP help. The build
fails when an included article links to an omitted one. When adding a newer
feature to an older article, move its guidance into a suitably versioned
article or update the older article so it remains accurate for its stated
minimum release. Mark newer features in the public `docs/` guides with their
minimum release as well. Every article outside `help/errors/` sets `group`, the
heading the web help index (`/web/help/`) lists it under: one of Getting started, Documents and review, Work and projects, Agents, Coding runs, Tools and integrations, Security and access, Deploy and operate, Troubleshooting
(`HELP_GROUPS` in `src/help/catalog.ts`; the help tests check this). Refer to another article with a link (`[Title](id.md)`),
not its id in code, unless the build would refuse the link; the help tests
check this.

Before production deployment, review [runtime architecture](architecture-runtime.md),
[coding-worker isolation](coding-worker-isolation.md), and the
[security deployment guide](security-deployment.md). A self-hosted operator is
responsible for equivalent edge, network, database, secret-management,
monitoring, backup, and recovery controls in the selected platform.

## npm releases

The first public release reserves the package and must be published by an npm
member of the `wardby` organization with publishing 2FA enabled:

```sh
npm login
npm run test:package
npm run build
npm publish --access public
```

After `@wardby/cli` exists, configure its npm trusted publisher with GitHub
organization `wardby`, repository `wardby`, and workflow filename
`publish-npm.yml`; allow direct `npm publish`. Future versions are published by
creating a GitHub Release whose tag exactly matches `v<package.json version>`.
The workflow uses npm OIDC rather than a stored token. A public repository and
public package receive npm provenance automatically.
