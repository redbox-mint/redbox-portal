# sails-ng-common
Common models shared between ReDBox server domains and client-side Angular code. The package name is historical.

## Installation
`npm install @researchdatabox/sails-ng-common`

## Node and browser builds

`npm run compile` emits native Node ESM to `dist/node`, the CommonJS fallback
to `dist/src`, and browser ESM to `dist/esm`. On Node 26 the package's default
import and `require()` return the same API object. Named imports include
`handlebarsInstance`, `handlebarsCompile`, and `handlebarsPrecompile`.
Historical `dist/src/...` package imports remain supported.

Browser bundlers resolve the ESM entry through the `browser` export condition
(with `module` and `browser` fields for older bundlers). The public named exports
remain available. The root `handlebarsInstance()` preserves the full synchronous
Handlebars API, including `compile`, `precompile`, `parse`, and `create`, and returns
one stable instance. Explicit compiler use retains the compiler. Registration-only
or precompiled-template consumers should import `handlebarsInstance` from
`@researchdatabox/sails-ng-common/handlebars-runtime` (or `/runtime`) to keep the
compiler out of their bundles. Root compilation and the focused runtime share
helper, partial, and decorator registries, including later hook overrides.
Explicit compiler access also enables the runtime fallback for registered string
partials. Runtime-only callers should register precompiled partials to keep CSP
compatibility and compiler removal.
`handlebarsCompile` and `handlebarsPrecompile` remain supported. Compilation still
requires CSP permission for dynamic code generation; production templates remain
server-precompiled.

Focused subpaths are available for `handlebars-runtime`, `runtime`,
`record-save.model`, `record-concurrency.model`, `record-diff`, `jsonata-helpers`,
`html-helpers`, and `date-format-helpers`. The `runtime` entry preserves the
shared API with a compiler-free Handlebars instance and no compile/precompile
exports. Prefer the focused subpaths for new consumers that only need one contract or helper.

The browser build uses `lodash-es` and native ESM Luxon. The finalizer updates
imports for the browser and fills in any inferred extensionless declaration
specifiers. The Node builds use the CommonJS Lodash and Luxon instances so
server callers can share configured methods and settings. The Angular workspace's `luxon` and
`lodash-es` paths select workspace declarations and one browser implementation
even when the shared package has its own `node_modules`. Its `browser` custom
condition also selects the matching browser declarations for TypeScript.
Keep these settings
when integrating with changes owned by other Angular workstreams. Custom hook
workspaces can use equivalent aliases if their local dependency layout also
produces duplicate copies.

The side-effect policy is intentionally selective. CommonJS remains conservative,
and both ESM package manifests preserve `config/dictionary.model.js`, whose
module evaluation populates the default/class dictionaries. Helper registration
occurs on the first explicit instance/template request and preserves later hook
overrides. There is no blanket `sideEffects: false` declaration.

## Markdown loading and integration

Importing the package, registering helpers, and calling the helper with HTML or
empty Markdown does not load Marked. Browser Markdown uses one cached dynamic
import. Direct synchronous helper calls retain their input fallback while loading;
rendering owners must prepare their templates before publishing helper HTML:

```ts
import { loadMarkdownParser } from '@researchdatabox/sails-ng-common/handlebars-runtime';

export async function prepareMarkdown(outputFormat: string, content: string) {
  if (outputFormat === 'markdown' && content) {
    await loadMarkdownParser();
  }
  // Execute the precompiled template using the existing runtime and sanitize output.
}
```

The portal's `HandlebarsTemplateService.prepareTemplates(configuredTemplates)`
awaits the loader when template source references `markdownToHtml`, including
literal formats in generated nested view templates. This intentionally prepares
Markdown-capable templates even when their current data is empty or HTML, so
later synchronous renders are ready too. It does not run during global service
initialization. Content (including related-object content), dashboard row/group
rules and filters, report table columns, typeahead/tree labels, PDF filenames,
and button redirect templates all prepare before their first execution.
Content stays blank and `aria-busy` while preparing, uses the normal field error
state on failure, and renders current form values after loading. Subscriptions
continue to render synchronously. Stale or destroyed content cannot publish a
pending render. Dashboard preparation failures show the existing unavailable
state; report tables show an alert without rendering cells; label/file/redirect
consumers retain their existing error fallbacks.

