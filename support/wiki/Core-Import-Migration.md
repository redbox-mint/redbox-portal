# Migrate legacy ReDBox core imports

The package entrypoints below are deprecated. For named imports or destructured CommonJS imports, change the module specifier and keep the imported names, with the exceptions noted in the table. If you use a module object, import or destructure the members you need. For example, change `import { RecordTypes } from '@researchdatabox/redbox-core/dist/recordTypes'` to `import { RecordTypes } from '@researchdatabox/redbox-core/record-types'`.

| Deprecated suffix | Replacement module specifier | Migration notes |
| --- | --- | --- |
| `/dist` | `@researchdatabox/redbox-core` | |
| `/dist/action-execution` | `@researchdatabox/redbox-core` | |
| `/dist/api-routes` | `@researchdatabox/redbox-core` | |
| `/dist/application` | `@researchdatabox/redbox-core/application` | |
| `/dist/config` | `@researchdatabox/redbox-core` | |
| `/dist/decorator` | `@researchdatabox/redbox-core` | |
| `/dist/extensions` | `@researchdatabox/redbox-core/extensions` | |
| `/dist/form-config` | `@researchdatabox/redbox-core` | |
| `/dist/model/api` | `@researchdatabox/redbox-core` | |
| `/dist/model/config` | `@researchdatabox/redbox-core` | |
| `/dist/model` | `@researchdatabox/redbox-core` | |
| `/dist/model/storage` | `@researchdatabox/redbox-core` | |
| `/dist/persistence/rows` | `@researchdatabox/redbox-core` | |
| `/dist/record-contract` | `@researchdatabox/redbox-core` | |
| `/dist/recordTypes` | `@researchdatabox/redbox-core/record-types` | |
| `/dist/services` | `@researchdatabox/redbox-core` | Use named imports at the root. For the `RecordsService` and `HarvestRunService` namespaces, migrate to the injected contracts described below. |
| `/dist/persistence/branding/runtime` | `@researchdatabox/redbox-core/extensions/storage` | |
| `/dist/persistence/branding/runtime.js` | `@researchdatabox/redbox-core/extensions/storage` | |
| `/dist/branding/typefaceMigration` | `@researchdatabox/redbox-core/portal` | Use the portal lifecycle described below. |
| `/dist/branding/typefaceMigration.js` | `@researchdatabox/redbox-core/portal` | Use the portal lifecycle described below. |
| `/dist/recordTypes/index` | `@researchdatabox/redbox-core/record-types` | |
| `/dist/recordTypes/index.js` | `@researchdatabox/redbox-core/record-types` | |

For Records or Harvest Runs, import the service contracts with `import type { RecordsService, HarvestRunService } from '@researchdatabox/redbox-core'` and use the instances supplied by application composition. Callers that still construct those classes or use other members of their namespaces can retain the legacy imports until they migrate.

The default portal runs the built-in typeface migration as part of initialization. Use `import { createDefaultPortalApplication } from '@researchdatabox/redbox-core/portal'` and initialize its application, or use `import { runPortalCli } from '@researchdatabox/redbox-core/portal'` with `--initialize-only`. Callers that invoke the migration function directly can retain the existing deep import while they move to the portal lifecycle.

For new service code, export functions or classes from plain modules and inject their dependencies. Replace `Services.Core.Service` inheritance with an injected logger via `import type { ILogger } from '@researchdatabox/redbox-core'` and Promise-returning operations. Use `import type { ApplicationModule } from '@researchdatabox/redbox-core/application'` for application-owned initialization and shutdown. In core source, the one-line service shims name their owning domain import in their deprecation comments.
