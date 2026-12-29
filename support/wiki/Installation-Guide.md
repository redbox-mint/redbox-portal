# Installation Guide

V6 runs the owned Express 5 host (`app.express.cjs`) with Node 26.15.1 and
MongoDB 8+. Select an immutable, qualified application image and exact converted
hook artifacts. Internal-default promotion is not production release acceptance;
see the current [retirement task status](../specs/sails-retirement/tasks.md).

## Evaluation and development

Install Docker/Compose, use the repository's exact pins, and follow
[Development](Development-Guide.md). The checked-in
`support/development/docker-compose.yml` supplies the selected application and
providers. For a local build:

```sh
npm run compile:all
export REDBOX_SESSION_SECRET="$(openssl rand -hex 32)"
npm run dev:run:build
```

The image's CMD starts Express; do not override it with a framework lift command.
Use explicit deployment modules and real secrets as described in
[Configuration](Configuration-Guide.md). Serve the configured public URL/root
context through the approved reverse proxy and configure trusted proxies and
browser origins explicitly. Readiness is `/readyz`; liveness is `/healthz`.
Set `REDBOX_PORT` when selecting a nondefault container port; the image's native
readiness check uses that value (default 1500).

Document extraction on Linux requires `/usr/bin/prlimit` from `util-linux`.
The application image includes it. For manual installations, install it before
enabling document extraction so the parser can enforce its memory limit and
disable core dumps.

## Existing installation upgrade

Follow the complete [v6 upgrade/recovery runbook](../specs/sails-retirement/upgrade-recovery-v6.md)
and [operator/API-client changes](V6-Client-Compatibility.md). Stop every writer,
checkpoint all databases, sessions, queues, byte stores, configuration and exact
artifacts consistently, then prepare indexes with the installed application:

```sh
REDBOX_APPLICATION_CONFIG=/etc/redbox/application.cjs node app.express.cjs --maintenance=indexes:inspect
REDBOX_APPLICATION_CONFIG=/etc/redbox/application.cjs node app.express.cjs --maintenance=indexes:ensure
REDBOX_APPLICATION_CONFIG=/etc/redbox/application.cjs node app.express.cjs --initialize-only
```

Inspect exits 2 for required operator action and 1 for operational error. Ensure
never silently drops conflicting indexes. Review duplicate records and the
released-v5 nonunique OID index procedure in the runbook. MongoDB engine/FCV
upgrades are separate vendor-supported operations. Existing volumes never rerun
empty-volume init scripts.

Require a fresh login after cutover; retain unfinished transfer state for trusted
reconciliation. Mixed-version rolling operation and starting v5 against v6-written
state are unsupported. Recovery restores the complete quiescent checkpoint and
its matching image/hooks/configuration. Keep ingress closed until authentication,
brand permissions, reads/writes, providers and successful drain are verified.

Persistent primary objects, GridFS, branding fonts, staging and Companion temporary
files must outlive containers. Configure resource/stop limits for the deployment;
a failed drain remains a failed stop. See [maintenance](../specs/sails-retirement/maintenance-v6.md).

The [Docker example](../deployment-examples/docker/docker-compose.yml) requires
an immutable v6 `RBPORTAL_IMAGE`, canonical `REDBOX_PUBLIC_URL` and session secret.
Adapt its explicit `deployment.cjs` for the selected institution extensions,
authentication and disks. Start Mongo/Solr, then run
`docker compose run --rm redboxportal node app.express.cjs --maintenance=indexes:ensure`
before starting the portal. The [PM2 template](../ecosystem.template) likewise
selects `app.express.cjs`, an explicit configuration path and current environment
inputs; it requires the same qualified Node26 runtime and index preparation.

Prisma is the sole application persistence backend, including cache; GridFS bytes use the MongoDB driver. Remove retired backend selectors and Waterline settings before startup. See [persistence migration](Persistence-Migration.md) and [backup/recovery](Cache-Persistence-Recovery.md) alongside the v6 runbook.

For the standalone commands below, explicitly select an operational-only module with `--config /etc/redbox/indexes.cjs` and remove portal-only environment inputs. With portal configuration use the executable maintenance modes above.

### Versioned record rendition jobs

