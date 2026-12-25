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
HTTP adapters await them and map typed errors.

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

Register named factories through `RedboxExtension`. A selected application binds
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

When `record.auditing.enabled` is `true` (or the string `"true"`), `RecordsService.auditRecord()` writes directly through the configured storage service's `createRecordAudit()` method. Effect retries short failures with exponential backoff and jitter, within one overall deadline. Healthy writes do not create Agenda jobs. Queue lookup remains optional during initialization; a queue is needed for durable recovery after a direct-write failure. Snapshots, redacted actors, actions, and event timestamps retain the existing audit format. Each new event has a stable `auditId`; the Mongo adapter uses it as the audit document's unique primary key, so concurrent attempts, late inserts, and redelivery produce one history entry.

| `record.auditing` setting | Default | Meaning |
| --- | --- | --- |
| `writeTimeoutMs` | `5000` | Overall direct-write deadline, including retries and permit waiting. Recovery enqueue has its own deadline of the same duration. |
| `maxConcurrentWrites` | `8` | Actual direct/recovery inserts in flight per service instance, including inserts whose callers have timed out. Enqueues have a separate limit of the same size. |
| `writeAttempts` | `3` | Total short attempts, from 1 to 10. |
| `retryDelayMs` | `100` | Initial exponential retry delay, with jitter. |
| `recordAuditRecoveryJobName` | `RecordsService-RecoverRecordAudit` | Failure-only job, separate from the legacy harvest audit backlog. Custom names also require a matching Agenda job definition. |

Numeric settings accept positive integer numbers; missing or invalid values use their defaults. Time settings are limited to 2147483647ms and concurrency to 1024. A timeout stops the caller's wait without cancelling the underlying Mongo or queue operation. Effect keeps an insert's concurrency permit until that operation actually settles; waiting callers time out without starting another insert. Both Mongo datastore defaults set `socketTimeoutMS` to 120000ms, allowing slow queries more time while still ending inactive connections and releasing those permits. This driver limit applies to all operations on those datastores, independently of the shorter audit caller deadline; keep it finite when overriding datastore configuration. For constrained connection pools, also set `waitQueueTimeoutMS` in each datastore connection URL (for example, `?waitQueueTimeoutMS=30000`) or in the datastore options. Agenda uses a separate Mongo client with finite 30000ms socket and pool-checkout limits; `agendaQueue.options.mongoOptions.socketTimeoutMS` and `waitQueueTimeoutMS` override these defaults (and the corresponding URI values). Keep these finite as well. Explicit storage and queue startup index commands disable socket and command execution limits so large index builds can finish. A failed required storage initialization leaves its collection handles unpublished, allowing a subsequent initialization attempt to retry. Socket timeout measures inactivity, not total execution time, and Mongo may retry a command before rejecting it. Recovery writes use a maximum 10-second deadline to stay below the configured 30-second Agenda lock lifetime. Mongo's primary-key uniqueness provides idempotency when multiple application processes deliver the same event. Custom storage adapters must also honour the `auditId` idempotency contract before enabling retries.

If direct attempts fail, return an unsuccessful response, or time out, `auditRecord()` retains the same serialized snapshot and event ID using an awaited Agenda enqueue. The `RecordsService-RecoverRecordAudit` worker retries transient failures with durable exponential backoff, from one second up to five minutes, until persistence succeeds. It runs even when new auditing is disabled. Invalid recovery identities, conflicting audit IDs, document validation failures and oversized/unserializable Mongo documents require operator correction: the worker disables the Mongo-backed job and stops automatic retries, retaining its original snapshot. Pending retries and disabled jobs are excluded from completed-job history cleanup. Storage adapters can classify permanent payload failures with `retryable: false`; unclassified failures remain retryable. The selected queue backend must retain pending deliveries across restarts; SQS deployments must configure and monitor a dead-letter queue because SQS cannot pause individual jobs. Permanent SQS failures remain unacknowledged for that backend's redrive policy.

Record and audit writes remain separate operations. Neither this fallback nor Effect makes the record save and audit write transactional. A process exit after the record save but before audit persistence or queue acceptance can still lose the event. If both storage and the queue backend are unavailable, no durable copy is guaranteed. The saved record operation remains successful. Deletion starts search removal before auditing and continues its hooks after the bounded direct-write and recovery-enqueue waits. A timed-out insert or enqueue can still complete later.

### Audit failure monitoring and recovery

