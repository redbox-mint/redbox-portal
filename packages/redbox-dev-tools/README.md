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

When running from a checkout with a placeholder core version, pass `--core-version <version>` with the exact published version for your portal. Scoped package names and `sails-hook-*` names are preserved.

The generated project includes a typed migration registry under `src/migrations`. Put production seeds in `bootstrap-data`. Development and integration tests overlay `support/bootstrap-data` at startup. Hook language files merge with the portal defaults. Start the Docker development environment with the following commands.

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

### `migrate-audit [hooks...]`

Run this before migrating a v4 hook. With no paths the command scans the current directory or the global `--root`. It parses JS and TS without loading the hook, installing its dependencies or starting Sails. By default it writes Markdown to stdout and creates no files.

```bash
redbox-dev-tools migrate-audit --redact ./client-hook
redbox-dev-tools migrate-audit --redact ./hook-a ./hook-b \
  --output-json /tmp/audit.json --output-md /tmp/audit.md
```

Use **`--redact` for reports you intend to share**. Only built-in labels and allowlisted identifiers survive. Unknown identifiers receive anonymous numbers within the run. Without redaction, local details include paths, unresolved imports and custom identifiers. Either output flag suppresses stdout unless `--dry-run` is set. Dry runs print the requested formats to stdout, JSON first when both are requested. Put reports outside the scanned directories so subsequent inventories exclude them.

- **inventory** counts files and dependencies per hook. Index assignments and common mutation calls are syntactic candidates. Template counts indicate files containing each delimiter, including JS template strings and comments.
- **unique** counts AST occurrences once per SHA-256 file digest across all roots. It includes unreferenced form-config files and the local JS/TS dependencies of registered forms. Class gaps use a snapshot of the built-in v4 visitor's class and compClass pairs, before any client overrides.
- **expanded** walks each registered form module's literal relative `require` dependencies once per module, including shared fragments once per consuming root. Registration detection recognises inline `forms` maps in `config/*.js`, simple aliases, assignments to `.forms[key]`, and form-config imports from config/form.js. Multiple registrations in one inline module count as one root. Nested index assignments and array mutations attach imported fragments and direct object literals to known form targets. For computed, unresolved (including iterator aliases) or external targets, otherwise unreachable dependencies count once per hook. This measures static reachability. It cannot simulate runtime loops, conditional mutations or dynamic imports.
- **errors** records unreadable inputs, malformed packages, source parse failures, dynamic requires, computed or unresolved mutation targets with imported fragments (`dynamicMutationTarget`) and unresolved relative script imports. Check this section even when the command succeeds. Invalid source files contribute no patterns. The scan skips hidden entries, symlinks, dependencies, tests, build output and coverage.

### `migrate-form-config`

Migrate a legacy v4 JavaScript form config to the v5 TypeScript form framework format.

```bash
npx @researchdatabox/redbox-dev-tools migrate-form-config \
  --input /path/to/legacy-form.js \
  --output /path/to/migrated-form.ts
```

**Use trusted inputs only.** Unlike the static `migrate-audit`, form migration
(including future bulk `migrate-forms`) and `migrate-data-classification` execute
JavaScript modules even with `--dry-run`. Cache eviction reduces shared state
between files. It provides no isolation from filesystem, network or process effects.

Both commands verify edit and view forms before replacing the output. For
`migrate-form-config`, add `--helpers` to share one `_helpers.ts` beside the
generated forms. An identical file is reused. A differing file stops migration
and is never overwritten.

#### Review the migration

Add `--report-json report.json` or `--report-md report.md` (or both). Each rule
has a legacy ID, a v5 component pointer (`null` if unmapped), and a status.

- `converted` means the converter translated the rule automatically.
- `overridden` means an explicit mapping or replacement was applied.
- `best-effort` means the translation is approximate. Check its behaviour.
- `unsupported` means manual work remains. Follow the report's suggested fix.

If a rule has `weakensValidation: true`, migration exits unsuccessfully and
withholds the form and helper files. Requested JSON and Markdown reports are
still written unless you use `--dry-run`. Markdown marks each gap with
`[weakens validation]`. The check includes descendants of skipped containers,
omissions, class mappings and unknown subscription actions. Structural and
expression overrides cannot resolve missing validation. Replace the missing checks
and document each replacement in `migration-overrides.json`. The override records
your decision and adds no validation code. Unknown or stale IDs are rejected.
For a draft only, `--accept-weakened-validation` writes the files with a warning
and leaves the unresolved flags in the report.

Outer `needsEditAccess` has no equivalent in migrated forms. Migration stops
after listing every unresolved path in the requested reports, even with
`--accept-weakened-validation`. Explicitly omit the protected field or its
container, or use `{"version":1,"editOnly":["/fields/0"]}` to restrict that
field to `allowModes: ["edit"]`. Verify edit permissions before deployment.
Only outer `viewOnly` and `editOnly` affect modes, as in v4.6.1.

For optional split-name contributors, a per-rule `validationOverrides` entry
can record acceptance of validating the saved name after typing and clearing it.

**Keep form migration reports private.** They include legacy snippets and field,
button and class names. For an inventory safe to share externally, use
`migrate-audit --redact`, which outputs only allowlisted labels and anonymous counts.

#### Supply overrides

Run again with `--overrides migration-overrides.json`. Start with
`{"version":1}` and add only the entries that apply to your form. Use original
zero-based paths such as `/fields/0` for structural changes. For rules, copy
the v5 pointer from the report after any renames.

| Property | Example value | Effect |
| --- | --- | --- |
| `fields` | `{"/fields/0":"title"}` | Rename a legacy field. |
| `classes` | `{"CustomConsent":"Toggle"}` | Map a legacy class name to a supported class or `Class\|CompClass` pair. |
| `omissions` | `["/fields/3"]` | Skip a legacy field. |
| `expressions` | `{"/title":{"disabled":"true"}}` | Replace a target's `visibility`, `disabled` or `value` expression with JSONata. |
| `selectors` | `{"/title":"/dataset"}` | Choose the selector pointer that controls a target's disabled state. |
| `relatedSources` | `{"/lookup":"/dataset"}` | Choose the source pointer for a related-object lookup. |
| `validationOverrides` | `{"/fields/1/definition/subscribe/driver/onValueUpdate/0":"Enforced by the submission validator"}` | Record a manual replacement by legacy rule ID. |
| `validationGroups` | `{"review":"all"}` | Define a named group. Migration requires full membership (`all`). |
| `validationOperations` | `{"send":["review"]}` | Map an operation name to its enabled validation groups. |
| `acknowledgedWarnings` | `["/fields/0/validators"]` | Mark a warning ID from the report as reviewed. |

Supported conditional validators move to form-level JSONata rules targeting
the field. Required labels then lose their automatic asterisk. Unsupported
visibility rules retain static validation. Test server saves with hidden
and disabled required fields.

For each workflow-transition button, the report lists the required
`validationOperations` entry on the **destination form**. Apply that entry
before enabling the button, or use `linkMigrationWorkflow` from redbox-core
to link the migrated forms and workflow steps together.

### `generate form-component`

Generate end-to-end scaffold for a new form component in Angular and `sails-ng-common`.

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

### Static v4 hook discovery

Use sibling directories. The destination may be new, empty or a Git worktree
containing only Git metadata. For example, from a checkout where core uses a
placeholder version, supply the exact published version you intend to target.

```sh
redbox-dev-tools init sails-hook-example --hook-name example --directory ./v5 --core-version "$CORE_VERSION"
redbox-dev-tools migrate-hook plan --from ./v4 --to ./v5 --out ./review
```

For a history-preserving branch, first run
`git -C ./v4 worktree add --no-checkout -b feature/v5-refactor ../v5 HEAD`.
Review the staged deletions before committing. The CLI leaves Git metadata alone.