Before upgrading an existing Mongo database, stop portal and worker writers and run `npm run persistence:indexes -- --inspect` with the deployment datastore configuration. The `rendition-job` group inspects `recordrenditionjob` in the application database. Resolve duplicate brandId, oid, rendition and revision combinations and conflicting definitions before running `npm run persistence:indexes -- --ensure`. Preserve the published artifact and any outstanding reservations when reconciling versions. Repeat inspection before starting workers. Startup checks readiness without modifying rows or indexes.

The unique index uses ascending `{ brandId: 1, oid: 1, rendition: 1, revision: 1 }`. The ascending `{ leaseUntil: 1, rendition: 1 }` index requires `{ leaseUntil: { $exists: true } }` as its partial filter. Never configure TTL. The numeric millisecond deadline schedules retries and allows expired work to be reclaimed. Fresh volumes use the Mongo initialization script.

### Generation providers and model versions

Prepare the application database before upgrading, even when generation is disabled. The former Waterline models declared the following ascending indexes, but `migrate: safe` did not create them. Fresh volumes receive all five through the Mongo initialization script.

| Collection | Unique key | Supporting keys |
| --- | --- | --- |
| `generationmodelconnection` | `brandId, key` | `brandId, adapterId, enabled` |
| `generationmodeldeployment` | `brandId, key, version` | `brandId, key, status` and `brandId, connectionId` |

Stop portal and worker writers, back up the database and run `npm run persistence:indexes -- --inspect` with the deployment configuration. Review the `generation-model` reports for duplicate groups or conflicting index definitions. Keys must be lowercase ASCII slugs with single hyphens between words. Review any noncanonical keys before creating indexes. For duplicate providers, check secret references and every linked deployment. For duplicate versions, check published content hashes and profile and run references to each physical ID. Resolve conflicts explicitly with the data owner. Preserve referenced versions and credentials. Neither startup nor the index tool rewrites records or drops indexes.

Run `npm run persistence:indexes -- --ensure`, repeat inspection and restart only when all groups are ready. Startup checks the indexes without creating them.

#### Interrupted provider credential changes

Provider creation with a credential, key rotation, clearing and deletion hold an exclusive Mongo claim in `generationmodelconnection.deletionClaim`. A `credential:` prefix identifies a credential change. Claims never expire automatically. A failed external write may have taken effect even when the provider update failed. A disabled reservation protects the key until cleanup succeeds.

For a persistent conflict, stop all portal and worker writers and confirm no AppConfig operation is still in flight. Back up the affected data. Identify the provider by brand, key and physical ID. Check the intended authentication strategy, secret reference and deployment links. Reconcile the credential through the configured secret store without logging its value. Restore the credential expected by the saved provider before unlocking it. For an unfinished creation, verify the reserved key is cleared and the disabled reservation has no links before removing it. Match the exact ID, brand, claim and saved revision when releasing a claim or removing a reservation. If ownership or the external outcome is uncertain, leave the claim in place. Restart writers and retry the intended action only after reconciliation.

### Generation profiles and bindings

The `generation-profile` group checks these nine ascending application indexes even when generation is disabled. A fresh volume receives them through the Mongo initialization script. Existing installations may have only the default ID indexes.

| Collection | Unique keys | Supporting keys |
| --- | --- | --- |
| `generationprofile` | `brandId, key` and `brandId, nameLower` | `brandId, enabled` |
| `generationprofileversion` | `brandId, profileId, version` | `brandId, profileId, status` and `brandId, contentHash` |
| `generationbinding` | `brandId, key` | `brandId, sourceRecordType, enabled` and `brandId, targetRecordType, enabled` |

Stop portal and worker writers and back up Mongo. Run `npm run persistence:indexes -- --inspect`. Check duplicate key groups, index definitions, simple collation, lowercase ASCII slug keys, trimmed names and the corresponding lowercase names. Check the brand and exact lowercase ObjectId strings on profile, version, binding, model, knowledge and run links. Verify version numbers, publication status, definition hashes and both profile pointers with the data owner. Preserve historical IDs and explicit JSON nulls. Resolve conflicts offline before running `npm run persistence:indexes -- --ensure`, then inspect again. Equivalent indexes may retain their existing names. Startup checks readiness without creating indexes or reconciling rows. Do not mix old writers with this version. Waterline registrations remain for compatibility until #4982.

#### Interrupted profile changes

