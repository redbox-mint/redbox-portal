# Redbox Dev Tools for v6 hooks

Use the built `@researchdatabox/redbox-dev-tools` and core artifacts from the
same qualified v6 portal checkout. Historical npm packages with the same version
numbers can still contain the Sails implementation. An unqualified registry
install does not establish v6 compatibility.

Complete the portal's `npm run compile:all` first, using Node 26.12.1 and npm
11.20.0. From that built portal checkout, this complete example creates a new
hook in an empty sibling directory:

```sh
export REDBOX_PORTAL_ROOT="$PWD"
mkdir ../redbox-hook-demo-client
cd ../redbox-hook-demo-client
node "$REDBOX_PORTAL_ROOT/packages/redbox-dev-tools/bin/cli.js" init demo-client --template v6
npm install --save-dev --save-exact --ignore-scripts --strict-peer-deps --legacy-peer-deps=false "$REDBOX_PORTAL_ROOT/packages/redbox-core"
npm run build
node "$REDBOX_PORTAL_ROOT/packages/redbox-dev-tools/bin/cli.js" check --v6
npm pack --ignore-scripts
```

`init` writes into the current directory. Its name argument sets the package
name. The scaffold has exact compiler/type pins, a neutral `redbox.extension`
manifest, a public runtime export, and package-relative views/assets. It declares
`registerRedboxExtension()` with `apiVersion: 2`; it does not generate Sails
controllers, service registrations, model shims or a standalone deployment.

The `file:` core reference is for local development. Before publication, replace
it with the deployment's exact qualified v6 core version or complete packed
dependency set, then repeat isolated installation, build and pack. Do not publish
a developer's local paths. Keep runtime-owned shared dependencies on the core
contract rather than adding them to the hook.

For a converted hook that uses the shared compiler, install the matching exact
qualified dev-tools artifact as well. Extend
`@researchdatabox/redbox-dev-tools/config/tsconfig.base.json` and retain its
`run-hook-tsc.js` and `run-hook-mocha.js` wrappers. They resolve shared runtime
packages through the core/toolchain contract. The generated minimal v6 scaffold
instead has explicit compiler settings and its own pinned TypeScript compiler.
The conservative Node 24 type base does not select the executing Node runtime.

For hook tests, put this configuration in `test/tsconfig.json`. Setting
`rootDir` to the hook root keeps the `test/` directory in the emitted paths.

```json
{
  "extends": "../tsconfig.json",
  "compilerOptions": {
    "rootDir": "..",
    "outDir": "../dist-test",
    "types": ["node", "mocha"]
  },
  "include": ["**/*.test.ts"]
}
```

```sh
redbox-hook-mocha --config test/.mocharc.cjs "dist-test/test/**/*.test.js"
```

The wrapper runs `tsc -b` before starting Mocha on the requested JavaScript
paths. Use `REDBOX_HOOK_TEST_PROJECT` to choose a different test project. Set any
Mocha preloads and file extensions to match the compiled files.

Registration returns declarations and named factories. The Fastify application
binds concrete inputs, awaits initialization and migrations, activates workers
and HTTP, and owns drain and close. Use `generate controller` for named Fastify
actions and explicit route declarations. EJS receives `page`. Supply
configuration and services as explicit inputs.

For a branding settings form, contribute a model through
`registerRedboxExtension().configModels` with a static JSON Schema. See the
[configuration guide](Configuration-Guide.md#branding-settings-forms-from-hooks)
for the declaration and migration steps.

Follow the [complete conversion guide](../specs/fastify-migration/extension-api2.md)
for compiler conversion, factory/work bindings, policies, persisted expressions,
packaged pages and installed verification. The [loading guide](Redbox-Loader.md)
describes startup discovery and precedence. CLI help and
completion are available through the same built CLI; form migration tools have
separate input-specific guidance.
