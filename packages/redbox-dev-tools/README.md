# ReDBox Dev Tools

A development toolkit for creating and maintaining ReDBox customisation hooks.

## Overview

The `@researchdatabox/redbox-dev-tools` package provides shared configuration, generators, and migration tooling for developing ReDBox hook projects. It ensures consistency across hook implementations and simplifies dependency management.

## Features

- **Shared TypeScript configuration**: Pre-configured TypeScript settings and type definitions
- **Shared configuration**: Base `tsconfig.json` that follows ReDBox conventions
- **CLI scaffolding**: Quick project initialization with `npx`
- **Type safety**: Includes ReDBox core types as peer dependency
- **Version alignment**: Versioned to match ReDBox core releases

## Installation

```bash
npm install --save-dev @researchdatabox/redbox-dev-tools
```

## Quick Start

Initialize a new hook project:

```bash
npx @researchdatabox/redbox-dev-tools init redbox-hook-my-client
```

This will:

- Generate the standard hook archetype in the current directory
- Create `src/`, `test/`, `support/`, `assets/`, `views/`, `language-defaults/`, and `support/bootstrap-data/`
- Create a `package.json` with the shared Redbox dependency contract
- Generate starter controller, service, form-config, config, migration registry, Docker, development, and test files

The standard archetype is based on the current hook structure used for migrated client hooks such as `redbox-hook-jcu` and `redbox-hook-cqu`, but stripped back to generic placeholders so a new client hook can start from the same shape without inheriting client-specific logic.

The archetype is now backed by file-based Handlebars templates under [templates/hook-archetype](templates/hook-archetype), which gives us a clean path for future variants such as branding-heavy hooks, lighter hooks, or alternate TypeScript setups.

## TypeScript Configuration

Your hook project's `tsconfig.json` should extend the shared configuration:

```json
{
  "extends": "@researchdatabox/redbox-dev-tools/config/tsconfig.base.json",
  "compilerOptions": {
    "outDir": "./dist",
    "typeRoots": ["node_modules/@types"]
  },
  "include": ["src/**/*.ts", "src/**/*.d.ts"]
}
```

## Fastify extensions with `--template v6`

The package is a portal extension. Install its pack in the deployment and bind
its concrete module and `ensureNamedQuery` repository inputs through
`createPortalFastifyApplication`'s `bindings` option; supply typed controller inputs
through `http.bindings` using `bindControllerFactory`. Supply a writable audit path and the
finalized `config.custom[hookName].greeting`. The production application owns
initialization, activation, migration ledger, HTTP admission, drain and close;
the hook does not create another listener or signal owner. Protected routes need
ordered policies. The sample status GET is public; the greeting POST uses
authentication, brand/role checks and CSRF.

Controller, add-method and Angular-page routes use the host's ordered
`nocache`, `brandingandportal`, `iswebserviceauthenticated`, `brandactor` and
`checkauth` policies. Supply a path with `/:branding/:portal` parameters and
the v6 scaffold already includes generated route/controller declarations. Bind
`GeneratedControllerInputs` through `bindGeneratedControllers`. Write methods select
`csrf: true`: browser callers send a session token,
and independently verified API bearer credentials receive the host's exemption.

See [v6 conversion and deployment bindings](../../support/specs/sails-retirement/hook-migration-v6.md)
and [the generated API2 qualification](../redbox-core/test/http/fastify/GeneratedExtensionMongo.test.ts).
The latter runs the CLI, strictly compiles a fresh hook, links it through installed
extension discovery and exercises real protected/public HTTP, CSRF, typed errors
and a subsequently generated method. Clean packed consumers remain FM-039.

**Note:** Shared runtime path injection for packages such as `rxjs`, `axios`, `lodash`, and `@researchdatabox/sails-ng-common` is handled by the `run-hook-tsc` and `run-hook-mocha` entrypoints, not by hard-coded hook-local `paths` blocks.

## Compiling TypeScript

Compile your TypeScript code using the toolchain provided by dev tools:

```bash
node ./node_modules/@researchdatabox/redbox-dev-tools/bin/run-hook-tsc.js -p tsconfig.json
```

Or add it to your `package.json` scripts:

```json
{
  "scripts": {
    "compile": "node ./node_modules/@researchdatabox/redbox-dev-tools/bin/run-hook-tsc.js -p tsconfig.json"
  }
}
```

Then run:

```bash
npm run compile
```

## Archetype Starter Files

```typescript
import { defineRedboxHook } from '@researchdatabox/redbox-core';

const hook = defineRedboxHook({
  registerRedboxControllers() {
    return require('./api/controllers').ControllerExports;
  },
  registerRedboxServices() {
    return require('./api/services').ServiceExports;
  }
});

module.exports = hook;
```

## Shared Dependency Contract

Hooks should declare only:

- `peerDependencies.@researchdatabox/redbox-core`
- `devDependencies.@researchdatabox/redbox-core`
- `devDependencies.@researchdatabox/redbox-dev-tools`
- direct `dependencies` for hook-owned runtime libraries only

Do not directly declare shared Redbox runtime or toolchain packages in a hook if they are already supplied by the core or dev-tools contract. That includes `axios`, `rxjs`, `lodash`, `mocha`, `chai`, `ts-node`, and `typescript`.

`redbox-dev-tools` directly provides the shared hook authoring toolchain:

- `typescript`
- `ts-node`
- `mocha`
- `chai`
- `@types/node`
- `@types/mocha`
- `@types/chai`
- `@types/lodash`

