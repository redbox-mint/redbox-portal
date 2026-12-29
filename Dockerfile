# syntax=docker/dockerfile:1@sha256:87999aa3d42bdc6bea60565083ee17e86d1f3339802f543c0d03998580f9cb89

FROM node:26.15.1-bookworm@sha256:46b1474ea201f33d5e7e48161021d9951de265d886ec0e638ebfb430ac3e84be AS base
RUN npm install --global npm@11.20.0 --ignore-scripts --no-audit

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

FROM base AS manifests

# Local file dependencies need their manifests before dependency installation.
COPY package.json package-lock.json ./
COPY packages/agenda-sqs-backend/package.json packages/agenda-sqs-backend/package-lock.json ./packages/agenda-sqs-backend/
COPY packages/sails-ng-common/package.json packages/sails-ng-common/package-lock.json ./packages/sails-ng-common/
COPY packages/raido/package.json packages/raido/package-lock.json ./packages/raido/
COPY packages/rva-registry/package.json packages/rva-registry/package-lock.json ./packages/rva-registry/
COPY packages/redbox-core/package.json packages/redbox-core/package-lock.json packages/redbox-core/.npmrc ./packages/redbox-core/
COPY packages/redbox-mcp/package.json packages/redbox-mcp/package-lock.json ./packages/redbox-mcp/
COPY packages/sails-hook-redbox-storage-mongo/package.json packages/sails-hook-redbox-storage-mongo/package-lock.json ./packages/sails-hook-redbox-storage-mongo/
COPY packages/redbox-dev-tools/package.json packages/redbox-dev-tools/package-lock.json ./packages/redbox-dev-tools/
COPY packages/redbox-hook-dev/package.json packages/redbox-hook-dev/package-lock.json ./packages/redbox-hook-dev/
COPY packages/sails-hook-redbox-pdfgen/package.json packages/sails-hook-redbox-pdfgen/package-lock.json ./packages/sails-hook-redbox-pdfgen/

FROM manifests AS prod-deps
# A clean production graph, independent of compilation and its dev dependencies.
# npm configuration is an install input too; mount it without copying source.
RUN --mount=type=bind,source=.npmrc,target=/opt/redbox-portal/.npmrc npm ci --omit=dev --no-audit \
 && find packages -mindepth 2 -maxdepth 2 -type f -delete

FROM manifests AS dev-deps
RUN --mount=type=bind,source=.npmrc,target=/opt/redbox-portal/.npmrc npm ci --no-audit \
 && (cd packages/agenda-sqs-backend && npm ci --no-audit) \
 && (cd packages/sails-ng-common && npm ci --no-audit) \
 && (cd packages/raido && npm ci --no-audit) \
 && (cd packages/rva-registry && npm ci --no-audit) \
 && (cd packages/redbox-core && npm ci --no-audit) \
 && (cd packages/redbox-mcp && npm ci --include=dev --ignore-scripts --strict-peer-deps --no-audit) \
 && (cd packages/sails-hook-redbox-storage-mongo && npm ci --no-audit) \
 && (cd packages/redbox-dev-tools && npm install --include=dev --no-save --ignore-scripts --strict-peer-deps --no-audit) \
 && (cd packages/redbox-hook-dev && npm install --no-save --ignore-scripts --no-audit) \
 && (cd packages/sails-hook-redbox-pdfgen && npm install --include=dev --no-save --ignore-scripts --strict-peer-deps --no-audit)

# Compile the only shared package imported by Angular and the asset wrapper.
FROM dev-deps AS shared-builder
COPY packages/sails-ng-common/package*.json ./packages/sails-ng-common/
COPY packages/redbox-dev-tools/config/tsconfig.base.json ./packages/redbox-dev-tools/config/
COPY packages/sails-ng-common/tsconfig*.json ./packages/sails-ng-common/
RUN --mount=type=bind,source=.npmrc,target=/opt/redbox-portal/.npmrc cd packages/sails-ng-common && npm ci --no-audit
COPY packages/sails-ng-common/src ./packages/sails-ng-common/src
COPY packages/sails-ng-common/scripts ./packages/sails-ng-common/scripts
RUN cd packages/sails-ng-common && npm run compile
# No redbox-core/backend source enters this stage's cache key.
FROM shared-builder AS angular-builder
COPY angular ./angular
COPY support/build/compileProductionAngular.sh support/build/angular-bundle-stats.cjs ./support/build/
RUN bash support/build/compileProductionAngular.sh

