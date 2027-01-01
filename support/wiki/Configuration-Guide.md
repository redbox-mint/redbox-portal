# Configuration and Customisation Guide

## Managing your customisations

Much like in ReDBox 1.8+, it is recommended that you keep your configuration changes in its own repository and overlay them as part of the deployment process.

See the sample customisation repository for an example.

## Response compression

Fastify sends uncompressed responses by default, including in development and
Docker. To enable app compression, set `server.compression.enabled` to `true`
in deployment configuration or set `REDBOX_HTTP_COMPRESSION_ENABLED=true` and
restart. Leave it off if a reverse proxy handles compression. Use `false` to
disable it explicitly.

The portal negotiates Brotli, gzip or deflate for successful GET responses of
1 KiB through 8 MiB. Eligible content includes registered static JavaScript, CSS
and SVG assets, and buffered text, XML or JSON explicitly marked public.
Private and no-store responses, HTML pages, application streams, file downloads,
ranges, responses with validators such as ETags or content digests, and responses
that set cookies retain their original bytes. The server respects existing
encodings, `Cache-Control: no-transform` and `X-Accel-Buffering: no`.

The explicit migration helpers convert `http.compression.enabled` and
`sails_http__compression__enabled`. Use the native names above in v6 deployments.

## Explicit v6 startup configuration

The Fastify executable, `app.mjs`, awaits explicitly selected CommonJS/ESM data
modules. Set
`REDBOX_APPLICATION_CONFIG`, `REDBOX_ENVIRONMENT_CONFIG` and `REDBOX_LOCAL_CONFIG`
to absolute filenames. `module.exports = { ... }` or an ESM default object is
supported. Files must remain offline; initialization owns effects.

Precedence is core defaults, resolved extension contributions low to high,
application, selected environment, local, supported environment variables, then
supported CLI inputs. Ordinary arrays replace; Agenda jobs merge by unique name.
Schema validation rejects unsupported meaningful settings before acquisition.
`NODE_ENV` names the environment; it does not discover `config/env` automatically.

```js
module.exports = {
  server: {
    publicUrl: 'https://research.example.invalid/research',
    rootContext: '/research',
    trustProxy: ['192.0.2.10'],
  },
  datastores: {
    mongodb: { url: process.env.INSTITUTION_CORE_MONGO_URL },
    redboxStorage: { url: process.env.INSTITUTION_STORAGE_MONGO_URL },
  },
  redboxSession: {
    name: 'redbox.v6.sid', adapter: 'mongo', secret: process.env.INSTITUTION_SESSION_SECRET,
    mongoUrl: process.env.INSTITUTION_SESSION_MONGO_URL,
    cookie: { secure: true, httpOnly: true, sameSite: 'lax', path: '/research' },
  },
};
```