Use `--v4-base ./portal-v4` for inherited definitions. The planner checks the
release tag at HEAD against the Docker image. For an untagged snapshot, supply
the portal release explicitly with `--v4-base-version 4.6.1`. The npm version
can differ from the portal release. Use `--env-names ./names.txt`
for whitespace-separated variable names such as `sails_appmode__refreshConfiguredDefinitions`.
Keep values out of that file. The planner checks both the original v4 keys
and their v5 destinations. An override conflicts with an emitted value, its
parent or a descendant. Independent siblings such as worker priority and
concurrency can coexist. An explicit replacement covers its entire subtree.
For example, moving `record.attachments.stageDir`
also checks `record.attachments.file.directory` and the selected staging
disk's root. Resolve `OVERRIDE_FLIPPED` findings before applying the plan.
Use `--dry-run --json` for stdout only.

The plan lists literal `sails_*` assignments by name and source. Supported inputs
are final-stage Dockerfile `ENV key=value` lines, one Compose file with service
`environment` maps or lists, and `KEY=VALUE` files referenced by `env_file`.
Build arguments, interpolation, YAML anchors or merges, Compose overrides and
unreferenced env files with Sails settings require manual review (`ENV_REVIEW`).
Development and test paths are informational. Apply writes non-secret string
defaults to the final image stage, maps moved paths and checks the result
through the portal's `rc` environment parser.
The CLI replays production settings before v4 hook edits and after v5 hook edits.
Supported top-level settings are `appUrl`, `environment`, `port` (decimal 0–65535),
`explicitHost` and the Sails alias `host`. When an image setting selects a logo
or SMTP server, generated hook config preserves the required non-secret companions
such as the content type or transport port. The image retains the setting itself.
Numeric upload limits must be typed in hook config because rc supplies strings.
Review `ENV_REVIEW` or `ENV_CONFLICT` before publishing.
Values from env files become visible in the generated Dockerfile and image.
Keep secrets and deployment-specific substitutions outside the hook.

Read the private review directory's plan.md and decisions.md. Copy a contribution's
id and evidence into decisions.json with its choice, then rerun the same command.
Use `--decisions <path>` to read a separate file. A successful plan exits 0 even
with findings. Invalid inputs and I/O errors exit 1. Planning uses JSON and literal
CommonJS exports and fingerprints of known values. Runtime expressions, dynamic
patches and compiled registrations still need verification. This command only
plans changes. Keep the review directory outside both hooks and out of Git.

### Apply and verify a hook

Use Node 24 and install the released CLI with its matching core. Run
`redbox-dev-tools migrate-hook --help` to see the subcommands. The version
passed to `init --core-version` must equal the CLI's installed core version.
Keep the original package name. Supply an explicit v4 `sails.hookName` with
`--hook-name`. Otherwise init follows Sails and strips the npm scope and
`sails-hook-` prefix, so `@org/sails-hook-client` registers as `client`.

The `config` group includes the package, linked workflow forms, code, supported
presentation resources, registrations and their tests. Those files change together. The converter accepts
literal data and selected code patterns without importing legacy modules. It blocks
ambiguous collisions, unresolved lookups, unsupported lifecycle code and unsupported
form rules. Port those separately. Use `--only config` to defer unsupported independent assets, views,
development files and repository documentation. Use `--only presentation`
to require presentation resources together with their config dependencies
while deferring independent development and repository files. Keep the same
scope for apply and verify. Neither scope establishes data compatibility or
production readiness.

A patch to an inherited form, its enabled JSON-LD context or its vocabulary
query can bring the owning workflow and its other forms into the plan. Check
the listed registrations against the v4 snapshot, even for a delete-only patch.

`RAID_MAPPING_REVIEW` means the v5 mapper ignores a legacy `src` field.
Port the field to a supported JSONata expression or Handlebars template and
test the resulting request with sample records. `RAID_PROFILE_REVIEW` means
the mint trigger cannot select a profile from a legacy `request.mint.fields`
string. Set `request.mappingProfile` in the ported trigger and verify that
the selected profile exists. Integration conversion requires manual review.

#### Private compatibility review

Plan writes `review/live-inventory.js`. Run it yourself with an authenticated
read-only mongosh session on the portal database and read access to the storage
database on the same server. Set `REDBOX_STORAGE_DB` for a different database
name. Supply the deployed version, independent of the MongoDB server version.
Use a private directory outside both hooks. For example, with local shell
authentication already configured, run

```sh
umask 077
REDBOX_SOURCE_VERSION=4.6.1 REDBOX_STORAGE_DB=redbox-storage \
  mongosh redbox-portal --quiet --norc --file review/live-inventory.js > review/live.json
redbox-dev-tools migrate-hook plan --from v4 --to v5 --out review --live-inventory review/live.json
```

Keep the same plan options on reruns, including the matching portal base when
needed. Inspect the capture for brands, counts, ordered index keys and options,
PathRule roles, record types and stages, GridFS totals and queued jobs.
Views are listed separately without indexes. Review any `collection-read`
errors and `path-redacted` findings privately. Only known route segments and
parameter names appear in the capture. Partial
filter values and collation details require inspection on the restored copy.
The plan binds the capture digest. Missing stores, future timestamps, captures
over 24 hours old and unknown or mismatched releases need review. Omit the
option for hook-only work. Separate hosts, custom stores and cloud keys require
independent evidence.

After apply, verify writes a private `shapes-<digest>.json` beside the plan.
Its filename binds the report and any record sample. Compare each workflow
step and field with its source and target paths. An array index of zero
represents the item template. A repeatable group stores children directly
under that index. Layout controls and row-template names add no metadata keys.
In `decisions.json`, add a top-level `records`
array alongside `decisions`. For each change, supply an object with the
reported `evidence` digest and `action`. Choose `validate` for a narrowed
field on the same path or `move` for an unambiguous top-level scalar rename.
Use `manual` to track remaining work. Missing, reshaped and unresolved fields,
partial contracts, stale choices and collisions still block record verification.
Re-plan, apply and verify after editing decisions. No decision waives validation.

Use one UTF-8 JSON record per file in a separate directory. Include
`metaMetadata.type`, `workflow.stage` and an object in `metadata`. The CLI
applies reviewed moves to a copy and reports structural schema checks separately
from the core edit-form validator pass. Undeclared data needs review even when
the schema permits extra properties. This checks default-brand update forms.
For the authoritative check use `--integration --records samples
--record-scenarios probes.json`. Supply exported tombstones as
`{"deletedRecordMetadata":{…}}`. Omit the probes flag to use `record-scenarios.json` beside the plan. Without probes runtime verification stays
untested and exits 2. The CLI builds the hook first, then sends transformed
record snapshots on stdin to a disposable production portal on an internal Compose
network. Docker needs the pinned MongoDB and Solr images and a compatible
portal image. Keep samples outside the build context. The shape report records
offline results only. Use the CLI runtime result for that invocation.

#### Reviewed upgrades

A reviewed move causes apply to generate a synchronous hook migration and
synthetic before/after fixtures in `src/migrations/records.ts`. Install a core
release exporting `reviewedUpgrade` and `transformReviewedRecord`. To rename a
workflow context add a top-level `upgrade` to decisions. Copy the plan
fingerprint and list exact triples in type, step, form order. Each destination
must match a compiled workflow. An omitted mapping retains the v5 triple.
Renames require a destination package type and workflow stage label. The
migration applies the configured workflow fields and preserves the stored
JSON-LD `@context`. Include the original `authorization` in private samples
for representative edit checks. Without it the probe uses step defaults.
Use `"actorSource":"creator"` or `"actorSource":"firstEditor"` in a probe to
give its isolated allowed actor each sample's `metaMetadata.createdBy` or
first `authorization.edit` username. Use `deniedActorSource` to select the
second actor's identity in the same way. Missing identities fail verification.
The rehearsal calls the browser controller for creates, updates and transitions.
Form retrieval must succeed for a permitted round trip. A 403 counts as an
access denial. Missing forms and failed vocabulary lookups block verification.
Untouched updates submit the opened form’s resolved model values, including
dropdown defaults inside model-less groups, tabs and accordion panels.
`RECORD_METADATA_DRIFT` lists changed top-level fields.
Review the form defaults and the transformed active or restored sample before retrying.
Before each mutation it opens the form and sends the returned fingerprint and
entity tag. Offline bootstrap cannot establish native MongoDB index readiness
for source-configured strict concurrency and blocks with `BOOTSTRAP_REVIEW recordtype`.
Persisted strict policies are checked by the lifted portal.
On a starting form it submits each button both before and after the first save.
Both `allowed` and `denied` accept a role name or a nonempty array
of distinct roles held by one user, such as `["Chief Investigator","Admin"]`.
Actors may share a role. For example, set both roles to `Researcher` and
`actorSource` to `creator` to test a creator-only condition. Use separate
probes for operation roles, edit access and workflow guards. A user can
pass one check and fail another. Coverage is combined across probes.
The rehearsal captures core's decision during the controller save so each
submission runs its hooks once. Each sample needs its own successful no-edit
round trip. For a denied actor, submit unchanged metadata. An invalid-field
response cannot cover that denial. Prohibited initial stages must refuse
direct creation even when a later transition to the stage is allowed.
Changes apply across brands sharing these definitions. Review every secondary
brand separately and provision its forms, rules and workflow before use.
The disposable runtime check exercises the default brand only.

