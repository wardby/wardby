# The build stage runs on the builder's own platform ($BUILDPLATFORM): its output (dist/, the
# generated Prisma client, the help index) is plain JavaScript, so an arm64 machine building the
# linux/amd64 images compiles natively instead of under emulation. Every stage that ships or runs
# on the cluster (runtime, migration) stays on the target platform.
FROM --platform=$BUILDPLATFORM node:24.22.0-bookworm-slim@sha256:91acba91b842bec0bf7ea6f5e09c644c7ccad72c4996ed9616d861d1c7cd60d4 AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY prisma ./prisma
COPY scripts ./scripts
COPY help ./help
COPY src ./src
COPY tsconfig.json tsconfig.build.json prisma.config.ts NOTICE ./
# build runs prisma generate (into src/generated/prisma) before tsc, so the
# client ships compiled inside dist/generated/prisma.
RUN npm run build

# The migration image needs the Prisma CLI (a devDependency) and prisma.config.ts, which Prisma 7
# needs for the schema, migrations path and DATABASE_URL. It runs on the cluster, so it is built
# for the target platform rather than from the (builder-platform) build stage.
FROM node:24.22.0-bookworm-slim@sha256:91acba91b842bec0bf7ea6f5e09c644c7ccad72c4996ed9616d861d1c7cd60d4 AS migration
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# Same openai src/ + *.map prune as the runtime stage below (see the reasoning
# there); this image never loads openai at all, so it is size only. node_modules/openai is a
# symlink into pnpm's store layout, so find follows it (-H).
RUN pnpm install --frozen-lockfile --ignore-scripts --store-dir /tmp/pnpm-store \
    && rm -rf /tmp/pnpm-store node_modules/openai/src \
    && find -H node_modules/openai -type f -name '*.map' -delete \
    && test -f node_modules/openai/index.mjs && test ! -d node_modules/openai/src \
    && test -z "$(find -H node_modules/openai -name '*.map' -print -quit)"
COPY prisma ./prisma
COPY prisma.config.ts ./
# DATABASE_AUTH=rds-iam: the migration Job mints its DATABASE_URL with this (see scripts/rds-iam-url.mjs).
COPY scripts/rds-iam-url.mjs ./scripts/rds-iam-url.mjs
# pnpm install ran with --ignore-scripts, so Prisma's schema engine (which `migrate deploy` needs) isn't
# installed yet. The migration Job runs as a non-root user on a read-only root filesystem, where
# the CLI can't fetch it on first use, so fetch it here, for this image's platform.
RUN npx prisma generate
CMD ["npm", "run", "prisma:migrate"]

FROM node:24.22.0-bookworm-slim@sha256:91acba91b842bec0bf7ea6f5e09c644c7ccad72c4996ed9616d861d1c7cd60d4 AS runtime
WORKDIR /app
# Images are release images by default: they refuse the test-only WARDBY_TEST_SIMULATORS
# switch (src/config/test-simulators.ts). Only a throwaway test cluster's build passes
# --build-arg WARDBY_TEST_SIMULATORS_ALLOWED=1.
ARG WARDBY_TEST_SIMULATORS_ALLOWED=0
ENV WARDBY_TEST_SIMULATORS_ALLOWED=${WARDBY_TEST_SIMULATORS_ALLOWED}
# git is not optional here: the coding executor prepares every run's workspace by
# shelling out to the git binary (clone, commit, push) before the worker pod is
# ever created, so without it every coding run is refused with
# git_command_failed:spawn:git_spawn_failed. This went unnoticed until the
# control plane ran from this image for the first time (2026-09-23): the Cloud
# Run deployment has no job launcher, so its coding runs failed closed earlier
# for an unrelated reason, and every other run so far used a developer's own
# machine, where git is simply present.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates git && rm -rf /var/lib/apt/lists/*
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# openai@7 ships its TypeScript sources (src/, ~5.7 MB) and source maps (*.map,
# ~10 MB) inside the package. Neither is loaded at runtime: the package's
# exports map resolves only the compiled .js/.mjs files, nothing outside src/
# imports from src/, and the control plane runs without --enable-source-maps.
# Pruning them in the same layer as the install keeps them out of the image
# entirely (a later RUN would only hide them under a whiteout).
# The pruned package.json is resolved against the committed lockfile (it keeps every version it
# already pins), without installing the peer dependencies the removed packages asked for.
RUN npm pkg delete dependencies.prisma devDependencies scripts \
    && pnpm install --prod --no-frozen-lockfile --ignore-scripts --config.auto-install-peers=false --store-dir /tmp/pnpm-store \
    && rm -rf /tmp/pnpm-store /root/.cache/node/corepack node_modules/openai/src \
    && find -H node_modules/openai -type f -name '*.map' -delete