The default cookie name is `redbox.sid`. The example uses a distinct name for
cutover. Supply a fresh signing root at cutover and rollback as described in
[v6 client compatibility](V6-Client-Compatibility.md#fastify-cutover).
Cookie defaults are `Secure`, `HttpOnly`, `SameSite=Lax`, and path `/`. Set
`cookie.path` to the deployment root when appropriate.

Set `server.publicUrl` (or `REDBOX_PUBLIC_URL`) to the canonical browser URL,
including `server.rootContext` when set. For edge TLS, terminate TLS at the
proxy and forward HTTP/1.1 to Fastify. `server.trustProxy` defaults to `false`.
Replace the example IP with the actual trusted proxy peer or CIDR. Configure
canonical browser origins explicitly. Forwarded host headers alone confer no
origin trust. Custom browser clients must send the session cookie, fetch a new
root-scoped `/csrfToken`, and reacquire progress grants after login.
[Deployment profiles and probes](Installation-Guide.md#qualified-deployment-scope)

Use `REDBOX_SESSION_SECRET` (at least 32 characters), `REDBOX_SESSION_MONGODB_URL`
and other supported inputs. The historical ledger maps settings from earlier
deployments. [Legacy configuration conversion](../specs/sails-retirement/configuration-v6.md)
Legacy `sails_*`/`sails__*`, `.sailsrc`, generated config, arbitrary framework
options and implicit hook registrations are unsupported. The offline converter
accepts data, never imports old files, and reports unsupported keys without
printing secret values. Review every converted setting; do not drop meaningful
settings to pass validation. Dynamic brand/AppConfig data remains separate.

Core section defaults/interfaces live in `packages/redbox-core/src/config/`;
`src/configuration/portal.ts` validates the composed portal. Important sections
include `record`, `auth`, `recordValidation`, `recordSchema`, `solr`, `storage`,
`brandingConfigurationDefaults`, `agendaQueue`, `redboxSession` and `companion`.

For OIDC provider logout, set `auth.logoutOrigins` to the trusted HTTP(S)
origins of the provider's end-session endpoints, for example
`['https://identity.example.edu']`. Origins must have no path, credentials or
trailing slash. When `logoutFromAuthServer` is enabled, only an allowlisted
provider origin survives login session rotation and may receive the logout
redirect. Without an allowlist, logout uses the configured local destination.

### Branding typeface limits (`branding`)

`packages/redbox-core/src/config/branding.config.ts` adds four operator-configurable positive integers (invalid values fall back to the defaults with a logged warning):

| Key | Default | Behaviour |
|---|---|---|
| `typefaceFaceMaxBytes` | `2 * 1024 * 1024` | Maximum compressed bytes for a newly uploaded face |
| `typefaceFamilyMaxBytes` | `8 * 1024 * 1024` | Maximum distinct compressed bytes referenced by a resulting custom draft |
| `historyMaxVersions` | `3` | Newest complete branding versions retained per brand |
| `typefaceOrphanGraceMs` | `24 * 60 * 60 * 1000` | Minimum unreferenced object age before daily reconciliation deletes it |

Lowering limits later affects only new uploads: already active or retained faces are grandfathered and remain publishable and restorable as long as their stored bytes verify. There is no feature flag and no decompressed-size setting. Font objects live on the Flydrive primary disk under `branding-fonts/<brand-id>/<sha256>.woff2` and must persist alongside the database backup (history pruning on upgrade is irreversible).

## Extension configuration

Return pure `config` data in `registerRedboxExtension()`. First-listed-highest
`hookLoadPriority` remains deterministic; ordinary arrays replace. Factories and
executable positions require explicit contracts, not arbitrary config functions.
For extension contributions, `auth.rules` appends independent grants and removes
exact duplicates. A complete replacement requires `_dontMerge: ['rules']` on
`auth`. See [extending authorization rules](Redbox-Loader.md#extending-authorization-rules).

### Developer-only Figshare fixture mode

Figshare fixture mode is configured through environment/runtime config, not through brand AppConfig.

- Config key: `figshareDev`
- Intended use: local development, Docker development, and automated tests
- Production behavior: runtime fixture activation is ignored in production

Example:

```javascript
figshareDev: {
  enabled: true,
  mode: 'fixture',
  fixtures: {
    article: {
      id: 'fixture-123',
      url: 'https://figshare.example/articles/fixture-123'
    },
    licenses: [
      { value: 1, name: 'CC-BY', url: 'https://license.test/cc-by' }
    ],
    articleFiles: []
  }
}
```

For machine-specific fixtures, select a private local data module with `REDBOX_LOCAL_CONFIG`.

## Diagnostics and upgrade

Startup errors report the input layer and safe setting path. Review configuration
outside the process using the typed loader. Keep secrets and resolved snapshots private.
The host forwards bounded HTTP warnings, errors and fatal diagnostics at
`warn`. Set `logging.level` or `REDBOX_LOG_LEVEL` and configure retention at
the collector. A logging failure adds bounded counters to `GET /healthz` and
degradation remains latched until restart.
[Logging behavior](../specs/fastify-migration/logging.md) · [Startup and probes](Installation-Guide.md#startup-probes-and-shutdown)

## Branding settings forms from hooks

Register a branding settings form through the hook's API2
`registerRedboxExtension()` declaration. Each `configModels` entry uses the
configuration key as its `name`. Its `definition` includes the TypeScript
model constructor as `class`, the `modelName` and a static JSON Schema object
as `schema`.

```ts
import type { RedboxExtensionV2 } from '@researchdatabox/redbox-core/extensions';

class ExampleSettings {
  enabled = false;
}

const exampleSettingsSchema = {
  type: 'object',
  properties: { enabled: { type: 'boolean' } },
};

export function registerRedboxExtension(): RedboxExtensionV2 {
  return {
    apiVersion: 2,
    configModels: [{
      name: 'exampleSettings',
      definition: {
        modelName: 'ExampleSettings',
        class: ExampleSettings,
        schema: exampleSettingsSchema,
      },
    }],
  };
}
```

The admin form uses this schema for fields, validation and widget metadata.
Keep the model's static `getFieldOrder()` and any `secretFields` or
`formAdapter` entries when migrating. ReDBox v6 rejects `tsGlob` registrations
at startup. Generate the schema during development or the hook build, review
it for existing form metadata and ship it with the compiled hook. Hooks that
call `AppConfigs.registerConfigModel()` also supply the static schema there.

## Resumable attachments

`record.maxUploadSize` limits the complete upload. Set `record.attachments.maxChunkSize` to a positive integer in bytes to limit each TUS PATCH or creation request with a body. HTTP requests default to 32 MiB. A larger request must be split by the client. The server writes storage parts of up to 8 MiB and advances the resumable offset only after the parts have been written.

## AppConfig secret storage

[AppConfig secrets in AWS Secrets Manager](AppConfig-Secrets.md) describes optional AWS storage for branding-aware password and token fields, deployment setup, and migration behavior.


## Persistence configuration

The application and record repositories use Prisma with
`datastores.mongodb` and `datastores.redboxStorage`. Remove legacy Waterline model selectors,
model configuration and datastore adapter/migrate settings; stale values fail
with actionable guidance. See
[the institution migration guide](Persistence-Migration.md) for exact keys,
fixed model ownership, session pooling, index preparation and upgrade errors.

`custom.cacheControl.noCache` is retired; configure `page.noCache` in v6.

### PostgreSQL repository selection

Select repository groups through the application configuration module. The
following configuration enables every group on native Prisma PostgreSQL. The
repository, session, and Agenda URLs may point to the same PostgreSQL database.

```ts
const config = {
  datastores: {
    postgresql: {
      url: process.env.PG_APPLICATION_URL,
      groups: [
        'cache', 'migration', 'record', 'reference', 'configuration', 'counter',
        'progress', 'recordMetadata', 'branding', 'identity', 'attachment',
        'vocabulary', 'harvest', 'emailTemplates', 'exports', 'siem', 'figshare', 'generation',
      ],
    },
  },
};
```

The `generation` group stores provider settings, profiles, knowledge, runs,
encrypted artifacts and field provenance together. PostgreSQL requires
migration 028. Without this group, enabled generation uses MongoDB.
See the [Bedrock development example](../config-examples/bedrock-development.md)
for the adapter, artifact key reference and outbound host settings.

Prepare MongoDB indexes before enabling generation. The application migration
derives native TTL dates from legacy artifact expiry strings and discards
encrypted payloads with missing or invalid deadlines. Index maintenance keeps
legacy indexes in place. Only the BSON date index on `expiresAtDate` expires
artifacts written by v6. PostgreSQL removes expired payloads during the scheduled
generation cleanup job. Both providers hide expired payloads immediately.

Apply the Prisma schema migrations in order to a fresh PostgreSQL 15 or later
database.

```sh
for migration in packages/redbox-prisma-postgres/migrations/*.sql; do
  psql "$PG_APPLICATION_URL" -v ON_ERROR_STOP=1 -f "$migration" || exit
done
```

On an existing PostgreSQL deployment, apply migration 017 before using date
filters in record named queries. It adds the SQL function that compares ISO
timestamps by instant and treats dates without a time zone as UTC. It leaves
stored records unchanged.

Apply migration 018 before deploying the updated PostgreSQL record model. Its
nullable `harvestSource` column stores the source and actor fingerprints for
legacy harvests. Existing records need no backfill. A successful import can
establish a fingerprint when normalization changes the submitted metadata.

Apply migration 019 once to add the harvest retention guard and history
indexes, then migration 020 once to create the background export job table.
Stop older harvest writers before enabling cleanup. Review the [retention
periods](Harvest-Run-Administration.md) and disable cleanup during rollout if
you need to preserve all historical detail. For [background exports](Admin-CSV-Exports.md),
mount the same private export directory on all workers and portal instances
or choose a shared private disk.

Before starting the updated portal against an existing PostgreSQL database,
check which SQL files have already run. Apply each outstanding file in filename
order through `032-record-renditions.sql`. The loop above is for a fresh
database and will fail if it tries to add an existing column or table. The
filenames go directly from 021 to 023.

| Migration | PostgreSQL changes |
| --- | --- |
| 021 | Email templates, drafts, revisions and history |
| 023–027 | Figshare vocabulary schedules, branding images, role descriptions, deletion actors and saved grids |
| 028–029 | Generation data and Figshare administration |
| 030 | Named query descriptions, sources and GraphQL text. Queries with no source still use the database. |
| 031 | Record type permissions and definition settings, plus refresh flags for record types, workflow steps and forms |
| 032 | Saved revision hook state on records and the record rendition job queue |

For an existing deployment, copy its migration history before selecting the
`migration` group. The selected ledger controls which migrations the portal
runs. The `record` group selects active records, deleted records and their
persistent identities together. Record creation generates the public
`redboxOid` and reserves it in `recordidentity` before writing the active row.
Both `record.redboxOid` and `deletedrecord.redboxOid` reference that permanent
identity with restrictive foreign keys. Apply migration 014 to an existing
PostgreSQL schema during maintenance. It backfills missing identity rows before
validating the two constraints. The `reference` group covers forms, record
types, workflows, dashboard types, reports, named queries, themes and workspace
types. The `configuration` group covers application settings, dashboard
configuration, translation bundles and entries, and secret coordination leases.
`record` stores authorization lists and attachment field names as PostgreSQL
text arrays. Workflow stages and standard `metaMetadata` fields use text
columns. The record API still returns the nested objects. Migration 015
backfills the typed columns and keeps extension fields and explicit nulls.
Migration 016 folds the six legacy authorization columns into the existing
text arrays before dropping the columns. A populated nested authorization
list, including an empty one, takes precedence over its legacy counterpart.
An applicable legacy string becomes a singleton array. The migration rolls
back if an applicable legacy value cannot be represented as a list of strings.
The `counter` group covers atomic global counter allocation. The `recordMetadata`
group includes record and integration audits, schema artifacts, and schema
references. The `attachment` group includes attachment metadata, journals, and
access audits. Configure the dedicated GridFS datastore below when GridFS
stores the attachment bytes.

Apply the migrations before running `npm run persistence:indexes -- --ensure`.
For an existing deployment, transfer the selected groups' data before switching.
Preserve record and relationship IDs, the migration ledger, and any explicit
field-presence information required by the record and Figshare schemas. The SQL
migrations create the destination schema. The deployment does not copy MongoDB
data automatically.

### PostgreSQL sessions

Set `REDBOX_SESSION_ADAPTER=postgresql` and `REDBOX_SESSION_POSTGRESQL_URL` for
the Fastify session store. The configuration file keys are
`redboxSession.adapter` and `redboxSession.postgresUrl`. Run
`npm run persistence:indexes -- --ensure` to prepare the session table
and expiry index before first startup.

The store uses `redbox.session`. Switchovers start with an empty session store
and users sign in again. Reads enforce expiry and new sessions trigger bounded
cleanup of expired rows. Idle deployments can periodically delete rows with
`expires <= now()` to enforce a retention schedule. MongoDB is the default
session adapter and continues to use `redboxSession.mongoUrl`,
`mongoOptions` and `dbName`.

### PostgreSQL Agenda

Set `REDBOX_AGENDA_BACKEND=postgresql` and `REDBOX_AGENDA_POSTGRESQL_URL`.
The configuration file keys are `agendaQueue.options.backend` and
`agendaQueue.options.postgresUrl`. To run all bundled jobs on PostgreSQL,
set `backend` to `postgresql` on each of the following entries under `agendaQueue.jobs`.

- `Figshare-Dispatch`
- `Figshare-Vocabulary-Schedules`
- `BrandingTypefaceService-ReconcileAssets`
- `HarvestRunService-PruneHistory`
- `ExportService-Maintenance`
- `RecordsService-DispatchSavedRevisionHooks`

These jobs have explicit MongoDB defaults for deployments
that use SQS as their default queue. Review any institution-specific job
overrides as well.

Run `npm run persistence:indexes -- --ensure` before starting workers.
Agenda uses `public.agenda_jobs` and `public.agenda_jobs_history`.
Finish or reconcile pending jobs on the existing backend before switching.
PostgreSQL starts with its own queue and history.

### Dedicated GridFS connection

Set `REDBOX_GRIDFS_MONGODB_URL` or `datastores.gridfs.url` to direct GridFS
traffic to a dedicated MongoDB database. The setting applies to default GridFS
disks, legacy record datastreams and legacy branding logos. Explicit GridFS
disk URLs and datastore selections take precedence for those disks. Before
switching an existing installation, copy the relevant GridFS `files` and
`chunks` collections together to preserve file identities.