The shape report's `downstream` table lists path changes for reports, exports,
integrations and API clients. Review consumers separately. For existing rows,
add an entry to `upgrade.consumers` per changed column with `model` (report or
namedquery), the exact persisted `key` (brand ID, underscore, name), `field`
(columns for reports, mongoQuery, queryParams, sort or resultObjectMapping for named queries),
`source` and `target` (bare keys of an approved move), and `before` and `after`
(lowercase SHA-256 of UTF-8 `JSON.stringify(row[field])` before and after
substituting the complete metadata path). For result mappings, also convert
each legacy interpolation such as `<%= record.metadata.title %>` to plain-text
`{{{record.metadata.title}}}` before computing the destination digest.
Report columns address the named query response. Keep its aliases, including
`metadata.title` when the mapping still returns `title`. With no mapping the
report sees the moved metadata path directly. Convert literal field lookups
such as `${ _.get(data, 'metadata.title', '')}` to `{{metadata.title}}`
for display or `{{{metadata.title}}}` for export. Stock RDMP date expressions
use the v5 `formatDate` helper. Unsupported expressions block migration.

Set `sourcePackageType` on each renamed context to the persisted v4 package
type. For unchanged contexts the generator uses the registered package type.
The migration checks literal `metaMetadata.type`, `metaMetadata.packageType`,
`metaMetadata.form` and `workflow.stage` filters together. Include all their
replacements in the reviewed `mongoQuery` digest, alongside any field move.
Only fixed literal filters can exclude a workflow context. Parameter paths,
templates and overridable placeholders keep their queries and linked reports
in scope. Verification converts legacy single date-range filters on a copy
before binding parameters, leaving the stored filter unchanged.
For a context-only change, use one changed pair such as `"source":"rdmp"`
and `"target":"managementPlan"` on each affected column. This also authorizes
template conversion under the reviewed digest. Conflicting destinations block.

If moving `title`, include a namedquery
`titleMetadataKey` patch with the same move. Hash JSON null for an absent key
and the JSON string of the new key for the destination. This preserves the
top-level title without projecting away other metadata. Check inactive draft
queries too, using an old enough sample to meet their date filter.

Before writing these columns the migration checks the original and proposed
parameters, fixed criteria and sort entries against the pinned v4.6.1 service
and the v5 native MongoDB path. Both definitions are checked before sampling,
including branches inside `$and` and `$or`. Unknown operators and sort directions
other than `ASC` and `DESC` block publication.
For date ranges, the verifier compares the full result with an independent
count of eligible records. It accepts ISO calendar dates and local or zoned
timestamps with minute or second precision, including fractional seconds.
Review custom Moment formats before migrating. Affected Solr reports require
manual migration of their filters and templates before reindexing.

A semantic difference blocks publication with `CONSUMER_REVIEW` even if every
fixture result happens to match. Review the intended search behavior and
migrate incompatible definitions separately. A changed digest cannot waive this check.

| Parameter or behavior | Comparison and decision |
| --- | --- |
| String `contains` | Waterline generates a case-sensitive pattern. V5 escapes the literal and adds the case-insensitive flag. Block, including stock title searches. |
| `startsWith`, `endsWith` | Waterline translates these to anchored patterns. The v5 native operator map has no equivalent. Block. |
| Raw regex and other unsupported operators | Outside the pinned adapter's allowlist. Block. |
| String equality, `!=`, `<`, `<=`, `>`, `>=` | Compare scalar values with MongoDB equality, inequality or ordered comparisons. Probe supported string bindings. ISO strings retain lexical ordering. |
| Typed dates | V4 binds values through Waterline. V5 converts stored values and bounds to instants and excludes invalid or null conversions. Block, including relative day filters. |
| Numbers, booleans, arrays and objects | V4 coerces numbers before binding and only wraps string and date operators. V5 parses additional types and wraps non-date operators. Block pending review. |
| Missing and null | V4 checks required values with loose null equality. V5 checks undefined. Supply non-null strings for required fields. Block ambiguous omission, null defaults and equality defaults, which v4 skips. Probe explicit omission for optional `ignore` and supported operator defaults. |
| Sorting | Neither service requests a different collation. Compare the complete ordered ID sequence on the same restored collection, with an ID tie breaker. |

For compatible queries the verifier samples up to 32 evenly spaced combinations
from the Cartesian product, plus a full-range check. Candidates include omitted
optional parameters, defaults, extrema, up to eight distinct sorted values,
prefixes, substrings, case variants and date subranges. Exclusive bounds move
outward by a calendar day for `YYYY-MM-DD` or a millisecond for UTC timestamps.
Each combination compares counts, membership and order across all pages.
Each moved field needs a populated match in each applicable context. Different
records can supply the evidence for different fields.
This bounded sample cannot establish equivalence for every possible input.
The baseline runs the pinned v4.6.1 named
query methods through Waterline 0.15.2 and sails-mongo 2.1.2 on a read-only
adapter. This preserves v4 filter semantics and the original Waterline `id`.
Unsupported parameter templates or mappings block review. It pages through every
linked report with ascending and descending title requests. Equal sort keys
use the record ID as a tie breaker. Interactive title sorting follows the
reviewed title key and otherwise uses `metadata.title`. Mapping a title alias
alone does not opt a query into this behavior.

Before changing active records, the migration saves their original documents
in the target storage database under `upgradeBefore_<transform digest>_record`.
Sibling collections hold the affected query and report definitions. Budget
space for these copies and restrict access like the records themselves. Keep
them through verification and any retries. Missing originals block review.
After sign-off, include them in the site's data retention and deletion process.
An unchanged row supplies its own baseline.
A query spanning different storage paths for one field blocks until the
contexts share a reviewed path or the query is split. A changed persisted
sort needs at least two matches and its own reviewed digest. Stale paths
in other settings, including filters, labels and extension fields, block the
migration. The check includes unlisted record queries and linked reports.
The migration logs counts of skipped queries and reports whose collection or
criteria exclude all migrated contexts. Unknown package scope cannot prove exclusion.
It compares the mapped result,
display templates and CSV cells against the pinned v4.6.1 report service and
record-table methods in an isolated context. Those methods supply the column,
selected value and multivalue iteration. Only allowlisted lookups and stock
date expressions can run. Every row on every verified page is checked for sanitized display HTML and
plain-text CSV output, including populated filters and interactive sorting.
Cell differences report the one-based column number, kind and affected count
for that comparison. A renderer failure, missing context, unsupported
relation or GraphQL query, mismatched output or digest blocks the update. Review one field move per query group.
Record transforms may already have run when a consumer check blocks.
Missing rows rely on fresh bootstrap seeds. The variables-file migration fills
missing default-brand palette entries and preserves administrator changes.
Review custom CSS, unpublished drafts and unsupported query rewrites manually.

