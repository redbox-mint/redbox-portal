# syntax=docker/dockerfile:1@sha256:87999aa3d42bdc6bea60565083ee17e86d1f3339802f543c0d03998580f9cb89

ARG REDBOX_BUILD_PLATFORM=$TARGETPLATFORM
FROM --platform=$REDBOX_BUILD_PLATFORM node:26.12.1-bookworm@sha256:5c4012d11d9857c42713ba511fbc19645cac1706bb710d51d42b0d301dff7f88 AS base

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
    build-essential \
    git \
    python3 \
    python-is-python3 \
    curl \
    ca-certificates \
    tzdata \
    openjdk-17-jre-headless \
 && rm -rf /var/lib/apt/lists/*

ENV PYTHON=/usr/bin/python3
ENV NVM_DIR=/root/.nvm
RUN bash -lc "curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash"

WORKDIR /opt/redbox-portal
SHELL ["bash", "-o", "pipefail", "-c"]

# Install from the pinned manifests before copying application source. Runtime
# fixes must not invalidate the complete strict dependency tree during qualification.
FROM base AS dependencies
COPY package*.json .npmrc ./
COPY --parents packages/*/package.json ./
# npm links workspace binaries during installation, so copy their wrappers too.
COPY --parents packages/redbox-dev-tools/bin/*.js ./

# The explicit build below owns compilation and Prisma generation.
RUN --mount=type=cache,target=/root/.npm \
    npm ci --ignore-scripts --strict-peer-deps --legacy-peer-deps=false --no-audit

# Keep the shared workspace, its browser finalizer and Angular independent
# of unrelated server and database sources.
FROM dependencies AS angular_builder
COPY --parents tsconfig.build.json \
    support/build/clean-backend-build.cjs support/build/write-commonjs-type-entries.cjs \
    packages/redbox-dev-tools/config/tsconfig.base.json \
    packages/sails-ng-common/tsconfig*.json \
    packages/sails-ng-common/src \
    packages/sails-ng-common/scripts ./
RUN --network=none npm run compile --workspace packages/sails-ng-common
COPY angular ./angular
COPY support/build/compileProductionAngular.sh support/build/angular-bundle-stats.cjs ./support/build/
RUN --mount=type=cache,target=/root/.npm bash support/build/compileProductionAngular.sh

# Only the Playwright image needs Angular's component inspection API for
# related-record refresh and dirty-state checks.
FROM angular_builder AS angular_test_builder
RUN cd angular && . "$NVM_DIR/nvm.sh" && nvm use \
 && node_modules/.bin/ng build @researchdatabox/form --configuration development

# Build the server from the original strict workspace install. The Angular
# install uses its own lock and may change the linked workspace dependencies.
FROM dependencies AS builder
COPY . .

RUN --network=none npm run check:prisma && npm run compile:server

COPY --from=angular_builder /opt/redbox-portal/assets/angular ./assets/angular
RUN npm run webpack

RUN chmod +x support/build/api-descriptors/generateAPIDescriptors.sh \
 && support/build/api-descriptors/generateAPIDescriptors.sh

# Install native dependencies for the target even when the portable application
# outputs were compiled on the worker's architecture. npm validates the full
# workspace lock before pruning, so include every manifest. Copy compiled
# artifacts for the pristine runtime workspaces only.
FROM node:26.12.1-bookworm@sha256:5c4012d11d9857c42713ba511fbc19645cac1706bb710d51d42b0d301dff7f88 AS production_dependencies
WORKDIR /opt/redbox-portal
COPY package*.json .npmrc ./
COPY --parents packages/*/package.json ./
# Cache the target-platform install before copying any compiled application files.
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit
COPY --parents --from=builder \
    /opt/redbox-portal/./packages/agenda-sqs-backend/dist \
    /opt/redbox-portal/./packages/raido/dist \
    /opt/redbox-portal/./packages/redbox-core/dist \
    /opt/redbox-portal/./packages/redbox-mcp/dist \
    /opt/redbox-portal/./packages/redbox-prisma-postgres/dist \
    /opt/redbox-portal/./packages/redbox-core/types \
    /opt/redbox-portal/./packages/redbox-core/bin \
    /opt/redbox-portal/./packages/redbox-core/logfmt-transport.cjs \
    /opt/redbox-portal/./packages/rva-registry/dist \
    /opt/redbox-portal/./packages/sails-hook-redbox-storage-mongo/dist \
    /opt/redbox-portal/./packages/sails-ng-common/dist/src \
    /opt/redbox-portal/./packages/sails-ng-common/dist/node \
    /opt/redbox-portal/./packages/sails-ng-common/dist/esm \
    ./