# Related-record browser tests use Angular's component inspection API to control
# refreshes and delayed setters. Keep that API in the test image's form bundle.
FROM angular-builder AS angular-test-builder
RUN cd angular && node_modules/.bin/ng build @researchdatabox/form --configuration development

# Load the asset config directly before Core has been compiled.
FROM shared-builder AS assets-builder
COPY tsconfig.json ./
COPY packages/redbox-core/tsconfig.json ./packages/redbox-core/
COPY packages/redbox-core/src/config/webpack.config.ts ./packages/redbox-core/src/config/
COPY packages/redbox-core/browser ./packages/redbox-core/browser
COPY packages/redbox-dev-tools/bin/wrapper-webpack.js ./packages/redbox-dev-tools/bin/
COPY assets ./assets
COPY typescript/assets ./typescript/assets
COPY typescript/styles.d.ts ./typescript/
RUN npx tsc --project tsconfig.json
# The original webpack ran after Angular npm ci updated this shared graph.
RUN rm -rf packages/sails-ng-common/node_modules
COPY --from=angular-builder /opt/redbox-portal/packages/sails-ng-common/node_modules ./packages/sails-ng-common/node_modules
COPY --from=angular-builder /opt/redbox-portal/assets/angular ./assets/angular
RUN npm run webpack

FROM dev-deps AS builder
COPY . .
COPY --from=dev-deps /opt/redbox-portal/packages/agenda-sqs-backend/package-lock.json ./packages/agenda-sqs-backend/package-lock.json
COPY --from=dev-deps /opt/redbox-portal/packages/sails-ng-common/package-lock.json ./packages/sails-ng-common/package-lock.json
COPY --from=dev-deps /opt/redbox-portal/packages/raido/package-lock.json ./packages/raido/package-lock.json
COPY --from=dev-deps /opt/redbox-portal/packages/rva-registry/package-lock.json ./packages/rva-registry/package-lock.json
COPY --from=dev-deps /opt/redbox-portal/packages/redbox-core/package-lock.json ./packages/redbox-core/package-lock.json
COPY --from=dev-deps /opt/redbox-portal/packages/redbox-mcp/package-lock.json ./packages/redbox-mcp/package-lock.json
COPY --from=dev-deps /opt/redbox-portal/packages/sails-hook-redbox-storage-mongo/package-lock.json ./packages/sails-hook-redbox-storage-mongo/package-lock.json
COPY --from=dev-deps /opt/redbox-portal/packages/redbox-dev-tools/package-lock.json ./packages/redbox-dev-tools/package-lock.json
COPY --from=dev-deps /opt/redbox-portal/packages/redbox-hook-dev/package-lock.json ./packages/redbox-hook-dev/package-lock.json
COPY --from=dev-deps /opt/redbox-portal/packages/sails-hook-redbox-pdfgen/package-lock.json ./packages/sails-hook-redbox-pdfgen/package-lock.json

# npm skips local-package bin links while only their manifests exist. Re-link
# after source arrives, without lifecycle scripts or a second dependency install.
RUN npm rebuild --ignore-scripts \
 && (cd packages/redbox-hook-dev && npm rebuild --ignore-scripts) \
 && (cd packages/sails-hook-redbox-pdfgen && npm rebuild --ignore-scripts)