Configure the deployment's log platform to alert on `record_audit_recovery_failed`, `record_audit_recovery_quarantined` and `record_audit_recovery_permanent_failure` immediately, and on repeated `record_audit_recovery_retry` events. These include `auditId`, `redboxOid`, `action`, and the error reason. `record_audit_write_failed` identifies an exhausted or timed-out direct write; `record_audit_recovery_queued` confirms backend acceptance and `record_audit_recovered` confirms successful delivery. Alert routing belongs to deployment configuration; the application emits these events without provisioning external alerts.

1. Correlate the failure by `auditId`. Check the audit collection for `_id: ObjectId(auditId)` and the configured queue for the same `data.auditId` before replaying: a timeout means the eventual outcome is unknown.
2. For queued events, restore storage/backend connectivity and verify the recovery job definition is enabled. The saved job retains the original snapshot, actor, action, and timestamp; automatic backoff resumes after restart. Check that `record_audit_recovered` appears and that the audit exists. Do not delete pending recovery jobs to clear an alert.
3. For a paused or dead-lettered delivery, inspect the retained payload and failure reason. Correct the cause before replaying, preserving `auditId` and `occurredAt` for valid events. For a Mongo-backed job, persist `job.enable().schedule(new Date()).save()` after correction; otherwise use the backend's normal redrive tools. An authorised maintenance console can replay that payload through `RecordsService.recoverRecordAudit({ attrs: { data: originalPayload } })`; repeated deliveries are safe with the Mongo adapter. Keep invalid original payloads for incident investigation rather than inventing replacement history.
4. If enqueue also failed, check for a late accepted job or insert first. If no durable payload exists, recover the original event from an authoritative upstream change log or backup. A current record snapshot cannot reconstruct past updates or a deleted actor. Record an incident/history gap when the original event cannot be recovered. The existing empty-history fallback can create an empty synthetic `created` entry; it does not recover the missing event and must not be treated as reconciliation.

The `RecordsService-StoreRecordAudit` Agenda job, `record.auditing.recordAuditJobName` setting, and `storeRecordAudit()` worker remain available to drain outstanding jobs after rollout. The worker accepts the existing `job.attrs.data` payload and legacy `job.attrs` fallback without rebuilding the snapshot or event time. It awaits storage and rejects on failure so Agenda can record the failed job. Disabling new audits does not prevent outstanding jobs from draining. No queued data is deleted or migrated by this change.

## User Management Notes

Recent user-management work extends `UsersService` beyond simple CRUD. It now also owns:

- linked-account resolution via `getEffectiveUser()`
- linked-account discovery and linking workflows
- effective disabled-state enrichment for users and aliases
- disable/enable actions with audit events
- normalized user-audit retrieval for the Manage Users UI