# The generated Prisma client is part of dist/ (dist/generated/prisma, reached
# through package.json's "#prisma" import); only @prisma/client's runtime and
# the pg adapter come from node_modules.
COPY --from=build /app/dist ./dist
# The image ships third-party code bundled into dist/web-assets (Tiptap, ProseMirror, marked);
# their licence notices travel with it.
COPY LICENSE NOTICE ./
# git.ts resolves this relative to its own module URL (dist/providers/vcs ->
# ../../../scripts), and git runs it as GIT_ASKPASS to receive the GitHub App
# token. Without it a coding run gets all the way through the agent's work --
# paying for it -- and then cannot push: "cannot run
# /app/scripts/git-askpass.sh: No such file or directory", followed by git
# asking for a username on a terminal that does not exist. Measured on the first
# hosted run that reached the push, 2026-09-23. Only this one script is copied:
# everything else under scripts/ is development tooling that has no business in
# a runtime image.
COPY --from=build /app/scripts/git-askpass.sh ./scripts/git-askpass.sh
RUN test -x scripts/git-askpass.sh && test -f NOTICE && test ! -d node_modules/prisma && test ! -d node_modules/@prisma/config && test ! -d node_modules/deepmerge-ts && test ! -d node_modules/mysql2 \
    && test -z "$(find node_modules/.pnpm -maxdepth 1 \( -name 'prisma@*' -o -name '@prisma+config@*' -o -name 'deepmerge-ts@*' -o -name 'mysql2@*' \) -print -quit)" \
    && test -f dist/generated/prisma/client.js && test -d node_modules/@prisma/adapter-pg \
    && test -f node_modules/openai/index.mjs && test ! -d node_modules/openai/src \
    && test -z "$(find -H node_modules/openai -name '*.map' -print -quit)" \
    && node --input-type=module -e 'import OpenAI from "openai"; new OpenAI({ apiKey: "build-check" });'
# The run dependency cache's local blob directory (BLOB_STORE=local). A named volume
# mounted here takes this directory's ownership, so the non-root user can write it.
RUN mkdir -p /var/lib/wardby/blobs && chown node:node /var/lib/wardby/blobs
USER node
ENV NODE_ENV=production
# The complete process: MCP + scheduler + reconciler. A deployment that
# splits them (deploy/production/compose.yml) overrides this per container.
CMD ["node", "dist/cli.js", "serve"]

# Optional PNG/PDF export renderer (docs/documents.md, "Exports"): the runtime image plus
# Playwright's Chromium headless shell, so it shares every layer with the control plane except
# the browser. Runs in its own pod with no database, no secrets and no egress
# (deploy/kind-coding/manifests/renderer/). Linux amd64 and arm64.
FROM runtime AS renderer
USER root
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright HOME=/tmp
# The browser's runtime libraries are installed by name rather than with `--with-deps`, which
# also pulls Playwright's "tools" set (xvfb, Mesa, a dozen font packages) that a headless shell
# never uses. The list is Playwright's own debian12 "chromium" dependency list (the same for
# amd64 and arm64; playwright-core lib/coreBundle.js, `deps["debian12-x64"].chromium`): re-check
# it on every playwright-core bump. Fonts are a deliberate set: fontconfig, Liberation (metric
# compatible with Arial/Times/Courier), Noto Color Emoji and WenQuanYi Zen Hei for CJK text.
# The browser install also drops Playwright's ffmpeg, used only for recordVideo, which the
# renderer never uses; it is removed.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libcairo2 libcups2 libdbus-1-3 \
       libdrm2 libgbm1 libglib2.0-0 libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 \
       libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
       libfontconfig1 libfreetype6 fonts-liberation fonts-noto-color-emoji fonts-wqy-zenhei \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/* \
    && npx --no-install playwright-core install --only-shell chromium \
    && rm -rf /ms-playwright/ffmpeg-* \
    && chmod -R a+rX /ms-playwright
USER node
EXPOSE 8796
CMD ["node", "dist/renderer/main.js"]