For hook tests and authoring utilities, `redbox-dev-tools` also exposes shared resolution helpers via `@researchdatabox/redbox-dev-tools/testing` and `@researchdatabox/redbox-dev-tools/runtime-resolver`. These are for development-time use only. Hook runtime code should continue to import normal runtime packages such as `axios` and `rxjs` directly and rely on the Redbox host contract to provide them. The shared TypeScript config prefers resolving those runtime modules from the installed `@researchdatabox/redbox-core` dependency tree, and only falls back to the `redbox-dev-tools` install when package manager flattening hoists them there.

`@researchdatabox/redbox-core` is the runtime compatibility contract for hooks. It supplies the approved shared runtime dependency surface that hook authors may rely on implicitly, including `axios`, `rxjs`, and `lodash`.

## Versioning

This package is versioned to match the ReDBox core release it supports. For example, version `4.5.1` is compatible with ReDBox Portal version `4.5.1`.

## CLI Commands

### `init`

Initialize a new ReDBox hook project from the standard archetype.

```bash
npx @researchdatabox/redbox-dev-tools init redbox-hook-my-client
```

Template variants are selected with `--template`:

```bash
npx @researchdatabox/redbox-dev-tools init redbox-hook-my-client --template standard
```

The generated project includes a typed migration registry under `src/migrations`, client customisation slots under `support/bootstrap-data`, `assets`, `views`, and `language-defaults`, and Docker-backed local development scripts:

```bash
npm run dev:run:build
npm run dev:run
```

To mount a local `redbox-portal` checkout while migrating a client hook, set `REDBOX_PORTAL_PATH` in `support/development/core-mount.env` and run:

```bash
npm run dev:run:core
```

### `check`

Validate that the current hook package does not directly pin shared Redbox runtime or toolchain dependencies.

```bash
npx @researchdatabox/redbox-dev-tools check
```

### `migrate-hook-dependencies`

Rewrite the current hook `package.json` to the minimal shared dependency contract.

```bash
npx @researchdatabox/redbox-dev-tools migrate-hook-dependencies
```

### `install-skills`

Install the bundled agent skills using the `vercel-labs/skills` CLI. Bundled agent skills are curated prompt packs that teach supported agents how to work with ReDBox conventions, file layouts, and workflows. Install them to enable consistent, repo-aware assistance from your agent.

Prerequisites

- Install the external Skills CLI: `npx @vercel/skills --help` (or follow the install instructions in the Skills docs).
- Authenticate if required by your agent runtime (some agents prompt for login on first run).

Usage

- `-a <agent>`: Target agent runtime (for example `claude-code`).
- `--skill <pattern>`: Skill name or glob pattern (for example `redbox-*` or `*`).
- Skills are optional but recommended for consistent guidance and guardrails.

This will:

- Copy the bundled skill definitions from this package into the Skills CLI workspace.
- Register the skills for the specified agent runtime.
- Make the skills available for subsequent agent sessions.

```bash
npx @researchdatabox/redbox-dev-tools install-skills -a claude-code --skill 'redbox-*'
```

For advanced options, see the `vercel-labs/skills` documentation: https://github.com/vercel-labs/skills

### `migrate-form-config`

Migrate a legacy v4 JavaScript form config to the v5 TypeScript form framework format.

```bash
npx @researchdatabox/redbox-dev-tools migrate-form-config \
  --input /path/to/legacy-form.js \
  --output /path/to/migrated-form.ts
```

### `generate form-component`

Generate end-to-end scaffold for a new form component in Angular and `sails-ng-common`.

Generated model and outline exports are registered in `sails-ng-common/src/shared.ts`,
which is re-exported by the Node root, browser and compiler-free runtime entrypoints.

```bash
npx @researchdatabox/redbox-dev-tools generate form-component my-widget --app form
```

Optional Angular service scaffold:

```bash
npx @researchdatabox/redbox-dev-tools generate form-component my-widget --app form --with-service
```

### `sync-translation`

Read translations from API and write to language defaults files.

```bash
npx @researchdatabox/redbox-dev-tools sync-translation -a "https://example.com" -l ~/redbox-portal/language-defaults
```

### `help`

Show CLI help and usage information.

```bash
npx @researchdatabox/redbox-dev-tools help
```

### `completion`

Output shell completion scripts for `bash`, `zsh`, `fish`, and `powershell`.

```bash
npx @researchdatabox/redbox-dev-tools completion <shell>
```

Install examples:

```bash
# bash
npx @researchdatabox/redbox-dev-tools completion bash > ~/.local/share/bash-completion/completions/redbox-dev-tools

# zsh
mkdir -p ~/.zsh/completions
npx @researchdatabox/redbox-dev-tools completion zsh > ~/.zsh/completions/_redbox-dev-tools
# then ensure your ~/.zshrc includes:
# fpath=(~/.zsh/completions $fpath)
# autoload -U compinit && compinit

# fish
npx @researchdatabox/redbox-dev-tools completion fish > ~/.config/fish/completions/redbox-dev-tools.fish

# powershell
npx @researchdatabox/redbox-dev-tools completion powershell > ~/.config/powershell/redbox-dev-tools-completion.ps1
# then source it from your PowerShell profile
```

## Contributing

See the main [ReDBox Portal repository](https://github.com/redbox-mint/redbox-portal) for contribution guidelines.

## License

ISC

## Explicit extension generation

Use the init command with `--template v6` to generate a native extension in a new directory. Build it with `npm run build`. Omitting the template retains the standard Sails scaffold. Existing controller, service and migration commands still target Sails. Use the v6 template examples for native bindings.
