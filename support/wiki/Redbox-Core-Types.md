# ReDBox core package

`@researchdatabox/redbox-core` supplies the v6 application runtime, Fastify controllers and
adapters, business domains, shared contracts, Prisma repositories and configuration
defaults. The directory is `packages/redbox-core`; the historical page title is
retained for existing links.

## Supported entrypoints

| Entrypoint | Purpose |
|---|---|
| `@researchdatabox/redbox-core/portal` | Production application/HTTP composition and selected maintenance |
| `/application` | Owned module lifecycle and migrations |
| `/extensions`, `/extensions/storage`, `/extensions/config` | Offline declarations, storage capabilities and config contributions |
| `/configuration` | Explicit deployment loading, validation and conversion |
| `/http` | Typed controller factories, route/hook/context contracts and public core controllers |
| `/record-types`, `/forms`, `/translations`, `/dashboards`, `/workspaces` | Concrete domains with explicit inputs |
| `/queues`, `/maintenance` | Owned background work and inactive index operations |

The root entry re-exports shared contracts and pure domain types. Import
transport types through `/http`, authentication contracts through
`/authentication`, and the production bootstrap through `/portal`. Migrate code
using old deep imports or compatibility entrypoints to current public API2
exports. [Core import migration](Core-Import-Migration.md) · [API2 migration guide](../specs/fastify-migration/extension-api2.md)
Use [generated references](Generated-Reference-Documentation.md) for classified
extension contracts and [Services Architecture](Services-Architecture.md) for
ownership and replacements.

## Build and use

```sh
npm --prefix packages/redbox-core run build
```

This cleans emitted output, regenerates Prisma contracts, checks the portal-domain
schema and compiles TypeScript. Dependents build after core completes. Reusing an
old `dist` can hide removed code; artifact qualification uses a clean committed
source and packed installation. Node 26.12.1/npm 11.20.0 are the qualified toolchain.
Use exact package pins and retain the lockfile.

Configuration is provided to the selected application; repositories and external
clients are acquired during awaited initialization. There is no generated shim
layer. See [Configuration](Configuration-Guide.md), [extension loading](Redbox-Loader.md)
and [v6 client changes](V6-Client-Compatibility.md).