RUN cd packages/agenda-sqs-backend && npm run build
RUN cd packages/raido && npm run build
RUN cd packages/rva-registry && npm run build
RUN cd packages/sails-ng-common && npm run compile
RUN --network=none cd packages/redbox-core && npm run check:prisma && npm run build
RUN cd packages/redbox-mcp && npm run build
RUN cd packages/redbox-dev-tools && npm run build
RUN cd packages/sails-hook-redbox-storage-mongo && npm run compile
# redbox-hook-dev is a devDependency that supplies the demo record types/forms.
# Build its dist so the optional `test` image (below) can load it. It is pruned
# from node_modules for the pristine runtime image.
RUN cd packages/redbox-hook-dev && npm run build
# Build the optional PDF hook from this checkout. The pdfgen runtime target
# installs this local package, so it does not depend on a separately released
# portal-core-compatible npm version.
RUN cd packages/sails-hook-redbox-pdfgen && npm run compile

RUN npx tsc --project tsconfig.json


COPY --from=assets-builder /opt/redbox-portal/assets ./assets
COPY --from=assets-builder /opt/redbox-portal/.tmp/public ./.tmp/public
RUN bash support/build/api-descriptors/generateAPIDescriptors.sh

FROM builder AS runtime-files
RUN rm -f config/env/integrationtest.js
# Drop per-package dev dependencies without snapshotting them into another layer.
RUN find packages -type d -name node_modules -prune -exec rm -rf '{}' +
COPY --from=prod-deps /opt/redbox-portal/packages ./packages

FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS runtime
RUN npm install --global npm@11.20.0 --ignore-scripts --no-audit

ENV NODE_ENV=production
ENV TZ=Australia/Brisbane