Rehearse on a **restored target** with a backup, outbound traffic blocked,
one instance and jobs and users stopped. Migrations run before bootstrap.
Measure lift time and extend health-check limits if needed. A restart rescans
100-row cursor batches, skips unchanged rows and completes pending audit writes.
The protected record audit stores the transformed snapshot as the baseline
for the next edit. Migration logs and reports omit record values.
Keep the identical migration installed until it finishes. Reindex afterward.
Add `--diagnostic-shadow` to `verify --integration --records samples`
with the same probes for a diagnostic rehearsal. The isolated portal switches
its validation policies to shadow and evaluates the supplied records without
saving them. It reports per-operation rejection counts by rule, grouping
unrecognised validators under `blocking-validator`. Missing source steps appear in `missingProbes`.
Diagnostics skip those samples and count them under `uncovered`. Diagnostics always exit 2.
Repeat without that flag with enforce enabled for every required operation.
Restore the backup for rollback.

**GridFS reuse is blocked pending metadata reconciliation.** On MongoDB 9.0.4,
a primary disk with `driver: 'gridfs'`, `config: { datastore: 'redboxStorage',
bucketName: 'fs' }` and `storage.keyPrefix: ''` reads v4.6.1 keys and bytes.
Keep the other disks configured. The disk sees the file ID and lacks the v4
MIME type. Downloads rely on preserved record attachment fields for the name
and content type. v4 can read new uploads by key after rollback, but its
record-wide listing filters on `metadata.redboxOid`, which v5 omits. Rehearse
metadata repair and restore before enabling edits. To repeat the synthetic
proof from a built dev-tools source checkout, use an empty scratch directory
and Docker, then run

```sh
npm pack @researchdatabox/sails-hook-redbox-storage-mongo@1.4.10 --ignore-scripts --pack-destination "$SCRATCH"
tar -xzf "$SCRATCH"/researchdatabox-sails-hook-redbox-storage-mongo-1.4.10.tgz -C "$SCRATCH"
node test/commands/gridfs-proof.cjs "$SCRATCH"
```

The default `--quick` run checks a combined field move and rename alongside the
report baseline. Append `--full` for the complete report and export matrix.
Allow up to 400 seconds for the full proof on a constrained machine.

The proof also dumps and restores the synthetic portal and storage databases.
It runs generated migrations against the restored collections, interrupts before
and after the audit upsert, restarts MongoDB and compares the second run with
the first. It checks the tombstone payload directly. Use the portal probes
separately to exercise the actual restore and save services.

#### Worked example

Make a disposable v4 fixture in a new parent directory. Its field is visible in
both modes in v4 but marked as needing edit access. The first apply should stop.

```sh
mkdir -p v4/config v4/locales/en v4/views/emailTemplates v4/assets/styles
printf 'Key,Message\nclient-greeting,Welcome\n' > v4/locales/en/translation.csv
echo '<p>Hello <%= name %></p>' > v4/views/emailTemplates/welcome.ejs
echo '.client { color: var(--rb-primary, #345678); }' > v4/assets/styles/client.css
echo '$primary: #345678;' > v4/assets/styles/_variables.scss
echo '{"name":"sails-hook-example","sails":{"isHook":true,"hookName":"example"}}' > v4/package.json
echo "ConfigService.mergeHookConfig('example', sails.config);" > v4/index.js
cat > v4/config/form.js <<'JS'
exports.form = { forms: { intake: { fields: [
  { class: 'TextField', needsEditAccess: true, definition: { name: 'title', required: true } }
] } } };
JS
redbox-dev-tools init sails-hook-example --hook-name example --directory v5
redbox-dev-tools migrate-hook plan --from v4 --to v5 --out review
redbox-dev-tools migrate-hook apply --plan review/plan.json
```

If the field should be visible only while editing, record that choice against
its original field path. Otherwise leave the blocker open for a manual port.

```sh
mkdir -p review/overrides
echo '{"version":1,"editOnly":["/fields/0"]}' > review/overrides/intake.json
redbox-dev-tools migrate-hook plan --from v4 --to v5 --out review
redbox-dev-tools migrate-hook apply --plan review/plan.json
(cd v5 && npm install --ignore-scripts)
redbox-dev-tools migrate-hook verify --plan review/plan.json
```

Check `views/emailTemplates/welcome.hbs` for `{{name}}` and the English
translation file for both the core keys and `client-greeting`. The stylesheet
loads after the portal theme through `layout/head-extra.ejs`. Styles, images
and fonts are served directly under the portal root context. For example,
a portal mounted at `/redbox` serves `assets/styles/client-branding.css` at
`/redbox/styles/client-branding.css`. Verification checks the generated links
and asset bytes against the Docker public directory layout. Core-mount
development copies read-only core views first and overlays hook views at startup.
Restart after changing views.

To exercise the record check, link the example form to a draft workflow and
supply a structurally valid sample with an empty required title.

```sh
cat > v4/config/intake.js <<'JS'
exports.recordtype = { plan: { packageType: 'plan', labels: { name: 'Plan', namePlural: 'Plans' },
  recordValidation: { mode: 'enforce' } } };
exports.workflow = { plan: { draft: { starting: true, config: {
  workflow: { stage: 'draft', stageLabel: 'Draft' }, form: 'intake',
  authorization: { viewRoles: ['Researcher'], editRoles: ['Researcher'] }
} } } };
JS
mkdir -m 700 samples
echo '{"metaMetadata":{"type":"plan"},"workflow":{"stage":"draft"},"metadata":{"title":""}}' > samples/draft.json
redbox-dev-tools migrate-hook plan --from v4 --to v5 --out review
redbox-dev-tools migrate-hook apply --plan review/plan.json
redbox-dev-tools migrate-hook verify --plan review/plan.json --records samples --json
```

Expect exit 2. Inspect the business failure separately from the schema count.
Review any narrowed title rule, add its `validate` decision, correct the
synthetic title and repeat plan, apply and verify.

For example, if existing rows use `legacy/start/oldDraft` and
`legacy/end/oldReview`, merge this object into the reviewed decisions,
substituting the actual fingerprint. Re-plan and apply.

```json
{"upgrade":{"fingerprint":"<plan fingerprint>","contexts":[
  {"sourcePackageType":"legacy","from":["legacy","start","oldDraft"],"to":["rdmp","draft","draft"]},
  {"sourcePackageType":"legacy","from":["legacy","end","oldReview"],"to":["rdmp","review","review"]}
],"consumers":[]}}
```

An empty consumer list assumes no affected definitions require changes.
For example, if a persisted query filters on `"metaMetadata.type":"legacy"`,
approve its `mongoQuery` column with `source` set to `legacy`, `target` set to
`rdmp` and digests for both serialized versions. Include the linked report's
`columns` when it still contains v4 templates.

For a two-step workflow with a required string title, enable
`enforceFormWritePolicy: true` and `recordValidation.mode: "enforce"` on the
type. Before comparing shapes, add the top-level decision
`"readOnlyFields":[{"form":"draft","field":"reserved"},{"form":"review","field":"reserved"}]`.
This adds a read-only rule to each form. Re-plan and collect fresh evidence.
Supply active and deleted samples for both draft and review, including each old
form in `metaMetadata.form`. In `probes.json` put the following array.

```json
[{"type":"rdmp","from":"draft","to":"review","operation":"submit-review",
  "allowed":"Researcher","denied":"Guest","locked":"reserved","invalid":"title"},
 {"type":"rdmp","from":"draft","to":"review",
  "allowed":"Researcher","denied":"Guest","locked":"reserved","invalid":"title"},
 {"type":"rdmp","from":"review","to":"draft",
  "allowed":"Admin","denied":"Guest","locked":"reserved","invalid":"title"},
 {"type":"rdmp","from":"review","operation":"submit-review",
  "allowed":"Researcher","denied":"Guest","locked":"reserved","invalid":"title"},
 {"type":"rdmp","from":"review","allowed":"Admin","denied":"Guest",
  "locked":"reserved","invalid":"title"}]
```

```sh
redbox-dev-tools migrate-hook verify --plan review/plan.json --integration --records samples --record-scenarios probes.json --json
```

