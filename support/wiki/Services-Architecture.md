# Services Architecture

Business domains are explicitly constructed with the repositories, configuration,
logger and provider operations they need. The production composition lives in
`packages/redbox-core/src/application/portal/`. There is no process-wide service
registry, implicit global application, loader export cache or readiness event.

## Lifecycle and ownership

A factory is offline. Its `ApplicationModule` performs awaited `initialize`, then
optional `activate`. Shutdown calls producer `quiesce`, joined `drain` and `close`.
Initialization failure rolls back acquired modules before any ordinary activation.
Failed stop retains resource ownership and may be retried. Accepted persistence
work remains owned after the initiating HTTP connection closes.

Use `requires` to declare module ordering. Supply explicit collaborators to each
instance; construct a fresh instance for each application. `Services.Core.Service`
is an optional utility for logging and Observable helpers, not a registration
mechanism. Domain operations may return Promises or single-result Observables;
Fastify controllers await them and map typed errors. An HTTP action supplies
the resolved actor and brand where the domain contract requires them. The domain
retains object authorization and keeps its input independent of Fastify
request/reply objects.

## Domain boundaries

| Domain | Owned source |
|---|---|
| Records, permissions, save pipeline, datastreams and triggers | `src/records/` |
| Forms, validation, workflows and workspace definitions | `src/forms/` |
| Record types/schema/contributors | `src/recordTypes/`, `src/recordSchema/`, `src/record-contract/` |
| Users, effective accounts, roles and authentication | `src/identity/` |
| Search, reports, named queries, history and progress | `src/queries/` |
| DOI, RAiD, ONI, Figshare, email and security auditing | `src/integrations/` |
| Branding/typefaces/theme and application configuration | `src/branding/`, `src/configuration/` |
| Vocabulary, translations and workspaces | `src/vocabulary/`, `src/translations/`, `src/workspaces/` |
| Agenda and scheduled producers | `src/queues/` |

The retained `src/services/*Service.ts` public paths re-export owned domains.
They do not provide default construction, globals or lifecycle discovery.

## Extending behavior

Register named factories through `RedboxExtensionV2`. A selected application binds
its concrete dependencies and must explicitly accept extension-specific contracts.
Do not pass a general service locator. Overrides declare `replaces: true` and
preserve the selected contract's security, errors, concurrency, schema, audit and
partial-effect rules. Use the validated example in
`support/documentation/examples/hook-override.ts` and the v6 scaffold. From an
empty hook directory, with `REDBOX_PORTAL_ROOT` set to the built qualified portal
checkout (see the [quick start](Redbox-Hook-Kit.md)), run:

```sh
node "$REDBOX_PORTAL_ROOT/packages/redbox-dev-tools/bin/cli.js" init example --template v6
```

Configured actions and record hooks resolve registered operation names. They
never evaluate service-path strings. Unknown actions return 404; unregistered
record hooks fail validation before effects. The upgrade migration recognizes a
finite list of historic built-in hook names solely to rewrite persisted data.
See the [API2 migration guide](../specs/fastify-migration/extension-api2.md) for
factory bindings and conversion of persisted institution operations.

### User post-save hooks

After saving the user, local, AAF and OIDC sign-in start the provider's regular `post` hooks and sequential `postSync` chain. Account creation selects `onCreate`. Updates select `onUpdate`. Register hook names in the application bindings.

`AuthenticationAccounts.triggerPostSaveTriggers(user, config, mode)` runs regular hooks concurrently and returns a promise of settled results in configuration order. Each hook receives the user and its options. Missing function names are skipped. A failed lookup, thrown error, rejected promise or Observable error produces a rejected result and a log entry. Observable results use the last value on completion, or `undefined` for an empty stream.

Login waits for regular hooks. Each has a deadline of 30 seconds by default. Set `postHookTimeoutMs` on the provider, for example `auth.local.postHookTimeoutMs`. Use a positive integer up to 2147483647. Emissions do not restart the timer. A timeout records a rejection and unsubscribes an Observable. Promise work can continue after timeout and late rejections are handled. Synchronous code blocking the event loop cannot be interrupted.

The `postSync` chain starts alongside the regular hooks and passes each result to the next step. The application retains that work through shutdown. Login can complete while this chain is running. Failures in either group are recorded and the saved account remains in place. The deadline applies only to regular post hooks.

## Persistence and important extension contracts

Repository methods require an explicit initialized owner. Keep imports and
registration offline. See [Persistence Migration](Persistence-Migration.md) and
[index preparation](Persistence-Index-Preparation.md).

A storage replacement declares the complete versioned `recordConcurrency`
capability before strict record types can use it. It must atomically enforce
expected revisions, certify non-application reasons and report uncertain outcomes
for reconciliation. Verify against its real datastore before declaring support.