The corresponding admin-facing controller surface is documented on the **[User Management](https://github.com/redbox-mint/redbox-portal/wiki/User-Management)** page.

### User post-save hook completion and errors

`UsersService.triggerPostSaveTriggers(user, config, mode = 'onUpdate')` returns
`Promise<PromiseSettledResult<unknown>[]>`. Await it to obtain all hook outcomes
in configuration order. Every configured `hooks.<mode>.post` entry with a
non-null `function` runs independently; entries without a function are skipped.
An absent or non-array hook list produces `[]`.

Hooks receive `(user, options)` and may return a plain value, `undefined`, a
Promise/thenable, or an RxJS Observable. Observable hooks are awaited through
completion and return their last emitted value, or `undefined` if empty.
A rejected Promise, Observable error, synchronous throw, invalid function
expression, or expression resolving to a non-function produces a
`{ status: 'rejected', reason }` entry with the original error. Failures are
also logged. Other hooks continue and the aggregate fulfills only after all
hooks settle. Inspect rejected entries explicitly when failures matter:

```typescript
const outcomes = await users.triggerPostSaveTriggers(user, authConfig);
for (const outcome of outcomes) {
    if (outcome.status === 'rejected') {
        // Apply the caller's failure policy; the user has already been saved.
        handleHookFailure(outcome.reason);
    }
}
```

Previously this method returned `void` and discarded outcomes. Callers that
ignore the new return value can still do so; hook failures are handled and
logged without an unhandled rejection. Local, AAF, and OIDC login now await all
regular post hooks before completing authentication, including when pre hooks run.
OIDC account-creation calls explicitly select `onCreate` when invoking the runner.
Hook failures remain non-fatal to login and do not roll back a saved user.
Hooks still run concurrently; their return values do not replace the user or
feed the next hook. The sequential `postSync` chain starts after regular hooks
are launched, without waiting for regular hook completion. It remains a background chain and does not
hold the login callback. Its failures are logged and handled. This permits a
regular hook to depend on a `postSync` hook without introducing a dependency
cycle. OIDC creation selects `onCreate` for both groups.

Compatibility: login latency now includes post-hook execution. Observable hooks
previously used their first emission; they now wait for completion so late
errors are retained. Each regular hook now has an absolute deadline, measured
when its response is received, including Observable completion (emissions do not reset the deadline).
Configure `postHookTimeoutMs` on the selected auth provider object, for example
`auth.local.postHookTimeoutMs = 5000` in brand auth configuration. It applies to
both `onCreate.post` and `onUpdate.post`, independently for every hook; concurrent
hooks do not each add their timeout to login latency. The default is 30000ms.
Only positive integer numbers up to 2147483647 are accepted; omitted, zero,
negative, fractional, string, nonfinite or oversized values use the default.
The typed setting is shared by local, AAF and OIDC provider configurations.

Timeout produces a rejected outcome with an Error identifying the deadline;
other results remain ordered and hook failures/timeouts remain nonfatal to login.
Timers are cleared on settlement. Observable subscriptions are disposed on
settlement or timeout. Promises cannot be cancelled: their work may continue
after timeout, but late rejections remain handled. This deadline cannot interrupt
synchronous JavaScript that blocks the event loop. It does not apply to pre hooks
or `postSync`. Hooks should not depend on the login callback itself; such regular
hooks now time out rather than preventing login indefinitely.


### Branding extension seams

- `BrandingTypefaceService` is the font validation and storage boundary. Hook developers must not reimplement WOFF2 parsing or storage-key construction; call `inspectAndStoreFace`, `readFace`, `assertTypefaceAvailable`, or `reconcileAssets`.
- `BrandingService` owns the colour/typeface draft, preview, publication, restoration, version retention, and cache refresh. Controllers stay thin transport adapters: resolve the authenticated brand/actor, parse the request, call the service, and map typed errors.
- `BrandingThemeCssService.generate` never accepts a user-provided CSS family string; hook CSS still loads after the generated theme stylesheet and keeps override precedence.


### Related-record consumers

Use `RecordsService.resolveRelatedMetadata(candidate, context, request)` for a
runtime map, `enrichWithRelatedMetadata(candidate, context, request)` for a detached
record view, or `getMetaWithRelatedMetadata(oid, context, request)` for a fresh root
read plus enrichment. These are Promise-returning opt-ins; `getMeta()` and other
services are not globally hydrated. The read context must carry the actual brand
and effective user; `audience: 'service'` additionally requires `serviceId` and
grants no additional privileges. See [Configuring Related Records](Configuring-Related-Records.md)
for declarations, safe statuses, budgets, adapter support and deployment inventory.

The development hook exports runnable examples from
`packages/redbox-hook-dev/src/config/related-record-examples.ts`:

```typescript
export const relatedPlanRequest = {
  relations: [{ relationId: 'primaryActivity' }, { relationId: 'activities' }],
};
// Existing EmailService.sendRecordNotification hook options:
options: {
  triggerCondition: '<%= false %>',
  relatedMetadata: relatedPlanRequest,
  to: 'related-plan@example.invalid',
  subject: 'Plan: {{record.metadata.title}} — {{record.relatedMetadata.primaryActivity.records.0.metadata.title}}',
  template: 'relatedPlanExample',
}
```

Email keeps its disabled early return. When enabled and opted in, it enriches once
before evaluating the trigger condition, recipients, subject and body. Both
`record` and `imports.record` use that same evaluation view; hook return and
success mutation semantics still use the original record. Required failure
prevents delivery; optional failure supplies status/empty records for templates
to handle. The example's condition is always false, even with mail enabled.
Clone options and mock delivery to exercise it safely.

The example's DOI trigger is `doiservice.publishDoiTrigger` with:

```typescript
options: {
  triggerCondition: '<%= false %>',
  profile: 'related-plan', event: 'draft',
  relatedMetadata: relatedPlanRequest,
}
```

Its v2 `related-plan` profile is also disabled. The profile maps a local title and
current activity titles/dates using existing binding kinds:

```typescript
publicationYear: {
  kind: 'jsonata',
  expression: '$substring(record.relatedMetadata.primaryActivity.records[0].metadata.startDate, 0, 4)',
},
titles: [
  { title: { kind: 'path', path: 'record.metadata.title' } },
  { sourcePath: 'relatedMetadata.activities.records',
    title: { kind: 'path', path: 'item.metadata.title' } },
],
dates: [{
  sourcePath: 'relatedMetadata.activities.records',
  date: { kind: 'path', path: 'item.metadata.startDate' },
  dateType: { kind: 'handlebars', template: 'Other' },
}],
```

V2 operation/trigger `relatedMetadata` requests resolve once against the supplied
candidate before binding/HTTP, using an effective `user`. Related inputs work in
path, Handlebars, JSONata and array mappings. Required failure prevents DataCite
HTTP; optional failures need mapping/validation fallbacks. Unconfigured legacy DOI
behavior remains; legacy use of the new related option is explicitly rejected.
The original mutable record remains the writeback target for intended DOI and
citation fields with normal persistence/CAS. `writeBack.extraFields` source paths
rooted at `relatedMetadata` are rejected as `doi-configuration-error`: this is not
a supported way to copy fresh inputs into canonical metadata. The example has
`creators: []`, deliberately relaxed creator validation and `example.invalid`
URLs; it is a mock-only illustration, not a production DataCite publication.

For PDF, pass the exported options to the existing operation:

```typescript
const relatedPlanPdf = {
  waitForRelatedData: true,
  readinessTimeout: 60000,
  readinessStrategy: 'networkIdle',
};
await PDFService.createPDF(oid, plan, relatedPlanPdf, user);
```

`waitForRelatedData` defaults false. When enabled it adds a wait **after** the
ordinary readiness strategy, until every marked `redbox-form` has
`data-rb-related-state="ready"`. Required-source `error` uses the existing PDF
failure/retry path; a missing marker or unsettled state times out using
`readinessTimeout`. Optional failures may render the configured empty/error
presentation and settle ready. Configure the existing authenticated PDF/token
setup and check the page principal can read sources. This is an operation example,
not a globally registered PDF hook; enabling it globally can break legacy pages
without a marker.

Validation operations can declare `relatedMetadata: relatedPlanRequest` in their
existing operation policy (`FormConfig.validationOperations`). Resolution uses the
transformed candidate's references and effective read authority. Custom validators
receive a detached frozen `context.relatedMetadata`; JSONata validators receive
`$relatedMetadata`. Existing `record`/`metadata` meanings stay unchanged and the
runtime map is not attached to `transformedCandidate`. Selected related validation
must complete even in shadow mode; required resolution failure blocks dependent
validation rather than skipping legacy rules. Operation groups/roles and normal
validation authorization continue to apply.

`relatedPlansByActivityDate` demonstrates `relatedRecordFilters` with
`rootRecordType: 'related-plan'`, `relationId: 'activities'` and `match: 'any'`.
It filters source ISO dates before authorized root count/pagination and sorts by
stored plan title. It has a separate 1,000-source materialization limit. Other
exports/jobs/dashboards must explicitly use helpers or remain on a documented
copy-based migration path.

These integrations do not make post-save effects transactional. A required-source
failure prevents the dependent mail/DOI call, but a root saved before a failing
post hook remains committed under existing partial-commit semantics. Inspect
results before retries. No automatic source-change hooks are installed. Follow
the [activation and rollback checklist](Configuring-Related-Records.md#activation-consumer-inventory-and-deployment-migration)
before retiring a deployment-specific copy writer.


### Storage adapter concurrency capability

A hook-provided storage adapter must explicitly declare the complete versioned
`recordConcurrency` capability before any record type can use strict concurrent
modification mode. Implement `getCapabilities()` using the version token
exported by `@researchdatabox/redbox-core`; an absent or unknown version is
treated as unsupported.

The adapter must implement native atomic active update/removal and conditional
tombstone update/removal, return the committed or removed revision/state, and
certify bounded non-application reasons. Supplied expected revisions are never
ignored. A driver throw or unrecognized result after dispatch remains
`unknown`; report the uncertain result for reconciliation.

Verify those guarantees against the adapter's real datastore dialect before
declaring capability. The bundled Mongo integration tests and
migration/deployment notes are documented in
`packages/sails-hook-redbox-storage-mongo/README.md`.


## Email template extension seam

Email hooks can continue overriding `buildFromTemplateAsync(id, data, response)` to provide display values. They must forward the same response object to `super`; the public wrapper carries trusted brand context through that object without changing the override signature. The complete asynchronous build result owns subject/body/format. See [Configuring Email Notifications](Configuring-Email-Notifications#brand-specific-persisted-overrides-stage-1) for precedence, service methods, failure codes, concurrency, legacy behavior and stage boundaries.