The probe requires an active starting-step sample. It checks creation, no-edit saves, locked-field preservation, restore and transition
outcomes. Successful transitions include the configured destination JSON-LD
context when enabled. No-edit saves require exact equality. The probe first checks that clearing the selected text field passes the
target schema. Core resolves the effective validation groups for each operation.
The controller must accept or reject the empty field accordingly. At least one
probe must demonstrate a blocking validator in enforce mode.
For every reachable source and destination pair, supply one probe without
`operation` and a separate probe for each permitted named operation. A named
operation can select different validation groups. On a starting step the
runner submits each probe separately as a create and as an existing-record
save. It checks coverage by operation, source (including create) and target
(including in-place). Without
`workflowGuards.transitions`, this includes returns to earlier steps even
when the form has no button or named operation for the return.
For each operation available on the current form, include a separate probe
without `to`. Core applies `allowedTargetSteps` only when a target is supplied.
Omit `operation` for an unnamed transition. Save guards apply independently
of edit access on ordinary saves. If the transition actor cannot save in
place, include an authorized editor among the roles for that source step.
The rehearsal uses that editor to check locked fields. A save guard can
specify a condition without roles. Core evaluates that condition for each
actor who has edit access, and the rehearsal checks the controller response.
Supply a probe for each source step with its own editor and locked field, and one for every linked transition and each named save operation.
The shape report lists uncovered operations in `missingProbes`. Provide active
and deleted samples at each probe's source step. To exercise an update without
a transition, omit `to`. Omit `operation` for an ordinary save. Supply the
exact name for a named save, including `"operation":"create"` and `"operation":"update"` when declared. This also works for a single-step workflow. The verifier checks
edit access for both roles and exercises the business rule on the same step.
All create, update and transition probes run pre-save and post-save triggers
inside the isolated portal. A shadow result blocks verification even when
the default mode is enforce. A workflow requiring another kind of negative
test needs a hand-written integration test.

Each field in the shape report has a `sampleCount` and `rejectedSamples`.
Verification checks representative v4.6.1 values against the compiled JSON
Schema even when your records omit an optional field. A rejection such as
`initial`, `cleared` or `translated` identifies the state to reproduce.
`option:1` means the second configured option or location type. No sample
values are written to the report. `unsupported` means the verifier cannot
construct a reliable sample or locate its target. The field stays unresolved
until coverage is available. These checks supplement private record validation.

### Presentation and integration checks

* Use simple path interpolations. Report columns and dashboard row, view and
  filter templates use root-level Handlebars, so `<%= data.metadata.title %>`
  becomes `{{metadata.title}}` in an HTML cell. Dashboard query filters, report
  export templates and email subjects use plain text. For example, a filter's
  `<%= value %>` becomes `{{{value}}}` so punctuation survives the search.
  Email bodies and dashboard cells keep HTML escaping. Core strips header
  control characters from rendered subjects. Database reports require a named query, title,
  filter array and labelled columns. They ship as `bootstrap-data/reports/<id>.json`.
  Existing database definitions can take precedence on upgrade.
  For `BOOTSTRAP_REVIEW dashboard targets`, put the intended columns in each
  visible stage's `config.dashboard.table.rowConfig`. A profile alone can leave
  cells blank. Verify uses the stage form fields and Angular dashboard imports.
* Email bodies and subjects use strict Handlebars. Check
  `emailnotification.settings.additionalContextRoots` and `exposedConfigPaths`
  for `STRICT_EMAIL_REVIEW` or `BOOTSTRAP_REVIEW strict email`. Exercise representative
  payloads before enabling delivery. Offline checks pass sample
  data through core email record curation. Paths such as `record.notification`
  are unavailable after curation.
* Vocabulary result mappings retain lodash. Use dotted output keys such as
  `"metadata.fullName": "<%= record.name %>"` and match each typeahead label
  and value path. The visitor takes the first nonempty label from
  `titleFieldName`, `stringLabelToField` and `titleFieldArr[0]`. Set
  `valueFieldName` for the stored value. For `VOCAB_MAPPING_REVIEW`, verify the returned object is nested
  and install a matching core with dotted mapping support. Flat local vocabulary
  files need a name, slug, type `flat` and unique labelled values. Keep test-only
  seeds under `support/bootstrap-data/`. For `VOCAB_SLUG_REVIEW`, use the
  persisted slug in both the seed and form references. Core removes trailing
  date suffixes such as `-202405`. Review custom import manifests separately.
* Supply translation JSON under `locales/<language>/`, `assets/locales/<language>/`
  or `language-defaults/`. Legacy CSV uses Key and Message headers. Keep demo
  locales under `language-defaults/demo/`. The credential scan checks individual
  messages and recognises exact stock labels by locale, key and value from
  v4.6.1 and v5. Review custom HTML classes against
  `i18n.editor.allowedClasses` before porting rich text.
* For `CSS_REVIEW` or `BRANDING_THEME_REVIEW`, separate flat CSS declarations
  from one `assets/styles/_variables.scss` file containing only editable theme
  variables with six-digit hex values. Sass stays out of the package. The generated
  migration creates the default brand if absent and fills missing variables,
  preserving existing colours. Resolve unpublished drafts and custom CSS first.
  For `EJS_OVERRIDE_REVIEW`, compare the v4 and v5 layouts including CSP nonces,
  language, preview and theme CSS, system messages and the current JS bundle.
* Complete menu and home panel definitions can become per-brand defaults.
  The supported Figshare subset produces disabled settings with an empty token.
  For `APPCONFIG_REVIEW`, set publishing, analytics and email-domain settings
  privately for each brand. Confirm `pdfgen.token` before removing startup patches.
  For `SECRET_REVIEW`, rotate credentials and plan from a sanitized copy.
  Never put production values in decisions, fixtures or generated files.
  Check existing AppConfig, branding, report, vocabulary, named query, translation
  and email rows on a restored snapshot before scheduling any data changes.

The private summary records field paths and bindings. The manifest records
output hashes and modes. Keep both beside the reviewed plan. Use `--json` in CI.
Exit 0 means the requested scope passed, 1 means invalid input or a tool error,
and 2 means a blocker or an incomplete check. Verification runs the generated
hook's build and tests with its installed dependencies in a temporary copy,
then checks registrations, loader merges, edit and view construction, lookups
and npm package contents. Only verify trusted v5 dependencies and test code.
Add `--integration` for the generated Docker Compose registration tests. Use
a disposable Docker environment with ports 1500, 27017 and 8983 available.
Test actual save permissions and production startup separately.

#### Port a service or controller

The CLI can convert a small set of JS and TS services with a single
`module.exports` or default object export. Each method must return a simple
expression over typed primitive parameters, short numeric constants, booleans,
null or calls to imported default functions under `typescript/lib` or
`typescript/helpers`. For example, this pair becomes a lazy service and a
supporting module. A JS specifier can resolve to the corresponding TS source.

```ts
// typescript/lib/double.ts
export default (n: number) => n * 2;

// typescript/api/services/ClientService.ts
import double from '../../lib/double.js';
export default { score(n: number) { return double(n); } };
```

If planning reports `CODE_PORT_REQUIRED`, review the source locations.
For `RXJS_PROMISE_REVIEW`, check whether the caller needs the first or last
emission. For `WATERLINE_REVIEW`, check completion, error handling and whether
the caller needs updated rows. Resolve implicit parameter types and review
globals and core inheritance. Keep credentials outside source files.

For example, to port a custom `api/services/ClientService.js`, write the
implementation in `v5/src/ports/ClientService.ts`. Use a default object
export with explicit methods. Run plan again **after writing the port**,
then copy the matching contribution's current id and evidence into a
decision in `review/decisions.json`.

```json
{
  "id": "<contribution id>",
  "evidence": "<current evidence hash>",
  "choice": { "action": "manual", "target": "src/ports/ClientService.ts" }
}
```

Repeat plan, apply and verify. A change under `src/ports/` invalidates
the review. The CLI never manages these files. Only verify implementations
you trust. The compiled hook and tests execute during verification.