WORKDIR /opt/redbox-portal

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    tzdata \
 && test -x /usr/bin/prlimit \
 && rm -rf /var/lib/apt/lists/* \
 && ln -snf /usr/share/zoneinfo/$TZ /etc/localtime \
 && echo $TZ > /etc/timezone

COPY --from=builder --chown=node:node /opt/redbox-portal/package*.json ./
COPY --from=builder --chown=node:node /opt/redbox-portal/app.js ./app.js
COPY --from=builder --chown=node:node /opt/redbox-portal/app.express.cjs ./app.express.cjs
COPY --from=builder --chown=node:node /opt/redbox-portal/api ./api
COPY --from=builder --chown=node:node /opt/redbox-portal/assets ./assets
COPY --from=builder --chown=node:node /opt/redbox-portal/.tmp/public ./.tmp/public
COPY --from=runtime-files --chown=node:node /opt/redbox-portal/config ./config
COPY --from=builder --chown=node:node /opt/redbox-portal/bootstrap-data ./bootstrap-data
COPY --from=builder --chown=node:node /opt/redbox-portal/language-defaults ./language-defaults
COPY --from=runtime-files --chown=node:node /opt/redbox-portal/packages ./packages
RUN rm -rf packages/redbox-hook-dev packages/sails-hook-redbox-pdfgen \
    packages/redbox-core/scripts/prisma-contract.cjs packages/redbox-core/prisma.config.ts packages/redbox-core/prisma.storage.config.ts
COPY --from=builder --chown=node:node /opt/redbox-portal/views ./views
COPY --from=prod-deps --chown=node:node /opt/redbox-portal/node_modules ./node_modules

EXPOSE 1500

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=5 \
  CMD ["sh", "-c", "curl -fsS \"http://localhost:${REDBOX_PORT:-1500}/readyz\" >/dev/null"]

USER node

# Repair links in the assembled production graph, independently of the builder.
# Development-only CLI packages are intentionally omitted from this graph.
RUN npm rebuild --ignore-scripts

RUN node -e "const { createRequire } = require('module'); const corePath = require.resolve('@researchdatabox/redbox-core'); require(corePath); createRequire(corePath)('@uppy/companion')"

CMD ["node", "app.express.cjs"]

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
COPY --from=runtime-files --chown=node:node /opt/redbox-portal/packages/sails-hook-redbox-pdfgen ./packages/sails-hook-redbox-pdfgen
RUN npm install --omit=dev --ignore-scripts --save --package-lock=true --no-audit \
    ./packages/sails-hook-redbox-pdfgen
RUN node -e "require('@researchdatabox/redbox-core'); require('@researchdatabox/sails-hook-redbox-pdfgen')"
USER root
RUN apt-get purge -y --auto-remove git \
 && rm -rf /var/lib/apt/lists/*
USER node

# Local upgrade-rehearsal artifact: the bundled development forms act as the
# institution stand-in, installed in the production graph with the PDF hook.
# It intentionally retains the runtime dependency tree, never the builder's dev tree.
FROM runtime_pdfgen AS rehearsal
COPY --from=runtime-files --chown=node:node /opt/redbox-portal/packages/redbox-hook-dev ./packages/redbox-hook-dev
RUN npm install --omit=dev --ignore-scripts --save-prod --strict-peer-deps --legacy-peer-deps=false --no-audit \
    ./packages/redbox-hook-dev
RUN node -e "require('@researchdatabox/redbox-core/portal'); require('redbox-hook-dev/extension'); require('@researchdatabox/sails-hook-redbox-pdfgen/extension')"

# Optional test/demo image: layers the development hook (redbox-hook-dev: demo
# record types, workflows, dashboards and forms) on top of the otherwise pristine
# runtime. Built with `--target test` and used by the integration test suites.
# The vanilla runtime image never includes it, so published/client images stay
# pristine. Restore the compiled hook and development dependencies directly
# from the unpruned builder, then link the hook for extension discovery.
FROM runtime AS test
ENV NODE_ENV=development
COPY --from=builder --chown=node:node /opt/redbox-portal/config/env/integrationtest.js ./config/env/integrationtest.js
USER root
# Mounted regression preparation uses the pinned Angular build Node.
COPY --from=angular-builder /root/.nvm/versions/node /opt/redbox-build-node
RUN rm -rf assets/angular/form .tmp/public/angular/form
COPY --from=angular-test-builder --chown=node:node /opt/redbox-portal/assets/angular/form ./assets/angular/form
COPY --from=angular-test-builder --chown=node:node /opt/redbox-portal/assets/angular/form ./.tmp/public/angular/form
COPY --from=runtime-files --chown=node:node /opt/redbox-portal/packages/redbox-hook-dev ./packages/redbox-hook-dev
COPY --from=builder --chown=node:node /opt/redbox-portal/node_modules ./node_modules
COPY --from=builder --chown=node:node /opt/redbox-portal/packages/agenda-sqs-backend/node_modules ./packages/agenda-sqs-backend/node_modules
# Angular npm ci owns the final shared-package dev graph (its lockfile differs
# from the standalone package lock), matching the pre-refactor test snapshot.
COPY --from=angular-builder --chown=node:node /opt/redbox-portal/packages/sails-ng-common/node_modules ./packages/sails-ng-common/node_modules
COPY --from=builder --chown=node:node /opt/redbox-portal/packages/raido/node_modules ./packages/raido/node_modules
COPY --from=builder --chown=node:node /opt/redbox-portal/packages/rva-registry/node_modules ./packages/rva-registry/node_modules
# Keep standalone build dependencies wherever the test image needs them, with
# MongoDB and BSON supplied by the portal's root install.
COPY --from=builder --chown=node:node --exclude=mongodb --exclude=bson /opt/redbox-portal/packages/redbox-core/node_modules ./packages/redbox-core/node_modules
COPY --from=builder --chown=node:node --exclude=mongodb --exclude=bson /opt/redbox-portal/packages/redbox-mcp/node_modules ./packages/redbox-mcp/node_modules
COPY --from=builder --chown=node:node --exclude=mongodb --exclude=bson /opt/redbox-portal/packages/sails-hook-redbox-storage-mongo/node_modules ./packages/sails-hook-redbox-storage-mongo/node_modules
COPY --from=builder --chown=node:node /opt/redbox-portal/packages/redbox-dev-tools/node_modules ./packages/redbox-dev-tools/node_modules
COPY --from=builder --chown=node:node /opt/redbox-portal/packages/redbox-hook-dev/node_modules ./packages/redbox-hook-dev/node_modules
COPY --from=builder --chown=node:node /opt/redbox-portal/packages/sails-hook-redbox-pdfgen ./packages/sails-hook-redbox-pdfgen
RUN ln -sfn ../packages/redbox-hook-dev node_modules/redbox-hook-dev \
 && chown -h node:node node_modules/redbox-hook-dev
USER node

RUN command -v bash && command -v curl && command -v npm && command -v node \
 && test -x node_modules/.bin/nyc && test -x node_modules/.bin/mocha && test -x node_modules/.bin/tsc \
 && node -e "if (typeof require('saxes').SaxesParser !== 'function') process.exit(1); require.resolve('ts-node/register'); require('assert/strict').equal(require('redoc/package.json').version, require('./package.json').devDependencies.redoc)" \
 && (cd packages/sails-hook-redbox-pdfgen && node --input-type=commonjs -e " \
      const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path'); \
      const tools='../redbox-dev-tools', fromTools=require('node:module').createRequire(path.resolve(tools,'package.json')); \
      for (const lib of ['redbox-core','redbox-dev-tools']) { \
        const link='node_modules/@researchdatabox/'+lib; \
        assert(fs.lstatSync(link).isSymbolicLink()); assert.equal(fs.realpathSync(link),path.resolve('..',lib)); } \
      for (const dir of ['.','dist','.tmp','.tmp/redbox-dev-tools']) if (!dir.startsWith('.tmp') || fs.existsSync(dir)) fs.accessSync(dir,fs.constants.W_OK); \
      for (const file of ['src/index.ts','dist/index.js','dist/extension.js','tsconfig.json', \
        '../redbox-dev-tools/bin/run-hook-tsc.js','../redbox-dev-tools/bin/run-hook-mocha.js', \
        '../redbox-dev-tools/dist/bin/run-hook-tsc.js','../redbox-dev-tools/dist/bin/run-hook-mocha.js', \
        '../redbox-dev-tools/testing.js','../redbox-dev-tools/dist/testing.js', \
        'test/unit/.mocharc.cjs','test/tsconfig.json','test/support/pdfFixture.ts', \
        ...'ConfigExports PDFService.audit PDFService PdfStatusController RecordPdfJob StartupDefaults'.split(' ').map(s=>'test/unit/'+s+'.test.ts')]) { \
        const st=fs.statSync(file); assert(st.isFile() && st.size>0,file); fs.accessSync(file,fs.constants.R_OK); } \
      assert.equal(require.resolve('@researchdatabox/redbox-dev-tools/testing'),path.resolve(tools,'testing.js')); \
      for (const id of ['@researchdatabox/redbox-core','ts-node/register','typescript','puppeteer']) require.resolve(id); \
      for (const id of ['typescript/bin/tsc','mocha/bin/mocha.js','@researchdatabox/redbox-core/package.json','@tsconfig/node24/tsconfig.json']) fromTools.resolve(id); \
      for (const type of ['mocha','chai']) fs.accessSync(tools+'/node_modules/@types/'+type+'/index.d.ts',fs.constants.R_OK); \
      fs.accessSync('node_modules/@types/node/index.d.ts',fs.constants.R_OK); \
      const opts=require('./test/tsconfig.json').compilerOptions, cfg=require('./test/unit/.mocharc.cjs'); \
      assert.equal(opts.module,'NodeNext'); assert.equal(opts.moduleResolution,'NodeNext'); \
      assert.deepEqual(cfg['node-option'],['no-experimental-strip-types']); assert.deepEqual(cfg.require,['ts-node/register']); \
      assert(cfg.recursive && cfg.extension.includes('ts')); \
      const pp=require('node:module').createRequire(require.resolve('puppeteer')); \
      fs.accessSync(path.join(path.dirname(pp.resolve('puppeteer-core')),'common','util.js'),fs.constants.R_OK);") \
 && touch node_modules/.redbox-test-image

# Keep the vanilla (pristine) runtime image as the default build target.
FROM runtime