Browser hook rendering owners should likewise call `prepareTemplates` with their
source templates, or explicitly await `loadMarkdownParser()` when Markdown is
hidden inside a custom helper or precompiled partial. The loader rejects failed
loads so owners can display errors and retry preparation; synchronous direct
helper calls still catch background loading errors and return their input.
Sanitization remains the rendering owner's responsibility.

Node/CommonJS and Node ESM imports preserve synchronous rendering without an async
migration. The build emits a private CommonJS Marked module, loaded with `require`
only on the first nonempty Markdown helper call. This also works on supported
Node 20 versions without `require(ESM)`. Email, report/export, named-query, loader,
DOI/Figshare/Oni binding and external hook callers keep their existing synchronous
compile/template APIs. Server precompilation in `TemplateService` never executes
the helper and does not load the parser. Server callers still need appropriate
sanitization when rendering untrusted HTML. The browser finalizer selects the
separate dynamic-import implementation; the Node parser stays out of browser
bundles.

## Verification and measured effect

From this package, run `npm ci --ignore-scripts`, `npm run compile`, and
`npm run test:full`. Tests cover CommonJS behavior, browser ESM resolution,
runtime execution without dynamic code generation, custom helper/partial
registration, focused exports, and Markdown demand/loading/failure behavior.
`test:compile` emits all three output trees, including the Node parser, so CI paths that only compile tests also
produce usable browser artifacts. The CircleCI package job runs the browser
checks after Mocha.
The browser build check inspects retained output bytes rather than every parsed
input, so an unused compatibility compiler import does not produce a false
failure. `npm pack --dry-run` verifies the three output trees are included.

Production measurements against `57c12dcee` used Angular 22.2.0, esbuild 0.28.2,
the existing production configuration, and unchanged application/library sources.
Build `portal-ng-common` and `portal-ng-form-custom` first, then run
`ng build @researchdatabox/<app> --configuration production --stats-json`.
Sum the main entry and its static JavaScript imports from `browser-stats.json`;
exclude CSS and dynamic imports. Compare compressed sizes by gzipping each
initial JavaScript asset separately with Node's `gzipSync` defaults.

- Local-auth initial JavaScript: 1,098,837 to 536,026 bytes (51.2% smaller);
  gzip: 320,400 to 161,855 bytes. All JavaScript: 1,142,599 to 579,530 bytes.
- Form initial JavaScript: 2,928,202 to 2,524,209 bytes (13.8% smaller);
  gzip: 835,927 to 726,304 bytes. All JavaScript: 3,619,539 to 3,215,327 bytes.
- Both builds retained two Luxon implementations before and one ESM
  implementation after. Full `lodash/lodash.js` disappeared, and retained
  Handlebars compiler/source-map modules fell from 20 to zero.
- All 410 package tests and the 8 Angular Handlebars template-service tests passed.
  The package coverage run reported 90.26% lines, above its unchanged threshold.

Remaining application bundle warnings include JSONata, the Handlebars runtime,
and other existing CommonJS dependencies. The broad root API can still make
Angular's diagnostic report a parsed compiler import even though production
output retains zero compiler bytes. Explicit compiler imports will retain it as
intended. These measurements cover two representative apps, not every embedded
app or external hook. EJS hosting, CSP policy, persistence code, and locale/date
algorithms are unchanged; date helper tests exercise the shared behavior.

Build verification adds pinned development dependencies `esbuild` 0.28.2,
`sinon` 22.0.0, and `@types/sinon` 21.0.1. The latter two make the existing logger
tests self-contained. The package lock also repairs missing glob/minimatch
transitives that prevented a clean install at the baseline. Runtime dependency
versions are unchanged.

## Remediation validation

The follow-up to `7fcae93a3` restores the root instance compiler contract and
completes rendering-owner Markdown preparation. Original measurements above
are from the initial implementation, before this follow-up. Regression coverage
also checks pending/error/destruction handling, generated literal Markdown
formats, form value rerenders, compiler/runtime registry identity, and fresh
synchronous Node rendering with no incidental parser preload.