* Services and controllers use a default object with methods. Policy ports
  export a middleware function, models a non-empty definition object and
  `api/bootstrap.js` a zero-argument async function returning `Promise<void>`
  after core bootstrap. Default function declarations are accepted.
  Preserve every public method, including names in `_exportedMethods`.
  In v4.6.1, `@PopulateExportedMethods` replaces the explicit list with own
  prototype methods, including TypeScript private and protected methods.
  Core then excludes underscore-prefixed names except `_config`.
  Helpers can have their own manual decisions and default function exports.
  Trigger globals are case-sensitive. Use `ClientService.score` or
  `sails.services.clientservice.score`. Agenda uses `clientservice.score`.
  The registry key follows the filename. With `identity: 'directory'` and
  `globalId: 'Directory'`, use `Directory.score` for bare triggers,
  `sails.services.directory.score` for qualified triggers and `directory.score`
  for Agenda. Sails defaults the global to the original identity before
  lowercasing it. Verification loads the service shims through Sails.
  Planning replays supported CommonJS export assignments and literal
  constructor updates to `_exportedMethods` with inert functions. Dynamic
  initialization that prevents resolving the final methods requires review.
* A single `initialize` containing only a literal `sails.after` wait on
  supported built-in hooks (orm, http, policies, views or services) accepts
  a default async function receiving only Sails and returning `Promise<void>`. Nested waits remain blocked. Port the work inside
  the callback. The generated initializer waits before calling the port.
  Review custom companion dependencies, cycles and multi-phase startup separately.
* Use literal method and path entries in `config/routes.js` and explicit
  controller/action policy chains in `config/policies.js`. Preserve
  `skipAssets: false` on file-like routes. API routes require a `/:branding/:portal/api/` prefix, lowercase
  verbs, a webservice controller object and the exact core contract policy
  chain. The CLI checks the Sails route table against the API contracts.
  Dynamic routes, disabled CSRF, unresolved policies and overrides need review.
* Verification checks actual registrations, method references and packaged
  modules. Exercise business logic, access rules, jobs and bootstrap effects
  in a disposable portal before deployment.

#### Configuration paths checked during migration

| v4.6.1 setting | v5 setting | Verification |
| --- | --- | --- |
| `auth.default` | `brandingConfigurationDefaults.auth` | Read via `ConfigService.getBrand` |
| `namedQuery.<id>` | `namedQuery.queries.<id>` | Inspect the query registry and render supported mappings |
| `record.customFields` | `record.contextVariables` | Evaluate sample request and record values with `ContextVariableUtils` |
| `record.attachments.stageDir` | `record.attachments.file.directory` and `storage.disks.<stagingDisk>.config.root` | Check the selected filesystem disk through `StorageManagerService` and compare both directories |
| `views.engine` | `views.extension` | Check the merged EJS extension. Other engines need review |

`NO_V5_READER` identifies a stock setting without a confirmed v5 reader.
A legacy `vocab.nonAnds` URL needs manual migration to a vocabulary seed or
import. A matching stock slug can return different entries. Check the actual
terms before enabling the migrated form. The CLI also blocks unverified
vocabulary sources such as `vocab.collection`.

Review the setting and any companion hooks that consume it. The CLI omits
unrelated unused base defaults and blocks explicit overrides. A conflicting
destination or merge directive also requires review. Upload directory checks
do not test filesystem permissions or migrate existing attachments.

#### Troubleshooting and history

* For `STALE_UPGRADE` compare the new fingerprint and review mappings again.
  For `AMBIGUOUS_CONTEXT` remove chains, cycles or duplicate source contexts.
  For `CONSUMER_REVIEW` compare the restored row with both reviewed digests.
  If an affected persisted query uses the v4 collection alias `records`,
  review its scope and normalize `collectionName` to `record` on the restored
  target before retrying. The migration leaves the query and linked report unchanged until then.
  A case-sensitivity difference on a `contains` path means the v5 search can
  include additional matches. Review the search contract before retrying. Search values stay out of diagnostics.
  Inspect omitted reports for `${...}` or `<%= ... %>` and review the query's
  type, package, form and stage together. Confirm a populated record matches
  each affected brand and context with the query's default parameters or
  a complete set of required filters. Verification samples combinations over
  the full required date range and narrower intervals. Exclusive bounds extend
  beyond the selected timestamps.
  For `UNKNOWN_POPULATED_FIELD` inspect the private export locally. The
  migration leaves that document unchanged. Resume after resolving the rule.
* For `RECORD_PORTAL_BUILD_FAILED` check the image and package versions.
  For `RECORD_NO_BLOCKING_VALIDATOR` none of the selected fields triggered a
  blocking validator. Include an operation and field with an active blocking
  rule, even when draft saves intentionally disable validation.
  For `RECORD_PORTAL_RUN_FAILED` check initial stages, role restrictions, form policy, operations discovered on persisted forms and
  validation mode on a synthetic fixture. Container output is suppressed to
  protect record values. Missing probes and incomplete coverage block sign-off.
* For `RECORD_REVIEW`, inspect the named shape report. Match the type and stage
  against the registered workflow. Resolve every partial field and recapture a
  stale inventory. Keep the sample directory outside the review and hook trees.
  Malformed files, subdirectories and symlinks cannot pass. Never paste private
  records into an issue. Preserve edited scripts or reports before regenerating.
* For `STALE_SUMMARY`, re-plan and apply using the matching core and source.
  Keep existing reports for comparison. A hook-only pass leaves data untested.

* For a positional override, supply the matching `--v4-base` snapshot.
  A numeric object such as `jobs: {'4': {schedule: {intervalOrSchedule: '1 day'}}}`
  and a sparse array with the same fifth entry update the inherited worker
  by index. The CLI combines indices from all layers in merge order, then
  resolves each worker by name against the snapshot. Empty slots preserve
  inherited values. Dynamic expressions need review.
* `CORE_DEFAULT_REVIEW` can mean v5 would restore a deleted v4 setting.
  For example, deleting `agendaQueue.jobs` would leave core workers active.
  For a replacement job list, the CLI checks that v5 preserves each v4
  definition, including omitted schedules and options, and keeps unrelated
  core workers. A positional rename can leave the old worker running because
  v5 merges jobs by name. For `JOB_SCHEDULE_REVIEW`, compare the complete
  v4 schedule list with the v5 startup schedules, including inherited jobs.
* `APPCONFIG_REVIEW` identifies a legacy override that a brand-specific
  reader can ignore. Port integration settings to the matching AppConfig
  schema and review stored settings separately. For RAiD, the old
  `basePath`, `retryJobSchedule` and `saveBodyInMeta` correspond to
  `connection.baseUrl`, `durableRetry.schedule` and `saveBodyInMeta` in
  `brandingConfigurationDefaults.raidPublishing`. Offline verification
  calls the RAiD service with fresh-install defaults and makes no HTTP calls.
* `NAMED_QUERY_PARAMETER_REVIEW` blocks publication when an emitted query falls
  outside the verified subset. Use explicit Mongo comparisons, membership
  operators and logical branches. The legacy brand filter must match the v5
  collection scope. Record queries require `brandIdFieldPath: 'metaMetadata.brandId'`.
  Unscoped queries and user queries that gain role-based scoping need manual review.
  Record operands must match the v4 storage model. For example, `harvestId`
  requires a string while `metadata.year` can hold a number. Optional parameters require
  `whenUndefined: 'ignore'`. Required parameters cannot use `userQueryFields`
  because a missing user property supplies null. Use stored paths such as `record.redboxOid` or
  `record.metadata.title` in result templates. Review Waterline identifiers,
  array shorthand, relation filters and default values manually. The CLI
  normalizes simple sorts such as `lastSaveDate DESC` and verifies the numeric
  Mongo sort through the v5 service. Untouched stock queries stay in the snapshot.
* For `BOOTSTRAP_SEED_COLLISION`, compare the production JSON files under
  `bootstrap-data/` with the proposed configuration. Named queries and reports
  use the filename as their key. Vocabulary slugs can collide across files.
  Named query files load before config, so the CLI checks the saved definition
  through the named query service. Resolve conflicts manually and replan.
* With an explicit merge directory such as `config/site`, the plan lists
  statically resolved JSON and literal CommonJS helpers under `config/` in
  `configDependencies`. Executable helpers still require manual review.
* For `MISSING_V4_STOCK_BASE`, supply a matching `--v4-base` snapshot that
  includes the original definition. This also applies to a delete-only patch
  inside a stock entry. For `INEFFECTIVE_DIRECTIVE`, check that the target
  exists and that later layers do not restore its original value. Use an
  array path such as `_delete: [['forms', 'dataRecord-1.0-draft', 'messages']]`
  to keep dotted form IDs intact.

