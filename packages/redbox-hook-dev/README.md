# redbox-hook-dev

A development-only ReDBox extension that supplies the **demo** record types, workflows,
dashboards, workspace types and forms that historically shipped inside
`@researchdatabox/redbox-core`.

## Why this exists

ReDBox core used to bundle opinionated demo configuration (`rdmp`, `dataRecord`,
`dataPublication`, `party`, `existing-locations`, the `consolidated` dashboard, the
`default-1.0-draft` / `dataRecord-1.0-draft` forms, etc.). Every client instance then
had to merge against / strip those entries to ship their own record types and forms.

Moving the demo configuration here keeps the core **pristine** (no record/form
opinions) while the core repo's own development and test environments still get a
working demo dataset — supplied the same way client hooks supply theirs, via the
[extension registration](../../support/wiki/Redbox-Loader.md).

## How it loads

V6 discovery reads `redbox.extension: "./extension"`. The public
`redbox-hook-dev/extension` entry declares config, forms and workflows offline.
The package root re-exports the same registration function, FormConfigExports
and the Playwright catalogue and helpers. The owned portal composition binds its named record-hook operations. Development
and tests opt into devDependency discovery; production dependency discovery omits
this demo package. See the [v6 migration examples](../../support/specs/sails-retirement/hook-migration-v6.md).

This package is wired into the portal as a **devDependency**
(`"redbox-hook-dev": "file:packages/redbox-hook-dev"`), so:

- **Development** (`npm run dev:run`): the repo + host `node_modules` are mounted into the
  container; `prepareLocalDev.sh` builds this hook (`npm run compile:dev-hook`), and explicit extension discovery selects it.
- **Published / client images**: `npm ci --omit=dev` in the production dependency stage excludes this hook, so those images stay pristine.

## Checkbox details demo

On a running development portal, sign in as an administrator and open
`/default/rdmp/record/checkbox-details-demo/edit`. In the Formats tab, each
selected format comes from the development vocabulary and starts with an
example volume. Other also starts with an
example description. Clear an example value to try an incomplete draft.
**Save draft** requires a project title and accepts incomplete details. **Activate** requires every selected
row to be complete. Reopen the record to verify the saved selections or open
its View page to print the labelled answers.

Run the browser acceptance test from the portal checkout against an isolated
development stack. The test runner needs read and write access to both MongoDB
databases on that stack. Two scenarios seed synthetic records in `redbox-storage`.
The inline-vocabulary scenario also creates a temporary form, vocabulary, and
vocabulary entries in `redbox-portal`. Set `CHECKBOX_DETAILS_MONGO_URL` to the
MongoDB instance used by the portal at `PLAYWRIGHT_BASE_URL`.

```sh
CHECKBOX_DETAILS_MONGO_URL=mongodb://localhost:27017 PLAYWRIGHT_BASE_URL=http://localhost:1500 \
  npx playwright test test/playwright/checkbox-with-details.spec.ts
```

## Integration testing

Integration tests can run in two modes:

### CI mode (non-mount)

CircleCI builds the `test` target which bakes the hook symlink into the image:

```bash
docker build --target test -t redbox-portal:test .
```

The `ci` profile in docker-compose files uses this image directly.

### Local/mount mode

The `mount` profile mounts the full repository into the container. The test
entrypoint scripts run `npm install`, which installs this hook as a devDependency.

```bash
# Run mocha tests (mount profile)
npm run test:mocha

# Run bruno tests (mount profile)
npm run test:bruno:general
```

The `support/integration-testing/docker-compose.*.yml` files default `RBPORTAL_IMAGE`
to `qcifengineering/redbox-portal:develop` for mount mode, but CI overrides this
with the locally-built `redbox-portal:test` image.

## What lives here

- `src/config/recordtype.ts` — demo record types
- `src/config/workflow.ts` — demo workflow stages
- `src/config/dashboardtype.ts`, `src/config/dashboardview.ts` — demo dashboards
- `src/config/workspacetype.ts` — demo workspace types
- `src/config/brandingConfigurationDefaults.ts` — demo menu, home panels, DOI `dataPublication` profile
- `src/config/auth.ts` — demo default portal (`rdmp`) and post-logout redirect
- `src/config/record.ts` — demo MINT URL and `@referrer_rdmp` context variable
- `src/config/routes.ts` — demo landing declaration; `src/extension.ts` converts it to `page.landingPath`
- `src/config/views.ts` — demo page-cache declarations, converted to `page.noCache`
- `src/config/jsonld.ts` — demo JSON-LD context mappings
- `src/form-config/` — demo forms (`default-1.0-draft`, `dataRecord-1.0-draft`)

The framework-generated `generated-view-only` form remains in core.