Standalone Mongo serializes profile writes using a non-expiring `generationprofile.mutationClaim`. A `publish:` prefix includes the deployment ID being reserved. Publication commits the immutable version before updating the live pointer. A failed pointer write can leave the previous version selected. Model retirement briefly claims the deployment with status `deleting` while checking current and reserved publications. A draft edit can temporarily retain its former model in `generationprofileversion.rollbackDeploymentId` until the replacement reference passes its check.

For a persistent conflict, stop all writers, confirm no operation remains in flight and back up the affected documents. Identify the owner by exact claim, physical ID and brand. Compare the intended change with the profile name, version status, hashes, publication audit, highest remaining version, both pointers and the referenced deployments. Review consuming bindings and historical runs before any deletion. Verify the old and new model references before resolving an incomplete edit. With data owner approval, complete or reverse the interrupted change offline, preserving published content and correcting only verified links. Remove temporary fields only by matching the exact owner and unchanged rows. If a deployment remains claimed, check its saved revision and all references before restoring its previous status or completing retirement. Leave uncertain outcomes locked for investigation. Inspect again before restarting writers.

### Generation runs and encrypted artifacts

The `generation-run` group requires eight application indexes, even when generation is disabled. Fresh Mongo volumes receive them at initialization. All keys below are ascending except where marked descending.

| Collection | Required indexes |
| --- | --- |
| `generationrun` | `brandId, status, createdAt` · `brandId, initiatedByUserId, createdAt (descending)` · `brandId, bindingId, createdAt (descending)` · `brandId, targetDescriptor.targetOid` · `brandId, profileVersionId` · `artifactExpiresAt` |
| `generationrunartifact` | Unique `brandId, runId` and TTL `expiresAtDate` with `expireAfterSeconds: 0` |

Stop all portal and worker writers and back up Mongo and the matching encryption key references. Run `npm run persistence:indexes -- --inspect`. Check simple collation, visibility, key order, options and duplicate groups. Equivalent visible indexes may keep legacy names. Resolve conflicts offline. Match each encrypted artifact to its exact brand and lowercase run ObjectId string. Preserve IDs, pinned versions and encrypted envelopes. Changing the brand or run ID breaks authenticated decryption. Never log decrypted content. Check the ISO deadlines against any existing BSON date companions **before** running `npm run persistence:indexes -- --ensure`. Mongo can delete expired BSON dates as soon as the TTL index exists, including while the portal is disabled. Never add TTL to durable runs. Inspect again and require all groups ready before restarting. Avoid mixed versions of writers.

Disabled startup only inspects these indexes. Enabled generation bootstrap resynchronizes BSON dates from the artifact ISO strings and purges encrypted artifacts without a convertible string deadline. It removes only ordinary ascending zero-second TTL indexes on `expiresAt` named `generation_artifact_expiry_ttl` or `expiresAt_1`. Grant the corresponding maintenance privileges. Native TTL removal is asynchronous. Operational deadlines still apply while documents await deletion.

Draft submissions, retries and document edits share a five-minute lease on the run. Before reading the encrypted input, the owner installs its token, deadline and increasing submission revision on the artifact. Mongo checks the token, lease deadline and ciphertext together when replacing input. Keep the revision counters on both documents when restoring a backup. Restore the pair from the same snapshot with writers stopped. Legacy pairs without either counter initialize on first use. After an interrupted cancellation, repeat the cancellation to complete revocation. Never reset the counters manually. A request that loses its lease must start again. After a process failure, allow the lease to expire before resubmitting while the artifact is valid. Expired submission leases no longer reserve retry capacity. An old pending retry with no lease stays protected until operational expiry. Do not manually clear an active token. If a crash happens after encryption but before queue acceptance, the next submission prepares a fresh input. A worker rejects missing or mismatched input digests before calling a provider. Investigate the run, attempt and queue job and start a fresh intent if needed. Do not change the digest to match unverified input.

Standalone Mongo writes are atomic per document. After interruption, compare the run status, attempt, queue job, artifact deadline and commit token and lease. Let active workers finish. Retry the same commit receipt after lease expiry while context remains valid. Verify the target, digest, field IDs and existing provenance before retrying. A committed receipt can be replayed to complete cleanup. Zero retention removes the artifact, otherwise only the re-encrypted candidate remains until the deadline measured from commit. Preserve the audit and do not reset attempts or release a live lease manually.