* Default login settings move from `auth.default` to `brandingConfigurationDefaults.auth`.
  Verification calls `ConfigService.getBrand` with the merged defaults. Review
  database-backed branding overrides separately. For `BRAND_AUTH_REVIEW`, check
  tenant-specific settings before migrating them to the intended brand.
* For `SECRET_REVIEW`, remove credentials from configuration and URLs before
  migration. External vocabulary provider options are sent as URL parameters,
  so keep API keys out of those options too. This includes populated `code`
  parameters on `azurewebsites.net` and `azure-api.net` hosts. Package verification
  also flags long, high-entropy query values on external URLs, even under
  unfamiliar names. Runtime placeholders, UUIDs and structured search expressions
  are excluded from entropy scoring. Use private deployment configuration for secrets.
* The scaffold supplies its own Node pin. A matching development pin in
  `.nvmrc` is accepted. For `NODE_VERSION_REVIEW`, check that source ranges
  in `engines.node` and `.nvmrc` support both the scaffold and the portal
  runtime image. An empty npm lock
  matching the legacy manifest stays in the v4 tree. Running `npm install`
  in v5 generates the target lock from its own dependencies. For
  `LOCKFILE_REVIEW`, inspect dependency entries and package version drift.
* For `SHARED_WORKFLOW_FORM`, compare transition roles and validation operations
  across record types. The converter links each workflow separately and shares
  a form only when the resulting configurations agree.
* For `BOOTSTRAP_REVIEW auth.rules`, compare the effective v4 grants with the
  inherited v5 policy. Verification checks read and write decisions changed by
  the hook relative to the matching v4 base snapshot. For newly protected
  paths it checks every role. Resolve conflicting grants before publishing.
  Replacing the whole list can remove protections for new v5 routes. Existing
  database rules still require a separate upgrade review.
* For `BOOTSTRAP_REVIEW`, inspect the reported seed in the merged configuration.
  Apply and verify run the installed core's fresh-install bootstrap services
  with in-memory persistence for database queries, record types, workflows,
  forms, dashboards, workspace types and roles. They also check email template
  settings. Database queries need `mongoQuery`, `queryParams`, `collectionName`
  and `resultObjectMapping`. Supply the intended definitions before replanning.
  This check does not exercise live database constraints, existing rows,
  external providers or refresh migrations.
* For `NAMED_QUERY_COLLECTION_REVIEW`, check the model identity and brand scope.
  The converter maps `records` to `record` and `users` to `user`. Other names
  must resolve through the installed core model registry and query service.
* For `STAGING_DISK_REVIEW`, check that the staging disk exists, uses the
  filesystem driver and is separate from the primary disk.
* `FORM_SUBSTITUTION_REVIEW` identifies a form that needs manual presentation
  migration. The CLI blocks the linked group before publication for legacy
  substitutions, including `@metadata[...]`, `@record[...]`, user, referrer,
  branding and custom tokens, substitution declarations and lodash/EJS templates.
  Check links, redirects and visibility with actual client controls, both with
  and without the related record, for each permitted role. A field override
  cannot waive this check.
* For `LEGACY_TEMPLATE_REVIEW`, port remaining lodash or EJS templates manually.
  Executable blocks and `${metadata.title}` need an explicit Handlebars port. External vocabulary URLs retain their v5 `${query}` placeholders.
* For `NAMED_QUERY_TEMPLATE_REVIEW`, inspect each mapping and parameter template.
  Simple paths such as `<%= record.metadata.title %>` become Handlebars expressions.
  Functions and other executable expressions need manual conversion.
* For `PACKAGE_CONTENTS`, inspect `npm pack --dry-run --ignore-scripts --json`
  in the target. Move private assets outside the package. For `STALE_DIST`,
  preserve any edits, move the old dist directory aside and run `npm run compile`.
  Verification compares existing packaged output with a clean build.
* For `UNRESOLVED_ROUTE`, review the route and its controller together. Check
  the exact controller name, method, policy and route conflicts with core.
* For stale plans, regenerate the plan with the same arguments and inspect
  changes before applying. Keep decisions and overrides outside both hooks.
  A changed input invalidates old evidence. Never edit plan.json by hand.
* For an edited output, compare the file with the last reviewed version and
  reconcile it manually. Generate into a fresh sibling if needed. Keep the
  original manifest until all generated files have been accounted for.
* For an interrupted apply, stop competing writers. Check the PID in the
  sibling .redbox-apply-*.lock file. Inspect review/journal.json and its
  private staging directory. Compare each target with the recorded before and
  after hashes before restoring backups. Preserve any intervening edits.
  Archive the journal and clear the lock only after recovery.
* For a worktree created with --no-checkout, Git initially stages deletion of
  the whole v4 tree. After verification, explicitly stage reviewed changes.
  Run `git -C v5 diff --cached --name-status` and reconcile every deletion,
  including licence, CI and support files. The CLI never stages or commits.
* Keep production seeds in bootstrap-data and local fixtures in
  support/bootstrap-data. The development and integration containers overlay
  fixtures at startup. Production images generate shims while building.
  Check a production lift with LOAD_DEFAULT_FORMS=false and REGENERATE_SHIMS
  unset, without redbox-hook-dev.

### Rehearsal and live cutover

Run `redbox-dev-tools migrate-hook cutover --plan review/plan.json --evidence private/trials.json`.
Omit `--evidence` for an initial blocked runbook. The command prints instructions, writes
`review/cutover.md` and a redacted `review/cutover.json` with check failures and contribution
dispositions, and exits 2 while blocked. Global `--dry-run` prints only. Preserve edited reports
elsewhere before regenerating. The CLI never starts, stops, backs up or connects to the deployment.

1. Supply a fresh read-only capture via `plan --live-inventory` and a complete names-only
   `--env-names` file (empty if none). Apply that plan. Keep inputs, reports and evidence private,
   outside both hooks, in an operator-controlled directory. Use one unchanged release and inventory
   per series. Both captures must be current (24 hours). A changed baseline requires a new series.