Branding typeface operations own WOFF2 validation, content-addressed storage,
integrity and orphan reconciliation. Branding owns draft/publish/restore and
retention; theme CSS never accepts arbitrary CSS-family input. Preserve these
boundaries in replacements.

Form/record validation and schema replacements preserve authoritative operations,
privacy, timeout, shadow/enforce behavior and contributor fingerprints. Request
chronicle summaries remain bounded and value-safe; inject a logger explicitly.

## Verification

Use existing service suites with concrete fixture collaborators and the real-Mongo
HTTP/integration matrix for persisted behavior. Do not install service globals or
replace production behavior with fixture-only implementations. See
[Testing](ReDBox-Automated-Tests.md), [core package](Redbox-Core-Types.md) and
[generated contracts](Generated-Reference-Documentation.md).

## Record audit persistence

With `record.auditing.enabled` set to `true`, the records service first
calls `createRecordAudit()` on the configured storage adapter. A successful write
needs no Agenda job. A new event has a stable `auditId`, stored as a MongoDB
ObjectId or a PostgreSQL text primary key. Retries, concurrent delivery and a late
insert all use the same ID. The recovery payload retains the original snapshot,
redacted actor, action and event time.

| Setting under `record.auditing` | Default | Purpose |
|---|---|---|
| `writeTimeoutMs` | 5000 | Deadline including permit wait and retries. A recovery enqueue has a separate deadline of the same length. |
| `maxConcurrentWrites` | 8 | In-flight inserts per instance, including timed-out writes. Enqueue operations have a separate limit of the same size. |
| `writeAttempts` | 3 | Total direct attempts, from 1 to 10. |
| `retryDelayMs` | 100 | Initial delay for exponential backoff with jitter. |
| `recordAuditRecoveryJobName` | `RecordsService-RecoverRecordAudit` | Failure-only queue job. Register a matching job definition when changing this name. |

A timeout ends the caller's wait. The operation keeps its permit until the
driver settles it. MongoDB datastore sockets default to 120 seconds. The
separate MongoDB Agenda client defaults to 30 seconds for socket and pool
checkout waits. Keep the relevant driver limits finite when overriding
`agendaQueue.options.mongoOptions` or datastore connection settings.

If storage fails or times out, the service waits for a bounded recovery enqueue.
The record save and audit write are separate operations. A crash between them,
or failure of both storage and the queue, can leave a saved record without a
durable audit event. Keep the recovery queue durable across restarts. Existing
`RecordsService-StoreRecordAudit` jobs drain through `storeRecordAudit()` using
the original payload. Disabling new audits still allows outstanding deliveries.

### Investigating missing audit history

1. Correlate `record_audit_write_failed` and `record_audit_recovery_queued`
   by `auditId`. Check the stored audit and queue before replaying anything.
   Either operation can finish after a timeout.
2. Investigate repeated `record_audit_recovery_retry` events. Restore connectivity
   and verify the recovery worker is enabled. Confirm `record_audit_recovered`
   and check the persisted event.
3. Alert immediately on `record_audit_recovery_failed`,
   `record_audit_recovery_quarantined` and `record_audit_recovery_permanent_failure`.
   A permanent payload error can disable an individual MongoDB or PostgreSQL job. SQS users
   must configure and monitor a dead-letter queue. Correct the cause before
   resuming or redriving the original delivery with its existing ID and time.
4. If neither store holds the event, recover it from an authoritative change
   log or backup. Document any remaining gap. A current snapshot or synthetic
   history entry cannot establish what happened in an earlier revision.

### Related-record consumers

A service that needs [declared related metadata](Configuring-Related-Records.md#resolve-current-metadata-from-a-related-record) can use its injected records service. Build the read context from the operation's authenticated principal and branding.

```ts
import type { RecordsService, RelatedRecordReadContext } from '@researchdatabox/redbox-core';

export async function primaryActivityTitle(
  records: RecordsService,
  oid: string,
  { brand, user }: Pick<RelatedRecordReadContext, 'brand' | 'user'>
) {
  const request = { relations: [{ relationId: 'primaryActivity' }] };
  const context = { brand, user, audience: 'service' as const, serviceId: 'plan-export' };
  const plan = await records.getMetaWithRelatedMetadata(oid, context, request);
  const activity = plan.relatedMetadata?.primaryActivity;
  if (activity?.status === 'resolved') return activity.records[0]?.metadata.title;
}
```

For an in-flight save, use `records.resolveRelatedMetadata(candidate, context, request)` with the current candidate. Set `rootOperation: 'create'` for a new record even if it already has an OID. Maintain the same user and brand throughout the operation. Keep resolved data out of persistence, caches and diagnostic logs.

Validation can consume the bounded, read-only related metadata after transformation. Record email and DOI options can select `relatedMetadata: request` and refer to `record.relatedMetadata` in their mappings. Configure required-field handling for unavailable or partial data. Updating a source does not automatically send an email or republish a DOI.