### Generation field provenance

The `generation-provenance` group checks three ascending indexes on the existing application collection `generationfieldprovenance` at startup, even with generation disabled. Fresh volumes include the unique `generation_provenance_run_field` on `brandId, runId, profileFieldId` and two ordinary lookups on `brandId, targetRecordOid` and `brandId, targetRecordOid, metadataPointer`.

Stop portal and worker writers, back up the collection with the runs and artifacts, and run `npm run persistence:indexes -- --inspect`. No provider credentials are needed. Older installations may have only the unique index. Equivalent visible indexes may retain their names. Resolve hidden or incompatible definitions, non-simple collation and duplicate groups offline with the data owner. Compare brand, run, field, target, pointer, hashes, evidence and original review before reconciling duplicates. Never discard a review to make the constraint pass. Run `npm run persistence:indexes -- --ensure` to add missing indexes, then inspect again before restarting. Startup and preparation do not rewrite receipts or drop indexes. Keep legacy writers stopped.

A partial receipt can already have a human review. Once the commit lease expires, retry with the original target, digest and applied and reviewed field sets while the candidate is still available. Retries preserve the first review and compare immutable fields against the encrypted candidate. If they disagree, retain the records for investigation. After commitment and artifact removal the original candidate cannot be reconstructed from the hashes. Review changes only the review status, reviewer and timestamps on the provenance row. It does not save record metadata.

### Generation knowledge

The `knowledge` group requires eight ascending indexes in the application database even when generation is disabled. New Mongo volumes receive them during initialization. Older deployments may have only the default ID indexes.

| Collection | Unique keys | Supporting keys |
| --- | --- | --- |
| `knowledgecollection` | `brandId, key` | |
| `knowledgecollectionversion` | `brandId, collectionId, version` and `brandId, collectionId, contentHash` | |
| `knowledgedocument` | `brandId, collectionVersionId, documentKey` | `brandId, collectionVersionId, ordinal` |
| `knowledgechunk` | `brandId, collectionVersionId, chunkKey` | `brandId, collectionVersionId, tags` and `brandId, collectionVersionId, documentId, ordinal` |

Stop portal and worker writers, back up Mongo and run `npm run persistence:indexes -- --inspect`. Review duplicate keys, conflicting indexes and collection keys outside the lowercase ASCII slug format. Check brand scope, exact lowercase ObjectId strings in links, published hashes, profile pins and evidence IDs with the data owner before resolving conflicts. Preserve referenced IDs. Run `npm run persistence:indexes -- --ensure` and inspect again before restarting. Startup checks readiness without repairing rows or creating indexes. Do not run legacy writers alongside the new publisher.

A draft hash covers the manifest and version number. A published hash covers the manifest and original document inputs. Retrieval strategy is outside the hash. Identical publication reuses an existing version only for the same strategy. A different strategy with the same content conflicts with the unique hash index. Do not remove that index to permit duplicates.

#### Interrupted knowledge publication

Standalone Mongo protects each draft with a non-expiring `knowledgecollectionversion.publicationClaim`. A `cleanup:` prefix indicates incomplete rollback. A draft with existing documents or chunks also blocks new content, even without a claim. Stop all writers, confirm no operations remain in flight and back up the affected rows. Verify the exact brand, collection, draft ID, status, hash and claim. Compare the original inputs and both child collections by brand and collectionVersionId. With data owner approval, archive and remove only verified incomplete draft children, chunks first. Verify both sets are empty before conditionally unsetting the exact claim on the unchanged draft. Leave uncertain rows and claims in place for investigation.

Never remove published children during recovery. If publication committed before the collection pointer was saved, replay the same version with the exact original inputs to repair the pointer. An ordinary replay cannot displace a newer publication or undo a later explicit bootstrap selection.

Restoring an earlier bootstrap file intentionally selects the original published version with the matching hash and tagged retrieval strategy. No duplicate version or draft is needed. Existing profiles keep their pinned evidence. Newly seeded profiles use the selected guidance. Bootstrap compares the previously observed pointer and selection ID before updating either. A competing change can cause a conflict even if the pointer returned to the same version. Review the active guidance and retry the intended bootstrap file after writers settle. Do not edit selection IDs manually. Retry matching draft creation to repair an interrupted latest-version pointer.