2. Restore both databases, configuration and attachments into an isolated full-size environment
   matching production. Block external traffic before startup. Run dashboard preflight as printed,
   compare required profiles per brand and review resolutions. Check actual boolean settings
   before bootstrap. Review all variable mappings, including unchanged paths and disk placeholders,
   against effective configuration. Resolve missing readers and precedence changes. Never record values.
   Before verification, keep the original private preflight report in
   `review/dashboard-review/report.json` alongside the reviewed resolutions in
   `review/dashboard-review/resolutions.json` and the approved index decision array in
   `review/index-decisions.json` (defaults to an empty array). Use these same decisions on
   both restored copies. The report contains settings. Keep it private. Each brand must
   match its preflight fingerprint and resolve every mandatory finding. Post-upgrade
   inventory checks the published settings and migration provenance by digest. A missing
   document or bootstrap defaults block cutover. Extra targets from refreshed definitions
   must match the brand, target and settings fingerprints recorded at initialisation. For an index replacement, specify the approved name, which can reuse the
   original name. For Form the supported definition is a plain unique ascending compound index on
   `name` then `branding`, without sparse, partial, hidden, TTL or collation options.
   For the stock v4.6.1 Mongo adapter, follow the [storage procedure](../../support/wiki/Concurrent-Record-Modifications.md#storage-adapters-and-hooks).
   On an isolated restore reproduce error 86. Stop every writer and back up all stores.
   Resolve duplicates privately and recapture zero `duplicateOidGroups` before proceeding.
   With explicit approval remove only the v2 non-unique `storage.record.redboxOid_1`
   with key `{redboxOid:1}` and no extra options. Keep the descending index.
   Lift one v5 instance and verify that only `unique:true` changed on this index.
   Rehearse restoring the backup and v4 images, verifying the original definition and v4 reads.
   Only after those checks include this decision in both the approval file and trial indexes.

   ```json
   {"collection":"storage.record","name":"redboxOid_1","decision":"replace","replacement":"redboxOid_1","approved":true,"reproduced":true,"rollback":"restore-v4-backup","rollbackTested":true}
   ```
3. Follow the printed sequence. During run N (starting at 1), redirect the complete stdout of
   `redbox-dev-tools migrate-hook verify --plan review/plan.json --integration --records /private/samples --json`
   into `private/N.verify.json`. Use the reviewed record scenarios and enforce mode. A live inventory
   keeps verify at exit 2 pending portal checks. Only a successful full verification produces the
   required receipt. Scoped, shadow, stale or offline results cannot authorise release.
   Run `npm run compile` in the applied hook before qualifying verification. Offline
   verification can still check an uncompiled scaffold, but its null publication hash
   cannot qualify. Verify compares compiled files with a clean build and loads the
   hook from a copy containing only npm publication files. Cutover requires the
   compiled `dist/index.js` main entry and any declared exports in the publication.
   Both qualifying receipts must match the current npm publication (including compiled
   files under `dist`), record scenarios, plan decisions
   (including consumer reviews), dashboard resolutions and index decisions. If you supply
   `--record-scenarios` to verify, supply that same path to cutover. Repeat both rehearsals
   after any change to these inputs.
4. After migration and reindex, drain jobs, remove temporary probe records and uploads, then run
   the same read-only inventory script against the restored v5 stores as `private/N.post.json`.
   Keep REDBOX_SOURCE_VERSION set to the original v4 release. The CLI compares stage totals
   (including reviewed context renames), attachment totals, dashboard ID and full-row fingerprints,
   retained index definitions, brands, server version and pending jobs. It compares deleted snapshots
   by type and stage, preserves legacy form IDs and brand-specific grants, and replays the core
   access check against captured permissions. Hook-specific rules still need lifted checks.
   Refresh both captures with the current script. Unknown partial filters require review.
   Resolve unsupported deployment variables before capturing names again. Unexpected changes block.
   Replace `sails_agendaQueue__options__db__address` with `sails_agendaQueue__options__db`
   (the URI string). The old nested object silently falls back to the portal datastore.
   The direct alias `sails__agendaQueue_options_db` also selects the database.
   For any queue override, record `queueStoreReviewed: true` in each trial only after
   checking the effective database and collection and separately verifying a drained queue
   there. The script defaults to portal.agendaJobs. For each capture, pass the effective
   collection name to mongosh as `REDBOX_QUEUE_COLLECTION`, `sails_agendaQueue__options__collection`
   or `sails__agendaQueue_options_collection`. Conflicting names stop capture. Include
   `queueCollection` in both trial records matching the post-upgrade collection when overridden.
   Never pass database credentials in the names file. The report resolves literal stock
   aliases such as `sails__redboxSession_adapter` and rc double-underscore nesting.
   The inventory reports disabled unlocked recurring
   schedules separately. Locked jobs and scheduled one-offs still need review.
   The inventory reads every GridFS bucket to compare chunk counts, ordinal sequence and
   byte lengths with each file declaration. The aggregate fingerprint excludes payloads.
   Keep the separate download checksum checks to detect same-length content changes.
   Separately compare admin edits and references, open/save without changes and checksum a download
   for each populated target type/stage, check allowed and denied paths against fresh v5 for every
   brand and role, validate attachment names, MIME types and uploads, and check reports and integrations.
5. Interrupt a migration after a committed batch. Restart one instance and verify completion,
   unchanged counts, expected audits and no duplicate writes on repeat. For rollback, restore the
   original databases and attachments into clean stores, start the original v4 images and configuration
   with outbound access blocked, and verify login, role restrictions, record and deleted-record reads,
   attachment listing and checksums, indexes, dashboards and search. Measure the entire restore.
   A database restore alone cannot be recorded as working.
6. Append each attempt in order, including failures, to trials.json. Keep private logs and reviewer
   sign-off. This is an operator evidence record, not a signed attestation service. Protect the
   chronology, verify outputs and captures from substitution. Never reuse fixture results.
   A missing or malformed record blocks release. The last two distinct non-overlapping attempts
   must be clean, include restart recovery and a working v4 restore between them, and fit the agreed
   outage and restore budget. Include both outage and restore in elapsed rehearsal time.
   Capture post-upgrade counts after migration and reindex, before the timed restore. Agree a rollback deadline leaving the full restore time available.
   Repeat the printed deployment checks on the day before opening access.

Start with this deliberately incomplete example. Times are UTC, durations are positive whole
seconds, and each boolean records an observed result. Replace every placeholder. For each
Form.name candidate supply one index decision with name, decision (retain, remove or replace),
approved, reproduced and rollbackTested booleans, and replacement index name for replace.
Removal or replacement requires reproducing the conflict. Record one sample per type and stage
with type, step and boolean open, save and download. Restart accepts untested, failed or recovered.
v4Restore accepts untested, failed or working. Never include identifiers of individual records,
credentials, free-form notes or sample data.

```json
{
  "windowSeconds": 3600,
  "runs": [{
    "startedAt": null, "finishedAt": null,
    "fullSizeRestored": false, "outboundBlocked": false, "manualFixes": null,
    "migrationSeconds": null, "reindexSeconds": null, "restoreSeconds": null, "outageSeconds": null,
    "restart": "untested", "v4Restore": "untested",
    "solrBefore": null, "solrAfter": null,
    "portalUpgrade": false, "refreshConfiguredDefinitions": false, "bootstrapAlways": true,
    "environmentReviewed": false, "secretsConfigured": false, "definitionsAllBrands": false,
    "dashboardPreflight": false, "adminCustomisations": false, "allRolePaths": false,
    "anonymous": false, "researcher": false, "administrator": false,
    "attachmentsVerified": false, "reindexComplete": false, "dataVerified": false, "portalVerified": false,
    "samples": [], "indexes": []
  }]
}
```

For an interrupted or partial rehearsal, use null for unmeasured durations, manual fix counts,
Solr versions or an unagreed window. Record unconfirmed checks as false. These runs cannot pass.
Preserve actual start and finish times and the observed bootstrap settings. The start must follow
or coincide with the baseline capture, and each subsequent run must start after the prior finish.

#### Local regression

After building core and dev-tools, run these from the dev-tools package with a private scratch
directory in SCRATCH. Use only the disposable directories created by these tests.

```sh
node test/commands/portal-proof.cjs "$SCRATCH"
node test/commands/cutover-proof.cjs "$SCRATCH/portal-<generated suffix>"
node test/commands/gridfs-proof.cjs "$SCRATCH" --quick
node test/commands/record-runtime-proof.cjs redbox-migration-t4:test
```

The GridFS proof expects the extracted v4.6.1 storage dependency in SCRATCH/package and checks
its source digest. It interrupts a batch, restarts MongoDB, resumes the migration and restores
both stores to fresh namespaces for released v4 attachment reads. The runtime proof needs
a locally built two-step fixture image. The cutover fixture uses the workspace core as a
simulated installed release and records incomplete evidence. Its expected cutover exit is 2.
No local test replaces a full customer rehearsal or a functioning restored v4 portal.

### Manual migration regression checks

Run these from the dev-tools package in a checkout with workspace dependencies installed and core and dev-tools built. Use the repository Node version and an absolute path to a writable disposable directory. The database proofs require Docker with MongoDB 9.0.4. Keep the portal output until the cutover check finishes.

| Command | When to run and what it checks |
| --- | --- |
| `npm run proof:gridfs -- <scratch>` | After storage changes, check v4 attachment reads, inventory, a quick upgrade and restore. Unpack `@researchdatabox/sails-hook-redbox-storage-mongo@1.4.10` into `<scratch>/package` first. |
| `npm run proof:upgrade -- <scratch>` | After changing migrations or consumers, run the same GridFS setup with the full query and report matrix, including restart and resume. |
| `npm run proof:portal -- <scratch>` | After bootstrap, dashboard or access changes, check portal migration and capture before and after inventories. Build the Mongo storage hook first. |
| `npm run proof:cutover -- <portal-directory>` | After changing rehearsal checks, replay the preceding proof’s `portal-*` output and verify that incomplete evidence blocks cutover. |
| `npm run proof:records -- <portal-image>` | After record validation or workflow changes, exercise updates and transitions against a locally available ReDBox portal Docker image with MongoDB and Solr. |