# Audit the assembled runtime tree, including the compiled workspaces.
RUN --mount=type=bind,source=support/tooling/fastify-retirement,target=/tmp/runtime-tools \
    node /tmp/runtime-tools/prune-runtime.cjs

FROM node:26.12.1-bookworm-slim@sha256:28147155d47dc31abe0a46e0d12b59b2fb3d0a2dcc5dc65fce76a074180b16fe AS runtime

ENV NODE_ENV=production
ENV TZ=Australia/Brisbane

WORKDIR /opt/redbox-portal

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    tzdata \
 && rm -rf /var/lib/apt/lists/* \
 && ln -snf /usr/share/zoneinfo/$TZ /etc/localtime \
 && echo $TZ > /etc/timezone

COPY --from=production_dependencies --chown=node:node /opt/redbox-portal/package*.json ./
COPY --from=builder --chown=node:node /opt/redbox-portal/app.mjs ./app.mjs
COPY --from=builder --chown=node:node /opt/redbox-portal/assets ./assets
COPY --from=builder --chown=node:node /opt/redbox-portal/.tmp/public ./.tmp/public
COPY --from=builder --chown=node:node /opt/redbox-portal/bootstrap-data ./bootstrap-data
COPY --from=builder --chown=node:node /opt/redbox-portal/language-defaults ./language-defaults
COPY --from=production_dependencies --chown=node:node /opt/redbox-portal/packages ./packages
COPY --from=builder --chown=node:node /opt/redbox-portal/views ./views
COPY --from=production_dependencies --chown=node:node /opt/redbox-portal/node_modules ./node_modules

EXPOSE 1500

HEALTHCHECK --interval=30s --timeout=5s --start-period=180s --retries=5 \
  CMD ["sh", "-c", "curl -fsS --max-time 4 \"http://localhost:${REDBOX_PORT:-1500}/readyz\" >/dev/null"]

USER node

RUN node --input-type=module -e "import assert from 'node:assert/strict'; import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); for (const id of ['@researchdatabox/redbox-core', '@researchdatabox/redbox-core/portal', '@researchdatabox/sails-hook-redbox-storage-mongo']) assert.equal((await import(id)).default, require(id), id); createRequire(require.resolve('@researchdatabox/redbox-core'))('@uppy/companion')"

# Core loads the optional reporting adapter lazily after portal initialization.
RUN node --input-type=module -e "import assert from 'node:assert/strict'; import { createMcpAdapter } from '@researchdatabox/redbox-mcp'; assert.equal(typeof createMcpAdapter, 'function')"

CMD ["node", "app.mjs"]

FROM runtime AS runtime_puppeteer_base
USER root
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      chromium \
      ca-certificates \
      fonts-liberation \
      fonts-noto-color-emoji \
      git \
      libasound2 \
      libatk-bridge2.0-0 \
      libatk1.0-0 \
      libatspi2.0-0 \
      libc6 \
      libcairo2 \
      libcups2 \
      libdbus-1-3 \
      libexpat1 \
      libfontconfig1 \
      libgcc-s1 \
      libgdk-pixbuf-2.0-0 \
      libglib2.0-0 \
      libgtk-3-0 \
      libnspr4 \
      libnss3 \
      libpango-1.0-0 \
      libpangocairo-1.0-0 \
      libstdc++6 \
      libx11-6 \
      libx11-xcb1 \
      libxcb1 \
      libxcomposite1 \
      libxcursor1 \
      libxdamage1 \
      libxext6 \
      libxfixes3 \
      libxi6 \
      libxrandr2 \
      libxrender1 \
      libxss1 \
      libxtst6 \
      procps \
      xdg-utils; \
    rm -rf /var/lib/apt/lists/*
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
# Puppeteer only understands "chrome" and "firefox" for downloads; we preinstall Chromium.
ENV PUPPETEER_PRODUCT=chrome
ENV PUPPETEER_SKIP_DOWNLOAD=1
USER node

FROM runtime_puppeteer_base AS runtime_pdfgen
COPY --parents --from=builder --chown=node:node \
    /opt/redbox-portal/./packages/sails-hook-redbox-pdfgen/package.json \
    /opt/redbox-portal/./packages/sails-hook-redbox-pdfgen/dist \
    ./
RUN --mount=type=bind,source=support/tooling/fastify-retirement,target=/tmp/runtime-tools \
    npm install --omit=dev --ignore-scripts --save --package-lock=true --strict-peer-deps --legacy-peer-deps=false --no-audit \
    ./packages/sails-hook-redbox-pdfgen \
 && node /tmp/runtime-tools/prune-runtime.cjs
RUN node --input-type=module -e "import assert from 'node:assert/strict'; import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); for (const id of ['@researchdatabox/sails-hook-redbox-pdfgen', '@researchdatabox/sails-hook-redbox-pdfgen/extension']) assert.equal((await import(id)).default, require(id), id)"
USER root
RUN apt-get purge -y --auto-remove git \
 && rm -rf /var/lib/apt/lists/*
USER node

# Local upgrade-rehearsal artifact: the bundled development forms act as the
# institution stand-in, installed in the production graph with the PDF hook.
# It intentionally retains the runtime dependency tree, never the builder's dev tree.
FROM runtime_pdfgen AS rehearsal
COPY --parents --from=builder --chown=node:node \
    /opt/redbox-portal/./packages/redbox-hook-dev/package.json \
    /opt/redbox-portal/./packages/redbox-hook-dev/dist \
    ./
RUN --mount=type=bind,source=support/tooling/fastify-retirement,target=/tmp/runtime-tools \
    npm install --omit=dev --ignore-scripts --save-prod --strict-peer-deps --legacy-peer-deps=false --no-audit \
    ./packages/redbox-hook-dev \
 && node /tmp/runtime-tools/prune-runtime.cjs
RUN node --input-type=module -e "import assert from 'node:assert/strict'; import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); for (const id of ['redbox-hook-dev', 'redbox-hook-dev/extension', '@researchdatabox/sails-hook-redbox-pdfgen/extension']) assert.equal((await import(id)).default, require(id), id)"

# Development/test artifact. Reuse the clean builder's dependency layers instead
# of copying and chowning the complete development graph into a second tree.
# This target includes build tools and runs as root for the existing mounted CI
# workflows; release qualification separately exercises the node-user runtime.
FROM builder AS test
# Replace both copies so hashed production chunks cannot mask the test bundle.
RUN rm -rf assets/angular/form .tmp/public/angular/form
COPY --from=angular_test_builder /opt/redbox-portal/assets/angular/form ./assets/angular/form
COPY --from=angular_test_builder /opt/redbox-portal/assets/angular/form ./.tmp/public/angular/form
# Keep Angular tools in the test image for the mounted Playwright workflows.
COPY --from=angular_builder /root/.nvm/versions/node /root/.nvm/versions/node
COPY --from=angular_builder /opt/redbox-portal/angular ./angular
ENV NODE_ENV=development
ENV TZ=Australia/Brisbane
RUN ln -s /root/.nvm/versions/node /opt/redbox-build-node
EXPOSE 1500
HEALTHCHECK --interval=30s --timeout=5s --start-period=180s --retries=5 \
  CMD ["sh", "-c", "curl -fsS --max-time 4 \"http://localhost:${REDBOX_PORT:-1500}/readyz\" >/dev/null"]
CMD ["node", "app.mjs"]

# Keep the vanilla (pristine) runtime image as the default build target.
FROM runtime
