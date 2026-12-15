import { createRequire as _createRequire } from "module";
const __require = _createRequire(import.meta.url);
import { metTriggerCondition } from '@researchdatabox/redbox-core/extensions/storage';
import { prismaModelRow } from '@researchdatabox/redbox-core/extensions/storage';
import { firstValueFrom, of } from 'rxjs';
import { mergeMap } from 'rxjs';
import { randomUUID } from 'crypto';
const luxon = __require("luxon");
var DateTime = luxon.DateTime;
const mongodb = __require("mongodb");
const stream = __require("node:stream");
import { Transform, transforms } from 'json2csv';
import { PersistenceError, registerPersistenceResource, persistenceReady, drainAcceptedPersistenceWork, writeGridFSStream, ownGridFSDownload, StorageServiceResponse, StorageMutationResponse, RBValidationError, DatastreamServiceResponse, Datastream, Attachment, RecordWriteConflict, assertRecordFieldPaths, INITIAL_RECORD_REVISION, RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION, isCanonicalSaveRequestId, isDeletedRecordLifecycleOperation, isDeletedRecordLifecycleOperationForState, isDeletedRecordLifecycleState, isRecordConcurrencyResolution, isRecordRevision, nextRecordRevision, normalizeAttachmentStagingFileId, TusStorageManagerDataStore, } from '@researchdatabox/redbox-core/extensions/storage';
import { ExportJSONTransformer } from '@researchdatabox/redbox-core/extensions/storage';
import { normalizeRecordRelations } from '@researchdatabox/redbox-core/extensions/storage';
import { RECORD_SCHEMA_REFERENCE_KEY_PATTERN } from './schemaConstants.js';
import { RECORD_SCHEMA_REFERENCE_QUERY_LIMIT_MAX, RECORD_SCHEMA_STORAGE_CODES, RecordSchemaPersistenceError, artifactContentIdentity, artifactModelFromDocument, isDuplicateKeyError, referenceContentIdentity, referenceModelFromDocument, validateRecordSchemaArtifactInput, validateRecordSchemaDigest, validateRecordSchemaReferenceInput, } from './recordSchemaCodec.js';
const { flatten } = transforms;
const UTF8_BOM = '\uFEFF';
const CSV_DANGEROUS_PREFIX = /^[=+\-@\t\r\n]/;
function sanitizeCsvCell(value) {
    if (typeof value === 'string' && CSV_DANGEROUS_PREFIX.test(value)) {
        return "'" + value;
    }
    if (Array.isArray(value)) {
        return value.map(sanitizeCsvCell);
    }
    if (value != null &&
        typeof value === 'object' &&
        (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
        return sanitizeCsvRecord(value);
    }
    return value;
}
function sanitizeCsvRecord(record) {
    const sanitized = {};
    for (const key of Object.keys(record)) {
        sanitized[key] = sanitizeCsvCell(record[key]);
    }
    return sanitized;
}
const _ = __require("lodash");
export { RECORD_SCHEMA_ARTIFACT_INDEXES, RECORD_SCHEMA_AUTHORIZATION_CURSOR_INDEX_KEY, RECORD_SCHEMA_AUTHORIZATION_CURSOR_INDEX_NAME, RECORD_SCHEMA_AUTHORIZATION_LOOKUP_MAX_TIME_MS, RECORD_SCHEMA_REFERENCE_INDEXES, indexKeysEqual, indexOptionsEqual, } from './schemaIndexes.js';
import { RECORD_SCHEMA_AUTHORIZATION_LOOKUP_MAX_TIME_MS } from './schemaIndexes.js';
import { prismaDatabase, mongoDatabase, prismaModelFilter, assertJsonValue, storageAuditFields, normalizePersistenceField, persistenceStringTimestamps, requirePersistenceIndex, prismaRecordSnapshot, } from '@researchdatabox/redbox-core/extensions/storage';
import { prismaSchemaDocuments } from './PrismaSchemaDocuments.js';
import { prismaRecordDocuments } from './PrismaRecordDocuments.js';
import { inspectPrismaStagedStorage } from './preflight.js';
function auditDocument(collection, payload) {
    const fields = storageAuditFields(collection);
    const input = { ...payload };
    const result = {};
    const now = persistenceStringTimestamps({}, false).createdAt;
    for (const [name, descriptor] of Object.entries(fields)) {
        if (name === 'id')
            continue;
        const type = Reflect.get(descriptor, 'type');
        const value = input[name] === undefined && ['createdAt', 'updatedAt', 'dateCreated'].includes(name) ? now : input[name];
        result[name] = normalizePersistenceField(value, { type }, false);
    }
    try {
        assertJsonValue(result);
    }
    catch {
        throw new PersistenceError('storage-validation', 'Audit fields require finite plain JSON values.');
    }
    return result;
}
const savesOf = (intent) => intent.pending !== true
    ? []
    : Array.isArray(intent.saves)
        ? intent.saves
        : ['ready', 'initialising'].includes(intent.readiness)
            ? [
                {
                    saveToken: intent.saveToken,
                    readiness: intent.readiness,
                    requestedAt: intent.requestedAt,
                    intents: intent.intents ?? [],
                },
            ]
            : [];
const derived = (intent, saves) => ({
    ...intent,
    saves,
    intents: _.uniqBy(saves.flatMap(save => save.intents ?? []), value => JSON.stringify(value)),
    readiness: saves.length === 0 ? 'abandoned' : saves.some(save => save.readiness === 'initialising') ? 'initialising' : 'ready',
    pending: saves.length > 0,
});
export class PrismaStorage {
    collaborators;
    gridFsBucket;
    recordCol;
    deletedRecordCol;
    recordIdentityCol;
    _requiredIndicesReady = false;
    binaryApp;
    logHeader = 'MongoStorageService::';
    binaryRegistered = false;
    binaryClosing = false;
    binaryActive = new Set();
    async prepareGridFs() {
        if (!this.binaryRegistered) {
            registerPersistenceResource(this.binaryApp, 'storage-gridfs', {
                quiesce: () => {
                    this.binaryClosing = true;
                },
                drain: async () => {
                    this.binaryClosing = true;
                    await drainAcceptedPersistenceWork(this.binaryApp);
                    while (this.binaryActive.size)
                        await Promise.allSettled(this.binaryActive);
                },
                close: async () => {
                    this.gridFsBucket = undefined;
                    this._requiredIndicesReady = false;
                    this.binaryRegistered = false;
                },
            });
            this.binaryRegistered = true;
            this.binaryClosing = false;
        }
        // The BSON 7 bucket must use its own driver Db, never the BSON 6 ORM manager.
        // Record metadata uses the selected document owner independently of bytes.
        this.gridFsBucket = new mongodb.GridFSBucket(await this.gridFsDatabase());
    }
    binaryOperation(operation) {
        if (this.binaryClosing && !persistenceReady(this.binaryApp))
            return Promise.reject(new Error('Storage byte owner is draining.'));
        return this.trackBinary(Promise.resolve().then(operation));
    }
    trackBinary(pending) {
        this.binaryActive.add(pending);
        void pending.then(() => this.binaryActive.delete(pending), () => this.binaryActive.delete(pending));
        return pending;
    }
    constructor(app, collaborators) {
        this.collaborators = collaborators;
        this.binaryApp = app;
    }
    getUuid() {
        return randomUUID().replace(/-/g, '');
    }
    getErrorMessage(err) {
        if (err instanceof Error) {
            const messageParts = [err.message];
            const causeMessage = err.cause instanceof Error ? err.cause.message : typeof err.cause === 'string' ? err.cause : undefined;
            if (causeMessage != null && causeMessage !== '' && causeMessage !== err.message) {
                messageParts.push(`Cause: ${causeMessage}`);
            }
            return messageParts.join('\n');
        }
        return String(err);
    }
    supportsAtomicMutation(collection) {
        return this._requiredIndicesReady && collection !== undefined;
    }
    getCapabilities() {
        return this._requiredIndicesReady && this.recordCol && this.deletedRecordCol && this.recordIdentityCol
            ? { recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION }
            : {};
    }
    createMutationResponse(oid, options) {
        const response = new StorageMutationResponse();
        response.oid = oid;
        if (isCanonicalSaveRequestId(options?.requestId))
            response.requestId = options.requestId;
        if (isRecordConcurrencyResolution(options?.resolution))
            response.resolution = options.resolution;
        return response;
    }
    notApplied(response, reason, message = 'Record mutation was not applied') {
        response.success = false;
        response.applicationState = 'not-applied';
        response.nonApplicationReason = reason;
        response.message = message;
        return response;
    }
    unknownMutation(response, message) {
        response.success = false;
        response.applicationState = 'unknown';
        response.message = message;
        return response;
    }
    expectedRevision(options, response) {
        const precondition = options?.precondition;
        if (!precondition)
            return undefined;
        const { expectedRevision, requireRevision } = precondition;
        if (typeof requireRevision !== 'boolean' ||
            (expectedRevision === undefined ? requireRevision : !isRecordRevision(expectedRevision))) {
            this.collaborators.log.error(`${this.logHeader} refusing a mutation for oid ${response.oid}: the supplied revision precondition is invalid`);
            this.notApplied(response, 'capability-unavailable', 'A valid record revision is required');
            return null;
        }
        return expectedRevision;
    }
    revisionSelector(expectedRevision) {
        if (expectedRevision === INITIAL_RECORD_REVISION) {
            // Atomic lazy compatibility for a legacy record that escaped the
            // single-lift migration. The winning $inc makes a second match fail.
            return { $or: [{ revision: INITIAL_RECORD_REVISION }, { revision: { $exists: false } }] };
        }
        if (expectedRevision !== undefined)
            return { revision: expectedRevision };
        // Tokenless compatibility: match anything that can still be advanced.
        return { $or: [{ revision: { $lt: Number.MAX_SAFE_INTEGER } }, { revision: { $exists: false } }] };
    }
    mutationSelector(identity, expectedRevision) {
        return { $and: [identity, this.revisionSelector(expectedRevision)] };
    }
    lifecycleMutationSelector(identity, expectedRevision, options) {
        const selector = this.mutationSelector(identity, expectedRevision);
        const predicates = selector.$and;
        if (options?.lifecycle?.expectedState) {
            predicates.push({ lifecycleState: options.lifecycle.expectedState });
        }
        if (options?.lifecycle?.operationId) {
            predicates.push({ 'lifecycleOperation.operationId': options.lifecycle.operationId });
        }
        return selector;
    }
    isDuplicateKeyError(error) {
        return Boolean(error && typeof error === 'object' && Number(error.code) === 11000);
    }
    isCertifiedCreateNonApplication(error) {
        if (error instanceof mongodb.MongoInvalidArgumentError)
            return true;
        if (!(error instanceof mongodb.MongoServerError) || error instanceof mongodb.MongoWriteConcernError) {
            return false;
        }
        const serverError = error;
        if (serverError.writeConcernError)
            return false;
        if (serverError.hasErrorLabel?.('RetryableWriteError'))
            return false;
        if (serverError.hasErrorLabel?.('UnknownTransactionCommitResult'))
            return false;
        return true;
    }
    storedIncarnationId(record) {
        const value = String(record?.incarnationId ?? '').trim();
        return isCanonicalSaveRequestId(value) ? value : undefined;
    }
    async ensureRecordIdentity(oid, source) {
        const identities = this.recordIdentityCol;
        if (typeof identities?.findOne !== 'function' || typeof identities?.insertOne !== 'function')
            return undefined;
        const existing = this.mutationDocument(await identities.findOne({ redboxOid: oid }));
        if (existing === undefined)
            return undefined;
        const existingId = this.storedIncarnationId(existing);
        if (existing !== null)
            return existingId;
        const incarnationId = this.storedIncarnationId(source) ?? randomUUID();
        try {
            await identities.insertOne({ redboxOid: oid, incarnationId, createdAt: new Date().toISOString() });
            return incarnationId;
        }
        catch (error) {
            if (!this.isDuplicateKeyError(error))
                return undefined;
            const winner = this.mutationDocument(await identities.findOne({ redboxOid: oid }));
            return winner === undefined ? undefined : this.storedIncarnationId(winner);
        }
    }
    async claimNewRecordIdentity(oid) {
        const identities = this.recordIdentityCol;
        if (typeof identities?.findOne !== 'function' ||
            typeof identities?.insertOne !== 'function' ||
            typeof identities?.deleteOne !== 'function')
            return undefined;
        const existingOwner = this.mutationDocument(await identities.findOne({ redboxOid: oid }));
        if (existingOwner === undefined)
            return undefined;
        if (existingOwner !== null)
            return { collision: true };
        // Legacy state may predate the ledger. Seed its owner before returning a
        // collision so a concurrent purge cannot make the OID reusable.
        const current = await this.readCurrentState(oid);
        if (!current)
            return undefined;
        const existingState = current.active ?? current.tombstone;
        if (existingState) {
            return (await this.ensureRecordIdentity(oid, existingState)) ? { collision: true } : undefined;
        }
        const incarnationId = randomUUID();
        try {
            await identities.insertOne({ redboxOid: oid, incarnationId, createdAt: new Date().toISOString() });
            return { incarnationId };
        }
        catch (error) {
            return this.isDuplicateKeyError(error) ? { collision: true } : undefined;
        }
    }
    async releaseUnusedRecordIdentity(oid, incarnationId) {
        const identities = this.recordIdentityCol;
        if (typeof identities?.deleteOne !== 'function')
            return;
        try {
            const current = await this.readCurrentState(oid);
            // Unobservable or still-owned state keeps the claim: a permanent row is
            // always safer than one released while something still refers to it.
            if (!current || current.active || current.tombstone)
                return;
            await identities.deleteOne({ redboxOid: oid, incarnationId });
        }
        catch {
            this.collaborators.log.error(`${this.logHeader} record_identity_reservation_release_failed`, {
                event: 'record_identity_reservation_release_failed',
                outcome: 'unknown',
            });
        }
    }
    mutationDocument(result) {
        if (result === null)
            return null;
        if (result === undefined)
            return undefined;
        if (typeof result !== 'object' || Array.isArray(result))
            return undefined;
        return result;
    }
    committed(response, document, kind, expectedRevision) {
        // A removal returns the pre-removal document, which may predate the
        // revision backfill; an update always returns the incremented value.
        const normalizedRevision = isRecordRevision(document.revision)
            ? document.revision
            : document.revision == null && kind === 'removed'
                ? INITIAL_RECORD_REVISION
                : undefined;
        if (normalizedRevision === undefined) {
            return this.unknownMutation(response, 'Storage returned an invalid committed revision');
        }
        const expectedCommittedRevision = expectedRevision === undefined
            ? undefined
            : kind === 'updated'
                ? nextRecordRevision(expectedRevision)
                : expectedRevision;
        if (expectedCommittedRevision !== undefined && normalizedRevision !== expectedCommittedRevision) {
            return this.unknownMutation(response, 'Storage returned an inconsistent committed revision');
        }
        const normalized = { ...document, revision: normalizedRevision };
        response.success = true;
        response.applicationState = 'applied';
        response.committedRevision = normalizedRevision;
        if (kind === 'removed')
            response.removedRecord = normalized;
        else
            response.committedRecord = normalized;
        return response;
    }
    brandIdOf(brand) {
        return String(brand?.id ?? '').trim();
    }
    activeIdentity(brand, oid) {
        const brandId = this.brandIdOf(brand);
        return brandId ? { redboxOid: oid, 'metaMetadata.brandId': brandId } : { redboxOid: oid };
    }
    tombstoneIdentity(brand, oid) {
        const brandId = this.brandIdOf(brand);
        // Tombstones written before the lifecycle wrapper existed only carry the
        // brand inside the embedded snapshot. A present wrapper brand remains
        // authoritative: an inconsistent snapshot must never widen brand scope.
        return brandId
            ? {
                redboxOid: oid,
                $or: [
                    { brandId },
                    {
                        $and: [{ brandId: { $exists: false } }, { 'deletedRecordMetadata.metaMetadata.brandId': brandId }],
                    },
                ],
            }
            : { redboxOid: oid };
    }
    static BRAND_ID_PATHS = [
        'brandId',
        'metaMetadata.brandId',
        'deletedRecordMetadata.metaMetadata.brandId',
    ];
    storedBrandId(record) {
        for (const path of PrismaStorage.BRAND_ID_PATHS) {
            const brandId = String(_.get(record, path, '') ?? '').trim();
            if (brandId)
                return brandId;
        }
        return '';
    }
    unsafeCandidateField(candidate) {
        return Object.keys(candidate).find(key => key.startsWith('$') || key.includes('.'));
    }
    async readCurrentState(oid) {
        const records = this.recordCol;
        const tombstones = this.deletedRecordCol;
        if (typeof records?.findOne !== 'function' || typeof tombstones?.findOne !== 'function') {
            return undefined;
        }
        const [activeResult, tombstoneResult] = await Promise.all([
            records.findOne({ redboxOid: oid }),
            tombstones.findOne({ redboxOid: oid }),
        ]);
        const active = this.mutationDocument(activeResult);
        const tombstone = this.mutationDocument(tombstoneResult);
        if (active === undefined || tombstone === undefined)
            return undefined;
        return { active, tombstone };
    }
    isRequestedBrand(record, requestedBrandId) {
        return record !== null && (!requestedBrandId || this.storedBrandId(record) === requestedBrandId);
    }
    async classifyActiveNoMatch(brand, oid, expectedRevision) {
        const current = await this.readCurrentState(oid);
        if (!current)
            return 'capability-unavailable';
        const requestedBrandId = this.brandIdOf(brand);
        if (current.active) {
            if (!this.isRequestedBrand(current.active, requestedBrandId))
                return 'brand-mismatch';
            // A tokenless selector matches every advanceable revision, so a
            // present in-brand record that still did not match cannot be advanced.
            return expectedRevision !== undefined ? 'stale-revision' : 'capability-unavailable';
        }
        if (this.isRequestedBrand(current.tombstone, requestedBrandId))
            return 'deleted';
        return 'not-found';
    }
    async classifyLifecycleTombstoneNoMatch(brand, oid, expectedRevision, options) {
        const current = await this.readCurrentState(oid);
        if (!current)
            return 'capability-unavailable';
        const requestedBrandId = this.brandIdOf(brand);
        if (current.tombstone) {
            if (!this.isRequestedBrand(current.tombstone, requestedBrandId))
                return 'brand-mismatch';
            const currentRevision = isRecordRevision(current.tombstone.revision)
                ? current.tombstone.revision
                : INITIAL_RECORD_REVISION;
            if (expectedRevision !== undefined && currentRevision !== expectedRevision)
                return 'stale-revision';
            if ((options?.lifecycle?.expectedState && current.tombstone.lifecycleState !== options.lifecycle.expectedState) ||
                (options?.lifecycle?.operationId &&
                    _.get(current.tombstone, 'lifecycleOperation.operationId') !== options.lifecycle.operationId)) {
                return 'lifecycle-conflict';
            }
            return 'capability-unavailable';
        }
        if (this.isRequestedBrand(current.active, requestedBrandId))
            return 'lifecycle-conflict';
        return 'not-found';
    }
    recordSchemaSuccess(data) {
        const response = new StorageServiceResponse();
        response.success = true;
        response.data = data;
        return response;
    }
    recordSchemaFailure(code, message, action, error) {
        const response = new StorageServiceResponse();
        response.success = false;
        response.message = message;
        response.details = { code };
        const errorType = error instanceof Error ? error.name : typeof error;
        this.collaborators.log.error(`${this.logHeader} ${action} failed (${code}; ${errorType})`);
        return response;
    }
    recordSchemaFailureFromError(action, error) {
        if (error instanceof RecordSchemaPersistenceError) {
            return this.recordSchemaFailure(error.code, error.message, action, error);
        }
        return this.recordSchemaFailure(RECORD_SCHEMA_STORAGE_CODES.STORAGE_FAILED, 'Record schema storage operation failed.', action, error);
    }
    throwRecordSchemaReadFailure(action, error) {
        if (error instanceof RecordSchemaPersistenceError) {
            throw error;
        }
        const errorType = error instanceof Error ? error.name : typeof error;
        this.collaborators.log.error(`${this.logHeader} ${action} failed (${errorType})`);
        throw new RecordSchemaPersistenceError(RECORD_SCHEMA_STORAGE_CODES.STORAGE_FAILED, 'Record schema storage read failed.');
    }
    recordSchemaReferenceDocument(reference, now) {
        const document = {
            referenceKey: reference.referenceKey,
            digest: reference.digest,
            kind: reference.kind,
            brand: reference.brand,
            portal: reference.portal,
            schemaKind: reference.schemaKind,
            recordType: reference.recordType,
            operation: reference.operation,
            createdAt: now,
            updatedAt: now,
        };
        if (reference.kind === 'save' || (reference.kind === 'grant' && reference.schemaKind === 'update')) {
            document.oid = reference.oid;
        }
        if (reference.kind === 'pin') {
            document.owner = reference.owner;
            document.purpose = reference.purpose;
            if (reference.expiresAt !== undefined) {
                document.expiresAt = reference.expiresAt;
            }
        }
        return document;
    }
    async existingArtifactMatches(existing, artifact) {
        return artifactContentIdentity(artifactModelFromDocument(existing)) === artifactContentIdentity(artifact);
    }
    async putRecordSchemaArtifact(artifact) {
        try {
            const validated = validateRecordSchemaArtifactInput(artifact);
            const collection = this.schemaArtifactRepository();
            const existing = await collection.findOne({ digest: validated.digest });
            if (existing) {
                if (await this.existingArtifactMatches(existing, validated)) {
                    return this.recordSchemaSuccess({ digest: validated.digest });
                }
                return this.recordSchemaFailure(RECORD_SCHEMA_STORAGE_CODES.DIGEST_COLLISION, 'Record schema artifact integrity check failed.', 'putRecordSchemaArtifact');
            }
            const now = new Date();
            try {
                await collection.insertOne({
                    digest: validated.digest,
                    document: validated.document,
                    contractFormat: validated.contractFormat,
                    completeness: validated.completeness,
                    byteLength: validated.byteLength,
                    createdAt: now,
                    updatedAt: now,
                });
            }
            catch (error) {
                if (!isDuplicateKeyError(error)) {
                    throw error;
                }
                const racedArtifact = await collection.findOne({ digest: validated.digest });
                if (!racedArtifact || !(await this.existingArtifactMatches(racedArtifact, validated))) {
                    return this.recordSchemaFailure(RECORD_SCHEMA_STORAGE_CODES.DIGEST_COLLISION, 'Record schema artifact integrity check failed.', 'putRecordSchemaArtifact', error);
                }
            }
            return this.recordSchemaSuccess({ digest: validated.digest });
        }
        catch (error) {
            return this.recordSchemaFailureFromError('putRecordSchemaArtifact', error);
        }
    }
    async getRecordSchemaArtifact(digest) {
        const validatedDigest = validateRecordSchemaDigest(digest);
        try {
            const document = await this.schemaArtifactRepository().findOne({ digest: validatedDigest });
            return document ? artifactModelFromDocument(document) : null;
        }
        catch (error) {
            const errorType = error instanceof Error ? error.name : typeof error;
            this.collaborators.log.error(`${this.logHeader} getRecordSchemaArtifact failed (${errorType})`);
            throw new RecordSchemaPersistenceError(RECORD_SCHEMA_STORAGE_CODES.STORAGE_FAILED, 'Record schema artifact read failed.');
        }
    }
    async listRecordSchemaArtifacts(query) {
        try {
            if (!query || typeof query !== 'object') {
                throw new RecordSchemaPersistenceError(RECORD_SCHEMA_STORAGE_CODES.INVALID_ARTIFACT, 'Record schema artifact query is required.');
            }
            const limit = this.recordSchemaQueryLimit(query.limit);
            const criteria = {};
            if (query.afterDigest !== undefined) {
                criteria.digest = { $gt: validateRecordSchemaDigest(query.afterDigest) };
            }
            const documents = await this.schemaArtifactRepository().list(criteria, {
                ...{ projection: { _id: 0, digest: 1, createdAt: 1 } },
                sort: { digest: 1 },
                limit: limit,
            });
            return documents.map(document => ({
                digest: validateRecordSchemaDigest(document.digest),
                createdAt: this.storedRecordSchemaDate(document.createdAt, 'artifact createdAt'),
            }));
        }
        catch (error) {
            return this.throwRecordSchemaReadFailure('listRecordSchemaArtifacts', error);
        }
    }
    async touchRecordSchemaArtifact(digest) {
        try {
            const validatedDigest = validateRecordSchemaDigest(digest);
            const result = await this.schemaArtifactRepository().updateOne({ digest: validatedDigest }, { $set: { lastAccessedAt: new Date() } });
            if (result.matchedCount !== 1) {
                return this.recordSchemaFailure(RECORD_SCHEMA_STORAGE_CODES.ARTIFACT_NOT_FOUND, 'Record schema artifact was not found.', 'touchRecordSchemaArtifact');
            }
            return this.recordSchemaSuccess({ digest: validatedDigest });
        }
        catch (error) {
            return this.recordSchemaFailureFromError('touchRecordSchemaArtifact', error);
        }
    }
    async storeRecordSchemaReference(reference, now) {
        const collection = this.schemaReferenceRepository();
        const existing = await collection.findOne({ referenceKey: reference.referenceKey });
        if (existing) {
            if (referenceContentIdentity(referenceModelFromDocument(existing)) !== referenceContentIdentity(reference)) {
                return this.recordSchemaFailure(RECORD_SCHEMA_STORAGE_CODES.REFERENCE_KEY_COLLISION, 'Record schema reference integrity check failed.', 'putRecordSchemaReference');
            }
            await collection.updateOne({ referenceKey: reference.referenceKey }, { $set: { updatedAt: now } });
            return this.recordSchemaSuccess({ referenceKey: reference.referenceKey });
        }
        try {
            await collection.insertOne(this.recordSchemaReferenceDocument(reference, now));
        }
        catch (error) {
            if (!isDuplicateKeyError(error)) {
                throw error;
            }
            const racedReference = await collection.findOne({ referenceKey: reference.referenceKey });
            if (!racedReference ||
                referenceContentIdentity(referenceModelFromDocument(racedReference)) !== referenceContentIdentity(reference)) {
                return this.recordSchemaFailure(RECORD_SCHEMA_STORAGE_CODES.REFERENCE_KEY_COLLISION, 'Record schema reference integrity check failed.', 'putRecordSchemaReference', error);
            }
            await collection.updateOne({ referenceKey: reference.referenceKey }, { $set: { updatedAt: now } });
        }
        return this.recordSchemaSuccess({ referenceKey: reference.referenceKey });
    }
    async putRecordSchemaReference(reference) {
        try {
            const validated = validateRecordSchemaReferenceInput(reference);
            const now = new Date();
            const artifactCriteria = { digest: validated.digest };
            const artifact = await this.schemaArtifactRepository().findOne(artifactCriteria, {
                projection: { _id: 1 },
            });
            if (!artifact) {
                return this.recordSchemaFailure(RECORD_SCHEMA_STORAGE_CODES.ARTIFACT_NOT_FOUND, 'Record schema reference target was not found.', 'putRecordSchemaReference');
            }
            const response = await this.storeRecordSchemaReference(validated, now);
            if (!response.success) {
                return response;
            }
            // Reference writes and retention deletion share this lock protocol.
            // A writer that raced with deletion removes its own temporary row and
            // fails, so no successful reference can become orphaned.
            const artifactAfterWrite = await this.schemaArtifactRepository().findOne({ digest: validated.digest }, { projection: { _id: 1 } });
            if (!artifactAfterWrite) {
                await this.schemaReferenceRepository().deleteOne({
                    referenceKey: validated.referenceKey,
                    digest: validated.digest,
                });
                return this.recordSchemaFailure(RECORD_SCHEMA_STORAGE_CODES.ARTIFACT_NOT_FOUND, 'Record schema reference target was not found.', 'putRecordSchemaReference');
            }
            return response;
        }
        catch (error) {
            return this.recordSchemaFailureFromError('putRecordSchemaReference', error);
        }
    }
    recordSchemaQueryString(value, field, maximumLength = 512) {
        if (typeof value !== 'string' || value.length === 0 || value !== value.trim() || value.length > maximumLength) {
            throw new RecordSchemaPersistenceError(RECORD_SCHEMA_STORAGE_CODES.INVALID_REFERENCE, `Record schema reference query ${field} is invalid.`);
        }
        return value;
    }
    recordSchemaQueryLimit(value) {
        if (typeof value !== 'number' ||
            !Number.isSafeInteger(value) ||
            value <= 0 ||
            value > RECORD_SCHEMA_REFERENCE_QUERY_LIMIT_MAX) {
            throw new RecordSchemaPersistenceError(RECORD_SCHEMA_STORAGE_CODES.INVALID_REFERENCE, `Record schema reference query limit must be between 1 and ${RECORD_SCHEMA_REFERENCE_QUERY_LIMIT_MAX}.`);
        }
        return value;
    }
    async findRecordSchemaGrantForAuthorization(query) {
        try {
            if (!query || typeof query !== 'object') {
                throw new RecordSchemaPersistenceError(RECORD_SCHEMA_STORAGE_CODES.INVALID_REFERENCE, 'Record schema authorization query is required.');
            }
            const schemaKind = query.schemaKind;
            if (schemaKind !== 'create' && schemaKind !== 'update') {
                throw new RecordSchemaPersistenceError(RECORD_SCHEMA_STORAGE_CODES.INVALID_REFERENCE, 'Record schema authorization query schemaKind is invalid.');
            }
            if (!Array.isArray(query.roleNames)) {
                throw new RecordSchemaPersistenceError(RECORD_SCHEMA_STORAGE_CODES.INVALID_REFERENCE, 'Record schema authorization query roleNames is invalid.');
            }
            const roleNames = [
                ...new Set(query.roleNames.map(role => this.recordSchemaQueryString(role, 'roleNames'))),
            ].sort();
            const criteria = {
                digest: validateRecordSchemaDigest(query.digest),
                kind: 'grant',
                brand: this.recordSchemaQueryString(query.brand, 'brand'),
                portal: this.recordSchemaQueryString(query.portal, 'portal'),
                schemaKind,
                recordType: this.recordSchemaQueryString(query.recordType, 'recordType'),
                operation: this.recordSchemaQueryString(query.operation, 'operation', 64),
            };
            if (query.afterReferenceKey !== undefined) {
                const afterReferenceKey = this.recordSchemaQueryString(query.afterReferenceKey, 'afterReferenceKey');
                if (!RECORD_SCHEMA_REFERENCE_KEY_PATTERN.test(afterReferenceKey)) {
                    throw new RecordSchemaPersistenceError(RECORD_SCHEMA_STORAGE_CODES.INVALID_REFERENCE, 'Record schema authorization query afterReferenceKey is invalid.');
                }
                criteria.referenceKey = { $gt: afterReferenceKey };
            }
            if (schemaKind === 'create') {
                const deadline = Date.now() + RECORD_SCHEMA_AUTHORIZATION_LOOKUP_MAX_TIME_MS;
                const grant = await this.schemaReferenceRepository().findOne(criteria, {
                    sort: { referenceKey: 1 },
                });
                if (Date.now() > deadline)
                    throw new PersistenceError('storage-read', 'Record schema authorization lookup is unavailable.');
                return grant ? referenceModelFromDocument(grant) : null;
            }
            const username = this.recordSchemaQueryString(query.username, 'username');
            const recordBrandId = this.recordSchemaQueryString(query.recordBrandId, 'recordBrandId');
            const editConditions = [{ 'authorization.edit': username }];
            if (roleNames.length > 0) {
                editConditions.push({ 'authorization.editRoles': { $in: roleNames } });
            }
            return await this.findAuthorizedSchemaGrant(criteria, recordBrandId, editConditions);
        }
        catch (error) {
            return this.throwRecordSchemaReadFailure('findRecordSchemaGrantForAuthorization', error);
        }
    }
    async listRecordSchemaReferences(query) {
        try {
            if (!query || typeof query !== 'object') {
                throw new RecordSchemaPersistenceError(RECORD_SCHEMA_STORAGE_CODES.INVALID_REFERENCE, 'Record schema reference query is required.');
            }
            const limit = this.recordSchemaQueryLimit(query.limit);
            const criteria = {};
            if (query.digest !== undefined) {
                criteria.digest = validateRecordSchemaDigest(query.digest);
            }
            if (query.kind !== undefined) {
                if (!['grant', 'save', 'pin'].includes(query.kind)) {
                    throw new RecordSchemaPersistenceError(RECORD_SCHEMA_STORAGE_CODES.INVALID_REFERENCE, 'Record schema reference query kind is invalid.');
                }
                criteria.kind = query.kind;
            }
            if (query.schemaKind !== undefined) {
                if (query.schemaKind !== 'create' && query.schemaKind !== 'update') {
                    throw new RecordSchemaPersistenceError(RECORD_SCHEMA_STORAGE_CODES.INVALID_REFERENCE, 'Record schema reference query schemaKind is invalid.');
                }
                criteria.schemaKind = query.schemaKind;
            }
            for (const [field, value] of [
                ['brand', query.brand],
                ['portal', query.portal],
                ['recordType', query.recordType],
                ['oid', query.oid],
                ['operation', query.operation],
                ['owner', query.owner],
            ]) {
                if (value !== undefined) {
                    criteria[field] = this.recordSchemaQueryString(value, field);
                }
            }
            if (query.includeExpiredPins !== undefined && typeof query.includeExpiredPins !== 'boolean') {
                throw new RecordSchemaPersistenceError(RECORD_SCHEMA_STORAGE_CODES.INVALID_REFERENCE, 'Record schema reference query includeExpiredPins must be boolean.');
            }
            if (query.includeExpiredPins !== true) {
                criteria.$and = [
                    {
                        $or: [{ kind: { $ne: 'pin' } }, { expiresAt: { $exists: false } }, { expiresAt: { $gt: new Date() } }],
                    },
                ];
            }
            if (query.afterReferenceKey !== undefined) {
                const afterReferenceKey = this.recordSchemaQueryString(query.afterReferenceKey, 'afterReferenceKey');
                if (!RECORD_SCHEMA_REFERENCE_KEY_PATTERN.test(afterReferenceKey)) {
                    throw new RecordSchemaPersistenceError(RECORD_SCHEMA_STORAGE_CODES.INVALID_REFERENCE, 'Record schema reference query afterReferenceKey is invalid.');
                }
                criteria.referenceKey = { $gt: afterReferenceKey };
            }
            const documents = await this.schemaReferenceRepository().list(criteria, {
                sort: { referenceKey: 1 },
                limit: limit,
            });
            return documents.map(referenceModelFromDocument);
        }
        catch (error) {
            return this.throwRecordSchemaReadFailure('listRecordSchemaReferences', error);
        }
    }
    storedRecordSchemaDate(value, field) {
        const date = value instanceof Date ? value : new Date(String(value ?? ''));
        if (Number.isNaN(date.getTime())) {
            throw new RecordSchemaPersistenceError(RECORD_SCHEMA_STORAGE_CODES.STORAGE_FAILED, `Stored record schema ${field} is invalid.`);
        }
        return date;
    }
    async create(_brand, record, _recordType, _user, options) {
        this.collaborators.log.verbose(`${this.logHeader} create() -> Begin`);
        // RecordsService may pre-assign the OID so attachment journal rows can
        // be prepared before the primary metadata commit. Preserve it when
        // supplied, while retaining the historical generated-OID behavior.
        record.redboxOid = record.redboxOid ?? this.getUuid();
        const response = this.createMutationResponse(String(record.redboxOid), options);
        const precondition = options?.precondition;
        // A create has no prior revision to compare, so a caller asserting one is
        // addressing a record that this call cannot be. An empty precondition is
        // accepted so callers can pass one normalized options object everywhere.
        if (precondition && (precondition.requireRevision || precondition.expectedRevision !== undefined)) {
            return this.notApplied(response, 'lifecycle-conflict', 'Record creation does not accept an existing revision');
        }
        const serverRecord = _.cloneDeep(record);
        // The storage boundary owns creation revision regardless of anything a
        // request candidate supplied.
        serverRecord.revision = INITIAL_RECORD_REVISION;
        serverRecord.recordVersion = 1;
        delete serverRecord.figshareSyncIntent;
        if (options?.figshareIntent) {
            const { saveToken, readiness, intents } = options.figshareIntent;
            const requestedAt = new Date().toISOString();
            serverRecord.figshareSyncIntent = {
                ...options.figshareIntent,
                generation: 1,
                pending: true,
                requestedAt,
                saves: [{ saveToken, readiness, requestedAt, intents }],
            };
        }
        _.unset(serverRecord, '_id');
        _.unset(serverRecord, 'id');
        _.unset(serverRecord, 'incarnationId');
        _.unset(serverRecord, 'lifecycleOperationId');
        const records = this.recordCol;
        if (typeof records?.insertOne !== 'function') {
            return this.notApplied(response, 'capability-unavailable', 'Atomic active record creation is unavailable');
        }
        let identity;
        try {
            identity = await this.claimNewRecordIdentity(String(record.redboxOid));
        }
        catch {
            return this.unknownMutation(response, 'Durable record identity ownership could not be confirmed');
        }
        if (!identity) {
            return this.notApplied(response, 'capability-unavailable', 'Durable record identity ownership is unavailable');
        }
        if ('collision' in identity) {
            return this.notApplied(response, 'lifecycle-conflict', 'The record OID already has a durable incarnation');
        }
        const now = new Date().toISOString();
        const claimedIncarnationId = identity.incarnationId;
        serverRecord.incarnationId = claimedIncarnationId;
        serverRecord.dateCreated = serverRecord.dateCreated ?? now;
        serverRecord.lastSaveDate = now;
        try {
            this.collaborators.log.verbose(`${this.logHeader} Saving to DB...`);
            await records.insertOne(serverRecord);
            this.committed(response, serverRecord, 'updated');
            this.collaborators.log.verbose(`${this.logHeader} Record created...`);
        }
        catch (err) {
            if (this.isDuplicateKeyError(err)) {
                // Another writer owns this OID's state, so its ledger row is correct.
                return this.notApplied(response, 'lifecycle-conflict', 'The record OID already exists');
            }
            this.collaborators.log.error(`${this.logHeader} record_create_outcome_unknown`, {
                event: 'record_create_outcome_unknown',
                error_type: err instanceof Error ? err.name : 'unknown',
            });
            let observed;
            try {
                observed = await this.readCurrentState(String(record.redboxOid));
            }
            catch {
                observed = undefined;
            }
            if (observed?.active && this.storedIncarnationId(observed.active) === claimedIncarnationId) {
                return this.committed(response, observed.active, 'updated');
            }
            // A dispatched/ambiguous failure may still materialize later, so only
            // a definitive driver rejection is eligible for compensating release.
            if (this.isCertifiedCreateNonApplication(err)) {
                await this.releaseUnusedRecordIdentity(String(record.redboxOid), claimedIncarnationId);
            }
            this.unknownMutation(response, 'Record creation could not be confirmed');
            return response;
        }
        this.collaborators.log.verbose(`${this.logHeader} create() -> End`);
        return response;
    }
    async updateMeta(brand, oid, record, user, options) {
        const response = this.createMutationResponse(oid, options);
        const expectedRevision = this.expectedRevision(options, response);
        if (expectedRevision === null)
            return response;
        if (expectedRevision === Number.MAX_SAFE_INTEGER) {
            return this.notApplied(response, 'capability-unavailable', 'The record revision cannot be advanced safely');
        }
        const collection = this.recordCol;
        if (!this.supportsAtomicMutation(collection)) {
            return this.notApplied(response, 'capability-unavailable', 'The storage adapter cannot perform an atomic record revision update');
        }
        const candidate = _.cloneDeep(record);
        // Identity, creation, and revision are owned by storage, never by the
        // candidate; lastSaveDate is reissued with the committing write.
        for (const field of [
            '_id',
            'id',
            'redboxOid',
            'revision',
            'recordVersion',
            'figshareSyncIntent',
            'incarnationId',
            'lifecycleOperationId',
            'dateCreated',
            'lastSaveDate',
        ]) {
            _.unset(candidate, field);
        }
        if (this.unsafeCandidateField(candidate) !== undefined) {
            this.collaborators.log.error(`${this.logHeader} refusing an update for oid ${oid}: unsupported candidate field name`);
            return this.notApplied(response, 'capability-unavailable', 'Record candidate contains an unsupported field');
        }
        const activeBrandId = this.brandIdOf(brand);
        const candidateSuppliesMetaMetadata = Object.prototype.hasOwnProperty.call(candidate, 'metaMetadata');
        const candidateBrandId = String(_.get(candidate, 'metaMetadata.brandId', '') ?? '').trim();
        if (activeBrandId && candidateSuppliesMetaMetadata && candidateBrandId !== activeBrandId) {
            return this.notApplied(response, 'brand-mismatch', 'Record was not found');
        }
        const selector = this.mutationSelector(this.activeIdentity(brand, oid), expectedRevision);
        if (options?.expectedVersion != null)
            selector.recordVersion = options.expectedVersion === 0 ? { $in: [0, null] } : options.expectedVersion;
        const result = await this.commitConditionalMutation({
            response,
            kind: 'updated',
            dispatch: () => this.commitRecordSave(collection, selector, candidate, options),
            classify: () => this.classifyActiveNoMatch(brand, oid, expectedRevision),
            expectedRevision,
            onDispatchError: _err => {
                this.collaborators.log.error(`${this.logHeader} updateMeta() failed for oid ${oid}.`);
            },
        });
        if (options?.expectedVersion != null && result.applicationState === 'not-applied')
            throw new RecordWriteConflict();
        return result;
    }
    async commitConditionalMutation(operation) {
        const { response, kind, dispatch, classify, expectedRevision, onDispatchError } = operation;
        let document;
        try {
            document = this.mutationDocument(await dispatch());
        }
        catch (err) {
            onDispatchError?.(err);
            return this.unknownMutation(response, this.getErrorMessage(err));
        }
        if (document === undefined) {
            return this.unknownMutation(response, 'Storage returned an unrecognized mutation result');
        }
        if (document !== null) {
            return this.committed(response, document, kind, expectedRevision);
        }
        try {
            return this.notApplied(response, await classify());
        }
        catch (_err) {
            this.collaborators.log.error(`${this.logHeader} could not classify a certified no-match for oid ${response.oid}.`);
            return this.notApplied(response, 'capability-unavailable');
        }
    }
    async removeActiveRecord(brand, oid, options) {
        const response = this.createMutationResponse(oid, options);
        const expectedRevision = this.expectedRevision(options, response);
        if (expectedRevision === null)
            return response;
        const collection = this.recordCol;
        if (!this.supportsAtomicMutation(collection)) {
            return this.notApplied(response, 'capability-unavailable', 'Atomic active record removal is unavailable');
        }
        let current;
        try {
            current = this.mutationDocument(await collection.findOne(this.mutationSelector(this.activeIdentity(brand, oid), expectedRevision)));
            if (current && !(await this.ensureRecordIdentity(oid, current))) {
                return this.notApplied(response, 'capability-unavailable', 'Durable record identity ownership is unavailable');
            }
        }
        catch (error) {
            return this.unknownMutation(response, this.getErrorMessage(error));
        }
        return this.commitConditionalMutation({
            response,
            kind: 'removed',
            dispatch: () => collection.findOneAndDelete(this.mutationSelector(this.activeIdentity(brand, oid), expectedRevision), {
                includeResultMetadata: false,
            }),
            classify: () => this.classifyActiveNoMatch(brand, oid, expectedRevision),
            expectedRevision,
        });
    }
    async createTombstone(brand, oid, record, options) {
        const response = this.createMutationResponse(oid, options);
        const expectedRevision = this.expectedRevision(options, response);
        if (expectedRevision === null)
            return response;
        if (expectedRevision === undefined || !isCanonicalSaveRequestId(options?.lifecycle?.operationId)) {
            return this.notApplied(response, 'capability-unavailable', 'Exact lifecycle intent ownership is required');
        }
        const collection = this.deletedRecordCol;
        if (!this.supportsAtomicMutation(collection) || typeof collection.insertOne !== 'function') {
            return this.notApplied(response, 'capability-unavailable', 'Atomic tombstone creation is unavailable');
        }
        const candidate = _.cloneDeep(record);
        for (const field of ['_id', 'id'])
            _.unset(candidate, field);
        const operation = candidate.lifecycleOperation;
        const targetRevision = nextRecordRevision(expectedRevision);
        const expectedState = options.lifecycle.expectedState;
        if (candidate.redboxOid !== oid ||
            candidate.revision !== targetRevision ||
            !isDeletedRecordLifecycleState(candidate.lifecycleState) ||
            !isDeletedRecordLifecycleOperation(operation) ||
            (expectedState !== 'delete-pending' && expectedState !== 'purge-pending') ||
            candidate.lifecycleState !== expectedState ||
            !isDeletedRecordLifecycleOperationForState(candidate.lifecycleState, operation.kind) ||
            operation.operationId !== options.lifecycle.operationId ||
            operation.sourceRevision !== expectedRevision ||
            operation.targetRevision !== targetRevision) {
            return this.notApplied(response, 'lifecycle-conflict', 'Tombstone lifecycle intent is invalid');
        }
        const requestedBrandId = this.brandIdOf(brand);
        const candidateBrandId = String(candidate.brandId ?? '').trim();
        const snapshotBrandId = String(_.get(candidate, 'deletedRecordMetadata.metaMetadata.brandId', '') ?? '').trim();
        if (requestedBrandId && (candidateBrandId !== requestedBrandId || snapshotBrandId !== requestedBrandId)) {
            return this.notApplied(response, 'brand-mismatch', 'Tombstone was not found');
        }
        if (!candidate.deletedRecordMetadata ||
            typeof candidate.deletedRecordMetadata !== 'object' ||
            Array.isArray(candidate.deletedRecordMetadata) ||
            _.get(candidate, 'deletedRecordMetadata.redboxOid') !== oid) {
            return this.notApplied(response, 'lifecycle-conflict', 'Tombstone record snapshot is invalid');
        }
        _.unset(candidate, 'deletedRecordMetadata.revision');
        let incarnationId;
        try {
            incarnationId = await this.ensureRecordIdentity(oid, candidate.deletedRecordMetadata);
        }
        catch (error) {
            return this.unknownMutation(response, this.getErrorMessage(error));
        }
        if (!incarnationId) {
            return this.notApplied(response, 'capability-unavailable', 'Durable record identity ownership is unavailable');
        }
        const suppliedIncarnationId = this.storedIncarnationId(candidate) ?? this.storedIncarnationId(candidate.deletedRecordMetadata);
        if (suppliedIncarnationId && suppliedIncarnationId !== incarnationId) {
            return this.notApplied(response, 'lifecycle-conflict', 'Tombstone incarnation identity diverged');
        }
        candidate.incarnationId = incarnationId;
        candidate.deletedRecordMetadata.incarnationId = incarnationId;
        try {
            await collection.insertOne(candidate);
            return this.committed(response, candidate, 'updated', expectedRevision);
        }
        catch (error) {
            if (!this.isDuplicateKeyError(error)) {
                return this.unknownMutation(response, this.getErrorMessage(error));
            }
            try {
                const existing = this.mutationDocument(await collection.findOne({ redboxOid: oid }));
                if (existing === undefined)
                    return this.unknownMutation(response, 'Tombstone ownership could not be observed');
                if (existing === null)
                    return this.notApplied(response, 'lifecycle-conflict');
                if (!this.isRequestedBrand(existing, requestedBrandId))
                    return this.notApplied(response, 'brand-mismatch');
                const existingOperation = existing.lifecycleOperation;
                if (!isRecordRevision(existing.revision) ||
                    existing.revision < targetRevision ||
                    !isDeletedRecordLifecycleState(existing.lifecycleState) ||
                    !isDeletedRecordLifecycleOperation(existingOperation) ||
                    !isDeletedRecordLifecycleOperationForState(existing.lifecycleState, existingOperation.kind) ||
                    existingOperation.operationId !== options.lifecycle.operationId ||
                    existingOperation.kind !== operation.kind) {
                    return this.notApplied(response, 'lifecycle-conflict');
                }
                return this.committed(response, existing, 'updated');
            }
            catch (readError) {
                return this.unknownMutation(response, this.getErrorMessage(readError));
            }
        }
    }
    async updateTombstone(brand, oid, record, options) {
        const response = this.createMutationResponse(oid, options);
        const expectedRevision = this.expectedRevision(options, response);
        if (expectedRevision === null)
            return response;
        if (expectedRevision === Number.MAX_SAFE_INTEGER) {
            return this.notApplied(response, 'capability-unavailable', 'The tombstone revision cannot be advanced safely');
        }
        const collection = this.deletedRecordCol;
        if (!this.supportsAtomicMutation(collection)) {
            return this.notApplied(response, 'capability-unavailable', 'Atomic tombstone update is unavailable');
        }
        if (expectedRevision === undefined || !options?.lifecycle?.expectedState) {
            return this.notApplied(response, 'capability-unavailable', 'Exact lifecycle state and revision are required');
        }
        const candidate = _.cloneDeep(record);
        for (const field of ['_id', 'id', 'redboxOid', 'revision', 'incarnationId', 'dateDeleted'])
            _.unset(candidate, field);
        if (this.unsafeCandidateField(candidate) !== undefined) {
            this.collaborators.log.error(`${this.logHeader} refusing a tombstone update for oid ${oid}: unsupported candidate field`);
            return this.notApplied(response, 'capability-unavailable', 'Tombstone candidate contains an unsupported field');
        }
        if (!isDeletedRecordLifecycleState(candidate.lifecycleState)) {
            return this.notApplied(response, 'lifecycle-conflict', 'Tombstone lifecycle state is invalid');
        }
        const operation = candidate.lifecycleOperation;
        if (!isDeletedRecordLifecycleOperation(operation) ||
            !isDeletedRecordLifecycleOperationForState(candidate.lifecycleState, operation.kind) ||
            operation.sourceRevision > expectedRevision ||
            operation.targetRevision !== nextRecordRevision(expectedRevision) ||
            (options.lifecycle.operationId !== undefined && operation.operationId !== options.lifecycle.operationId)) {
            return this.notApplied(response, 'lifecycle-conflict', 'Tombstone lifecycle operation is invalid');
        }
        if (candidate.deletedRecordMetadata !== undefined &&
            (candidate.deletedRecordMetadata === null ||
                typeof candidate.deletedRecordMetadata !== 'object' ||
                Array.isArray(candidate.deletedRecordMetadata))) {
            return this.notApplied(response, 'lifecycle-conflict', 'Tombstone record snapshot is invalid');
        }
        if (candidate.deletedRecordMetadata && typeof candidate.deletedRecordMetadata === 'object') {
            // The wrapper is the sole current lifecycle revision authority. Source
            // lineage lives in lifecycleOperation.sourceRevision.
            _.unset(candidate, 'deletedRecordMetadata.revision');
        }
        try {
            const current = this.mutationDocument(await collection.findOne(this.lifecycleMutationSelector(this.tombstoneIdentity(brand, oid), expectedRevision, options)));
            if (current) {
                const incarnationId = await this.ensureRecordIdentity(oid, current);
                if (!incarnationId) {
                    return this.notApplied(response, 'capability-unavailable', 'Durable record identity ownership is unavailable');
                }
                if (candidate.deletedRecordMetadata && typeof candidate.deletedRecordMetadata === 'object') {
                    candidate.deletedRecordMetadata.incarnationId = incarnationId;
                }
            }
        }
        catch (error) {
            return this.unknownMutation(response, this.getErrorMessage(error));
        }
        const activeBrandId = this.brandIdOf(brand);
        const candidateBrandId = String(candidate.brandId ?? '').trim();
        const candidateSuppliesBrandId = Object.prototype.hasOwnProperty.call(candidate, 'brandId');
        const candidateSuppliesSnapshot = Object.prototype.hasOwnProperty.call(candidate, 'deletedRecordMetadata');
        const candidateSnapshotBrandId = String(_.get(candidate, 'deletedRecordMetadata.metaMetadata.brandId', '') ?? '').trim();
        if (activeBrandId &&
            ((candidateSuppliesBrandId && candidateBrandId !== activeBrandId) ||
                (candidateSuppliesSnapshot && candidateSnapshotBrandId !== activeBrandId))) {
            return this.notApplied(response, 'brand-mismatch', 'Tombstone was not found');
        }
        return this.commitConditionalMutation({
            response,
            kind: 'updated',
            dispatch: () => collection.findOneAndUpdate(this.lifecycleMutationSelector(this.tombstoneIdentity(brand, oid), expectedRevision, options), { $set: candidate, $inc: { revision: 1 } }, { returnDocument: 'after', includeResultMetadata: false }),
            classify: () => this.classifyLifecycleTombstoneNoMatch(brand, oid, expectedRevision, options),
            expectedRevision,
        });
    }
    async removeTombstone(brand, oid, options) {
        const response = this.createMutationResponse(oid, options);
        const expectedRevision = this.expectedRevision(options, response);
        if (expectedRevision === null)
            return response;
        if (expectedRevision === undefined ||
            !options?.lifecycle?.expectedState ||
            !isCanonicalSaveRequestId(options.lifecycle.operationId)) {
            return this.notApplied(response, 'capability-unavailable', 'Exact lifecycle removal ownership is required');
        }
        const collection = this.deletedRecordCol;
        if (!this.supportsAtomicMutation(collection)) {
            return this.notApplied(response, 'capability-unavailable', 'Atomic tombstone removal is unavailable');
        }
        try {
            const current = this.mutationDocument(await collection.findOne(this.lifecycleMutationSelector(this.tombstoneIdentity(brand, oid), expectedRevision, options)));
            if (current && !(await this.ensureRecordIdentity(oid, current))) {
                return this.notApplied(response, 'capability-unavailable', 'Durable record identity ownership is unavailable');
            }
        }
        catch (error) {
            return this.unknownMutation(response, this.getErrorMessage(error));
        }
        return this.commitConditionalMutation({
            response,
            kind: 'removed',
            dispatch: () => collection.findOneAndDelete(this.lifecycleMutationSelector(this.tombstoneIdentity(brand, oid), expectedRevision, options), { includeResultMetadata: false }),
            classify: () => this.classifyLifecycleTombstoneNoMatch(brand, oid, expectedRevision, options),
            expectedRevision,
        });
    }
    async createActiveRecordFromTombstone(brand, oid, record, options) {
        const response = this.createMutationResponse(oid, options);
        const expectedRevision = this.expectedRevision(options, response);
        const operationId = options?.lifecycle?.operationId;
        if (expectedRevision === null ||
            expectedRevision === undefined ||
            !isCanonicalSaveRequestId(operationId) ||
            (options?.lifecycle?.expectedState !== 'restore-pending' &&
                options?.lifecycle?.expectedState !== 'recovery-required')) {
            return this.notApplied(response, 'capability-unavailable', 'Exact restore ownership is required');
        }
        const records = this.recordCol;
        const tombstones = this.deletedRecordCol;
        if (!this.supportsAtomicMutation(records) ||
            !this.supportsAtomicMutation(tombstones) ||
            typeof records.insertOne !== 'function') {
            return this.notApplied(response, 'capability-unavailable', 'Atomic restore creation is unavailable');
        }
        let claimed;
        try {
            claimed = this.mutationDocument(await tombstones.findOne(this.lifecycleMutationSelector(this.tombstoneIdentity(brand, oid), expectedRevision, options)));
        }
        catch (error) {
            return this.unknownMutation(response, this.getErrorMessage(error));
        }
        if (claimed === undefined)
            return this.unknownMutation(response, 'Restore ownership could not be observed');
        if (claimed === null) {
            const reason = await this.classifyLifecycleTombstoneNoMatch(brand, oid, expectedRevision, options).catch(() => 'capability-unavailable');
            return this.notApplied(response, reason);
        }
        const targetRevision = nextRecordRevision(expectedRevision);
        const claimedOperation = claimed.lifecycleOperation;
        const claimedSnapshot = claimed.deletedRecordMetadata;
        if (!isDeletedRecordLifecycleState(claimed.lifecycleState) ||
            !isDeletedRecordLifecycleOperation(claimedOperation) ||
            !isDeletedRecordLifecycleOperationForState(claimed.lifecycleState, claimedOperation.kind) ||
            claimedOperation.kind !== 'restore' ||
            claimedOperation.operationId !== operationId ||
            claimedOperation.targetRevision !== expectedRevision ||
            !claimedSnapshot ||
            typeof claimedSnapshot !== 'object' ||
            Array.isArray(claimedSnapshot)) {
            return this.notApplied(response, 'lifecycle-conflict', 'Claimed restore state is invalid');
        }
        let incarnationId;
        try {
            incarnationId = await this.ensureRecordIdentity(oid, claimed);
        }
        catch (error) {
            return this.unknownMutation(response, this.getErrorMessage(error));
        }
        if (!incarnationId) {
            return this.notApplied(response, 'capability-unavailable', 'Durable record identity ownership is unavailable');
        }
        const claimedIncarnationId = this.storedIncarnationId(claimed) ?? this.storedIncarnationId(claimedSnapshot);
        if (claimedIncarnationId && claimedIncarnationId !== incarnationId) {
            return this.notApplied(response, 'lifecycle-conflict', 'Restore incarnation identity diverged');
        }
        const restoredInput = _.cloneDeep(record);
        const restored = _.cloneDeep(claimedSnapshot);
        for (const field of ['_id', 'id', 'revision', 'incarnationId', 'lifecycleOperationId', 'lastSaveDate']) {
            _.unset(restored, field);
        }
        const requestedBrandId = this.brandIdOf(brand);
        if (restoredInput.redboxOid !== oid ||
            restored.redboxOid !== oid ||
            (requestedBrandId &&
                (String(_.get(restoredInput, 'metaMetadata.brandId', '') ?? '').trim() !== requestedBrandId ||
                    String(_.get(restored, 'metaMetadata.brandId', '') ?? '').trim() !== requestedBrandId))) {
            return this.notApplied(response, 'brand-mismatch', 'Record was not found');
        }
        if (this.unsafeCandidateField(restored) !== undefined) {
            return this.notApplied(response, 'lifecycle-conflict', 'Restored record contains an unsupported field');
        }
        const candidate = {
            ...restored,
            redboxOid: oid,
            revision: targetRevision,
            incarnationId,
            lifecycleOperationId: operationId,
            lastSaveDate: new Date().toISOString(),
        };
        try {
            await records.insertOne(candidate);
            return this.committed(response, candidate, 'updated', expectedRevision);
        }
        catch (error) {
            if (!this.isDuplicateKeyError(error)) {
                return this.unknownMutation(response, this.getErrorMessage(error));
            }
            try {
                const existing = this.mutationDocument(await records.findOne({ redboxOid: oid }));
                if (existing === undefined)
                    return this.unknownMutation(response, 'Restored active state could not be observed');
                if (existing === null)
                    return this.notApplied(response, 'lifecycle-conflict');
                if (!this.isRequestedBrand(existing, requestedBrandId))
                    return this.notApplied(response, 'brand-mismatch');
                if (existing.lifecycleOperationId !== operationId ||
                    !isRecordRevision(existing.revision) ||
                    existing.revision < targetRevision) {
                    return this.notApplied(response, 'lifecycle-conflict');
                }
                return this.committed(response, existing, 'updated');
            }
            catch (readError) {
                return this.unknownMutation(response, this.getErrorMessage(readError));
            }
        }
    }
    async getTombstone(brand, oid) {
        if (!oid.trim())
            throw new Error(`${this.logHeader} getTombstone() -> refusing to search using an empty OID`);
        const collection = this.deletedRecordCol;
        if (typeof collection?.findOne !== 'function')
            throw new Error('Tombstone reads are unavailable');
        const result = this.mutationDocument(await collection.findOne(this.tombstoneIdentity(brand, oid)));
        if (result === undefined)
            throw new Error('Storage returned an unrecognized tombstone result');
        return result;
    }
    async getLifecycleTombstones(states, limit = 100) {
        const normalizedStates = states.filter(isDeletedRecordLifecycleState);
        if (normalizedStates.length === 0)
            return [];
        const collection = this.deletedRecordCol;
        if (!collection)
            throw new Error('Lifecycle recovery scans are unavailable');
        const boundedLimit = Math.max(1, Math.min(Number.isSafeInteger(limit) ? limit : 100, 1000));
        return (await collection.list({ lifecycleState: { $in: normalizedStates } }, { limit: boundedLimit }));
    }
    async scanFigshareRecords(afterOid, limit) {
        return this.recordCol.list({ redboxOid: { $gt: afterOid } }, { sort: { redboxOid: 1 }, limit: limit });
    }
    async findFigshareArticleRecords(path, articleId) {
        assertRecordFieldPaths({ [path]: articleId }, [path]);
        return this.recordCol.list({ [path]: { $in: [articleId, Number(articleId)] } });
    }
    async setRecordFields(oid, fields, expectedVersion, allowedPaths) {
        assertRecordFieldPaths(fields, allowedPaths);
        const result = await this.recordCol.findOneAndUpdate({
            ...this.mutationSelector({ redboxOid: oid }, undefined),
            recordVersion: expectedVersion === 0 ? { $in: [0, null] } : expectedVersion,
        }, {
            $set: { ...fields, lastSaveDate: new Date().toISOString() },
            $inc: { recordVersion: 1, revision: 1 },
        }, { returnDocument: 'after', includeResultMetadata: false });
        return { updated: result != null, recordVersion: result?.recordVersion };
    }
    async pendingFigshareIntents(limit, afterOid = '') {
        return this.recordCol.list({
            redboxOid: { $gt: afterOid },
            'figshareSyncIntent.pending': true,
            'figshareSyncIntent.readiness': 'ready',
        }, { sort: { redboxOid: 1 }, limit: limit });
    }
    async acknowledgeFigshareIntent(oid, generation) {
        const result = await this.recordCol.updateOne({ redboxOid: oid, 'figshareSyncIntent.generation': generation, 'figshareSyncIntent.readiness': 'ready' }, { $set: { 'figshareSyncIntent.pending': false } });
        return result.matchedCount === 1;
    }
    async createBatch(type, data, harvestIdFldName) {
        const response = new StorageMutationResponse();
        let notAppliedCount = 0;
        let unknownCount = 0;
        for (const [rowIndex, dataItem] of data.entries()) {
            dataItem.harvestId = _.get(dataItem, harvestIdFldName, '');
            _.set(dataItem, 'metaMetadata.type', type);
            try {
                const rowResponse = await this.create(null, dataItem, null, null);
                if (rowResponse.applicationState === 'applied' && rowResponse.success === true) {
                    continue;
                }
                if (rowResponse.applicationState === 'not-applied') {
                    notAppliedCount += 1;
                    this.collaborators.log.error(`${this.logHeader} createBatch row was not applied`, {
                        event: 'record_batch_create_row_not_applied',
                        row_index: rowIndex,
                    });
                    continue;
                }
                unknownCount += 1;
                this.collaborators.log.error(`${this.logHeader} createBatch row outcome is unknown`, {
                    event: 'record_batch_create_row_unknown',
                    row_index: rowIndex,
                });
            }
            catch {
                unknownCount += 1;
                this.collaborators.log.error(`${this.logHeader} createBatch row outcome is unknown`, {
                    event: 'record_batch_create_row_unknown',
                    row_index: rowIndex,
                });
            }
        }
        response.success = notAppliedCount === 0 && unknownCount === 0;
        response.applicationState = unknownCount > 0 ? 'unknown' : notAppliedCount > 0 ? 'not-applied' : 'applied';
        response.message = response.success
            ? ''
            : `Batch create incomplete (${notAppliedCount} not applied, ${unknownCount} unknown).`;
        return response;
    }
    async provideUserAccessAndRemovePendingAccess(oid, _userid, _pendingValue) {
        return this.notApplied(this.createMutationResponse(oid), 'capability-unavailable', 'Permission rewrites require the authoritative RecordsService mutation pipeline');
    }
    async getRelatedRecords(oid, brand, options = {}) {
        const mappingContext = await this.walkRelatedRecords(String(oid ?? ''), brand, options);
        return {
            rootOid: mappingContext.rootOid,
            edges: mappingContext.edges,
            relatedObjects: mappingContext.relatedObjects,
            omittedByAccess: mappingContext.omittedByAccess,
        };
    }
    async walkRelatedRecords(oid, brand, options, recordTypeName = null, mappingContext = null, currentDepth = 0) {
        const normalizedOid = String(oid ?? '').trim();
        if (!normalizedOid) {
            throw new Error('Record oid is required to load related records.');
        }
        const record = (await this.getMeta(normalizedOid));
        const currentRecordTypeName = String(recordTypeName ?? _.get(record, 'metaMetadata.type', '')).trim();
        const maxDepth = typeof options.depth === 'number' && options.depth >= 0 ? options.depth : Number.POSITIVE_INFINITY;
        const includeRecordTypes = new Set((options.includeRecordTypes ?? []).map(value => String(value ?? '').trim()).filter(Boolean));
        const includeRelationIds = new Set((options.includeRelationIds ?? []).map(value => String(value ?? '').trim()).filter(Boolean));
        if (_.isEmpty(mappingContext)) {
            mappingContext = {
                rootOid: normalizedOid,
                processedRelationships: [],
                relatedObjects: {},
                edges: [],
                omittedByAccess: {},
                visitedTraversalKeys: new Set(),
                visitedEdgeKeys: new Set(),
                visitedRelatedObjectKeys: new Set(),
            };
        }
        this.addRelatedObject(mappingContext, currentRecordTypeName, record);
        if (!_.includes(mappingContext.processedRelationships, currentRecordTypeName)) {
            mappingContext.processedRelationships.push(currentRecordTypeName);
        }
        if (currentDepth >= maxDepth) {
            return mappingContext;
        }
        const recordType = await firstValueFrom(this.collaborators.recordTypes.get(brand, currentRecordTypeName));
        const relatedTo = normalizeRecordRelations(currentRecordTypeName, _.get(recordType, 'relatedTo', []));
        if (_.isEmpty(relatedTo)) {
            this.collaborators.log.verbose(`${this.logHeader} RecordType has no relationships: ${currentRecordTypeName}`);
            return mappingContext;
        }
        for (const relationship of relatedTo) {
            if (includeRelationIds.size > 0 && !includeRelationIds.has(relationship.id)) {
                continue;
            }
            if (includeRecordTypes.size > 0 && !includeRecordTypes.has(relationship.recordType)) {
                continue;
            }
            const traversalKey = `${normalizedOid}::${relationship.id}`;
            if (mappingContext.visitedTraversalKeys.has(traversalKey)) {
                continue;
            }
            mappingContext.visitedTraversalKeys.add(traversalKey);
            this.collaborators.log.verbose(`${this.logHeader} Processing relationship:`);
            this.collaborators.log.verbose(JSON.stringify(relationship));
            const localValues = this.extractRelationshipLocalValues(record, relationship);
            if (_.isEmpty(localValues)) {
                continue;
            }
            const criteria = this.buildRelationshipCriteria(relationship, localValues);
            this.collaborators.log.verbose(`${this.logHeader} Finding related records criteria:`);
            this.collaborators.log.verbose(JSON.stringify(criteria));
            const relatedRecords = await this.findRelatedRecords(relationship, criteria);
            this.collaborators.log.verbose(`${this.logHeader} Got related records:`);
            this.collaborators.log.verbose(JSON.stringify(relatedRecords));
            for (const relatedRecord of relatedRecords) {
                const edge = this.buildRelationshipEdge(relationship, currentRecordTypeName, normalizedOid, relatedRecord);
                if (_.isNil(edge)) {
                    continue;
                }
                const relatedRecordOid = edge.relatedRecordOid;
                this.addRelatedObject(mappingContext, relationship.recordType, relatedRecord);
                if (!_.includes(mappingContext.processedRelationships, relationship.recordType)) {
                    mappingContext.processedRelationships.push(relationship.recordType);
                }
                const edgeKey = `${relationship.id}::${edge.sourceOid}::${edge.targetOid}`;
                if (!mappingContext.visitedEdgeKeys.has(edgeKey)) {
                    mappingContext.visitedEdgeKeys.add(edgeKey);
                    mappingContext.edges.push({
                        relationId: relationship.id,
                        label: relationship.label,
                        sourceOid: edge.sourceOid,
                        targetOid: edge.targetOid,
                        targetRecordType: edge.targetRecordType,
                    });
                }
                mappingContext = await this.walkRelatedRecords(relatedRecordOid, brand, options, null, mappingContext, currentDepth + 1);
            }
        }
        return mappingContext;
    }
    addRelatedObject(mappingContext, recordTypeName, record) {
        const normalizedRecordTypeName = String(recordTypeName ?? '').trim();
        const recordOid = String(record.redboxOid ?? '').trim();
        if (!normalizedRecordTypeName || !recordOid) {
            return;
        }
        const relatedObjectKey = `${normalizedRecordTypeName}::${recordOid}`;
        if (mappingContext.visitedRelatedObjectKeys.has(relatedObjectKey)) {
            return;
        }
        mappingContext.visitedRelatedObjectKeys.add(relatedObjectKey);
        if (_.isEmpty(mappingContext.relatedObjects[normalizedRecordTypeName])) {
            mappingContext.relatedObjects[normalizedRecordTypeName] = [];
        }
        mappingContext.relatedObjects[normalizedRecordTypeName].push(record);
    }
    extractRelationshipLocalValues(record, relationship) {
        const rawValue = _.get(record, relationship.localField, relationship.localField === 'redboxOid' ? record.redboxOid : undefined);
        const values = Array.isArray(rawValue) ? rawValue : [rawValue];
        return values.map(value => String(value ?? '').trim()).filter(value => value !== '');
    }
    buildRelationshipCriteria(relationship, localValues) {
        const criteria = {
            'metaMetadata.type': relationship.recordType,
        };
        criteria[relationship.foreignField] = localValues.length === 1 ? localValues[0] : { $in: localValues };
        return criteria;
    }
    buildRelationshipEdge(relationship, currentRecordTypeName, currentOid, relatedRecord) {
        const relatedRecordOid = String(_.get(relatedRecord, 'redboxOid', '')).trim();
        if (!relatedRecordOid) {
            return undefined;
        }
        if (relationship.direction === 'inbound') {
            return {
                relatedRecordOid,
                sourceOid: relatedRecordOid,
                targetOid: currentOid,
                targetRecordType: currentRecordTypeName,
            };
        }
        return {
            relatedRecordOid,
            sourceOid: currentOid,
            targetOid: relatedRecordOid,
            targetRecordType: relationship.recordType,
        };
    }
    async delete(oid, _permanentlyDelete = false, options) {
        return this.notApplied(this.createMutationResponse(oid, options), 'capability-unavailable', 'Record deletion requires staged lifecycle orchestration');
    }
    metTriggerCondition(oid, record, options) {
        return metTriggerCondition(oid, record, options);
    }
    async updateNotificationLog(oid, record, options) {
        if (this.metTriggerCondition(oid, record, options) == 'true') {
            if (_.get(options, 'saveRecord', false)) {
                return this.notApplied(this.createMutationResponse(oid), 'capability-unavailable', 'Notification writes require the authoritative RecordsService mutation pipeline');
            }
            this.collaborators.log.verbose(`${this.logHeader} Updating notification log for oid: ${oid}`);
            const logName = _.get(options, 'logName', null);
            if (logName) {
                let log = _.get(record, logName, null);
                const entry = { date: DateTime.now().toFormat("yyyy-LL-dd'T'HH:mm:ss") };
                if (log) {
                    log.push(entry);
                }
                else {
                    log = [entry];
                }
                _.set(record, logName, log);
            }
            const updateFlagName = _.get(options, 'flagName', null);
            if (updateFlagName) {
                _.set(record, updateFlagName, _.get(options, 'flagVal', null));
            }
            this.collaborators.log.verbose(`======== Notification log updates =========`);
            this.collaborators.log.verbose(JSON.stringify(record));
            this.collaborators.log.verbose(`======== End update =========`);
        }
        else {
            this.collaborators.log.verbose(`Notification log name: '${options.name}', for oid: ${oid}, not running, condition not met: ${options.triggerCondition}`);
            this.collaborators.log.verbose(JSON.stringify(record));
        }
        return record;
    }
    getSortDirection(direction) {
        if (typeof direction === 'number' || typeof direction === 'string') {
            switch (String(direction).toLowerCase()) {
                case '1':
                case 'asc':
                case 'ascending':
                    return 1;
                case '-1':
                case 'desc':
                case 'descending':
                    return -1;
            }
        }
        else if (direction !== null &&
            typeof direction === 'object' &&
            !Array.isArray(direction) &&
            '$meta' in direction &&
            typeof direction.$meta === 'string') {
            return { $meta: direction.$meta };
        }
        throw new RBValidationError({
            message: 'Invalid record sort direction',
            displayErrors: [
                {
                    status: '400',
                    detail: 'Sort direction must be 1, -1, asc, desc, ascending, descending, or a $meta expression.',
                },
            ],
        });
    }
    getRecordSort(sort, secondarySort) {
        const expression = _.isEmpty(sort) ? '{"lastSaveDate": -1}' : sort;
        let parsed;
        try {
            parsed = JSON.parse(expression);
        }
        catch (_error) {
            const parts = expression.split(':');
            if (parts.length > 2 || parts.some(part => part.length === 0)) {
                throw new RBValidationError({
                    message: 'Invalid record sort expression',
                    displayErrors: [{ status: '400', detail: 'Sort must be field or field:direction with no empty segments.' }],
                });
            }
            const [field, direction = '-1'] = parts;
            parsed = { [field]: direction };
        }
        if (parsed === null ||
            typeof parsed !== 'object' ||
            (Array.isArray(parsed) &&
                !parsed.every(entry => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && entry[0].length > 0))) {
            throw new RBValidationError({
                message: 'Invalid record sort expression',
                displayErrors: [{ status: '400', detail: 'Sort must be an object or an array of [field, direction] pairs.' }],
            });
        }
        const fields = Object.fromEntries((Array.isArray(parsed) ? parsed : Object.entries(parsed)).map(([field, direction]) => [
            field,
            this.getSortDirection(direction),
        ]));
        if (!_.isEmpty(secondarySort)) {
            const parts = secondarySort.split(':');
            if (parts.length !== 2 || parts.some(part => part.length === 0)) {
                throw new RBValidationError({
                    message: 'Invalid secondary record sort expression',
                    displayErrors: [{ status: '400', detail: 'Secondary sort must be field:direction with no empty segments.' }],
                });
            }
            const [field, direction] = parts;
            fields[field] = this.getSortDirection(direction);
        }
        // MongoDB does not keep equal sort values in a consistent order across
        // skip/limit queries. A unique final key prevents duplicates and omissions.
        if (!Object.hasOwn(fields, '_id')) {
            fields._id = 1;
        }
        return fields;
    }
    async getDeletedRecords(workflowState, recordType = undefined, start, rows = 10, username, roles, brand, _editAccessOnly = undefined, packageType = undefined, sort = undefined, filterFields = undefined, filterString = undefined, filterMode = 'regex', secondarySort = undefined) {
        const query = {
            'deletedRecordMetadata.metaMetadata.brandId': brand.id,
        };
        const directSortFields = ['_id', 'redboxOid', 'dateDeleted', 'deletedRecordMetadata'];
        const sortAliases = new Map([
            ['title', 'deletedRecordMetadata.metadata.title'],
            ['dateCreatedDisplay', 'deletedRecordMetadata.dateCreated'],
            ['dateModifiedDisplay', 'deletedRecordMetadata.lastSaveDate'],
            ['dateDeletedDisplay', 'dateDeleted'],
        ]);
        const options = {
            limit: _.toNumber(rows),
            skip: _.toNumber(start),
            sort: Object.fromEntries(Object.entries(this.getRecordSort(sort, secondarySort)).map(([field, direction]) => [
                sortAliases.get(field) ??
                    (directSortFields.includes(field) || field.startsWith('deletedRecordMetadata.')
                        ? field
                        : `deletedRecordMetadata.${field}`),
                direction,
            ])),
        };
        const roleNames = this.getRoleNames(roles, brand);
        const andArray = [];
        const permissions = {
            $or: [
                { 'deletedRecordMetadata.authorization.view': username },
                { 'deletedRecordMetadata.authorization.edit': username },
                { 'deletedRecordMetadata.authorization.editRoles': { $in: roleNames } },
                { 'deletedRecordMetadata.authorization.viewRoles': { $in: roleNames } },
            ],
        };
        andArray.push(permissions);
        if (!_.isUndefined(recordType) && !_.isEmpty(recordType)) {
            const typeArray = [];
            _.each(recordType, rType => {
                typeArray.push({ 'deletedRecordMetadata.metaMetadata.type': rType });
            });
            andArray.push({ $or: typeArray });
        }
        if (!_.isUndefined(packageType) && !_.isEmpty(packageType)) {
            const typeArray = [];
            _.each(packageType, rType => {
                typeArray.push({ 'deletedRecordMetadata.metaMetadata.packageType': rType });
            });
            andArray.push({ $or: typeArray });
        }
        if (workflowState != undefined) {
            query['deletedRecordMetadata.workflow.stage'] = workflowState;
        }
        if (!_.isEmpty(filterString) && !_.isEmpty(filterFields)) {
            const escapedFilterString = this.escapeRegExp(filterString);
            this.collaborators.log.verbose('escapedFilterString ' + escapedFilterString);
            for (const filterField of filterFields) {
                const filterQuery = {};
                if (filterMode == 'equal') {
                    filterQuery[filterField] = filterString;
                }
                else if (filterMode == 'regex') {
                    filterQuery[filterField] = new RegExp(`.*${escapedFilterString}.*`);
                    this.collaborators.log.verbose(filterQuery);
                }
                andArray.push(filterQuery);
            }
        }
        query['$and'] = andArray;
        this.collaborators.log.verbose(`Query: ${JSON.stringify(query)}`);
        this.collaborators.log.verbose(`Options: ${JSON.stringify(options)}`);
        const { items, totalItems } = await this.runDeletedRecordQuery('record', query, options);
        const response = new StorageServiceResponse();
        response.success = true;
        response.items = items;
        response.totalItems = totalItems;
        return response;
    }
    async getRecords(workflowState, recordType = undefined, start, rows = 10, username, roles, brand, _editAccessOnly = undefined, packageType = undefined, sort = undefined, filterFields = undefined, filterString = undefined, filterMode = undefined, secondarySort = undefined) {
        if (_.isUndefined(filterMode) || _.isNull(filterMode) || _.isEmpty(filterMode)) {
            filterMode = 'regex';
        }
        const query = {
            'metaMetadata.brandId': brand.id,
        };
        const options = {
            limit: _.toNumber(rows),
            skip: _.toNumber(start),
            sort: this.getRecordSort(sort, secondarySort),
        };
        const roleNames = this.getRoleNames(roles, brand);
        const andArray = [];
        const permissions = {
            $or: [
                { 'authorization.view': username },
                { 'authorization.edit': username },
                { 'authorization.editRoles': { $in: roleNames } },
                { 'authorization.viewRoles': { $in: roleNames } },
            ],
        };
        andArray.push(permissions);
        if (_.isArray(recordType)) {
            if (recordType.length > 1) {
                const typeArray = [];
                _.each(recordType, rType => {
                    typeArray.push({ 'metaMetadata.type': rType });
                });
                query['$or'] = typeArray;
            }
            else {
                const recType = recordType[0];
                if (!_.isUndefined(recType) && !_.isEmpty(recType)) {
                    query['metaMetadata.type'] = recType;
                }
            }
        }
        else if (recordType != undefined && recordType != '') {
            query['metaMetadata.type'] = recordType;
        }
        if (_.isArray(packageType)) {
            if (packageType.length > 1) {
                const typeArray = [];
                _.each(packageType, rType => {
                    typeArray.push({ 'metaMetadata.packageType': rType });
                });
                query['metaMetadata.packageType'] = { $or: typeArray };
            }
            else {
                const packType = packageType[0];
                if (!_.isUndefined(packType) && !_.isEmpty(packType)) {
                    query['metaMetadata.packageType'] = packType;
                }
            }
        }
        else if (packageType != undefined && packageType != '') {
            query['metaMetadata.packageType'] = packageType;
        }
        if (workflowState != undefined && workflowState != '') {
            query['workflow.stage'] = workflowState;
        }
        if (!_.isEmpty(filterString) && !_.isEmpty(filterFields)) {
            const escapedFilterString = this.escapeRegExp(filterString);
            this.collaborators.log.verbose('escapedFilterString ' + escapedFilterString);
            for (const filterField of filterFields) {
                if (filterMode == 'equal') {
                    andArray.push({ [filterField]: filterString });
                }
                else if (filterMode == 'regex') {
                    andArray.push({ [filterField]: new RegExp(`.*${escapedFilterString}.*`, 'i') });
                }
            }
        }
        query['$and'] = andArray;
        this.collaborators.log.verbose(query);
        this.collaborators.log.verbose(`Query: ${JSON.stringify(query)}`);
        this.collaborators.log.verbose(`Options: ${JSON.stringify(options)}`);
        const { items, totalItems } = await this.runRecordQuery('record', query, options);
        const response = new StorageServiceResponse();
        response.success = true;
        response.items = items;
        response.totalItems = totalItems;
        return response;
    }
    escapeRegExp(string) {
        return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    async runRecordQuery(colName, query, options) {
        return {
            items: await this.recordCol.list(query, { ...options }),
            totalItems: await this.recordCol.count(query),
        };
    }
    async runDeletedRecordQuery(colName, query, options) {
        return {
            items: await this.deletedRecordCol.list(query, { ...options }),
            totalItems: await this.deletedRecordCol.count(query),
        };
    }
    async *fetchAllRecords(query, options, stringifyJSON = false) {
        let skip = 0;
        const limit = options.limit;
        options.skip = skip;
        let result = await this.recordCol.list(query, { ...options });
        while (result.length > 0) {
            for (const record of result) {
                if (stringifyJSON) {
                    yield JSON.stringify(record);
                }
                else {
                    yield record;
                }
            }
            skip = skip + limit;
            options.skip = skip;
            result = await this.recordCol.list(query, { ...options });
        }
    }
    exportAllPlans(username, roles, brand, format, modBefore, modAfter, recType) {
        const andArray = [];
        const query = {
            'metaMetadata.brandId': brand.id,
            'metaMetadata.type': recType,
        };
        const roleNames = this.getRoleNames(roles, brand);
        const permissions = {
            $or: [
                { 'authorization.view': username },
                { 'authorization.edit': username },
                { 'authorization.editRoles': { $in: roleNames } },
                { 'authorization.viewRoles': { $in: roleNames } },
            ],
        };
        andArray.push(permissions);
        const options = {
            limit: _.toNumber(this.collaborators.exportMaxRecords()),
            sort: this.getRecordSort(),
        };
        if (!_.isEmpty(modAfter)) {
            andArray.push({
                lastSaveDate: {
                    $gte: `${modAfter}`,
                },
            });
        }
        if (!_.isEmpty(modBefore)) {
            andArray.push({
                lastSaveDate: {
                    $lte: `${modBefore}`,
                },
            });
        }
        query['$and'] = andArray;
        this.collaborators.log.verbose(`Query: ${JSON.stringify(query)}`);
        this.collaborators.log.verbose(`Options: ${JSON.stringify(options)}`);
        if (format == 'csv') {
            // CSV needs the complete column set before the header row, but streaming json2csv derives
            // its columns from the first record only, dropping fields that appear in later records.
            // Stream the export in two passes over Mongo, both bounded to a single page of records in
            // memory: pass 1 collects the union of flattened column keys, pass 2 streams the CSV with
            // that full field set so every record's columns are represented.
            // Readable.from owns the generator's pending page even when the consumer
            // disconnects during column discovery. Do not detach that first pass.
            const csv = async function* (storage) {
                const isCancelled = () => output.destroyed;
                const fields = await storage.collectCsvFields(query, options, isCancelled);
                if (isCancelled() || _.isEmpty(fields))
                    return;
                yield UTF8_BOM;
                const sanitize = new stream.Transform({
                    objectMode: true,
                    transform(record, _encoding, callback) {
                        callback(null, sanitizeCsvRecord(record));
                    },
                });
                // compose propagates cancellation and source errors through every stage.
                yield* stream.Readable.from(storage.fetchAllRecords(query, { ...options }))
                    .compose(sanitize)
                    .compose(new Transform({ fields, transforms: [flatten()] }, { objectMode: true }));
            };
            const output = stream.Readable.from(csv(this));
            return output;
        }
        return stream.Readable.from(this.fetchAllRecords(query, options, true)).compose(new ExportJSONTransformer(recType, modBefore, modAfter));
    }
    async collectCsvFields(query, options, isCancelled = () => false) {
        const flattener = flatten();
        const fields = new Set();
        for await (const record of this.fetchAllRecords(query, { ...options })) {
            // Stop paging Mongo if the consumer has disconnected so cancelled exports don't keep
            // scanning every matching record.
            if (isCancelled()) {
                break;
            }
            for (const field of Object.keys(flattener(record))) {
                fields.add(field);
            }
        }
        return [...fields];
    }
    getRoleNames(roles, brand) {
        const roleNames = [];
        for (let i = 0; i < roles.length; i++) {
            const role = roles[i];
            if (role.branding == brand.id) {
                roleNames.push(roles[i].name);
            }
        }
        return roleNames;
    }
    async addDatastreams(oid, fileIds) {
        const response = new DatastreamServiceResponse();
        response.message = '';
        let hasFailure = false;
        for (const fileId of fileIds) {
            try {
                await this.addDatastream(oid, fileId, this.collaborators.disks.stagingDisk());
                const successMessage = `Successfully uploaded: ${JSON.stringify(fileId)}`;
                response.message = _.isEmpty(response.message) ? successMessage : `${response.message}\n${successMessage}`;
            }
            catch (err) {
                hasFailure = true;
                this.collaborators.log.error(`${this.logHeader} Failed to upload datastream for oid '${oid}':`);
                const failureMessage = `Failed to upload: ${JSON.stringify(fileId)}, error is:\n${this.getErrorMessage(err)}`;
                response.message = _.isEmpty(response.message) ? failureMessage : `${response.message}\n${failureMessage}`;
            }
        }
        response.success = !hasFailure;
        return response;
    }
    updateDatastream(oid, record, newMetadata, fileRoot, fileIdsAdded) {
        let stagingDisk;
        if (typeof fileRoot === 'string') {
            stagingDisk = this.collaborators.disks.disk(fileRoot);
        }
        else if (fileRoot && typeof fileRoot.getStream === 'function') {
            stagingDisk = fileRoot;
        }
        else {
            throw new Error(`${this.logHeader} updateDatastream requires fileRoot to be a disk name or an IDisk instance with getStream()`);
        }
        return this.collaborators.forms.getFormByName(record.metaMetadata.form, true, record.metaMetadata.brandId).pipe(mergeMap(form => {
            const formConfig = form;
            const attachmentFields = _.get(formConfig, 'configuration.attachmentFields', _.get(formConfig, 'attachmentFields', []));
            const reqs = [];
            record.metaMetadata.attachmentFields = attachmentFields;
            _.each(attachmentFields, async (attField) => {
                const oldAttachments = record.metadata[attField];
                const newAttachments = newMetadata[attField];
                const removeIds = [];
                if (!_.isUndefined(oldAttachments) && !_.isNull(oldAttachments) && !_.isNull(newAttachments)) {
                    const toRemove = _.differenceBy(oldAttachments, newAttachments, 'fileId');
                    _.each(toRemove, removeAtt => {
                        if (removeAtt.type == 'attachment') {
                            removeIds.push(new Datastream(removeAtt));
                        }
                    });
                }
                if (!_.isUndefined(newAttachments) && !_.isNull(newAttachments)) {
                    const toAdd = _.differenceBy(newAttachments, oldAttachments, 'fileId');
                    _.each(toAdd, addAtt => {
                        if (addAtt.type == 'attachment') {
                            fileIdsAdded.push(new Datastream(addAtt));
                        }
                    });
                }
                reqs.push(this.addAndRemoveDatastreams(oid, fileIdsAdded, removeIds, stagingDisk));
            });
            if (_.isEmpty(reqs)) {
                reqs.push(Promise.resolve({ request: 'dummy' }));
            }
            return of(reqs);
        }));
    }
    async removeDatastream(oid, datastream) {
        return this.binaryOperation(() => this.removeDatastreamInternal(oid, datastream));
    }
    async removeDatastreamInternal(oid, datastream) {
        const fileId = datastream.fileId;
        const fileName = `${oid}/${fileId}`;
        const fileRes = await this.getFileWithName(fileName).toArray();
        if (!_.isEmpty(fileRes)) {
            const fileDoc = fileRes[0];
            this.collaborators.log.verbose(`${this.logHeader} removeDatastream() -> Deleting:`);
            this.collaborators.log.verbose(JSON.stringify(fileDoc));
            try {
                await this.gridFsBucket.delete(fileDoc._id);
            }
            catch (_err) {
                this.collaborators.log.error(`Error deleting: ${fileDoc._id}`);
            }
            this.collaborators.log.verbose(`${this.logHeader} removeDatastream() -> Delete successful.`);
        }
        else {
            this.collaborators.log.verbose(`${this.logHeader} removeDatastream() -> File not found: ${fileName}`);
        }
    }
    async removeStagedDatastream(fileId, context) {
        const normalizedFileId = normalizeAttachmentStagingFileId(fileId);
        if (!normalizedFileId)
            throw new Error('Invalid staged attachment identity.');
        if (!context?.oid || !context.actorId || !context.brandId) {
            throw new Error('Staged attachment cleanup requires its persisted ownership context');
        }
        const stagingDisk = this.collaborators.disks.stagingDisk();
        const uploads = new TusStorageManagerDataStore({ disk: stagingDisk });
        const upload = await uploads.getUpload(normalizedFileId);
        if (upload.metadata?.redboxActor !== context.actorId ||
            upload.metadata?.redboxBrand !== context.brandId ||
            ![context.oid, 'pending-oid'].includes(upload.metadata?.redboxRecord ?? '')) {
            throw new Error('Staged attachment ownership does not match the actor, brand and record');
        }
        await uploads.remove(normalizedFileId);
    }
    async addDatastream(oid, datastream, stagingDisk) {
        return this.binaryOperation(() => this.addDatastreamInternal(oid, datastream, stagingDisk));
    }
    async addDatastreamInternal(oid, datastream, stagingDisk) {
        const fileId = datastream.fileId;
        this.collaborators.log.verbose(`${this.logHeader} addDatastream() -> Meta: ${fileId}`);
        this.collaborators.log.verbose(JSON.stringify(datastream));
        const metadata = _.merge(datastream.metadata, { redboxOid: oid });
        const fileName = `${oid}/${fileId}`;
        this.collaborators.log.verbose(`${this.logHeader} addDatastream() -> Adding: ${fileName}`);
        const effectiveStagingDisk = stagingDisk ?? this.collaborators.disks.stagingDisk();
        const readable = await effectiveStagingDisk.getStream(fileId);
        await this.streamFileToBucket(readable, fileName, metadata);
        this.collaborators.log.verbose(`${this.logHeader} addDatastream() -> Successfully added: ${fileName}`);
    }
    async streamFileToBucket(readable, fileName, metadata) {
        let uploadStream;
        try {
            uploadStream = this.gridFsBucket.openUploadStream(fileName, { metadata });
            await writeGridFSStream(readable, uploadStream, uploadStream.chunkSizeBytes);
            return uploadStream.gridFSFile;
        }
        catch (error) {
            // Before end(), no file insert was dispatched. Finalization failures may
            // have committed; preserve those bytes for the existing staged recovery.
            if (uploadStream && !uploadStream.writableEnded) {
                try {
                    await this.gridFsBucket.delete(uploadStream.id);
                }
                catch {
                    /* Best effort cleanup after all dispatched writes settle. */
                }
            }
            throw error;
        }
        finally {
            readable.destroy();
        }
    }
    async addAndRemoveDatastreams(oid, addIds, removeIds, stagingDisk) {
        return this.binaryOperation(async () => {
            if (!stagingDisk) {
                throw new Error('MongoStorageService.addAndRemoveDatastreams requires a staging disk');
            }
            for (const addId of addIds) {
                await this.addDatastreamInternal(oid, addId, stagingDisk);
            }
            for (const removeId of removeIds) {
                await this.removeDatastreamInternal(oid, removeId);
            }
        });
    }
    async getDatastream(oid, fileId) {
        return this.binaryOperation(() => this.getDatastreamAsync(oid, fileId));
    }
    async getDatastreamAsync(oid, fileId) {
        const fileName = `${oid}/${fileId}`;
        const fileRes = await this.getFileWithName(fileName).toArray();
        if (_.isArray(fileRes) && fileRes.length === 0) {
            throw new Error(this.collaborators.translate('attachment-not-found'));
        }
        const response = new Attachment();
        const readstream = this.gridFsBucket.openDownloadStreamByName(fileName);
        response.readstream = readstream;
        // A destroyed GridFS stream still owns its cursor until abort completes.
        this.trackBinary(ownGridFSDownload(readstream));
        return response;
    }
    async listDatastreams(oid, fileId) {
        return this.binaryOperation(async () => {
            let query = { 'metadata.redboxOid': oid };
            if (!_.isEmpty(fileId)) {
                const fileName = `${oid}/${fileId}`;
                query = { filename: fileName };
            }
            this.collaborators.log.verbose(`${this.logHeader} listDatastreams() -> Listing attachments of oid: ${oid}`);
            this.collaborators.log.verbose(JSON.stringify(query));
            return (await this.gridFsBucket.find(query, {}).toArray());
        });
    }
    toJsonSafe(value) {
        if (_.isUndefined(value)) {
            return undefined;
        }
        if (_.isObject(value) && !_.isPlainObject(value) && !_.isArray(value)) {
            return undefined;
        }
        try {
            const json = JSON.stringify(value);
            if (_.isUndefined(json)) {
                return undefined;
            }
            return JSON.parse(json);
        }
        catch (_err) {
            return undefined;
        }
    }
    sanitizeRecordHookExecutionSummary(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            return undefined;
        }
        const source = value;
        if (source.schemaVersion !== 1 || source.trigger !== 'record-hook') {
            return undefined;
        }
        const safeStatuses = new Set(['succeeded', 'failed', 'timed_out', 'interrupted', 'skipped', 'dispatched']);
        const safeKinds = new Set([
            'configuration',
            'validation',
            'domain',
            'transient',
            'timeout',
            'interrupted',
            'unexpected',
        ]);
        const safeReasons = new Set(['prior_action_failed', 'phase_not_reached', 'save_not_persisted', 'trigger_disabled']);
        const actions = Array.isArray(source.actions)
            ? source.actions.slice(0, 100).flatMap(item => {
                if (!item || typeof item !== 'object' || Array.isArray(item))
                    return [];
                const action = item;
                if (typeof action.actionId !== 'string' ||
                    typeof action.mode !== 'string' ||
                    typeof action.phase !== 'string' ||
                    typeof action.status !== 'string' ||
                    !safeStatuses.has(action.status))
                    return [];
                const result = {
                    actionId: action.actionId.slice(0, 128),
                    mode: action.mode,
                    phase: action.phase,
                    status: action.status,
                    attempts: Number.isInteger(action.attempts) && Number(action.attempts) >= 0 ? Number(action.attempts) : 0,
                    durationMs: Number.isInteger(action.durationMs) && Number(action.durationMs) >= 0 ? Number(action.durationMs) : 0,
                };
                if (typeof action.failureKind === 'string' && safeKinds.has(action.failureKind))
                    result.failureKind = action.failureKind;
                if (typeof action.failureCode === 'string' && action.failureCode.length <= 128)
                    result.failureCode = action.failureCode;
                if (typeof action.skippedReason === 'string' && safeReasons.has(action.skippedReason))
                    result.skippedReason = action.skippedReason;
                return [result];
            })
            : [];
        const counts = {};
        if (source.counts && typeof source.counts === 'object' && !Array.isArray(source.counts)) {
            for (const [key, count] of Object.entries(source.counts)) {
                if (safeStatuses.has(key) && Number.isInteger(count) && Number(count) >= 0)
                    counts[key] = Number(count);
            }
        }
        const summary = {
            schemaVersion: 1,
            executionId: typeof source.executionId === 'string' ? source.executionId.slice(0, 128) : '',
            trigger: 'record-hook',
            operation: ['create', 'update', 'delete', 'transition'].includes(String(source.operation))
                ? source.operation
                : 'update',
            partial: source.partial === true,
            durationMs: Number.isInteger(source.durationMs) && Number(source.durationMs) >= 0 ? Number(source.durationMs) : 0,
            totalActions: Number.isInteger(source.totalActions) && Number(source.totalActions) >= 0
                ? Number(source.totalActions)
                : actions.length,
            counts,
            actions,
            truncated: source.truncated === true,
        };
        if (typeof source.requestId === 'string' && source.requestId.length <= 128)
            summary.requestId = source.requestId;
        if (['pre', 'persistence', 'postSync', 'post-dispatch'].includes(String(source.completedThrough))) {
            summary.completedThrough = source.completedThrough;
        }
        if (['complete', 'grace-expired'].includes(String(source.detachedFinalization))) {
            summary.detachedFinalization = source.detachedFinalization;
        }
        if (Number.isInteger(source.detachedPending) && Number(source.detachedPending) > 0) {
            summary.detachedPending = Number(source.detachedPending);
        }
        return summary;
    }
    sanitizeRecordAudit(recordAudit) {
        const payload = {
            redboxOid: recordAudit.redboxOid,
            action: recordAudit.action,
            ...(recordAudit.occurredAt ? { occurredAt: recordAudit.occurredAt } : {}),
            user: this.toJsonSafe(recordAudit.user),
            record: this.toJsonSafe(recordAudit.record),
            executionSummary: this.sanitizeRecordHookExecutionSummary(recordAudit.executionSummary),
        };
        if (_.isUndefined(payload.user)) {
            delete payload.user;
        }
        if (_.isUndefined(payload.record)) {
            delete payload.record;
        }
        if (_.isUndefined(payload.executionSummary)) {
            delete payload.executionSummary;
        }
        return payload;
    }
    sanitizeIntegrationAudit(audit) {
        const payload = {
            redboxOid: audit.redboxOid,
            brandId: audit.brandId,
            integrationName: audit.integrationName,
            integrationAction: audit.integrationAction,
            triggeredBy: audit.triggeredBy,
            status: audit.status,
            message: audit.message,
            errorDetail: audit.errorDetail,
            httpStatusCode: audit.httpStatusCode,
            traceId: audit.traceId,
            spanId: audit.spanId,
            parentSpanId: audit.parentSpanId,
            startedAt: audit.startedAt,
            completedAt: audit.completedAt,
            durationMs: audit.durationMs,
            requestSummary: this.toJsonSafe(audit.requestSummary),
            responseSummary: this.toJsonSafe(audit.responseSummary),
        };
        if (_.isUndefined(payload.requestSummary)) {
            delete payload.requestSummary;
        }
        if (_.isUndefined(payload.brandId)) {
            delete payload.brandId;
        }
        if (_.isUndefined(payload.triggeredBy)) {
            delete payload.triggeredBy;
        }
        if (_.isUndefined(payload.message)) {
            delete payload.message;
        }
        if (_.isUndefined(payload.errorDetail)) {
            delete payload.errorDetail;
        }
        if (_.isUndefined(payload.httpStatusCode)) {
            delete payload.httpStatusCode;
        }
        if (_.isUndefined(payload.parentSpanId)) {
            delete payload.parentSpanId;
        }
        if (_.isUndefined(payload.completedAt)) {
            delete payload.completedAt;
        }
        if (_.isUndefined(payload.durationMs)) {
            delete payload.durationMs;
        }
        if (_.isUndefined(payload.responseSummary)) {
            delete payload.responseSummary;
        }
        return payload;
    }
    buildIntegrationAuditStartedAtCriteria(params) {
        const criteria = {};
        if (_.isDate(params.dateFrom)) {
            criteria['>='] = params.dateFrom.toISOString();
        }
        if (_.isDate(params.dateTo)) {
            criteria['<='] = params.dateTo.toISOString();
        }
        return Object.keys(criteria).length > 0 ? criteria : undefined;
    }
    async restoreRecord(oid, options) {
        return this.notApplied(this.createMutationResponse(oid, options), 'capability-unavailable', 'Record restoration requires staged lifecycle orchestration');
    }
    async destroyDeletedRecord(oid, options) {
        return this.notApplied(this.createMutationResponse(oid, options), 'capability-unavailable', 'Tombstone destruction requires staged lifecycle orchestration');
    }
    getFileWithName(fileName, options = { limit: 1 }) {
        return this.gridFsBucket.find({ filename: fileName }, options);
    }
    client;
    schemaArtifactRepository() {
        return prismaSchemaDocuments(this.requireClient(), 'recordschemaartifact');
    }
    schemaReferenceRepository() {
        return prismaSchemaDocuments(this.requireClient(), 'recordschemareference');
    }
    requireClient() {
        if (!this.client)
            throw new PersistenceError('not-initialized', 'Await staged storage initialization.');
        return this.client;
    }
    async init() {
        (await inspectPrismaStagedStorage(this.binaryApp)).forEach(requirePersistenceIndex);
        this.client = await prismaDatabase(this.binaryApp, 'redboxStorage');
        const client = this.requireClient();
        this.recordCol = prismaRecordDocuments(client, 'record');
        this.deletedRecordCol = prismaRecordDocuments(client, 'deletedrecord');
        this.recordIdentityCol = prismaRecordDocuments(client, 'recordidentity');
        await this.prepareGridFs();
        this._requiredIndicesReady = true;
    }
    auditModel(name) {
        return this.requireClient().orm[name];
    }
    async appendAudit(collection, payload) {
        const response = new StorageServiceResponse();
        try {
            await this.auditModel(collection).create(auditDocument(collection, payload));
            // Waterline returns id, whereas this legacy service reads _id; preserve its empty oid.
            response.success = true;
        }
        catch (error) {
            response.success = false;
            response.message =
                error instanceof PersistenceError
                    ? error.message
                    : 'Audit append has an unknown outcome. Reconcile before retrying.';
        }
        return response;
    }
    createRecordAudit(audit) {
        return this.appendAudit('recordaudit', this.sanitizeRecordAudit(audit));
    }
    createIntegrationAudit(audit) {
        return this.appendAudit('integrationaudit', this.sanitizeIntegrationAudit(audit));
    }
    async getRecordAudit(params) {
        if (_.isEmpty(params.oid))
            throw new PersistenceError('storage-validation', 'Record audit reads require an OID.');
        const criteria = { redboxOid: params.oid };
        const range = {};
        if (_.isDate(params.dateFrom))
            range.$gte = params.dateFrom.toISOString();
        if (_.isDate(params.dateTo))
            range.$lte = params.dateTo.toISOString();
        if (Object.keys(range).length)
            criteria.createdAt = range;
        return (await this.auditModel('recordaudit').where(prismaModelFilter(criteria)).all().toArray()).map(row => prismaModelRow(row));
    }
    integrationCriteria(params) {
        if (_.isEmpty(params.oid))
            throw new PersistenceError('storage-validation', 'Integration audit reads require an OID.');
        const criteria = { redboxOid: params.oid };
        if (!_.isEmpty(params.status))
            criteria.status = params.status;
        const range = {};
        if (_.isDate(params.dateFrom))
            range.$gte = params.dateFrom.toISOString();
        if (_.isDate(params.dateTo))
            range.$lte = params.dateTo.toISOString();
        if (Object.keys(range).length)
            criteria.startedAt = range;
        return criteria;
    }
    async getIntegrationAudit(params) {
        const criteria = this.integrationCriteria(params);
        const page = _.toInteger(params.page) > 0 ? _.toInteger(params.page) : 1;
        const size = _.toInteger(params.pageSize) > 0 ? _.toInteger(params.pageSize) : 20;
        return (await this.auditModel('integrationaudit')
            .where(prismaModelFilter(criteria))
            .orderBy({ startedAt: -1, dateCreated: -1 })
            .offset((page - 1) * size)
            .limit(size)
            .all()
            .toArray()).map(row => prismaModelRow(row));
    }
    async countIntegrationAudit(params) {
        const client = this.requireClient();
        const plan = client.query
            .from('integrationaudit')
            .match(prismaModelFilter(this.integrationCriteria(params)))
            .count('total')
            .build();
        return (await (await client.runtime()).query(plan).toArray())[0]?.total ?? 0;
    }
    async gridFsDatabase() {
        return mongoDatabase(this.binaryApp, 'redboxStorage');
    }
    async commitRecordSave(collection, selector, candidate, options) {
        if (!options?.figshareIntent)
            return collection.findOneAndUpdate(selector, {
                $set: { ...candidate, lastSaveDate: new Date().toISOString() },
                $inc: { revision: 1, recordVersion: 1 },
            });
        // A concurrent intent transition does not advance revision. Fence the whole
        // observed intent as well as the original revision/version/brand selector.
        for (let attempt = 0; attempt < 64; attempt++) {
            const current = await collection.findOne(selector);
            if (!current)
                return null;
            const prior = current.figshareSyncIntent ?? {};
            const intent = options.figshareIntent;
            const requestedAt = new Date().toISOString();
            const next = derived({ ...intent, generation: (prior.generation ?? 0) + 1, pending: true, requestedAt }, [
                ...savesOf(prior),
                { saveToken: intent.saveToken, readiness: intent.readiness, requestedAt, intents: intent.intents },
            ]);
            const result = await collection.findOneAndUpdate({
                $and: [
                    selector,
                    {
                        _id: current._id,
                        revision: current.revision,
                        recordVersion: current.recordVersion,
                        figshareSyncIntent: current.figshareSyncIntent,
                    },
                ],
            }, {
                $set: {
                    ...candidate,
                    lastSaveDate: requestedAt,
                    figshareSyncIntent: next,
                    revision: (current.revision ?? INITIAL_RECORD_REVISION) + 1,
                    recordVersion: (current.recordVersion ?? 0) + 1,
                },
            });
            if (result)
                return result;
        }
        throw new PersistenceError('storage-contention', 'Record intent contention prevented a conditional write.');
    }
    async changeIntent(oid, change) {
        for (let attempt = 0; attempt < 64; attempt++) {
            const row = await this.recordCol.findOne({ redboxOid: oid });
            if (!row)
                return false;
            const next = change(row.figshareSyncIntent ?? {});
            if (!next)
                return false;
            const result = await this.recordCol.updateOne({ _id: row._id, figshareSyncIntent: row.figshareSyncIntent }, { $set: { figshareSyncIntent: next } });
            if (result.matchedCount)
                return true;
        }
        throw new PersistenceError('storage-contention', 'Record intent contention prevented a conditional write.');
    }
    readyFigshareIntent(oid, saveToken) {
        return this.changeIntent(oid, intent => {
            const saves = savesOf(intent);
            if (!saves.some(save => save.saveToken === saveToken))
                return undefined;
            return derived(intent, saves.map(save => (save.saveToken === saveToken ? { ...save, readiness: 'ready' } : save)));
        });
    }
    abandonFigshareIntent(oid, saveToken) {
        return this.changeIntent(oid, intent => {
            const saves = savesOf(intent);
            if (!saves.some(save => save.saveToken === saveToken && save.readiness === 'initialising'))
                return undefined;
            return derived(intent, saves.filter(save => save.saveToken !== saveToken));
        });
    }
    async recoverStaleFigshareIntents(staleBefore) {
        let modified = 0, afterOid = '';
        for (;;) {
            const page = await this.recordCol.list({
                redboxOid: { $gt: afterOid },
                'figshareSyncIntent.pending': true,
                'figshareSyncIntent.readiness': 'initialising',
            }, { sort: { redboxOid: 1 }, limit: 100 });
            if (!page.length)
                return modified;
            for (const row of page) {
                if (await this.changeIntent(row.redboxOid, intent => {
                    if (intent.pending !== true || intent.readiness !== 'initialising')
                        return undefined;
                    const saves = savesOf(intent);
                    if (!saves.some(save => save.readiness === 'initialising' && save.requestedAt < staleBefore))
                        return undefined;
                    return derived(intent, saves.map(save => save.readiness === 'initialising' && save.requestedAt < staleBefore
                        ? { ...save, readiness: 'ready' }
                        : save));
                }))
                    modified++;
            }
            afterOid = page[page.length - 1].redboxOid;
        }
    }
    async getMeta(oid) {
        if (!oid)
            throw new Error('Refusing an empty record OID.');
        const row = await prismaRecordSnapshot(this.requireClient(), { redboxOid: oid });
        if (!row)
            return undefined;
        const { _id, ...values } = row;
        return { ...values, id: _id };
    }
    async getDeletedRecordMeta(oid) {
        if (!oid)
            throw new Error('Refusing an empty record OID.');
        const row = await this.deletedRecordCol.findOne({ redboxOid: oid });
        return row?.deletedRecordMetadata
            ? {
                ...row.deletedRecordMetadata,
                revision: isRecordRevision(row.revision) ? row.revision : INITIAL_RECORD_REVISION,
            }
            : null;
    }
    async findRelatedRecords(relationship, criteria) {
        return this.recordCol.list(criteria, {
            sort: { redboxOid: 1 },
            limit: relationship.cardinality === 'one' ? 1 : 0,
        });
    }
    async findHarvestRecords(harvestIds, recordType, brandId) {
        if (!harvestIds.length)
            return [];
        return this.recordCol.list({
            harvestId: { $in: [...harvestIds] },
            'metaMetadata.type': recordType,
            ...(brandId === undefined ? {} : { 'metaMetadata.brandId': brandId }),
        });
    }
    async exists(oid) {
        return (await this.recordCol.count({ redboxOid: oid })) > 0;
    }
    async findAuthorizedSchemaGrant(criteria, recordBrandId, editConditions) {
        // Restructure the native lookup into bounded model pages and point reads.
        const deadline = Date.now() + RECORD_SCHEMA_AUTHORIZATION_LOOKUP_MAX_TIME_MS;
        const checkDeadline = () => {
            if (Date.now() > deadline)
                throw new PersistenceError('storage-read', 'Record schema authorization lookup is unavailable.');
        };
        for (;;) {
            const page = await this.schemaReferenceRepository().list(criteria, { sort: { referenceKey: 1 }, limit: 100 });
            checkDeadline();
            if (!page.length)
                return null;
            for (const grant of page) {
                checkDeadline();
                const authorized = await this.recordCol.findOne({
                    redboxOid: grant.oid,
                    'metaMetadata.brandId': recordBrandId,
                    $or: editConditions,
                });
                checkDeadline();
                if (authorized)
                    return referenceModelFromDocument(grant);
            }
            criteria = { ...criteria, referenceKey: { $gt: page[page.length - 1].referenceKey } };
        }
    }
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiU3RvcmFnZVByb3RvY29sLmpzIiwic291cmNlUm9vdCI6IiIsInNvdXJjZXMiOlsiLi4vLi4vLi4vc3JjL3BlcnNpc3RlbmNlL1N0b3JhZ2VQcm90b2NvbC50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiOztBQUFBLE9BQU8sRUFBRSxtQkFBbUIsRUFBRSxNQUFNLGlEQUFpRCxDQUFDO0FBQ3RGLE9BQU8sRUFBRSxjQUFjLEVBQUUsTUFBTSxpREFBaUQsQ0FBQztBQUVqRixPQUFPLEVBQUUsY0FBYyxFQUFjLEVBQUUsRUFBRSxNQUFNLE1BQU0sQ0FBQztBQUN0RCxPQUFPLEVBQUUsUUFBUSxFQUFFLE1BQU0sTUFBTSxDQUFDO0FBQ2hDLE9BQU8sRUFBRSxVQUFVLEVBQUUsTUFBTSxRQUFRLENBQUM7QUFFcEMsaUNBQWdDO0FBQ2hDLElBQU8sUUFBUSxHQUFHLEtBQUssQ0FBQyxRQUFRLENBQUM7QUFFakMscUNBQW9DO0FBU3BDLHdDQUF1QztBQUN2QyxPQUFPLEVBQUUsU0FBUyxFQUFFLFVBQVUsRUFBRSxNQUFNLFVBQVUsQ0FBQztBQUNqRCxPQUFPLEVBQ0wsZ0JBQWdCLEVBQ2hCLDJCQUEyQixFQUMzQixnQkFBZ0IsRUFDaEIsNEJBQTRCLEVBQzVCLGlCQUFpQixFQUNqQixpQkFBaUIsRUFJakIsc0JBQXNCLEVBQ3RCLHVCQUF1QixFQUN2QixpQkFBaUIsRUFDakIseUJBQXlCLEVBQ3pCLFVBQVUsRUFDVixVQUFVLEVBT1YsbUJBQW1CLEVBRW5CLHNCQUFzQixFQU10Qix1QkFBdUIsRUFDdkIsNkNBQTZDLEVBQzdDLHdCQUF3QixFQUN4QixpQ0FBaUMsRUFDakMseUNBQXlDLEVBQ3pDLDZCQUE2QixFQUM3Qiw2QkFBNkIsRUFDN0IsZ0JBQWdCLEVBQ2hCLGtCQUFrQixFQUNsQixnQ0FBZ0MsRUFDaEMsMEJBQTBCLEdBSzNCLE1BQU0saURBQWlELENBQUM7QUFXekQsT0FBTyxFQUFFLHFCQUFxQixFQUFFLE1BQU0saURBQWlELENBQUM7QUFDeEYsT0FBTyxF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LEVBQUUsYUFBYTtvQkFDckMsR0FBRyxFQUFFLGNBQWM7aUJBQ3BCLENBQUMsQ0FBQztnQkFDSCxhQUFhLEVBQUUsQ0FBQztnQkFDaEIsSUFBSSxVQUFVO29CQUFFLE9BQU8sMEJBQTBCLENBQUMsS0FBSyxDQUFDLENBQUM7WUFDM0QsQ0FBQztZQUNELFFBQVEsR0FBRyxFQUFFLEdBQUcsUUFBUSxFQUFFLFlBQVksRUFBRSxFQUFFLEdBQUcsRUFBRSxJQUFJLENBQUMsSUFBSSxDQUFDLE1BQU0sR0FBRyxDQUFDLENBQUMsQ0FBQyxZQUFZLEVBQUUsRUFBRSxDQUFDO1FBQ3hGLENBQUM7SUFDSCxDQUFDIiwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgbWV0VHJpZ2dlckNvbmRpdGlvbiB9IGZyb20gJ0ByZXNlYXJjaGRhdGFib3gvcmVkYm94LWNvcmUvZXh0ZW5zaW9ucy9zdG9yYWdlJztcbmltcG9ydCB7IHByaXNtYU1vZGVsUm93IH0gZnJvbSAnQHJlc2VhcmNoZGF0YWJveC9yZWRib3gtY29yZS9leHRlbnNpb25zL3N0b3JhZ2UnO1xuaW1wb3J0IHR5cGUgeyBSZWNvcmREb2N1bWVudHMgfSBmcm9tICcuL1JlY29yZERvY3VtZW50cy5qcyc7XG5pbXBvcnQgeyBmaXJzdFZhbHVlRnJvbSwgT2JzZXJ2YWJsZSwgb2YgfSBmcm9tICdyeGpzJztcbmltcG9ydCB7IG1lcmdlTWFwIH0gZnJvbSAncnhqcyc7XG5pbXBvcnQgeyByYW5kb21VVUlEIH0gZnJvbSAnY3J5cHRvJztcblxuaW1wb3J0IGx1eG9uID0gcmVxdWlyZSgnbHV4b24nKTtcbmltcG9ydCBEYXRlVGltZSA9IGx1eG9uLkRhdGVUaW1lO1xuXG5pbXBvcnQgbW9uZ29kYiA9IHJlcXVpcmUoJ21vbmdvZGInKTtcbmltcG9ydCB0eXBlIHtcbiAgRG9jdW1lbnQsXG4gIEZpbHRlcixcbiAgRmluZEN1cnNvcixcbiAgRmluZE9wdGlvbnMsXG4gIEdyaWRGU0ZpbGUsXG4gIFNvcnREaXJlY3Rpb24sXG59IGZyb20gJ21vbmdvZGInO1xuaW1wb3J0IHN0cmVhbSA9IHJlcXVpcmUoJ25vZGU6c3RyZWFtJyk7XG5pbXBvcnQgeyBUcmFuc2Zvcm0sIHRyYW5zZm9ybXMgfSBmcm9tICdqc29uMmNzdic7XG5pbXBvcnQge1xuICBQZXJzaXN0ZW5jZUVycm9yLFxuICByZWdpc3RlclBlcnNpc3RlbmNlUmVzb3VyY2UsXG4gIHBlcnNpc3RlbmNlUmVhZHksXG4gIGRyYWluQWNjZXB0ZWRQZXJzaXN0ZW5jZVdvcmssXG4gIHdyaXRlR3JpZEZTU3RyZWFtLFxuICBvd25HcmlkRlNEb3dubG9hZCxcbiAgU3RvcmFnZU1hbmFnZXJTZXJ2aWNlIGFzIFN0b3JhZ2VNYW5hZ2VyU2VydmljZVR5cGVzLFxuICBEYXRhc3RyZWFtU2VydmljZSxcbiAgU3RvcmFnZVNlcnZpY2UsXG4gIFN0b3JhZ2VTZXJ2aWNlUmVzcG9uc2UsXG4gIFN0b3JhZ2VNdXRhdGlvblJlc3BvbnNlLFxuICBSQlZhbGlkYXRpb25FcnJvcixcbiAgRGF0YXN0cmVhbVNlcnZpY2VSZXNwb25zZSxcbiAgRGF0YXN0cmVhbSxcbiAgQXR0YWNobWVudCxcbiAgUmVjb3JkQXVkaXRNb2RlbCxcbiAgUmVjb3JkQXVkaXRQYXJhbXMsXG4gIEludGVncmF0aW9uQXVkaXRNb2RlbCxcbiAgSW50ZWdyYXRpb25BdWRpdFBhcmFtcyxcbiAgUmVjb3JkTW9kZWwsXG4gIHR5cGUgRGVsZXRlZFJlY29yZE1vZGVsLFxuICBSZWNvcmRXcml0ZUNvbmZsaWN0LFxuICB0eXBlIFJlY29yZEZpZWxkV3JpdGVSZXN1bHQsXG4gIGFzc2VydFJlY29yZEZpZWxkUGF0aHMsXG4gIEJyYW5kaW5nTW9kZWwsXG4gIFVzZXJNb2RlbCxcbiAgUm9sZU1vZGVsLFxuICBSZWNvcmRSZWxhdGlvbnNoaXBFeHBhbmRPcHRpb25zLFxuICBSZWNvcmRSZWxhdGlvbnNoaXBHcmFwaCxcbiAgSU5JVElBTF9SRUNPUkRfUkVWSVNJT04sXG4gIFJFQ09SRF9TVE9SQUdFX0NPTkNVUlJFTkNZX0NBUEFCSUxJVFlfVkVSU0lPTixcbiAgaXNDYW5vbmljYWxTYXZlUmVxdWVzdElkLFxuICBpc0RlbGV0ZWRSZWNvcmRMaWZlY3ljbGVPcGVyYXRpb24sXG4gIGlzRGVsZXRlZFJlY29yZExpZmVjeWNsZU9wZXJhdGlvbkZvclN0YXRlLFxuICBpc0RlbGV0ZWRSZWNvcmRMaWZlY3ljbGVTdGF0ZSxcbiAgaXNSZWNvcmRDb25jdXJyZW5jeVJlc29sdXRpb24sXG4gIGlzUmVjb3JkUmV2aXNpb24sXG4gIG5leHRSZWNvcmRSZXZpc2lvbixcbiAgbm9ybWFsaXplQXR0YWNobWVudFN0YWdpbmdGaWxlSWQsXG4gIFR1c1N0b3JhZ2VNYW5hZ2VyRGF0YVN0b3JlLFxuICB0eXBlIERhdGFzdHJlYW1SZXF1ZXN0Q29udGV4dCxcbiAgdHlwZSBSZWNvcmRTdG9yYWdlTXV0YXRpb25PcHRpb25zLFxuICB0eXBlIFN0b3JhZ2VNdXRhdGlvbk5vbkFwcGxpY2F0aW9uUmVhc29uLFxuICB0eXBlIFN0b3JhZ2VTZXJ2aWNlQ2FwYWJpbGl0aWVzLFxufSBmcm9tICdAcmVzZWFyY2hkYXRhYm94L3JlZGJveC1jb3JlL2V4dGVuc2lvbnMvc3RvcmFnZSc7XG5pbXBvcnQgdHlwZSB7XG4gIFJlY29yZFNjaGVtYUFydGlmYWN0SW5wdXQsXG4gIFJlY29yZFNjaGVtYUFydGlmYWN0TW9kZWwsXG4gIFJlY29yZFNjaGVtYUFydGlmYWN0UXVlcnksXG4gIFJlY29yZFNjaGVtYUFydGlmYWN0U3VtbWFyeSxcbiAgUmVjb3JkU2NoZW1hQXV0aG9yaXphdGlvbkdyYW50UXVlcnksXG4gIFJlY29yZFNjaGVtYVJlZmVyZW5jZUlucHV0LFxuICBSZWNvcmRTY2hlbWFSZWZlcmVuY2VNb2RlbCxcbiAgUmVjb3JkU2NoZW1hUmVmZXJlbmNlUXVlcnksXG59IGZyb20gJ0ByZXNlYXJjaGRhdGFib3gvcmVkYm94LWNvcmUvZXh0ZW5zaW9ucy9zdG9yYWdlJztcbmltcG9ydCB7IEV4cG9ydEpTT05UcmFuc2Zvcm1lciB9IGZyb20gJ0ByZXNlYXJjaGRhdGFib3gvcmVkYm94LWNvcmUvZXh0ZW5zaW9ucy9zdG9yYWdlJztcbmltcG9ydCB7IG5vcm1hbGl6ZVJlY29yZFJlbGF0aW9ucywgTm9ybWFsaXplZFJlY29yZFJlbGF0aW9uIH0gZnJvbSAnQHJlc2VhcmNoZGF0YWJveC9yZWRib3gtY29yZS9leHRlbnNpb25zL3N0b3JhZ2UnO1xuaW1wb3J0IHsgUkVDT1JEX1NDSEVNQV9SRUZFUkVOQ0VfS0VZX1BBVFRFUk4gfSBmcm9tICcuL3NjaGVtYUNvbnN0YW50cy5qcyc7XG5pbXBvcnQge1xuICBSRUNPUkRfU0NIRU1BX1JFRkVSRU5DRV9RVUVSWV9MSU1JVF9NQVgsXG4gIFJFQ09SRF9TQ0hFTUFfU1RPUkFHRV9DT0RFUyxcbiAgUmVjb3JkU2NoZW1hUGVyc2lzdGVuY2VFcnJvcixcbiAgYXJ0aWZhY3RDb250ZW50SWRlbnRpdHksXG4gIGFydGlmYWN0TW9kZWxGcm9tRG9jdW1lbnQsXG4gIGlzRHVwbGljYXRlS2V5RXJyb3IsXG4gIHJlZmVyZW5jZUNvbnRlbnRJZGVudGl0eSxcbiAgcmVmZXJlbmNlTW9kZWxGcm9tRG9jdW1lbnQsXG4gIHZhbGlkYXRlUmVjb3JkU2NoZW1hQXJ0aWZhY3RJbnB1dCxcbiAgdmFsaWRhdGVSZWNvcmRTY2hlbWFEaWdlc3QsXG4gIHZhbGlkYXRlUmVjb3JkU2NoZW1hUmVmZXJlbmNlSW5wdXQsXG59IGZyb20gJy4vcmVjb3JkU2NoZW1hQ29kZWMuanMnO1xuXG5jb25zdCB7IGZsYXR0ZW4gfSA9IHRyYW5zZm9ybXM7XG5jb25zdCBVVEY4X0JPTSA9ICdcXHVGRUZGJztcblxuY29uc3QgQ1NWX0RBTkdFUk9VU19QUkVGSVggPSAvXls9K1xcLUBcXHRcXHJcXG5dLztcbmZ1bmN0aW9uIHNhbml0aXplQ3N2Q2VsbCh2YWx1ZTogdW5rbm93bik6IHVua25vd24ge1xuICBpZiAodHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyAmJiBDU1ZfREFOR0VST1VTX1BSRUZJWC50ZXN0KHZhbHVlKSkge1xuICAgIHJldHVybiBcIidcIiArIHZhbHVlO1xuICB9XG4gIGlmIChBcnJheS5pc0FycmF5KHZhbHVlKSkge1xuICAgIHJldHVybiB2YWx1ZS5tYXAoc2FuaXRpemVDc3ZDZWxsKTtcbiAgfVxuICBpZiAoXG4gICAgdmFsdWUgIT0gbnVsbCAmJlxuICAgIHR5cGVvZiB2YWx1ZSA9PT0gJ29iamVjdCcgJiZcbiAgICAoT2JqZWN0LmdldFByb3RvdHlwZU9mKHZhbHVlKSA9PT0gT2JqZWN0LnByb3RvdHlwZSB8fCBPYmplY3QuZ2V0UHJvdG90eXBlT2YodmFsdWUpID09PSBudWxsKVxuICApIHtcbiAgICByZXR1cm4gc2FuaXRpemVDc3ZSZWNvcmQodmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pO1xuICB9XG4gIHJldHVybiB2YWx1ZTtcbn1cblxuZnVuY3Rpb24gc2FuaXRpemVDc3ZSZWNvcmQocmVjb3JkOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHtcbiAgY29uc3Qgc2FuaXRpemVkOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9IHt9O1xuICBmb3IgKGNvbnN0IGtleSBvZiBPYmplY3Qua2V5cyhyZWNvcmQpKSB7XG4gICAgc2FuaXRpemVkW2tleV0gPSBzYW5pdGl6ZUNzdkNlbGwocmVjb3JkW2tleV0pO1xuICB9XG4gIHJldHVybiBzYW5pdGl6ZWQ7XG59XG5cbmltcG9ydCBfID0gcmVxdWlyZSgnbG9kYXNoJyk7XG5pbXBvcnQgdHlwZSB7IFBlcnNpc3RlbmNlT3duZXIgfSBmcm9tICdAcmVzZWFyY2hkYXRhYm94L3JlZGJveC1jb3JlL2V4dGVuc2lvbnMvc3RvcmFnZSc7XG5pbXBvcnQgdHlwZSB7IFN0b3JhZ2VDb2xsYWJvcmF0b3JzIH0gZnJvbSAnLi4vY29sbGFib3JhdG9ycy5qcyc7XG50eXBlIEpzb25NYXAgPSBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPjtcbnR5cGUgU3RvcmFnZVJlY29yZCA9IFJlY29yZE1vZGVsO1xudHlwZSBNb25nb1JlY29yZERvY3VtZW50ID0gRG9jdW1lbnQ7XG50eXBlIEF0dGFjaG1lbnREZXNjcmlwdG9yID0gSnNvbk1hcCAmIHsgdHlwZT86IHN0cmluZzsgZmlsZUlkPzogc3RyaW5nIH07XG50eXBlIERhdGFzdHJlYW1Db250ZW50ID0geyByZWFkc3RyZWFtPzogTm9kZUpTLlJlYWRhYmxlU3RyZWFtOyBib2R5PzogQnVmZmVyIHwgc3RyaW5nIH0gJiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPjtcbi8qKiBBZGFwdGVyLXByaXZhdGUgc3RydWN0dXJhbCBwb3J0OiBkbyBub3Qgc2hhcmUgZHJpdmVyIGNsYXNzZXMgYWNyb3NzIGluc3RhbGxlZCBwYWNrYWdlIGNvcGllcy4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgU2NoZW1hUmVhZE9wdGlvbnMge1xuICBwcm9qZWN0aW9uPzogUmVjb3JkPHN0cmluZywgMCB8IDE+O1xuICBzb3J0PzogUmVjb3JkPHN0cmluZywgMSB8IC0xPjtcbiAgbGltaXQ/OiBudW1iZXI7XG59XG5leHBvcnQgaW50ZXJmYWNlIFNjaGVtYURvY3VtZW50UmVwb3NpdG9yeSB7XG4gIGZpbmRPbmUoY3JpdGVyaWE6IERvY3VtZW50LCBvcHRpb25zPzogU2NoZW1hUmVhZE9wdGlvbnMpOiBQcm9taXNlPERvY3VtZW50IHwgbnVsbD47XG4gIGluc2VydE9uZShkb2N1bWVudDogRG9jdW1lbnQpOiBQcm9taXNlPHVua25vd24+O1xuICB1cGRhdGVPbmUoY3JpdGVyaWE6IERvY3VtZW50LCB1cGRhdGU6IERvY3VtZW50KTogUHJvbWlzZTx7IG1hdGNoZWRDb3VudDogbnVtYmVyIH0+O1xuICBkZWxldGVPbmUoY3JpdGVyaWE6IERvY3VtZW50KTogUHJvbWlzZTx1bmtub3duPjtcbiAgbGlzdChjcml0ZXJpYTogRG9jdW1lbnQsIG9wdGlvbnM/OiBTY2hlbWFSZWFkT3B0aW9ucyk6IFByb21pc2U8RG9jdW1lbnRbXT47XG59XG5cbmV4cG9ydCB7XG4gIFJFQ09SRF9TQ0hFTUFfQVJUSUZBQ1RfSU5ERVhFUyxcbiAgUkVDT1JEX1NDSEVNQV9BVVRIT1JJWkFUSU9OX0NVUlNPUl9JTkRFWF9LRVksXG4gIFJFQ09SRF9TQ0hFTUFfQVVUSE9SSVpBVElPTl9DVVJTT1JfSU5ERVhfTkFNRSxcbiAgUkVDT1JEX1NDSEVNQV9BVVRIT1JJWkFUSU9OX0xPT0tVUF9NQVhfVElNRV9NUyxcbiAgUkVDT1JEX1NDSEVNQV9SRUZFUkVOQ0VfSU5ERVhFUyxcbiAgaW5kZXhLZXlzRXF1YWwsXG4gIGluZGV4T3B0aW9uc0VxdWFsLFxufSBmcm9tICcuL3NjaGVtYUluZGV4ZXMuanMnO1xuXG5pbXBvcnQgeyBSRUNPUkRfU0NIRU1BX0FVVEhPUklaQVRJT05fTE9PS1VQX01BWF9USU1FX01TIH0gZnJvbSAnLi9zY2hlbWFJbmRleGVzLmpzJztcbnR5cGUgUmVsYXRlZFJlY29yZHNDb250ZXh0ID0ge1xuICByb290T2lkOiBzdHJpbmc7XG4gIHByb2Nlc3NlZFJlbGF0aW9uc2hpcHM6IHN0cmluZ1tdO1xuICByZWxhdGVkT2JqZWN0czogUmVjb3JkPHN0cmluZywgTW9uZ29SZWNvcmREb2N1bWVudFtdPjtcbiAgZWRnZXM6IEFycmF5PHtcbiAgICByZWxhdGlvbklkOiBzdHJpbmc7XG4gICAgbGFiZWw/OiBzdHJpbmc7XG4gICAgc291cmNlT2lkOiBzdHJpbmc7XG4gICAgdGFyZ2V0T2lkOiBzdHJpbmc7XG4gICAgdGFyZ2V0UmVjb3JkVHlwZTogc3RyaW5nO1xuICB9PjtcbiAgb21pdHRlZEJ5QWNjZXNzOiBSZWNvcmQ8c3RyaW5nLCBudW1iZXI+O1xuICB2aXNpdGVkVHJhdmVyc2FsS2V5czogU2V0PHN0cmluZz47XG4gIHZpc2l0ZWRFZGdlS2V5czogU2V0PHN0cmluZz47XG4gIHZpc2l0ZWRSZWxhdGVkT2JqZWN0S2V5czogU2V0PHN0cmluZz47XG59O1xuXG5pbXBvcnQge1xuICBwcmlzbWFEYXRhYmFzZSxcbiAgbW9uZ29EYXRhYmFzZSxcbiAgcHJpc21hTW9kZWxGaWx0ZXIsXG4gIGFzc2VydEpzb25WYWx1ZSxcbiAgc3RvcmFnZUF1ZGl0RmllbGRzLFxuICBub3JtYWxpemVQZXJzaXN0ZW5jZUZpZWxkLFxuICBwZXJzaXN0ZW5jZVN0cmluZ1RpbWVzdGFtcHMsXG4gIHJlcXVpcmVQZXJzaXN0ZW5jZUluZGV4LFxuICBwcmlzbWFSZWNvcmRTbmFwc2hvdCxcbn0gZnJvbSAnQHJlc2VhcmNoZGF0YWJveC9yZWRib3gtY29yZS9leHRlbnNpb25zL3N0b3JhZ2UnO1xuaW1wb3J0IHR5cGUgeyBTdG9yYWdlUHJpc21hQ2xpZW50IH0gZnJvbSAnQHJlc2VhcmNoZGF0YWJveC9yZWRib3gtY29yZS9leHRlbnNpb25zL3N0b3JhZ2UnO1xuaW1wb3J0IHsgcHJpc21hU2NoZW1hRG9jdW1lbnRzIH0gZnJvbSAnLi9QcmlzbWFTY2hlbWFEb2N1bWVudHMuanMnO1xuaW1wb3J0IHsgcHJpc21hUmVjb3JkRG9jdW1lbnRzIH0gZnJvbSAnLi9QcmlzbWFSZWNvcmREb2N1bWVudHMuanMnO1xuaW1wb3J0IHsgaW5zcGVjdFByaXNtYVN0YWdlZFN0b3JhZ2UgfSBmcm9tICcuL3ByZWZsaWdodC5qcyc7XG5mdW5jdGlvbiBhdWRpdERvY3VtZW50KGNvbGxlY3Rpb246ICdyZWNvcmRhdWRpdCcgfCAnaW50ZWdyYXRpb25hdWRpdCcsIHBheWxvYWQ6IG9iamVjdCk6IERvY3VtZW50IHtcbiAgY29uc3QgZmllbGRzID0gc3RvcmFnZUF1ZGl0RmllbGRzKGNvbGxlY3Rpb24pO1xuICBjb25zdCBpbnB1dDogRG9jdW1lbnQgPSB7IC4uLnBheWxvYWQgfTtcbiAgY29uc3QgcmVzdWx0OiBEb2N1bWVudCA9IHt9O1xuICBjb25zdCBub3cgPSBwZXJzaXN0ZW5jZVN0cmluZ1RpbWVzdGFtcHMoe30sIGZhbHNlKS5jcmVhdGVkQXQ7XG4gIGZvciAoY29uc3QgW25hbWUsIGRlc2NyaXB0b3JdIG9mIE9iamVjdC5lbnRyaWVzKGZpZWxkcykpIHtcbiAgICBpZiAobmFtZSA9PT0gJ2lkJykgY29udGludWU7XG4gICAgY29uc3QgdHlwZSA9IFJlZmxlY3QuZ2V0KGRlc2NyaXB0b3IsICd0eXBlJyk7XG4gICAgY29uc3QgdmFsdWUgPVxuICAgICAgaW5wdXRbbmFtZV0gPT09IHVuZGVmaW5lZCAmJiBbJ2NyZWF0ZWRBdCcsICd1cGRhdGVkQXQnLCAnZGF0ZUNyZWF0ZWQnXS5pbmNsdWRlcyhuYW1lKSA/IG5vdyA6IGlucHV0W25hbWVdO1xuICAgIHJlc3VsdFtuYW1lXSA9IG5vcm1hbGl6ZVBlcnNpc3RlbmNlRmllbGQodmFsdWUsIHsgdHlwZSB9LCBmYWxzZSk7XG4gIH1cbiAgdHJ5IHtcbiAgICBhc3NlcnRKc29uVmFsdWUocmVzdWx0KTtcbiAgfSBjYXRjaCB7XG4gICAgdGhyb3cgbmV3IFBlcnNpc3RlbmNlRXJyb3IoJ3N0b3JhZ2UtdmFsaWRhdGlvbicsICdBdWRpdCBmaWVsZHMgcmVxdWlyZSBmaW5pdGUgcGxhaW4gSlNPTiB2YWx1ZXMuJyk7XG4gIH1cbiAgcmV0dXJuIHJlc3VsdDtcbn1cbmNvbnN0IHNhdmVzT2YgPSAoaW50ZW50OiBEb2N1bWVudCk6IERvY3VtZW50W10gPT5cbiAgaW50ZW50LnBlbmRpbmcgIT09IHRydWVcbiAgICA/IFtdXG4gICAgOiBBcnJheS5pc0FycmF5KGludGVudC5zYXZlcylcbiAgICAgID8gaW50ZW50LnNhdmVzXG4gICAgICA6IFsncmVhZHknLCAnaW5pdGlhbGlzaW5nJ10uaW5jbHVkZXMoaW50ZW50LnJlYWRpbmVzcylcbiAgICAgICAgPyBbXG4gICAgICAgICAgICB7XG4gICAgICAgICAgICAgIHNhdmVUb2tlbjogaW50ZW50LnNhdmVUb2tlbixcbiAgICAgICAgICAgICAgcmVhZGluZXNzOiBpbnRlbnQucmVhZGluZXNzLFxuICAgICAgICAgICAgICByZXF1ZXN0ZWRBdDogaW50ZW50LnJlcXVlc3RlZEF0LFxuICAgICAgICAgICAgICBpbnRlbnRzOiBpbnRlbnQuaW50ZW50cyA/PyBbXSxcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgXVxuICAgICAgICA6IFtdO1xuY29uc3QgZGVyaXZlZCA9IChpbnRlbnQ6IERvY3VtZW50LCBzYXZlczogRG9jdW1lbnRbXSk6IERvY3VtZW50ID0+ICh7XG4gIC4uLmludGVudCxcbiAgc2F2ZXMsXG4gIGludGVudHM6IF8udW5pcUJ5KFxuICAgIHNhdmVzLmZsYXRNYXAoc2F2ZSA9PiBzYXZlLmludGVudHMgPz8gW10pLFxuICAgIHZhbHVlID0+IEpTT04uc3RyaW5naWZ5KHZhbHVlKVxuICApLFxuICByZWFkaW5lc3M6XG4gICAgc2F2ZXMubGVuZ3RoID09PSAwID8gJ2FiYW5kb25lZCcgOiBzYXZlcy5zb21lKHNhdmUgPT4gc2F2ZS5yZWFkaW5lc3MgPT09ICdpbml0aWFsaXNpbmcnKSA/ICdpbml0aWFsaXNpbmcnIDogJ3JlYWR5JyxcbiAgcGVuZGluZzogc2F2ZXMubGVuZ3RoID4gMCxcbn0pO1xuXG5leHBvcnQgY2xhc3MgUHJpc21hU3RvcmFnZSBpbXBsZW1lbnRzIFN0b3JhZ2VTZXJ2aWNlLCBEYXRhc3RyZWFtU2VydmljZSB7XG4gIGdyaWRGc0J1Y2tldCE6IG1vbmdvZGIuR3JpZEZTQnVja2V0O1xuXG4gIHJlY29yZENvbCE6IFJlY29yZERvY3VtZW50cztcblxuICBkZWxldGVkUmVjb3JkQ29sITogUmVjb3JkRG9jdW1lbnRzO1xuXG4gIHJlY29yZElkZW50aXR5Q29sITogUmVjb3JkRG9jdW1lbnRzO1xuXG4gIHByb3RlY3RlZCBfcmVxdWlyZWRJbmRpY2VzUmVhZHkgPSBmYWxzZTtcblxuICBwcml2YXRlIHJlYWRvbmx5IGJpbmFyeUFwcDogUGVyc2lzdGVuY2VPd25lcjtcbiAgcHJvdGVjdGVkIGxvZ0hlYWRlciA9ICdNb25nb1N0b3JhZ2VTZXJ2aWNlOjonO1xuXG4gIHByaXZhdGUgYmluYXJ5UmVnaXN0ZXJlZCA9IGZhbHNlO1xuXG4gIHByaXZhdGUgYmluYXJ5Q2xvc2luZyA9IGZhbHNlO1xuXG4gIHByaXZhdGUgYmluYXJ5QWN0aXZlID0gbmV3IFNldDxQcm9taXNlPHVua25vd24+PigpO1xuXG4gIHByb3RlY3RlZCBhc3luYyBwcmVwYXJlR3JpZEZzKCk6IFByb21pc2U8dm9pZD4ge1xuICAgIGlmICghdGhpcy5iaW5hcnlSZWdpc3RlcmVkKSB7XG4gICAgICByZWdpc3RlclBlcnNpc3RlbmNlUmVzb3VyY2UodGhpcy5iaW5hcnlBcHAsICdzdG9yYWdlLWdyaWRmcycsIHtcbiAgICAgICAgcXVpZXNjZTogKCkgPT4ge1xuICAgICAgICAgIHRoaXMuYmluYXJ5Q2xvc2luZyA9IHRydWU7XG4gICAgICAgIH0sXG4gICAgICAgIGRyYWluOiBhc3luYyAoKSA9PiB7XG4gICAgICAgICAgdGhpcy5iaW5hcnlDbG9zaW5nID0gdHJ1ZTtcbiAgICAgICAgICBhd2FpdCBkcmFpbkFjY2VwdGVkUGVyc2lzdGVuY2VXb3JrKHRoaXMuYmluYXJ5QXBwKTtcbiAgICAgICAgICB3aGlsZSAodGhpcy5iaW5hcnlBY3RpdmUuc2l6ZSkgYXdhaXQgUHJvbWlzZS5hbGxTZXR0bGVkKHRoaXMuYmluYXJ5QWN0aXZlKTtcbiAgICAgICAgfSxcbiAgICAgICAgY2xvc2U6IGFzeW5jICgpID0+IHtcbiAgICAgICAgICB0aGlzLmdyaWRGc0J1Y2tldCA9IHVuZGVmaW5lZDtcbiAgICAgICAgICB0aGlzLl9yZXF1aXJlZEluZGljZXNSZWFkeSA9IGZhbHNlO1xuICAgICAgICAgIHRoaXMuYmluYXJ5UmVnaXN0ZXJlZCA9IGZhbHNlO1xuICAgICAgICB9LFxuICAgICAgfSk7XG4gICAgICB0aGlzLmJpbmFyeVJlZ2lzdGVyZWQgPSB0cnVlO1xuICAgICAgdGhpcy5iaW5hcnlDbG9zaW5nID0gZmFsc2U7XG4gICAgfVxuICAgIC8vIFRoZSBCU09OIDcgYnVja2V0IG11c3QgdXNlIGl0cyBvd24gZHJpdmVyIERiLCBuZXZlciB0aGUgQlNPTiA2IE9STSBtYW5hZ2VyLlxuICAgIC8vIFJlY29yZCBtZXRhZGF0YSB1c2VzIHRoZSBzZWxlY3RlZCBkb2N1bWVudCBvd25lciBpbmRlcGVuZGVudGx5IG9mIGJ5dGVzLlxuICAgIHRoaXMuZ3JpZEZzQnVja2V0ID0gbmV3IG1vbmdvZGIuR3JpZEZTQnVja2V0KGF3YWl0IHRoaXMuZ3JpZEZzRGF0YWJhc2UoKSk7XG4gIH1cblxuICBwcml2YXRlIGJpbmFyeU9wZXJhdGlvbjxUPihvcGVyYXRpb246ICgpID0+IFByb21pc2U8VD4pOiBQcm9taXNlPFQ+IHtcbiAgICBpZiAodGhpcy5iaW5hcnlDbG9zaW5nICYmICFwZXJzaXN0ZW5jZVJlYWR5KHRoaXMuYmluYXJ5QXBwKSlcbiAgICAgIHJldHVybiBQcm9taXNlLnJlamVjdChuZXcgRXJyb3IoJ1N0b3JhZ2UgYnl0ZSBvd25lciBpcyBkcmFpbmluZy4nKSk7XG4gICAgcmV0dXJuIHRoaXMudHJhY2tCaW5hcnkoUHJvbWlzZS5yZXNvbHZlKCkudGhlbihvcGVyYXRpb24pKTtcbiAgfVxuXG4gIHByaXZhdGUgdHJhY2tCaW5hcnk8VD4ocGVuZGluZzogUHJvbWlzZTxUPik6IFByb21pc2U8VD4ge1xuICAgIHRoaXMuYmluYXJ5QWN0aXZlLmFkZChwZW5kaW5nKTtcbiAgICB2b2lkIHBlbmRpbmcudGhlbihcbiAgICAgICgpID0+IHRoaXMuYmluYXJ5QWN0aXZlLmRlbGV0ZShwZW5kaW5nKSxcbiAgICAgICgpID0+IHRoaXMuYmluYXJ5QWN0aXZlLmRlbGV0ZShwZW5kaW5nKVxuICAgICk7XG4gICAgcmV0dXJuIHBlbmRpbmc7XG4gIH1cblxuICBjb25zdHJ1Y3RvcihcbiAgICBhcHA6IFBlcnNpc3RlbmNlT3duZXIsXG4gICAgcHJpdmF0ZSByZWFkb25seSBjb2xsYWJvcmF0b3JzOiBTdG9yYWdlQ29sbGFib3JhdG9yc1xuICApIHtcbiAgICB0aGlzLmJpbmFyeUFwcCA9IGFwcDtcbiAgfVxuXG4gIHByaXZhdGUgZ2V0VXVpZCgpOiBzdHJpbmcge1xuICAgIHJldHVybiByYW5kb21VVUlEKCkucmVwbGFjZSgvLS9nLCAnJyk7XG4gIH1cblxuICBwcml2YXRlIGdldEVycm9yTWVzc2FnZShlcnI6IHVua25vd24pOiBzdHJpbmcge1xuICAgIGlmIChlcnIgaW5zdGFuY2VvZiBFcnJvcikge1xuICAgICAgY29uc3QgbWVzc2FnZVBhcnRzID0gW2Vyci5tZXNzYWdlXTtcbiAgICAgIGNvbnN0IGNhdXNlTWVzc2FnZSA9XG4gICAgICAgIGVyci5jYXVzZSBpbnN0YW5jZW9mIEVycm9yID8gZXJyLmNhdXNlLm1lc3NhZ2UgOiB0eXBlb2YgZXJyLmNhdXNlID09PSAnc3RyaW5nJyA/IGVyci5jYXVzZSA6IHVuZGVmaW5lZDtcbiAgICAgIGlmIChjYXVzZU1lc3NhZ2UgIT0gbnVsbCAmJiBjYXVzZU1lc3NhZ2UgIT09ICcnICYmIGNhdXNlTWVzc2FnZSAhPT0gZXJyLm1lc3NhZ2UpIHtcbiAgICAgICAgbWVzc2FnZVBhcnRzLnB1c2goYENhdXNlOiAke2NhdXNlTWVzc2FnZX1gKTtcbiAgICAgIH1cbiAgICAgIHJldHVybiBtZXNzYWdlUGFydHMuam9pbignXFxuJyk7XG4gICAgfVxuICAgIHJldHVybiBTdHJpbmcoZXJyKTtcbiAgfVxuXG4gIHByaXZhdGUgc3VwcG9ydHNBdG9taWNNdXRhdGlvbihjb2xsZWN0aW9uOiBSZWNvcmREb2N1bWVudHMgfCB1bmRlZmluZWQpOiBjb2xsZWN0aW9uIGlzIFJlY29yZERvY3VtZW50cyB7XG4gICAgcmV0dXJuIHRoaXMuX3JlcXVpcmVkSW5kaWNlc1JlYWR5ICYmIGNvbGxlY3Rpb24gIT09IHVuZGVmaW5lZDtcbiAgfVxuICBwdWJsaWMgZ2V0Q2FwYWJpbGl0aWVzKCk6IFN0b3JhZ2VTZXJ2aWNlQ2FwYWJpbGl0aWVzIHtcbiAgICByZXR1cm4gdGhpcy5fcmVxdWlyZWRJbmRpY2VzUmVhZHkgJiYgdGhpcy5yZWNvcmRDb2wgJiYgdGhpcy5kZWxldGVkUmVjb3JkQ29sICYmIHRoaXMucmVjb3JkSWRlbnRpdHlDb2xcbiAgICAgID8geyByZWNvcmRDb25jdXJyZW5jeTogUkVDT1JEX1NUT1JBR0VfQ09OQ1VSUkVOQ1lfQ0FQQUJJTElUWV9WRVJTSU9OIH1cbiAgICAgIDoge307XG4gIH1cblxuICBwcml2YXRlIGNyZWF0ZU11dGF0aW9uUmVzcG9uc2Uob2lkOiBzdHJpbmcsIG9wdGlvbnM/OiBSZWNvcmRTdG9yYWdlTXV0YXRpb25PcHRpb25zKTogU3RvcmFnZU11dGF0aW9uUmVzcG9uc2Uge1xuICAgIGNvbnN0IHJlc3BvbnNlID0gbmV3IFN0b3JhZ2VNdXRhdGlvblJlc3BvbnNlKCk7XG4gICAgcmVzcG9uc2Uub2lkID0gb2lkO1xuICAgIGlmIChpc0Nhbm9uaWNhbFNhdmVSZXF1ZXN0SWQob3B0aW9ucz8ucmVxdWVzdElkKSkgcmVzcG9uc2UucmVxdWVzdElkID0gb3B0aW9ucy5yZXF1ZXN0SWQ7XG4gICAgaWYgKGlzUmVjb3JkQ29uY3VycmVuY3lSZXNvbHV0aW9uKG9wdGlvbnM/LnJlc29sdXRpb24pKSByZXNwb25zZS5yZXNvbHV0aW9uID0gb3B0aW9ucy5yZXNvbHV0aW9uO1xuICAgIHJldHVybiByZXNwb25zZTtcbiAgfVxuXG4gIHByaXZhdGUgbm90QXBwbGllZChcbiAgICByZXNwb25zZTogU3RvcmFnZU11dGF0aW9uUmVzcG9uc2UsXG4gICAgcmVhc29uOiBTdG9yYWdlTXV0YXRpb25Ob25BcHBsaWNhdGlvblJlYXNvbixcbiAgICBtZXNzYWdlID0gJ1JlY29yZCBtdXRhdGlvbiB3YXMgbm90IGFwcGxpZWQnXG4gICk6IFN0b3JhZ2VNdXRhdGlvblJlc3BvbnNlIHtcbiAgICByZXNwb25zZS5zdWNjZXNzID0gZmFsc2U7XG4gICAgcmVzcG9uc2UuYXBwbGljYXRpb25TdGF0ZSA9ICdub3QtYXBwbGllZCc7XG4gICAgcmVzcG9uc2Uubm9uQXBwbGljYXRpb25SZWFzb24gPSByZWFzb247XG4gICAgcmVzcG9uc2UubWVzc2FnZSA9IG1lc3NhZ2U7XG4gICAgcmV0dXJuIHJlc3BvbnNlO1xuICB9XG5cbiAgcHJpdmF0ZSB1bmtub3duTXV0YXRpb24ocmVzcG9uc2U6IFN0b3JhZ2VNdXRhdGlvblJlc3BvbnNlLCBtZXNzYWdlOiBzdHJpbmcpOiBTdG9yYWdlTXV0YXRpb25SZXNwb25zZSB7XG4gICAgcmVzcG9uc2Uuc3VjY2VzcyA9IGZhbHNlO1xuICAgIHJlc3BvbnNlLmFwcGxpY2F0aW9uU3RhdGUgPSAndW5rbm93bic7XG4gICAgcmVzcG9uc2UubWVzc2FnZSA9IG1lc3NhZ2U7XG4gICAgcmV0dXJuIHJlc3BvbnNlO1xuICB9XG5cbiAgcHJpdmF0ZSBleHBlY3RlZFJldmlzaW9uKFxuICAgIG9wdGlvbnM6IFJlY29yZFN0b3JhZ2VNdXRhdGlvbk9wdGlvbnMgfCB1bmRlZmluZWQsXG4gICAgcmVzcG9uc2U6IFN0b3JhZ2VNdXRhdGlvblJlc3BvbnNlXG4gICk6IG51bWJlciB8IHVuZGVmaW5lZCB8IG51bGwge1xuICAgIGNvbnN0IHByZWNvbmRpdGlvbiA9IG9wdGlvbnM/LnByZWNvbmRpdGlvbjtcbiAgICBpZiAoIXByZWNvbmRpdGlvbikgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICBjb25zdCB7IGV4cGVjdGVkUmV2aXNpb24sIHJlcXVpcmVSZXZpc2lvbiB9ID0gcHJlY29uZGl0aW9uO1xuICAgIGlmIChcbiAgICAgIHR5cGVvZiByZXF1aXJlUmV2aXNpb24gIT09ICdib29sZWFuJyB8fFxuICAgICAgKGV4cGVjdGVkUmV2aXNpb24gPT09IHVuZGVmaW5lZCA/IHJlcXVpcmVSZXZpc2lvbiA6ICFpc1JlY29yZFJldmlzaW9uKGV4cGVjdGVkUmV2aXNpb24pKVxuICAgICkge1xuICAgICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy5lcnJvcihcbiAgICAgICAgYCR7dGhpcy5sb2dIZWFkZXJ9IHJlZnVzaW5nIGEgbXV0YXRpb24gZm9yIG9pZCAke3Jlc3BvbnNlLm9pZH06IHRoZSBzdXBwbGllZCByZXZpc2lvbiBwcmVjb25kaXRpb24gaXMgaW52YWxpZGBcbiAgICAgICk7XG4gICAgICB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJywgJ0EgdmFsaWQgcmVjb3JkIHJldmlzaW9uIGlzIHJlcXVpcmVkJyk7XG4gICAgICByZXR1cm4gbnVsbDtcbiAgICB9XG4gICAgcmV0dXJuIGV4cGVjdGVkUmV2aXNpb247XG4gIH1cblxuICBwcml2YXRlIHJldmlzaW9uU2VsZWN0b3IoZXhwZWN0ZWRSZXZpc2lvbjogbnVtYmVyIHwgdW5kZWZpbmVkKTogSnNvbk1hcCB7XG4gICAgaWYgKGV4cGVjdGVkUmV2aXNpb24gPT09IElOSVRJQUxfUkVDT1JEX1JFVklTSU9OKSB7XG4gICAgICAvLyBBdG9taWMgbGF6eSBjb21wYXRpYmlsaXR5IGZvciBhIGxlZ2FjeSByZWNvcmQgdGhhdCBlc2NhcGVkIHRoZVxuICAgICAgLy8gc2luZ2xlLWxpZnQgbWlncmF0aW9uLiBUaGUgd2lubmluZyAkaW5jIG1ha2VzIGEgc2Vjb25kIG1hdGNoIGZhaWwuXG4gICAgICByZXR1cm4geyAkb3I6IFt7IHJldmlzaW9uOiBJTklUSUFMX1JFQ09SRF9SRVZJU0lPTiB9LCB7IHJldmlzaW9uOiB7ICRleGlzdHM6IGZhbHNlIH0gfV0gfTtcbiAgICB9XG4gICAgaWYgKGV4cGVjdGVkUmV2aXNpb24gIT09IHVuZGVmaW5lZCkgcmV0dXJuIHsgcmV2aXNpb246IGV4cGVjdGVkUmV2aXNpb24gfTtcbiAgICAvLyBUb2tlbmxlc3MgY29tcGF0aWJpbGl0eTogbWF0Y2ggYW55dGhpbmcgdGhhdCBjYW4gc3RpbGwgYmUgYWR2YW5jZWQuXG4gICAgcmV0dXJuIHsgJG9yOiBbeyByZXZpc2lvbjogeyAkbHQ6IE51bWJlci5NQVhfU0FGRV9JTlRFR0VSIH0gfSwgeyByZXZpc2lvbjogeyAkZXhpc3RzOiBmYWxzZSB9IH1dIH07XG4gIH1cblxuICBwcml2YXRlIG11dGF0aW9uU2VsZWN0b3IoaWRlbnRpdHk6IEpzb25NYXAsIGV4cGVjdGVkUmV2aXNpb246IG51bWJlciB8IHVuZGVmaW5lZCk6IEZpbHRlcjxNb25nb1JlY29yZERvY3VtZW50PiB7XG4gICAgcmV0dXJuIHsgJGFuZDogW2lkZW50aXR5LCB0aGlzLnJldmlzaW9uU2VsZWN0b3IoZXhwZWN0ZWRSZXZpc2lvbildIH0gYXMgRmlsdGVyPE1vbmdvUmVjb3JkRG9jdW1lbnQ+O1xuICB9XG5cbiAgcHJpdmF0ZSBsaWZlY3ljbGVNdXRhdGlvblNlbGVjdG9yKFxuICAgIGlkZW50aXR5OiBKc29uTWFwLFxuICAgIGV4cGVjdGVkUmV2aXNpb246IG51bWJlciB8IHVuZGVmaW5lZCxcbiAgICBvcHRpb25zPzogUmVjb3JkU3RvcmFnZU11dGF0aW9uT3B0aW9uc1xuICApOiBGaWx0ZXI8TW9uZ29SZWNvcmREb2N1bWVudD4ge1xuICAgIGNvbnN0IHNlbGVjdG9yID0gdGhpcy5tdXRhdGlvblNlbGVjdG9yKGlkZW50aXR5LCBleHBlY3RlZFJldmlzaW9uKSBhcyBKc29uTWFwO1xuICAgIGNvbnN0IHByZWRpY2F0ZXMgPSBzZWxlY3Rvci4kYW5kIGFzIEpzb25NYXBbXTtcbiAgICBpZiAob3B0aW9ucz8ubGlmZWN5Y2xlPy5leHBlY3RlZFN0YXRlKSB7XG4gICAgICBwcmVkaWNhdGVzLnB1c2goeyBsaWZlY3ljbGVTdGF0ZTogb3B0aW9ucy5saWZlY3ljbGUuZXhwZWN0ZWRTdGF0ZSB9KTtcbiAgICB9XG4gICAgaWYgKG9wdGlvbnM/LmxpZmVjeWNsZT8ub3BlcmF0aW9uSWQpIHtcbiAgICAgIHByZWRpY2F0ZXMucHVzaCh7ICdsaWZlY3ljbGVPcGVyYXRpb24ub3BlcmF0aW9uSWQnOiBvcHRpb25zLmxpZmVjeWNsZS5vcGVyYXRpb25JZCB9KTtcbiAgICB9XG4gICAgcmV0dXJuIHNlbGVjdG9yIGFzIEZpbHRlcjxNb25nb1JlY29yZERvY3VtZW50PjtcbiAgfVxuXG4gIHByaXZhdGUgaXNEdXBsaWNhdGVLZXlFcnJvcihlcnJvcjogdW5rbm93bik6IGJvb2xlYW4ge1xuICAgIHJldHVybiBCb29sZWFuKGVycm9yICYmIHR5cGVvZiBlcnJvciA9PT0gJ29iamVjdCcgJiYgTnVtYmVyKChlcnJvciBhcyBKc29uTWFwKS5jb2RlKSA9PT0gMTEwMDApO1xuICB9XG5cbiAgcHJpdmF0ZSBpc0NlcnRpZmllZENyZWF0ZU5vbkFwcGxpY2F0aW9uKGVycm9yOiB1bmtub3duKTogYm9vbGVhbiB7XG4gICAgaWYgKGVycm9yIGluc3RhbmNlb2YgbW9uZ29kYi5Nb25nb0ludmFsaWRBcmd1bWVudEVycm9yKSByZXR1cm4gdHJ1ZTtcbiAgICBpZiAoIShlcnJvciBpbnN0YW5jZW9mIG1vbmdvZGIuTW9uZ29TZXJ2ZXJFcnJvcikgfHwgZXJyb3IgaW5zdGFuY2VvZiBtb25nb2RiLk1vbmdvV3JpdGVDb25jZXJuRXJyb3IpIHtcbiAgICAgIHJldHVybiBmYWxzZTtcbiAgICB9XG4gICAgY29uc3Qgc2VydmVyRXJyb3IgPSBlcnJvciBhcyBtb25nb2RiLk1vbmdvU2VydmVyRXJyb3IgJiB7XG4gICAgICB3cml0ZUNvbmNlcm5FcnJvcj86IHVua25vd247XG4gICAgICBoYXNFcnJvckxhYmVsPzogKGxhYmVsOiBzdHJpbmcpID0+IGJvb2xlYW47XG4gICAgfTtcbiAgICBpZiAoc2VydmVyRXJyb3Iud3JpdGVDb25jZXJuRXJyb3IpIHJldHVybiBmYWxzZTtcbiAgICBpZiAoc2VydmVyRXJyb3IuaGFzRXJyb3JMYWJlbD8uKCdSZXRyeWFibGVXcml0ZUVycm9yJykpIHJldHVybiBmYWxzZTtcbiAgICBpZiAoc2VydmVyRXJyb3IuaGFzRXJyb3JMYWJlbD8uKCdVbmtub3duVHJhbnNhY3Rpb25Db21taXRSZXN1bHQnKSkgcmV0dXJuIGZhbHNlO1xuICAgIHJldHVybiB0cnVlO1xuICB9XG5cbiAgcHJpdmF0ZSBzdG9yZWRJbmNhcm5hdGlvbklkKHJlY29yZDogSnNvbk1hcCB8IG51bGwgfCB1bmRlZmluZWQpOiBzdHJpbmcgfCB1bmRlZmluZWQge1xuICAgIGNvbnN0IHZhbHVlID0gU3RyaW5nKHJlY29yZD8uaW5jYXJuYXRpb25JZCA/PyAnJykudHJpbSgpO1xuICAgIHJldHVybiBpc0Nhbm9uaWNhbFNhdmVSZXF1ZXN0SWQodmFsdWUpID8gdmFsdWUgOiB1bmRlZmluZWQ7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIGVuc3VyZVJlY29yZElkZW50aXR5KG9pZDogc3RyaW5nLCBzb3VyY2U/OiBKc29uTWFwIHwgbnVsbCk6IFByb21pc2U8c3RyaW5nIHwgdW5kZWZpbmVkPiB7XG4gICAgY29uc3QgaWRlbnRpdGllcyA9IHRoaXMucmVjb3JkSWRlbnRpdHlDb2w7XG4gICAgaWYgKHR5cGVvZiBpZGVudGl0aWVzPy5maW5kT25lICE9PSAnZnVuY3Rpb24nIHx8IHR5cGVvZiBpZGVudGl0aWVzPy5pbnNlcnRPbmUgIT09ICdmdW5jdGlvbicpIHJldHVybiB1bmRlZmluZWQ7XG4gICAgY29uc3QgZXhpc3RpbmcgPSB0aGlzLm11dGF0aW9uRG9jdW1lbnQoYXdhaXQgaWRlbnRpdGllcy5maW5kT25lKHsgcmVkYm94T2lkOiBvaWQgfSkpO1xuICAgIGlmIChleGlzdGluZyA9PT0gdW5kZWZpbmVkKSByZXR1cm4gdW5kZWZpbmVkO1xuICAgIGNvbnN0IGV4aXN0aW5nSWQgPSB0aGlzLnN0b3JlZEluY2FybmF0aW9uSWQoZXhpc3RpbmcpO1xuICAgIGlmIChleGlzdGluZyAhPT0gbnVsbCkgcmV0dXJuIGV4aXN0aW5nSWQ7XG5cbiAgICBjb25zdCBpbmNhcm5hdGlvbklkID0gdGhpcy5zdG9yZWRJbmNhcm5hdGlvbklkKHNvdXJjZSkgPz8gcmFuZG9tVVVJRCgpO1xuICAgIHRyeSB7XG4gICAgICBhd2FpdCBpZGVudGl0aWVzLmluc2VydE9uZSh7IHJlZGJveE9pZDogb2lkLCBpbmNhcm5hdGlvbklkLCBjcmVhdGVkQXQ6IG5ldyBEYXRlKCkudG9JU09TdHJpbmcoKSB9KTtcbiAgICAgIHJldHVybiBpbmNhcm5hdGlvbklkO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBpZiAoIXRoaXMuaXNEdXBsaWNhdGVLZXlFcnJvcihlcnJvcikpIHJldHVybiB1bmRlZmluZWQ7XG4gICAgICBjb25zdCB3aW5uZXIgPSB0aGlzLm11dGF0aW9uRG9jdW1lbnQoYXdhaXQgaWRlbnRpdGllcy5maW5kT25lKHsgcmVkYm94T2lkOiBvaWQgfSkpO1xuICAgICAgcmV0dXJuIHdpbm5lciA9PT0gdW5kZWZpbmVkID8gdW5kZWZpbmVkIDogdGhpcy5zdG9yZWRJbmNhcm5hdGlvbklkKHdpbm5lcik7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBhc3luYyBjbGFpbU5ld1JlY29yZElkZW50aXR5KFxuICAgIG9pZDogc3RyaW5nXG4gICk6IFByb21pc2U8eyBpbmNhcm5hdGlvbklkOiBzdHJpbmcgfSB8IHsgY29sbGlzaW9uOiB0cnVlIH0gfCB1bmRlZmluZWQ+IHtcbiAgICBjb25zdCBpZGVudGl0aWVzID0gdGhpcy5yZWNvcmRJZGVudGl0eUNvbDtcbiAgICBpZiAoXG4gICAgICB0eXBlb2YgaWRlbnRpdGllcz8uZmluZE9uZSAhPT0gJ2Z1bmN0aW9uJyB8fFxuICAgICAgdHlwZW9mIGlkZW50aXRpZXM/Lmluc2VydE9uZSAhPT0gJ2Z1bmN0aW9uJyB8fFxuICAgICAgdHlwZW9mIGlkZW50aXRpZXM/LmRlbGV0ZU9uZSAhPT0gJ2Z1bmN0aW9uJ1xuICAgIClcbiAgICAgIHJldHVybiB1bmRlZmluZWQ7XG4gICAgY29uc3QgZXhpc3RpbmdPd25lciA9IHRoaXMubXV0YXRpb25Eb2N1bWVudChhd2FpdCBpZGVudGl0aWVzLmZpbmRPbmUoeyByZWRib3hPaWQ6IG9pZCB9KSk7XG4gICAgaWYgKGV4aXN0aW5nT3duZXIgPT09IHVuZGVmaW5lZCkgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICBpZiAoZXhpc3RpbmdPd25lciAhPT0gbnVsbCkgcmV0dXJuIHsgY29sbGlzaW9uOiB0cnVlIH07XG5cbiAgICAvLyBMZWdhY3kgc3RhdGUgbWF5IHByZWRhdGUgdGhlIGxlZGdlci4gU2VlZCBpdHMgb3duZXIgYmVmb3JlIHJldHVybmluZyBhXG4gICAgLy8gY29sbGlzaW9uIHNvIGEgY29uY3VycmVudCBwdXJnZSBjYW5ub3QgbWFrZSB0aGUgT0lEIHJldXNhYmxlLlxuICAgIGNvbnN0IGN1cnJlbnQgPSBhd2FpdCB0aGlzLnJlYWRDdXJyZW50U3RhdGUob2lkKTtcbiAgICBpZiAoIWN1cnJlbnQpIHJldHVybiB1bmRlZmluZWQ7XG4gICAgY29uc3QgZXhpc3RpbmdTdGF0ZSA9IGN1cnJlbnQuYWN0aXZlID8/IGN1cnJlbnQudG9tYnN0b25lO1xuICAgIGlmIChleGlzdGluZ1N0YXRlKSB7XG4gICAgICByZXR1cm4gKGF3YWl0IHRoaXMuZW5zdXJlUmVjb3JkSWRlbnRpdHkob2lkLCBleGlzdGluZ1N0YXRlKSkgPyB7IGNvbGxpc2lvbjogdHJ1ZSB9IDogdW5kZWZpbmVkO1xuICAgIH1cblxuICAgIGNvbnN0IGluY2FybmF0aW9uSWQgPSByYW5kb21VVUlEKCk7XG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IGlkZW50aXRpZXMuaW5zZXJ0T25lKHsgcmVkYm94T2lkOiBvaWQsIGluY2FybmF0aW9uSWQsIGNyZWF0ZWRBdDogbmV3IERhdGUoKS50b0lTT1N0cmluZygpIH0pO1xuICAgICAgcmV0dXJuIHsgaW5jYXJuYXRpb25JZCB9O1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICByZXR1cm4gdGhpcy5pc0R1cGxpY2F0ZUtleUVycm9yKGVycm9yKSA/IHsgY29sbGlzaW9uOiB0cnVlIH0gOiB1bmRlZmluZWQ7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBhc3luYyByZWxlYXNlVW51c2VkUmVjb3JkSWRlbnRpdHkob2lkOiBzdHJpbmcsIGluY2FybmF0aW9uSWQ6IHN0cmluZyk6IFByb21pc2U8dm9pZD4ge1xuICAgIGNvbnN0IGlkZW50aXRpZXMgPSB0aGlzLnJlY29yZElkZW50aXR5Q29sO1xuICAgIGlmICh0eXBlb2YgaWRlbnRpdGllcz8uZGVsZXRlT25lICE9PSAnZnVuY3Rpb24nKSByZXR1cm47XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IGN1cnJlbnQgPSBhd2FpdCB0aGlzLnJlYWRDdXJyZW50U3RhdGUob2lkKTtcbiAgICAgIC8vIFVub2JzZXJ2YWJsZSBvciBzdGlsbC1vd25lZCBzdGF0ZSBrZWVwcyB0aGUgY2xhaW06IGEgcGVybWFuZW50IHJvdyBpc1xuICAgICAgLy8gYWx3YXlzIHNhZmVyIHRoYW4gb25lIHJlbGVhc2VkIHdoaWxlIHNvbWV0aGluZyBzdGlsbCByZWZlcnMgdG8gaXQuXG4gICAgICBpZiAoIWN1cnJlbnQgfHwgY3VycmVudC5hY3RpdmUgfHwgY3VycmVudC50b21ic3RvbmUpIHJldHVybjtcbiAgICAgIGF3YWl0IGlkZW50aXRpZXMuZGVsZXRlT25lKHsgcmVkYm94T2lkOiBvaWQsIGluY2FybmF0aW9uSWQgfSk7XG4gICAgfSBjYXRjaCB7XG4gICAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLmVycm9yKGAke3RoaXMubG9nSGVhZGVyfSByZWNvcmRfaWRlbnRpdHlfcmVzZXJ2YXRpb25fcmVsZWFzZV9mYWlsZWRgLCB7XG4gICAgICAgIGV2ZW50OiAncmVjb3JkX2lkZW50aXR5X3Jlc2VydmF0aW9uX3JlbGVhc2VfZmFpbGVkJyxcbiAgICAgICAgb3V0Y29tZTogJ3Vua25vd24nLFxuICAgICAgfSk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBtdXRhdGlvbkRvY3VtZW50KHJlc3VsdDogdW5rbm93bik6IEpzb25NYXAgfCBudWxsIHwgdW5kZWZpbmVkIHtcbiAgICBpZiAocmVzdWx0ID09PSBudWxsKSByZXR1cm4gbnVsbDtcbiAgICBpZiAocmVzdWx0ID09PSB1bmRlZmluZWQpIHJldHVybiB1bmRlZmluZWQ7XG4gICAgaWYgKHR5cGVvZiByZXN1bHQgIT09ICdvYmplY3QnIHx8IEFycmF5LmlzQXJyYXkocmVzdWx0KSkgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICByZXR1cm4gcmVzdWx0IGFzIEpzb25NYXA7XG4gIH1cblxuICBwcml2YXRlIGNvbW1pdHRlZChcbiAgICByZXNwb25zZTogU3RvcmFnZU11dGF0aW9uUmVzcG9uc2UsXG4gICAgZG9jdW1lbnQ6IEpzb25NYXAsXG4gICAga2luZDogJ3VwZGF0ZWQnIHwgJ3JlbW92ZWQnLFxuICAgIGV4cGVjdGVkUmV2aXNpb24/OiBudW1iZXJcbiAgKTogU3RvcmFnZU11dGF0aW9uUmVzcG9uc2Uge1xuICAgIC8vIEEgcmVtb3ZhbCByZXR1cm5zIHRoZSBwcmUtcmVtb3ZhbCBkb2N1bWVudCwgd2hpY2ggbWF5IHByZWRhdGUgdGhlXG4gICAgLy8gcmV2aXNpb24gYmFja2ZpbGw7IGFuIHVwZGF0ZSBhbHdheXMgcmV0dXJucyB0aGUgaW5jcmVtZW50ZWQgdmFsdWUuXG4gICAgY29uc3Qgbm9ybWFsaXplZFJldmlzaW9uID0gaXNSZWNvcmRSZXZpc2lvbihkb2N1bWVudC5yZXZpc2lvbilcbiAgICAgID8gZG9jdW1lbnQucmV2aXNpb25cbiAgICAgIDogZG9jdW1lbnQucmV2aXNpb24gPT0gbnVsbCAmJiBraW5kID09PSAncmVtb3ZlZCdcbiAgICAgICAgPyBJTklUSUFMX1JFQ09SRF9SRVZJU0lPTlxuICAgICAgICA6IHVuZGVmaW5lZDtcbiAgICBpZiAobm9ybWFsaXplZFJldmlzaW9uID09PSB1bmRlZmluZWQpIHtcbiAgICAgIHJldHVybiB0aGlzLnVua25vd25NdXRhdGlvbihyZXNwb25zZSwgJ1N0b3JhZ2UgcmV0dXJuZWQgYW4gaW52YWxpZCBjb21taXR0ZWQgcmV2aXNpb24nKTtcbiAgICB9XG4gICAgY29uc3QgZXhwZWN0ZWRDb21taXR0ZWRSZXZpc2lvbiA9XG4gICAgICBleHBlY3RlZFJldmlzaW9uID09PSB1bmRlZmluZWRcbiAgICAgICAgPyB1bmRlZmluZWRcbiAgICAgICAgOiBraW5kID09PSAndXBkYXRlZCdcbiAgICAgICAgICA/IG5leHRSZWNvcmRSZXZpc2lvbihleHBlY3RlZFJldmlzaW9uKVxuICAgICAgICAgIDogZXhwZWN0ZWRSZXZpc2lvbjtcbiAgICBpZiAoZXhwZWN0ZWRDb21taXR0ZWRSZXZpc2lvbiAhPT0gdW5kZWZpbmVkICYmIG5vcm1hbGl6ZWRSZXZpc2lvbiAhPT0gZXhwZWN0ZWRDb21taXR0ZWRSZXZpc2lvbikge1xuICAgICAgcmV0dXJuIHRoaXMudW5rbm93bk11dGF0aW9uKHJlc3BvbnNlLCAnU3RvcmFnZSByZXR1cm5lZCBhbiBpbmNvbnNpc3RlbnQgY29tbWl0dGVkIHJldmlzaW9uJyk7XG4gICAgfVxuICAgIGNvbnN0IG5vcm1hbGl6ZWQgPSB7IC4uLmRvY3VtZW50LCByZXZpc2lvbjogbm9ybWFsaXplZFJldmlzaW9uIH07XG4gICAgcmVzcG9uc2Uuc3VjY2VzcyA9IHRydWU7XG4gICAgcmVzcG9uc2UuYXBwbGljYXRpb25TdGF0ZSA9ICdhcHBsaWVkJztcbiAgICByZXNwb25zZS5jb21taXR0ZWRSZXZpc2lvbiA9IG5vcm1hbGl6ZWRSZXZpc2lvbjtcbiAgICBpZiAoa2luZCA9PT0gJ3JlbW92ZWQnKSByZXNwb25zZS5yZW1vdmVkUmVjb3JkID0gbm9ybWFsaXplZDtcbiAgICBlbHNlIHJlc3BvbnNlLmNvbW1pdHRlZFJlY29yZCA9IG5vcm1hbGl6ZWQ7XG4gICAgcmV0dXJuIHJlc3BvbnNlO1xuICB9XG5cbiAgcHJpdmF0ZSBicmFuZElkT2YoYnJhbmQ6IEJyYW5kaW5nTW9kZWwgfCBudWxsIHwgdW5kZWZpbmVkKTogc3RyaW5nIHtcbiAgICByZXR1cm4gU3RyaW5nKGJyYW5kPy5pZCA/PyAnJykudHJpbSgpO1xuICB9XG5cbiAgcHJpdmF0ZSBhY3RpdmVJZGVudGl0eShicmFuZDogQnJhbmRpbmdNb2RlbCB8IG51bGwgfCB1bmRlZmluZWQsIG9pZDogc3RyaW5nKTogSnNvbk1hcCB7XG4gICAgY29uc3QgYnJhbmRJZCA9IHRoaXMuYnJhbmRJZE9mKGJyYW5kKTtcbiAgICByZXR1cm4gYnJhbmRJZCA/IHsgcmVkYm94T2lkOiBvaWQsICdtZXRhTWV0YWRhdGEuYnJhbmRJZCc6IGJyYW5kSWQgfSA6IHsgcmVkYm94T2lkOiBvaWQgfTtcbiAgfVxuXG4gIHByaXZhdGUgdG9tYnN0b25lSWRlbnRpdHkoYnJhbmQ6IEJyYW5kaW5nTW9kZWwgfCBudWxsIHwgdW5kZWZpbmVkLCBvaWQ6IHN0cmluZyk6IEpzb25NYXAge1xuICAgIGNvbnN0IGJyYW5kSWQgPSB0aGlzLmJyYW5kSWRPZihicmFuZCk7XG4gICAgLy8gVG9tYnN0b25lcyB3cml0dGVuIGJlZm9yZSB0aGUgbGlmZWN5Y2xlIHdyYXBwZXIgZXhpc3RlZCBvbmx5IGNhcnJ5IHRoZVxuICAgIC8vIGJyYW5kIGluc2lkZSB0aGUgZW1iZWRkZWQgc25hcHNob3QuIEEgcHJlc2VudCB3cmFwcGVyIGJyYW5kIHJlbWFpbnNcbiAgICAvLyBhdXRob3JpdGF0aXZlOiBhbiBpbmNvbnNpc3RlbnQgc25hcHNob3QgbXVzdCBuZXZlciB3aWRlbiBicmFuZCBzY29wZS5cbiAgICByZXR1cm4gYnJhbmRJZFxuICAgICAgPyB7XG4gICAgICAgICAgcmVkYm94T2lkOiBvaWQsXG4gICAgICAgICAgJG9yOiBbXG4gICAgICAgICAgICB7IGJyYW5kSWQgfSxcbiAgICAgICAgICAgIHtcbiAgICAgICAgICAgICAgJGFuZDogW3sgYnJhbmRJZDogeyAkZXhpc3RzOiBmYWxzZSB9IH0sIHsgJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5tZXRhTWV0YWRhdGEuYnJhbmRJZCc6IGJyYW5kSWQgfV0sXG4gICAgICAgICAgICB9LFxuICAgICAgICAgIF0sXG4gICAgICAgIH1cbiAgICAgIDogeyByZWRib3hPaWQ6IG9pZCB9O1xuICB9XG5cbiAgcHJpdmF0ZSBzdGF0aWMgcmVhZG9ubHkgQlJBTkRfSURfUEFUSFMgPSBbXG4gICAgJ2JyYW5kSWQnLFxuICAgICdtZXRhTWV0YWRhdGEuYnJhbmRJZCcsXG4gICAgJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5tZXRhTWV0YWRhdGEuYnJhbmRJZCcsXG4gIF07XG5cbiAgcHJpdmF0ZSBzdG9yZWRCcmFuZElkKHJlY29yZDogSnNvbk1hcCB8IG51bGwgfCB1bmRlZmluZWQpOiBzdHJpbmcge1xuICAgIGZvciAoY29uc3QgcGF0aCBvZiBQcmlzbWFTdG9yYWdlLkJSQU5EX0lEX1BBVEhTKSB7XG4gICAgICBjb25zdCBicmFuZElkID0gU3RyaW5nKF8uZ2V0KHJlY29yZCwgcGF0aCwgJycpID8/ICcnKS50cmltKCk7XG4gICAgICBpZiAoYnJhbmRJZCkgcmV0dXJuIGJyYW5kSWQ7XG4gICAgfVxuICAgIHJldHVybiAnJztcbiAgfVxuXG4gIHByaXZhdGUgdW5zYWZlQ2FuZGlkYXRlRmllbGQoY2FuZGlkYXRlOiBKc29uTWFwKTogc3RyaW5nIHwgdW5kZWZpbmVkIHtcbiAgICByZXR1cm4gT2JqZWN0LmtleXMoY2FuZGlkYXRlKS5maW5kKGtleSA9PiBrZXkuc3RhcnRzV2l0aCgnJCcpIHx8IGtleS5pbmNsdWRlcygnLicpKTtcbiAgfVxuXG4gIHByaXZhdGUgYXN5bmMgcmVhZEN1cnJlbnRTdGF0ZShcbiAgICBvaWQ6IHN0cmluZ1xuICApOiBQcm9taXNlPHsgYWN0aXZlOiBKc29uTWFwIHwgbnVsbDsgdG9tYnN0b25lOiBKc29uTWFwIHwgbnVsbCB9IHwgdW5kZWZpbmVkPiB7XG4gICAgY29uc3QgcmVjb3JkcyA9IHRoaXMucmVjb3JkQ29sO1xuICAgIGNvbnN0IHRvbWJzdG9uZXMgPSB0aGlzLmRlbGV0ZWRSZWNvcmRDb2w7XG4gICAgaWYgKHR5cGVvZiByZWNvcmRzPy5maW5kT25lICE9PSAnZnVuY3Rpb24nIHx8IHR5cGVvZiB0b21ic3RvbmVzPy5maW5kT25lICE9PSAnZnVuY3Rpb24nKSB7XG4gICAgICByZXR1cm4gdW5kZWZpbmVkO1xuICAgIH1cbiAgICBjb25zdCBbYWN0aXZlUmVzdWx0LCB0b21ic3RvbmVSZXN1bHRdID0gYXdhaXQgUHJvbWlzZS5hbGwoW1xuICAgICAgcmVjb3Jkcy5maW5kT25lKHsgcmVkYm94T2lkOiBvaWQgfSksXG4gICAgICB0b21ic3RvbmVzLmZpbmRPbmUoeyByZWRib3hPaWQ6IG9pZCB9KSxcbiAgICBdKTtcbiAgICBjb25zdCBhY3RpdmUgPSB0aGlzLm11dGF0aW9uRG9jdW1lbnQoYWN0aXZlUmVzdWx0KTtcbiAgICBjb25zdCB0b21ic3RvbmUgPSB0aGlzLm11dGF0aW9uRG9jdW1lbnQodG9tYnN0b25lUmVzdWx0KTtcbiAgICBpZiAoYWN0aXZlID09PSB1bmRlZmluZWQgfHwgdG9tYnN0b25lID09PSB1bmRlZmluZWQpIHJldHVybiB1bmRlZmluZWQ7XG4gICAgcmV0dXJuIHsgYWN0aXZlLCB0b21ic3RvbmUgfTtcbiAgfVxuXG4gIHByaXZhdGUgaXNSZXF1ZXN0ZWRCcmFuZChyZWNvcmQ6IEpzb25NYXAgfCBudWxsLCByZXF1ZXN0ZWRCcmFuZElkOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgICByZXR1cm4gcmVjb3JkICE9PSBudWxsICYmICghcmVxdWVzdGVkQnJhbmRJZCB8fCB0aGlzLnN0b3JlZEJyYW5kSWQocmVjb3JkKSA9PT0gcmVxdWVzdGVkQnJhbmRJZCk7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIGNsYXNzaWZ5QWN0aXZlTm9NYXRjaChcbiAgICBicmFuZDogQnJhbmRpbmdNb2RlbCB8IG51bGwgfCB1bmRlZmluZWQsXG4gICAgb2lkOiBzdHJpbmcsXG4gICAgZXhwZWN0ZWRSZXZpc2lvbjogbnVtYmVyIHwgdW5kZWZpbmVkXG4gICk6IFByb21pc2U8U3RvcmFnZU11dGF0aW9uTm9uQXBwbGljYXRpb25SZWFzb24+IHtcbiAgICBjb25zdCBjdXJyZW50ID0gYXdhaXQgdGhpcy5yZWFkQ3VycmVudFN0YXRlKG9pZCk7XG4gICAgaWYgKCFjdXJyZW50KSByZXR1cm4gJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnO1xuICAgIGNvbnN0IHJlcXVlc3RlZEJyYW5kSWQgPSB0aGlzLmJyYW5kSWRPZihicmFuZCk7XG4gICAgaWYgKGN1cnJlbnQuYWN0aXZlKSB7XG4gICAgICBpZiAoIXRoaXMuaXNSZXF1ZXN0ZWRCcmFuZChjdXJyZW50LmFjdGl2ZSwgcmVxdWVzdGVkQnJhbmRJZCkpIHJldHVybiAnYnJhbmQtbWlzbWF0Y2gnO1xuICAgICAgLy8gQSB0b2tlbmxlc3Mgc2VsZWN0b3IgbWF0Y2hlcyBldmVyeSBhZHZhbmNlYWJsZSByZXZpc2lvbiwgc28gYVxuICAgICAgLy8gcHJlc2VudCBpbi1icmFuZCByZWNvcmQgdGhhdCBzdGlsbCBkaWQgbm90IG1hdGNoIGNhbm5vdCBiZSBhZHZhbmNlZC5cbiAgICAgIHJldHVybiBleHBlY3RlZFJldmlzaW9uICE9PSB1bmRlZmluZWQgPyAnc3RhbGUtcmV2aXNpb24nIDogJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnO1xuICAgIH1cbiAgICBpZiAodGhpcy5pc1JlcXVlc3RlZEJyYW5kKGN1cnJlbnQudG9tYnN0b25lLCByZXF1ZXN0ZWRCcmFuZElkKSkgcmV0dXJuICdkZWxldGVkJztcbiAgICByZXR1cm4gJ25vdC1mb3VuZCc7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIGNsYXNzaWZ5TGlmZWN5Y2xlVG9tYnN0b25lTm9NYXRjaChcbiAgICBicmFuZDogQnJhbmRpbmdNb2RlbCB8IG51bGwgfCB1bmRlZmluZWQsXG4gICAgb2lkOiBzdHJpbmcsXG4gICAgZXhwZWN0ZWRSZXZpc2lvbjogbnVtYmVyIHwgdW5kZWZpbmVkLFxuICAgIG9wdGlvbnM/OiBSZWNvcmRTdG9yYWdlTXV0YXRpb25PcHRpb25zXG4gICk6IFByb21pc2U8U3RvcmFnZU11dGF0aW9uTm9uQXBwbGljYXRpb25SZWFzb24+IHtcbiAgICBjb25zdCBjdXJyZW50ID0gYXdhaXQgdGhpcy5yZWFkQ3VycmVudFN0YXRlKG9pZCk7XG4gICAgaWYgKCFjdXJyZW50KSByZXR1cm4gJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnO1xuICAgIGNvbnN0IHJlcXVlc3RlZEJyYW5kSWQgPSB0aGlzLmJyYW5kSWRPZihicmFuZCk7XG4gICAgaWYgKGN1cnJlbnQudG9tYnN0b25lKSB7XG4gICAgICBpZiAoIXRoaXMuaXNSZXF1ZXN0ZWRCcmFuZChjdXJyZW50LnRvbWJzdG9uZSwgcmVxdWVzdGVkQnJhbmRJZCkpIHJldHVybiAnYnJhbmQtbWlzbWF0Y2gnO1xuICAgICAgY29uc3QgY3VycmVudFJldmlzaW9uID0gaXNSZWNvcmRSZXZpc2lvbihjdXJyZW50LnRvbWJzdG9uZS5yZXZpc2lvbilcbiAgICAgICAgPyBjdXJyZW50LnRvbWJzdG9uZS5yZXZpc2lvblxuICAgICAgICA6IElOSVRJQUxfUkVDT1JEX1JFVklTSU9OO1xuICAgICAgaWYgKGV4cGVjdGVkUmV2aXNpb24gIT09IHVuZGVmaW5lZCAmJiBjdXJyZW50UmV2aXNpb24gIT09IGV4cGVjdGVkUmV2aXNpb24pIHJldHVybiAnc3RhbGUtcmV2aXNpb24nO1xuICAgICAgaWYgKFxuICAgICAgICAob3B0aW9ucz8ubGlmZWN5Y2xlPy5leHBlY3RlZFN0YXRlICYmIGN1cnJlbnQudG9tYnN0b25lLmxpZmVjeWNsZVN0YXRlICE9PSBvcHRpb25zLmxpZmVjeWNsZS5leHBlY3RlZFN0YXRlKSB8fFxuICAgICAgICAob3B0aW9ucz8ubGlmZWN5Y2xlPy5vcGVyYXRpb25JZCAmJlxuICAgICAgICAgIF8uZ2V0KGN1cnJlbnQudG9tYnN0b25lLCAnbGlmZWN5Y2xlT3BlcmF0aW9uLm9wZXJhdGlvbklkJykgIT09IG9wdGlvbnMubGlmZWN5Y2xlLm9wZXJhdGlvbklkKVxuICAgICAgKSB7XG4gICAgICAgIHJldHVybiAnbGlmZWN5Y2xlLWNvbmZsaWN0JztcbiAgICAgIH1cbiAgICAgIHJldHVybiAnY2FwYWJpbGl0eS11bmF2YWlsYWJsZSc7XG4gICAgfVxuICAgIGlmICh0aGlzLmlzUmVxdWVzdGVkQnJhbmQoY3VycmVudC5hY3RpdmUsIHJlcXVlc3RlZEJyYW5kSWQpKSByZXR1cm4gJ2xpZmVjeWNsZS1jb25mbGljdCc7XG4gICAgcmV0dXJuICdub3QtZm91bmQnO1xuICB9XG5cbiAgcHJpdmF0ZSByZWNvcmRTY2hlbWFTdWNjZXNzPFREYXRhPihkYXRhOiBURGF0YSk6IFN0b3JhZ2VTZXJ2aWNlUmVzcG9uc2U8VERhdGE+IHtcbiAgICBjb25zdCByZXNwb25zZSA9IG5ldyBTdG9yYWdlU2VydmljZVJlc3BvbnNlPFREYXRhPigpO1xuICAgIHJlc3BvbnNlLnN1Y2Nlc3MgPSB0cnVlO1xuICAgIHJlc3BvbnNlLmRhdGEgPSBkYXRhO1xuICAgIHJldHVybiByZXNwb25zZTtcbiAgfVxuXG4gIHByaXZhdGUgcmVjb3JkU2NoZW1hRmFpbHVyZTxURGF0YT4oXG4gICAgY29kZTogc3RyaW5nLFxuICAgIG1lc3NhZ2U6IHN0cmluZyxcbiAgICBhY3Rpb246IHN0cmluZyxcbiAgICBlcnJvcj86IHVua25vd25cbiAgKTogU3RvcmFnZVNlcnZpY2VSZXNwb25zZTxURGF0YT4ge1xuICAgIGNvbnN0IHJlc3BvbnNlID0gbmV3IFN0b3JhZ2VTZXJ2aWNlUmVzcG9uc2U8VERhdGE+KCk7XG4gICAgcmVzcG9uc2Uuc3VjY2VzcyA9IGZhbHNlO1xuICAgIHJlc3BvbnNlLm1lc3NhZ2UgPSBtZXNzYWdlO1xuICAgIHJlc3BvbnNlLmRldGFpbHMgPSB7IGNvZGUgfTtcbiAgICBjb25zdCBlcnJvclR5cGUgPSBlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubmFtZSA6IHR5cGVvZiBlcnJvcjtcbiAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLmVycm9yKGAke3RoaXMubG9nSGVhZGVyfSAke2FjdGlvbn0gZmFpbGVkICgke2NvZGV9OyAke2Vycm9yVHlwZX0pYCk7XG4gICAgcmV0dXJuIHJlc3BvbnNlO1xuICB9XG5cbiAgcHJpdmF0ZSByZWNvcmRTY2hlbWFGYWlsdXJlRnJvbUVycm9yPFREYXRhPihhY3Rpb246IHN0cmluZywgZXJyb3I6IHVua25vd24pOiBTdG9yYWdlU2VydmljZVJlc3BvbnNlPFREYXRhPiB7XG4gICAgaWYgKGVycm9yIGluc3RhbmNlb2YgUmVjb3JkU2NoZW1hUGVyc2lzdGVuY2VFcnJvcikge1xuICAgICAgcmV0dXJuIHRoaXMucmVjb3JkU2NoZW1hRmFpbHVyZShlcnJvci5jb2RlLCBlcnJvci5tZXNzYWdlLCBhY3Rpb24sIGVycm9yKTtcbiAgICB9XG4gICAgcmV0dXJuIHRoaXMucmVjb3JkU2NoZW1hRmFpbHVyZShcbiAgICAgIFJFQ09SRF9TQ0hFTUFfU1RPUkFHRV9DT0RFUy5TVE9SQUdFX0ZBSUxFRCxcbiAgICAgICdSZWNvcmQgc2NoZW1hIHN0b3JhZ2Ugb3BlcmF0aW9uIGZhaWxlZC4nLFxuICAgICAgYWN0aW9uLFxuICAgICAgZXJyb3JcbiAgICApO1xuICB9XG5cbiAgcHJpdmF0ZSB0aHJvd1JlY29yZFNjaGVtYVJlYWRGYWlsdXJlKGFjdGlvbjogc3RyaW5nLCBlcnJvcjogdW5rbm93bik6IG5ldmVyIHtcbiAgICBpZiAoZXJyb3IgaW5zdGFuY2VvZiBSZWNvcmRTY2hlbWFQZXJzaXN0ZW5jZUVycm9yKSB7XG4gICAgICB0aHJvdyBlcnJvcjtcbiAgICB9XG4gICAgY29uc3QgZXJyb3JUeXBlID0gZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm5hbWUgOiB0eXBlb2YgZXJyb3I7XG4gICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy5lcnJvcihgJHt0aGlzLmxvZ0hlYWRlcn0gJHthY3Rpb259IGZhaWxlZCAoJHtlcnJvclR5cGV9KWApO1xuICAgIHRocm93IG5ldyBSZWNvcmRTY2hlbWFQZXJzaXN0ZW5jZUVycm9yKFxuICAgICAgUkVDT1JEX1NDSEVNQV9TVE9SQUdFX0NPREVTLlNUT1JBR0VfRkFJTEVELFxuICAgICAgJ1JlY29yZCBzY2hlbWEgc3RvcmFnZSByZWFkIGZhaWxlZC4nXG4gICAgKTtcbiAgfVxuXG4gIHByaXZhdGUgcmVjb3JkU2NoZW1hUmVmZXJlbmNlRG9jdW1lbnQocmVmZXJlbmNlOiBSZWNvcmRTY2hlbWFSZWZlcmVuY2VJbnB1dCwgbm93OiBEYXRlKTogRG9jdW1lbnQge1xuICAgIGNvbnN0IGRvY3VtZW50OiBEb2N1bWVudCA9IHtcbiAgICAgIHJlZmVyZW5jZUtleTogcmVmZXJlbmNlLnJlZmVyZW5jZUtleSxcbiAgICAgIGRpZ2VzdDogcmVmZXJlbmNlLmRpZ2VzdCxcbiAgICAgIGtpbmQ6IHJlZmVyZW5jZS5raW5kLFxuICAgICAgYnJhbmQ6IHJlZmVyZW5jZS5icmFuZCxcbiAgICAgIHBvcnRhbDogcmVmZXJlbmNlLnBvcnRhbCxcbiAgICAgIHNjaGVtYUtpbmQ6IHJlZmVyZW5jZS5zY2hlbWFLaW5kLFxuICAgICAgcmVjb3JkVHlwZTogcmVmZXJlbmNlLnJlY29yZFR5cGUsXG4gICAgICBvcGVyYXRpb246IHJlZmVyZW5jZS5vcGVyYXRpb24sXG4gICAgICBjcmVhdGVkQXQ6IG5vdyxcbiAgICAgIHVwZGF0ZWRBdDogbm93LFxuICAgIH07XG4gICAgaWYgKHJlZmVyZW5jZS5raW5kID09PSAnc2F2ZScgfHwgKHJlZmVyZW5jZS5raW5kID09PSAnZ3JhbnQnICYmIHJlZmVyZW5jZS5zY2hlbWFLaW5kID09PSAndXBkYXRlJykpIHtcbiAgICAgIGRvY3VtZW50Lm9pZCA9IHJlZmVyZW5jZS5vaWQ7XG4gICAgfVxuICAgIGlmIChyZWZlcmVuY2Uua2luZCA9PT0gJ3BpbicpIHtcbiAgICAgIGRvY3VtZW50Lm93bmVyID0gcmVmZXJlbmNlLm93bmVyO1xuICAgICAgZG9jdW1lbnQucHVycG9zZSA9IHJlZmVyZW5jZS5wdXJwb3NlO1xuICAgICAgaWYgKHJlZmVyZW5jZS5leHBpcmVzQXQgIT09IHVuZGVmaW5lZCkge1xuICAgICAgICBkb2N1bWVudC5leHBpcmVzQXQgPSByZWZlcmVuY2UuZXhwaXJlc0F0O1xuICAgICAgfVxuICAgIH1cbiAgICByZXR1cm4gZG9jdW1lbnQ7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIGV4aXN0aW5nQXJ0aWZhY3RNYXRjaGVzKGV4aXN0aW5nOiBEb2N1bWVudCwgYXJ0aWZhY3Q6IFJlY29yZFNjaGVtYUFydGlmYWN0SW5wdXQpOiBQcm9taXNlPGJvb2xlYW4+IHtcbiAgICByZXR1cm4gYXJ0aWZhY3RDb250ZW50SWRlbnRpdHkoYXJ0aWZhY3RNb2RlbEZyb21Eb2N1bWVudChleGlzdGluZykpID09PSBhcnRpZmFjdENvbnRlbnRJZGVudGl0eShhcnRpZmFjdCk7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgcHV0UmVjb3JkU2NoZW1hQXJ0aWZhY3QoYXJ0aWZhY3Q6IFJlY29yZFNjaGVtYUFydGlmYWN0SW5wdXQpOiBQcm9taXNlPFN0b3JhZ2VTZXJ2aWNlUmVzcG9uc2U+IHtcbiAgICB0cnkge1xuICAgICAgY29uc3QgdmFsaWRhdGVkID0gdmFsaWRhdGVSZWNvcmRTY2hlbWFBcnRpZmFjdElucHV0KGFydGlmYWN0KTtcbiAgICAgIGNvbnN0IGNvbGxlY3Rpb24gPSB0aGlzLnNjaGVtYUFydGlmYWN0UmVwb3NpdG9yeSgpO1xuICAgICAgY29uc3QgZXhpc3RpbmcgPSBhd2FpdCBjb2xsZWN0aW9uLmZpbmRPbmUoeyBkaWdlc3Q6IHZhbGlkYXRlZC5kaWdlc3QgfSk7XG4gICAgICBpZiAoZXhpc3RpbmcpIHtcbiAgICAgICAgaWYgKGF3YWl0IHRoaXMuZXhpc3RpbmdBcnRpZmFjdE1hdGNoZXMoZXhpc3RpbmcsIHZhbGlkYXRlZCkpIHtcbiAgICAgICAgICByZXR1cm4gdGhpcy5yZWNvcmRTY2hlbWFTdWNjZXNzKHsgZGlnZXN0OiB2YWxpZGF0ZWQuZGlnZXN0IH0pO1xuICAgICAgICB9XG4gICAgICAgIHJldHVybiB0aGlzLnJlY29yZFNjaGVtYUZhaWx1cmUoXG4gICAgICAgICAgUkVDT1JEX1NDSEVNQV9TVE9SQUdFX0NPREVTLkRJR0VTVF9DT0xMSVNJT04sXG4gICAgICAgICAgJ1JlY29yZCBzY2hlbWEgYXJ0aWZhY3QgaW50ZWdyaXR5IGNoZWNrIGZhaWxlZC4nLFxuICAgICAgICAgICdwdXRSZWNvcmRTY2hlbWFBcnRpZmFjdCdcbiAgICAgICAgKTtcbiAgICAgIH1cblxuICAgICAgY29uc3Qgbm93ID0gbmV3IERhdGUoKTtcbiAgICAgIHRyeSB7XG4gICAgICAgIGF3YWl0IGNvbGxlY3Rpb24uaW5zZXJ0T25lKHtcbiAgICAgICAgICBkaWdlc3Q6IHZhbGlkYXRlZC5kaWdlc3QsXG4gICAgICAgICAgZG9jdW1lbnQ6IHZhbGlkYXRlZC5kb2N1bWVudCxcbiAgICAgICAgICBjb250cmFjdEZvcm1hdDogdmFsaWRhdGVkLmNvbnRyYWN0Rm9ybWF0LFxuICAgICAgICAgIGNvbXBsZXRlbmVzczogdmFsaWRhdGVkLmNvbXBsZXRlbmVzcyxcbiAgICAgICAgICBieXRlTGVuZ3RoOiB2YWxpZGF0ZWQuYnl0ZUxlbmd0aCxcbiAgICAgICAgICBjcmVhdGVkQXQ6IG5vdyxcbiAgICAgICAgICB1cGRhdGVkQXQ6IG5vdyxcbiAgICAgICAgfSk7XG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBpZiAoIWlzRHVwbGljYXRlS2V5RXJyb3IoZXJyb3IpKSB7XG4gICAgICAgICAgdGhyb3cgZXJyb3I7XG4gICAgICAgIH1cbiAgICAgICAgY29uc3QgcmFjZWRBcnRpZmFjdCA9IGF3YWl0IGNvbGxlY3Rpb24uZmluZE9uZSh7IGRpZ2VzdDogdmFsaWRhdGVkLmRpZ2VzdCB9KTtcbiAgICAgICAgaWYgKCFyYWNlZEFydGlmYWN0IHx8ICEoYXdhaXQgdGhpcy5leGlzdGluZ0FydGlmYWN0TWF0Y2hlcyhyYWNlZEFydGlmYWN0LCB2YWxpZGF0ZWQpKSkge1xuICAgICAgICAgIHJldHVybiB0aGlzLnJlY29yZFNjaGVtYUZhaWx1cmUoXG4gICAgICAgICAgICBSRUNPUkRfU0NIRU1BX1NUT1JBR0VfQ09ERVMuRElHRVNUX0NPTExJU0lPTixcbiAgICAgICAgICAgICdSZWNvcmQgc2NoZW1hIGFydGlmYWN0IGludGVncml0eSBjaGVjayBmYWlsZWQuJyxcbiAgICAgICAgICAgICdwdXRSZWNvcmRTY2hlbWFBcnRpZmFjdCcsXG4gICAgICAgICAgICBlcnJvclxuICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHJldHVybiB0aGlzLnJlY29yZFNjaGVtYVN1Y2Nlc3MoeyBkaWdlc3Q6IHZhbGlkYXRlZC5kaWdlc3QgfSk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIHJldHVybiB0aGlzLnJlY29yZFNjaGVtYUZhaWx1cmVGcm9tRXJyb3IoJ3B1dFJlY29yZFNjaGVtYUFydGlmYWN0JywgZXJyb3IpO1xuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBhc3luYyBnZXRSZWNvcmRTY2hlbWFBcnRpZmFjdChkaWdlc3Q6IHN0cmluZyk6IFByb21pc2U8UmVjb3JkU2NoZW1hQXJ0aWZhY3RNb2RlbCB8IG51bGw+IHtcbiAgICBjb25zdCB2YWxpZGF0ZWREaWdlc3QgPSB2YWxpZGF0ZVJlY29yZFNjaGVtYURpZ2VzdChkaWdlc3QpO1xuICAgIHRyeSB7XG4gICAgICBjb25zdCBkb2N1bWVudCA9IGF3YWl0IHRoaXMuc2NoZW1hQXJ0aWZhY3RSZXBvc2l0b3J5KCkuZmluZE9uZSh7IGRpZ2VzdDogdmFsaWRhdGVkRGlnZXN0IH0pO1xuICAgICAgcmV0dXJuIGRvY3VtZW50ID8gYXJ0aWZhY3RNb2RlbEZyb21Eb2N1bWVudChkb2N1bWVudCkgOiBudWxsO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBjb25zdCBlcnJvclR5cGUgPSBlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubmFtZSA6IHR5cGVvZiBlcnJvcjtcbiAgICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cuZXJyb3IoYCR7dGhpcy5sb2dIZWFkZXJ9IGdldFJlY29yZFNjaGVtYUFydGlmYWN0IGZhaWxlZCAoJHtlcnJvclR5cGV9KWApO1xuICAgICAgdGhyb3cgbmV3IFJlY29yZFNjaGVtYVBlcnNpc3RlbmNlRXJyb3IoXG4gICAgICAgIFJFQ09SRF9TQ0hFTUFfU1RPUkFHRV9DT0RFUy5TVE9SQUdFX0ZBSUxFRCxcbiAgICAgICAgJ1JlY29yZCBzY2hlbWEgYXJ0aWZhY3QgcmVhZCBmYWlsZWQuJ1xuICAgICAgKTtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgbGlzdFJlY29yZFNjaGVtYUFydGlmYWN0cyhxdWVyeTogUmVjb3JkU2NoZW1hQXJ0aWZhY3RRdWVyeSk6IFByb21pc2U8UmVjb3JkU2NoZW1hQXJ0aWZhY3RTdW1tYXJ5W10+IHtcbiAgICB0cnkge1xuICAgICAgaWYgKCFxdWVyeSB8fCB0eXBlb2YgcXVlcnkgIT09ICdvYmplY3QnKSB7XG4gICAgICAgIHRocm93IG5ldyBSZWNvcmRTY2hlbWFQZXJzaXN0ZW5jZUVycm9yKFxuICAgICAgICAgIFJFQ09SRF9TQ0hFTUFfU1RPUkFHRV9DT0RFUy5JTlZBTElEX0FSVElGQUNULFxuICAgICAgICAgICdSZWNvcmQgc2NoZW1hIGFydGlmYWN0IHF1ZXJ5IGlzIHJlcXVpcmVkLidcbiAgICAgICAgKTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IGxpbWl0ID0gdGhpcy5yZWNvcmRTY2hlbWFRdWVyeUxpbWl0KHF1ZXJ5LmxpbWl0KTtcbiAgICAgIGNvbnN0IGNyaXRlcmlhOiBEb2N1bWVudCA9IHt9O1xuICAgICAgaWYgKHF1ZXJ5LmFmdGVyRGlnZXN0ICE9PSB1bmRlZmluZWQpIHtcbiAgICAgICAgY3JpdGVyaWEuZGlnZXN0ID0geyAkZ3Q6IHZhbGlkYXRlUmVjb3JkU2NoZW1hRGlnZXN0KHF1ZXJ5LmFmdGVyRGlnZXN0KSB9O1xuICAgICAgfVxuICAgICAgY29uc3QgZG9jdW1lbnRzID0gYXdhaXQgdGhpcy5zY2hlbWFBcnRpZmFjdFJlcG9zaXRvcnkoKS5saXN0KGNyaXRlcmlhLCB7XG4gICAgICAgIC4uLnsgcHJvamVjdGlvbjogeyBfaWQ6IDAsIGRpZ2VzdDogMSwgY3JlYXRlZEF0OiAxIH0gfSxcbiAgICAgICAgc29ydDogeyBkaWdlc3Q6IDEgfSxcbiAgICAgICAgbGltaXQ6IGxpbWl0LFxuICAgICAgfSk7XG4gICAgICByZXR1cm4gZG9jdW1lbnRzLm1hcChkb2N1bWVudCA9PiAoe1xuICAgICAgICBkaWdlc3Q6IHZhbGlkYXRlUmVjb3JkU2NoZW1hRGlnZXN0KGRvY3VtZW50LmRpZ2VzdCksXG4gICAgICAgIGNyZWF0ZWRBdDogdGhpcy5zdG9yZWRSZWNvcmRTY2hlbWFEYXRlKGRvY3VtZW50LmNyZWF0ZWRBdCwgJ2FydGlmYWN0IGNyZWF0ZWRBdCcpLFxuICAgICAgfSkpO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICByZXR1cm4gdGhpcy50aHJvd1JlY29yZFNjaGVtYVJlYWRGYWlsdXJlKCdsaXN0UmVjb3JkU2NoZW1hQXJ0aWZhY3RzJywgZXJyb3IpO1xuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBhc3luYyB0b3VjaFJlY29yZFNjaGVtYUFydGlmYWN0KGRpZ2VzdDogc3RyaW5nKTogUHJvbWlzZTxTdG9yYWdlU2VydmljZVJlc3BvbnNlPiB7XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IHZhbGlkYXRlZERpZ2VzdCA9IHZhbGlkYXRlUmVjb3JkU2NoZW1hRGlnZXN0KGRpZ2VzdCk7XG4gICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCB0aGlzLnNjaGVtYUFydGlmYWN0UmVwb3NpdG9yeSgpLnVwZGF0ZU9uZShcbiAgICAgICAgeyBkaWdlc3Q6IHZhbGlkYXRlZERpZ2VzdCB9LFxuICAgICAgICB7ICRzZXQ6IHsgbGFzdEFjY2Vzc2VkQXQ6IG5ldyBEYXRlKCkgfSB9XG4gICAgICApO1xuICAgICAgaWYgKHJlc3VsdC5tYXRjaGVkQ291bnQgIT09IDEpIHtcbiAgICAgICAgcmV0dXJuIHRoaXMucmVjb3JkU2NoZW1hRmFpbHVyZShcbiAgICAgICAgICBSRUNPUkRfU0NIRU1BX1NUT1JBR0VfQ09ERVMuQVJUSUZBQ1RfTk9UX0ZPVU5ELFxuICAgICAgICAgICdSZWNvcmQgc2NoZW1hIGFydGlmYWN0IHdhcyBub3QgZm91bmQuJyxcbiAgICAgICAgICAndG91Y2hSZWNvcmRTY2hlbWFBcnRpZmFjdCdcbiAgICAgICAgKTtcbiAgICAgIH1cbiAgICAgIHJldHVybiB0aGlzLnJlY29yZFNjaGVtYVN1Y2Nlc3MoeyBkaWdlc3Q6IHZhbGlkYXRlZERpZ2VzdCB9KTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgcmV0dXJuIHRoaXMucmVjb3JkU2NoZW1hRmFpbHVyZUZyb21FcnJvcigndG91Y2hSZWNvcmRTY2hlbWFBcnRpZmFjdCcsIGVycm9yKTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIHN0b3JlUmVjb3JkU2NoZW1hUmVmZXJlbmNlKFxuICAgIHJlZmVyZW5jZTogUmVjb3JkU2NoZW1hUmVmZXJlbmNlSW5wdXQsXG4gICAgbm93OiBEYXRlXG4gICk6IFByb21pc2U8U3RvcmFnZVNlcnZpY2VSZXNwb25zZT4ge1xuICAgIGNvbnN0IGNvbGxlY3Rpb24gPSB0aGlzLnNjaGVtYVJlZmVyZW5jZVJlcG9zaXRvcnkoKTtcbiAgICBjb25zdCBleGlzdGluZyA9IGF3YWl0IGNvbGxlY3Rpb24uZmluZE9uZSh7IHJlZmVyZW5jZUtleTogcmVmZXJlbmNlLnJlZmVyZW5jZUtleSB9KTtcbiAgICBpZiAoZXhpc3RpbmcpIHtcbiAgICAgIGlmIChyZWZlcmVuY2VDb250ZW50SWRlbnRpdHkocmVmZXJlbmNlTW9kZWxGcm9tRG9jdW1lbnQoZXhpc3RpbmcpKSAhPT0gcmVmZXJlbmNlQ29udGVudElkZW50aXR5KHJlZmVyZW5jZSkpIHtcbiAgICAgICAgcmV0dXJuIHRoaXMucmVjb3JkU2NoZW1hRmFpbHVyZShcbiAgICAgICAgICBSRUNPUkRfU0NIRU1BX1NUT1JBR0VfQ09ERVMuUkVGRVJFTkNFX0tFWV9DT0xMSVNJT04sXG4gICAgICAgICAgJ1JlY29yZCBzY2hlbWEgcmVmZXJlbmNlIGludGVncml0eSBjaGVjayBmYWlsZWQuJyxcbiAgICAgICAgICAncHV0UmVjb3JkU2NoZW1hUmVmZXJlbmNlJ1xuICAgICAgICApO1xuICAgICAgfVxuICAgICAgYXdhaXQgY29sbGVjdGlvbi51cGRhdGVPbmUoeyByZWZlcmVuY2VLZXk6IHJlZmVyZW5jZS5yZWZlcmVuY2VLZXkgfSwgeyAkc2V0OiB7IHVwZGF0ZWRBdDogbm93IH0gfSk7XG4gICAgICByZXR1cm4gdGhpcy5yZWNvcmRTY2hlbWFTdWNjZXNzKHsgcmVmZXJlbmNlS2V5OiByZWZlcmVuY2UucmVmZXJlbmNlS2V5IH0pO1xuICAgIH1cblxuICAgIHRyeSB7XG4gICAgICBhd2FpdCBjb2xsZWN0aW9uLmluc2VydE9uZSh0aGlzLnJlY29yZFNjaGVtYVJlZmVyZW5jZURvY3VtZW50KHJlZmVyZW5jZSwgbm93KSk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGlmICghaXNEdXBsaWNhdGVLZXlFcnJvcihlcnJvcikpIHtcbiAgICAgICAgdGhyb3cgZXJyb3I7XG4gICAgICB9XG4gICAgICBjb25zdCByYWNlZFJlZmVyZW5jZSA9IGF3YWl0IGNvbGxlY3Rpb24uZmluZE9uZSh7IHJlZmVyZW5jZUtleTogcmVmZXJlbmNlLnJlZmVyZW5jZUtleSB9KTtcbiAgICAgIGlmIChcbiAgICAgICAgIXJhY2VkUmVmZXJlbmNlIHx8XG4gICAgICAgIHJlZmVyZW5jZUNvbnRlbnRJZGVudGl0eShyZWZlcmVuY2VNb2RlbEZyb21Eb2N1bWVudChyYWNlZFJlZmVyZW5jZSkpICE9PSByZWZlcmVuY2VDb250ZW50SWRlbnRpdHkocmVmZXJlbmNlKVxuICAgICAgKSB7XG4gICAgICAgIHJldHVybiB0aGlzLnJlY29yZFNjaGVtYUZhaWx1cmUoXG4gICAgICAgICAgUkVDT1JEX1NDSEVNQV9TVE9SQUdFX0NPREVTLlJFRkVSRU5DRV9LRVlfQ09MTElTSU9OLFxuICAgICAgICAgICdSZWNvcmQgc2NoZW1hIHJlZmVyZW5jZSBpbnRlZ3JpdHkgY2hlY2sgZmFpbGVkLicsXG4gICAgICAgICAgJ3B1dFJlY29yZFNjaGVtYVJlZmVyZW5jZScsXG4gICAgICAgICAgZXJyb3JcbiAgICAgICAgKTtcbiAgICAgIH1cbiAgICAgIGF3YWl0IGNvbGxlY3Rpb24udXBkYXRlT25lKHsgcmVmZXJlbmNlS2V5OiByZWZlcmVuY2UucmVmZXJlbmNlS2V5IH0sIHsgJHNldDogeyB1cGRhdGVkQXQ6IG5vdyB9IH0pO1xuICAgIH1cbiAgICByZXR1cm4gdGhpcy5yZWNvcmRTY2hlbWFTdWNjZXNzKHsgcmVmZXJlbmNlS2V5OiByZWZlcmVuY2UucmVmZXJlbmNlS2V5IH0pO1xuICB9XG5cbiAgcHVibGljIGFzeW5jIHB1dFJlY29yZFNjaGVtYVJlZmVyZW5jZShyZWZlcmVuY2U6IFJlY29yZFNjaGVtYVJlZmVyZW5jZUlucHV0KTogUHJvbWlzZTxTdG9yYWdlU2VydmljZVJlc3BvbnNlPiB7XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IHZhbGlkYXRlZCA9IHZhbGlkYXRlUmVjb3JkU2NoZW1hUmVmZXJlbmNlSW5wdXQocmVmZXJlbmNlKTtcbiAgICAgIGNvbnN0IG5vdyA9IG5ldyBEYXRlKCk7XG4gICAgICBjb25zdCBhcnRpZmFjdENyaXRlcmlhID0geyBkaWdlc3Q6IHZhbGlkYXRlZC5kaWdlc3QgfTtcbiAgICAgIGNvbnN0IGFydGlmYWN0ID0gYXdhaXQgdGhpcy5zY2hlbWFBcnRpZmFjdFJlcG9zaXRvcnkoKS5maW5kT25lKGFydGlmYWN0Q3JpdGVyaWEsIHtcbiAgICAgICAgcHJvamVjdGlvbjogeyBfaWQ6IDEgfSxcbiAgICAgIH0pO1xuICAgICAgaWYgKCFhcnRpZmFjdCkge1xuICAgICAgICByZXR1cm4gdGhpcy5yZWNvcmRTY2hlbWFGYWlsdXJlKFxuICAgICAgICAgIFJFQ09SRF9TQ0hFTUFfU1RPUkFHRV9DT0RFUy5BUlRJRkFDVF9OT1RfRk9VTkQsXG4gICAgICAgICAgJ1JlY29yZCBzY2hlbWEgcmVmZXJlbmNlIHRhcmdldCB3YXMgbm90IGZvdW5kLicsXG4gICAgICAgICAgJ3B1dFJlY29yZFNjaGVtYVJlZmVyZW5jZSdcbiAgICAgICAgKTtcbiAgICAgIH1cblxuICAgICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCB0aGlzLnN0b3JlUmVjb3JkU2NoZW1hUmVmZXJlbmNlKHZhbGlkYXRlZCwgbm93KTtcbiAgICAgIGlmICghcmVzcG9uc2Uuc3VjY2Vzcykge1xuICAgICAgICByZXR1cm4gcmVzcG9uc2U7XG4gICAgICB9XG5cbiAgICAgIC8vIFJlZmVyZW5jZSB3cml0ZXMgYW5kIHJldGVudGlvbiBkZWxldGlvbiBzaGFyZSB0aGlzIGxvY2sgcHJvdG9jb2wuXG4gICAgICAvLyBBIHdyaXRlciB0aGF0IHJhY2VkIHdpdGggZGVsZXRpb24gcmVtb3ZlcyBpdHMgb3duIHRlbXBvcmFyeSByb3cgYW5kXG4gICAgICAvLyBmYWlscywgc28gbm8gc3VjY2Vzc2Z1bCByZWZlcmVuY2UgY2FuIGJlY29tZSBvcnBoYW5lZC5cbiAgICAgIGNvbnN0IGFydGlmYWN0QWZ0ZXJXcml0ZSA9IGF3YWl0IHRoaXMuc2NoZW1hQXJ0aWZhY3RSZXBvc2l0b3J5KCkuZmluZE9uZShcbiAgICAgICAgeyBkaWdlc3Q6IHZhbGlkYXRlZC5kaWdlc3QgfSxcbiAgICAgICAgeyBwcm9qZWN0aW9uOiB7IF9pZDogMSB9IH1cbiAgICAgICk7XG4gICAgICBpZiAoIWFydGlmYWN0QWZ0ZXJXcml0ZSkge1xuICAgICAgICBhd2FpdCB0aGlzLnNjaGVtYVJlZmVyZW5jZVJlcG9zaXRvcnkoKS5kZWxldGVPbmUoe1xuICAgICAgICAgIHJlZmVyZW5jZUtleTogdmFsaWRhdGVkLnJlZmVyZW5jZUtleSxcbiAgICAgICAgICBkaWdlc3Q6IHZhbGlkYXRlZC5kaWdlc3QsXG4gICAgICAgIH0pO1xuICAgICAgICByZXR1cm4gdGhpcy5yZWNvcmRTY2hlbWFGYWlsdXJlKFxuICAgICAgICAgIFJFQ09SRF9TQ0hFTUFfU1RPUkFHRV9DT0RFUy5BUlRJRkFDVF9OT1RfRk9VTkQsXG4gICAgICAgICAgJ1JlY29yZCBzY2hlbWEgcmVmZXJlbmNlIHRhcmdldCB3YXMgbm90IGZvdW5kLicsXG4gICAgICAgICAgJ3B1dFJlY29yZFNjaGVtYVJlZmVyZW5jZSdcbiAgICAgICAgKTtcbiAgICAgIH1cbiAgICAgIHJldHVybiByZXNwb25zZTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgcmV0dXJuIHRoaXMucmVjb3JkU2NoZW1hRmFpbHVyZUZyb21FcnJvcigncHV0UmVjb3JkU2NoZW1hUmVmZXJlbmNlJywgZXJyb3IpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgcmVjb3JkU2NoZW1hUXVlcnlTdHJpbmcodmFsdWU6IHVua25vd24sIGZpZWxkOiBzdHJpbmcsIG1heGltdW1MZW5ndGggPSA1MTIpOiBzdHJpbmcge1xuICAgIGlmICh0eXBlb2YgdmFsdWUgIT09ICdzdHJpbmcnIHx8IHZhbHVlLmxlbmd0aCA9PT0gMCB8fCB2YWx1ZSAhPT0gdmFsdWUudHJpbSgpIHx8IHZhbHVlLmxlbmd0aCA+IG1heGltdW1MZW5ndGgpIHtcbiAgICAgIHRocm93IG5ldyBSZWNvcmRTY2hlbWFQZXJzaXN0ZW5jZUVycm9yKFxuICAgICAgICBSRUNPUkRfU0NIRU1BX1NUT1JBR0VfQ09ERVMuSU5WQUxJRF9SRUZFUkVOQ0UsXG4gICAgICAgIGBSZWNvcmQgc2NoZW1hIHJlZmVyZW5jZSBxdWVyeSAke2ZpZWxkfSBpcyBpbnZhbGlkLmBcbiAgICAgICk7XG4gICAgfVxuICAgIHJldHVybiB2YWx1ZTtcbiAgfVxuXG4gIHByaXZhdGUgcmVjb3JkU2NoZW1hUXVlcnlMaW1pdCh2YWx1ZTogdW5rbm93bik6IG51bWJlciB7XG4gICAgaWYgKFxuICAgICAgdHlwZW9mIHZhbHVlICE9PSAnbnVtYmVyJyB8fFxuICAgICAgIU51bWJlci5pc1NhZmVJbnRlZ2VyKHZhbHVlKSB8fFxuICAgICAgdmFsdWUgPD0gMCB8fFxuICAgICAgdmFsdWUgPiBSRUNPUkRfU0NIRU1BX1JFRkVSRU5DRV9RVUVSWV9MSU1JVF9NQVhcbiAgICApIHtcbiAgICAgIHRocm93IG5ldyBSZWNvcmRTY2hlbWFQZXJzaXN0ZW5jZUVycm9yKFxuICAgICAgICBSRUNPUkRfU0NIRU1BX1NUT1JBR0VfQ09ERVMuSU5WQUxJRF9SRUZFUkVOQ0UsXG4gICAgICAgIGBSZWNvcmQgc2NoZW1hIHJlZmVyZW5jZSBxdWVyeSBsaW1pdCBtdXN0IGJlIGJldHdlZW4gMSBhbmQgJHtSRUNPUkRfU0NIRU1BX1JFRkVSRU5DRV9RVUVSWV9MSU1JVF9NQVh9LmBcbiAgICAgICk7XG4gICAgfVxuICAgIHJldHVybiB2YWx1ZTtcbiAgfVxuXG4gIHB1YmxpYyBhc3luYyBmaW5kUmVjb3JkU2NoZW1hR3JhbnRGb3JBdXRob3JpemF0aW9uKFxuICAgIHF1ZXJ5OiBSZWNvcmRTY2hlbWFBdXRob3JpemF0aW9uR3JhbnRRdWVyeVxuICApOiBQcm9taXNlPFJlY29yZFNjaGVtYVJlZmVyZW5jZU1vZGVsIHwgbnVsbD4ge1xuICAgIHRyeSB7XG4gICAgICBpZiAoIXF1ZXJ5IHx8IHR5cGVvZiBxdWVyeSAhPT0gJ29iamVjdCcpIHtcbiAgICAgICAgdGhyb3cgbmV3IFJlY29yZFNjaGVtYVBlcnNpc3RlbmNlRXJyb3IoXG4gICAgICAgICAgUkVDT1JEX1NDSEVNQV9TVE9SQUdFX0NPREVTLklOVkFMSURfUkVGRVJFTkNFLFxuICAgICAgICAgICdSZWNvcmQgc2NoZW1hIGF1dGhvcml6YXRpb24gcXVlcnkgaXMgcmVxdWlyZWQuJ1xuICAgICAgICApO1xuICAgICAgfVxuICAgICAgY29uc3Qgc2NoZW1hS2luZCA9IHF1ZXJ5LnNjaGVtYUtpbmQ7XG4gICAgICBpZiAoc2NoZW1hS2luZCAhPT0gJ2NyZWF0ZScgJiYgc2NoZW1hS2luZCAhPT0gJ3VwZGF0ZScpIHtcbiAgICAgICAgdGhyb3cgbmV3IFJlY29yZFNjaGVtYVBlcnNpc3RlbmNlRXJyb3IoXG4gICAgICAgICAgUkVDT1JEX1NDSEVNQV9TVE9SQUdFX0NPREVTLklOVkFMSURfUkVGRVJFTkNFLFxuICAgICAgICAgICdSZWNvcmQgc2NoZW1hIGF1dGhvcml6YXRpb24gcXVlcnkgc2NoZW1hS2luZCBpcyBpbnZhbGlkLidcbiAgICAgICAgKTtcbiAgICAgIH1cbiAgICAgIGlmICghQXJyYXkuaXNBcnJheShxdWVyeS5yb2xlTmFtZXMpKSB7XG4gICAgICAgIHRocm93IG5ldyBSZWNvcmRTY2hlbWFQZXJzaXN0ZW5jZUVycm9yKFxuICAgICAgICAgIFJFQ09SRF9TQ0hFTUFfU1RPUkFHRV9DT0RFUy5JTlZBTElEX1JFRkVSRU5DRSxcbiAgICAgICAgICAnUmVjb3JkIHNjaGVtYSBhdXRob3JpemF0aW9uIHF1ZXJ5IHJvbGVOYW1lcyBpcyBpbnZhbGlkLidcbiAgICAgICAgKTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IHJvbGVOYW1lcyA9IFtcbiAgICAgICAgLi4ubmV3IFNldChxdWVyeS5yb2xlTmFtZXMubWFwKHJvbGUgPT4gdGhpcy5yZWNvcmRTY2hlbWFRdWVyeVN0cmluZyhyb2xlLCAncm9sZU5hbWVzJykpKSxcbiAgICAgIF0uc29ydCgpO1xuICAgICAgY29uc3QgY3JpdGVyaWE6IERvY3VtZW50ID0ge1xuICAgICAgICBkaWdlc3Q6IHZhbGlkYXRlUmVjb3JkU2NoZW1hRGlnZXN0KHF1ZXJ5LmRpZ2VzdCksXG4gICAgICAgIGtpbmQ6ICdncmFudCcsXG4gICAgICAgIGJyYW5kOiB0aGlzLnJlY29yZFNjaGVtYVF1ZXJ5U3RyaW5nKHF1ZXJ5LmJyYW5kLCAnYnJhbmQnKSxcbiAgICAgICAgcG9ydGFsOiB0aGlzLnJlY29yZFNjaGVtYVF1ZXJ5U3RyaW5nKHF1ZXJ5LnBvcnRhbCwgJ3BvcnRhbCcpLFxuICAgICAgICBzY2hlbWFLaW5kLFxuICAgICAgICByZWNvcmRUeXBlOiB0aGlzLnJlY29yZFNjaGVtYVF1ZXJ5U3RyaW5nKHF1ZXJ5LnJlY29yZFR5cGUsICdyZWNvcmRUeXBlJyksXG4gICAgICAgIG9wZXJhdGlvbjogdGhpcy5yZWNvcmRTY2hlbWFRdWVyeVN0cmluZyhxdWVyeS5vcGVyYXRpb24sICdvcGVyYXRpb24nLCA2NCksXG4gICAgICB9O1xuICAgICAgaWYgKHF1ZXJ5LmFmdGVyUmVmZXJlbmNlS2V5ICE9PSB1bmRlZmluZWQpIHtcbiAgICAgICAgY29uc3QgYWZ0ZXJSZWZlcmVuY2VLZXkgPSB0aGlzLnJlY29yZFNjaGVtYVF1ZXJ5U3RyaW5nKHF1ZXJ5LmFmdGVyUmVmZXJlbmNlS2V5LCAnYWZ0ZXJSZWZlcmVuY2VLZXknKTtcbiAgICAgICAgaWYgKCFSRUNPUkRfU0NIRU1BX1JFRkVSRU5DRV9LRVlfUEFUVEVSTi50ZXN0KGFmdGVyUmVmZXJlbmNlS2V5KSkge1xuICAgICAgICAgIHRocm93IG5ldyBSZWNvcmRTY2hlbWFQZXJzaXN0ZW5jZUVycm9yKFxuICAgICAgICAgICAgUkVDT1JEX1NDSEVNQV9TVE9SQUdFX0NPREVTLklOVkFMSURfUkVGRVJFTkNFLFxuICAgICAgICAgICAgJ1JlY29yZCBzY2hlbWEgYXV0aG9yaXphdGlvbiBxdWVyeSBhZnRlclJlZmVyZW5jZUtleSBpcyBpbnZhbGlkLidcbiAgICAgICAgICApO1xuICAgICAgICB9XG4gICAgICAgIGNyaXRlcmlhLnJlZmVyZW5jZUtleSA9IHsgJGd0OiBhZnRlclJlZmVyZW5jZUtleSB9O1xuICAgICAgfVxuXG4gICAgICBpZiAoc2NoZW1hS2luZCA9PT0gJ2NyZWF0ZScpIHtcbiAgICAgICAgY29uc3QgZGVhZGxpbmUgPSBEYXRlLm5vdygpICsgUkVDT1JEX1NDSEVNQV9BVVRIT1JJWkFUSU9OX0xPT0tVUF9NQVhfVElNRV9NUztcbiAgICAgICAgY29uc3QgZ3JhbnQgPSBhd2FpdCB0aGlzLnNjaGVtYVJlZmVyZW5jZVJlcG9zaXRvcnkoKS5maW5kT25lKGNyaXRlcmlhLCB7XG4gICAgICAgICAgc29ydDogeyByZWZlcmVuY2VLZXk6IDEgfSxcbiAgICAgICAgfSk7XG4gICAgICAgIGlmIChEYXRlLm5vdygpID4gZGVhZGxpbmUpXG4gICAgICAgICAgdGhyb3cgbmV3IFBlcnNpc3RlbmNlRXJyb3IoJ3N0b3JhZ2UtcmVhZCcsICdSZWNvcmQgc2NoZW1hIGF1dGhvcml6YXRpb24gbG9va3VwIGlzIHVuYXZhaWxhYmxlLicpO1xuICAgICAgICByZXR1cm4gZ3JhbnQgPyByZWZlcmVuY2VNb2RlbEZyb21Eb2N1bWVudChncmFudCkgOiBudWxsO1xuICAgICAgfVxuXG4gICAgICBjb25zdCB1c2VybmFtZSA9IHRoaXMucmVjb3JkU2NoZW1hUXVlcnlTdHJpbmcocXVlcnkudXNlcm5hbWUsICd1c2VybmFtZScpO1xuICAgICAgY29uc3QgcmVjb3JkQnJhbmRJZCA9IHRoaXMucmVjb3JkU2NoZW1hUXVlcnlTdHJpbmcocXVlcnkucmVjb3JkQnJhbmRJZCwgJ3JlY29yZEJyYW5kSWQnKTtcbiAgICAgIGNvbnN0IGVkaXRDb25kaXRpb25zOiBEb2N1bWVudFtdID0gW3sgJ2F1dGhvcml6YXRpb24uZWRpdCc6IHVzZXJuYW1lIH1dO1xuICAgICAgaWYgKHJvbGVOYW1lcy5sZW5ndGggPiAwKSB7XG4gICAgICAgIGVkaXRDb25kaXRpb25zLnB1c2goeyAnYXV0aG9yaXphdGlvbi5lZGl0Um9sZXMnOiB7ICRpbjogcm9sZU5hbWVzIH0gfSk7XG4gICAgICB9XG4gICAgICByZXR1cm4gYXdhaXQgdGhpcy5maW5kQXV0aG9yaXplZFNjaGVtYUdyYW50KGNyaXRlcmlhLCByZWNvcmRCcmFuZElkLCBlZGl0Q29uZGl0aW9ucyk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIHJldHVybiB0aGlzLnRocm93UmVjb3JkU2NoZW1hUmVhZEZhaWx1cmUoJ2ZpbmRSZWNvcmRTY2hlbWFHcmFudEZvckF1dGhvcml6YXRpb24nLCBlcnJvcik7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIGFzeW5jIGxpc3RSZWNvcmRTY2hlbWFSZWZlcmVuY2VzKHF1ZXJ5OiBSZWNvcmRTY2hlbWFSZWZlcmVuY2VRdWVyeSk6IFByb21pc2U8UmVjb3JkU2NoZW1hUmVmZXJlbmNlTW9kZWxbXT4ge1xuICAgIHRyeSB7XG4gICAgICBpZiAoIXF1ZXJ5IHx8IHR5cGVvZiBxdWVyeSAhPT0gJ29iamVjdCcpIHtcbiAgICAgICAgdGhyb3cgbmV3IFJlY29yZFNjaGVtYVBlcnNpc3RlbmNlRXJyb3IoXG4gICAgICAgICAgUkVDT1JEX1NDSEVNQV9TVE9SQUdFX0NPREVTLklOVkFMSURfUkVGRVJFTkNFLFxuICAgICAgICAgICdSZWNvcmQgc2NoZW1hIHJlZmVyZW5jZSBxdWVyeSBpcyByZXF1aXJlZC4nXG4gICAgICAgICk7XG4gICAgICB9XG4gICAgICBjb25zdCBsaW1pdCA9IHRoaXMucmVjb3JkU2NoZW1hUXVlcnlMaW1pdChxdWVyeS5saW1pdCk7XG4gICAgICBjb25zdCBjcml0ZXJpYTogRG9jdW1lbnQgPSB7fTtcbiAgICAgIGlmIChxdWVyeS5kaWdlc3QgIT09IHVuZGVmaW5lZCkge1xuICAgICAgICBjcml0ZXJpYS5kaWdlc3QgPSB2YWxpZGF0ZVJlY29yZFNjaGVtYURpZ2VzdChxdWVyeS5kaWdlc3QpO1xuICAgICAgfVxuICAgICAgaWYgKHF1ZXJ5LmtpbmQgIT09IHVuZGVmaW5lZCkge1xuICAgICAgICBpZiAoIVsnZ3JhbnQnLCAnc2F2ZScsICdwaW4nXS5pbmNsdWRlcyhxdWVyeS5raW5kKSkge1xuICAgICAgICAgIHRocm93IG5ldyBSZWNvcmRTY2hlbWFQZXJzaXN0ZW5jZUVycm9yKFxuICAgICAgICAgICAgUkVDT1JEX1NDSEVNQV9TVE9SQUdFX0NPREVTLklOVkFMSURfUkVGRVJFTkNFLFxuICAgICAgICAgICAgJ1JlY29yZCBzY2hlbWEgcmVmZXJlbmNlIHF1ZXJ5IGtpbmQgaXMgaW52YWxpZC4nXG4gICAgICAgICAgKTtcbiAgICAgICAgfVxuICAgICAgICBjcml0ZXJpYS5raW5kID0gcXVlcnkua2luZDtcbiAgICAgIH1cbiAgICAgIGlmIChxdWVyeS5zY2hlbWFLaW5kICE9PSB1bmRlZmluZWQpIHtcbiAgICAgICAgaWYgKHF1ZXJ5LnNjaGVtYUtpbmQgIT09ICdjcmVhdGUnICYmIHF1ZXJ5LnNjaGVtYUtpbmQgIT09ICd1cGRhdGUnKSB7XG4gICAgICAgICAgdGhyb3cgbmV3IFJlY29yZFNjaGVtYVBlcnNpc3RlbmNlRXJyb3IoXG4gICAgICAgICAgICBSRUNPUkRfU0NIRU1BX1NUT1JBR0VfQ09ERVMuSU5WQUxJRF9SRUZFUkVOQ0UsXG4gICAgICAgICAgICAnUmVjb3JkIHNjaGVtYSByZWZlcmVuY2UgcXVlcnkgc2NoZW1hS2luZCBpcyBpbnZhbGlkLidcbiAgICAgICAgICApO1xuICAgICAgICB9XG4gICAgICAgIGNyaXRlcmlhLnNjaGVtYUtpbmQgPSBxdWVyeS5zY2hlbWFLaW5kO1xuICAgICAgfVxuICAgICAgZm9yIChjb25zdCBbZmllbGQsIHZhbHVlXSBvZiBbXG4gICAgICAgIFsnYnJhbmQnLCBxdWVyeS5icmFuZF0sXG4gICAgICAgIFsncG9ydGFsJywgcXVlcnkucG9ydGFsXSxcbiAgICAgICAgWydyZWNvcmRUeXBlJywgcXVlcnkucmVjb3JkVHlwZV0sXG4gICAgICAgIFsnb2lkJywgcXVlcnkub2lkXSxcbiAgICAgICAgWydvcGVyYXRpb24nLCBxdWVyeS5vcGVyYXRpb25dLFxuICAgICAgICBbJ293bmVyJywgcXVlcnkub3duZXJdLFxuICAgICAgXSBhcyBjb25zdCkge1xuICAgICAgICBpZiAodmFsdWUgIT09IHVuZGVmaW5lZCkge1xuICAgICAgICAgIGNyaXRlcmlhW2ZpZWxkXSA9IHRoaXMucmVjb3JkU2NoZW1hUXVlcnlTdHJpbmcodmFsdWUsIGZpZWxkKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKHF1ZXJ5LmluY2x1ZGVFeHBpcmVkUGlucyAhPT0gdW5kZWZpbmVkICYmIHR5cGVvZiBxdWVyeS5pbmNsdWRlRXhwaXJlZFBpbnMgIT09ICdib29sZWFuJykge1xuICAgICAgICB0aHJvdyBuZXcgUmVjb3JkU2NoZW1hUGVyc2lzdGVuY2VFcnJvcihcbiAgICAgICAgICBSRUNPUkRfU0NIRU1BX1NUT1JBR0VfQ09ERVMuSU5WQUxJRF9SRUZFUkVOQ0UsXG4gICAgICAgICAgJ1JlY29yZCBzY2hlbWEgcmVmZXJlbmNlIHF1ZXJ5IGluY2x1ZGVFeHBpcmVkUGlucyBtdXN0IGJlIGJvb2xlYW4uJ1xuICAgICAgICApO1xuICAgICAgfVxuICAgICAgaWYgKHF1ZXJ5LmluY2x1ZGVFeHBpcmVkUGlucyAhPT0gdHJ1ZSkge1xuICAgICAgICBjcml0ZXJpYS4kYW5kID0gW1xuICAgICAgICAgIHtcbiAgICAgICAgICAgICRvcjogW3sga2luZDogeyAkbmU6ICdwaW4nIH0gfSwgeyBleHBpcmVzQXQ6IHsgJGV4aXN0czogZmFsc2UgfSB9LCB7IGV4cGlyZXNBdDogeyAkZ3Q6IG5ldyBEYXRlKCkgfSB9XSxcbiAgICAgICAgICB9LFxuICAgICAgICBdO1xuICAgICAgfVxuICAgICAgaWYgKHF1ZXJ5LmFmdGVyUmVmZXJlbmNlS2V5ICE9PSB1bmRlZmluZWQpIHtcbiAgICAgICAgY29uc3QgYWZ0ZXJSZWZlcmVuY2VLZXkgPSB0aGlzLnJlY29yZFNjaGVtYVF1ZXJ5U3RyaW5nKHF1ZXJ5LmFmdGVyUmVmZXJlbmNlS2V5LCAnYWZ0ZXJSZWZlcmVuY2VLZXknKTtcbiAgICAgICAgaWYgKCFSRUNPUkRfU0NIRU1BX1JFRkVSRU5DRV9LRVlfUEFUVEVSTi50ZXN0KGFmdGVyUmVmZXJlbmNlS2V5KSkge1xuICAgICAgICAgIHRocm93IG5ldyBSZWNvcmRTY2hlbWFQZXJzaXN0ZW5jZUVycm9yKFxuICAgICAgICAgICAgUkVDT1JEX1NDSEVNQV9TVE9SQUdFX0NPREVTLklOVkFMSURfUkVGRVJFTkNFLFxuICAgICAgICAgICAgJ1JlY29yZCBzY2hlbWEgcmVmZXJlbmNlIHF1ZXJ5IGFmdGVyUmVmZXJlbmNlS2V5IGlzIGludmFsaWQuJ1xuICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgICAgY3JpdGVyaWEucmVmZXJlbmNlS2V5ID0geyAkZ3Q6IGFmdGVyUmVmZXJlbmNlS2V5IH07XG4gICAgICB9XG5cbiAgICAgIGNvbnN0IGRvY3VtZW50cyA9IGF3YWl0IHRoaXMuc2NoZW1hUmVmZXJlbmNlUmVwb3NpdG9yeSgpLmxpc3QoY3JpdGVyaWEsIHtcbiAgICAgICAgc29ydDogeyByZWZlcmVuY2VLZXk6IDEgfSxcbiAgICAgICAgbGltaXQ6IGxpbWl0LFxuICAgICAgfSk7XG4gICAgICByZXR1cm4gZG9jdW1lbnRzLm1hcChyZWZlcmVuY2VNb2RlbEZyb21Eb2N1bWVudCk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIHJldHVybiB0aGlzLnRocm93UmVjb3JkU2NoZW1hUmVhZEZhaWx1cmUoJ2xpc3RSZWNvcmRTY2hlbWFSZWZlcmVuY2VzJywgZXJyb3IpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgc3RvcmVkUmVjb3JkU2NoZW1hRGF0ZSh2YWx1ZTogdW5rbm93biwgZmllbGQ6IHN0cmluZyk6IERhdGUge1xuICAgIGNvbnN0IGRhdGUgPSB2YWx1ZSBpbnN0YW5jZW9mIERhdGUgPyB2YWx1ZSA6IG5ldyBEYXRlKFN0cmluZyh2YWx1ZSA/PyAnJykpO1xuICAgIGlmIChOdW1iZXIuaXNOYU4oZGF0ZS5nZXRUaW1lKCkpKSB7XG4gICAgICB0aHJvdyBuZXcgUmVjb3JkU2NoZW1hUGVyc2lzdGVuY2VFcnJvcihcbiAgICAgICAgUkVDT1JEX1NDSEVNQV9TVE9SQUdFX0NPREVTLlNUT1JBR0VfRkFJTEVELFxuICAgICAgICBgU3RvcmVkIHJlY29yZCBzY2hlbWEgJHtmaWVsZH0gaXMgaW52YWxpZC5gXG4gICAgICApO1xuICAgIH1cbiAgICByZXR1cm4gZGF0ZTtcbiAgfVxuXG4gIHB1YmxpYyBhc3luYyBjcmVhdGUoXG4gICAgX2JyYW5kOiBCcmFuZGluZ01vZGVsLFxuICAgIHJlY29yZDogSnNvbk1hcCxcbiAgICBfcmVjb3JkVHlwZTogdW5rbm93bixcbiAgICBfdXNlcj86IHVua25vd24sXG4gICAgb3B0aW9ucz86IFJlY29yZFN0b3JhZ2VNdXRhdGlvbk9wdGlvbnNcbiAgKTogUHJvbWlzZTxTdG9yYWdlTXV0YXRpb25SZXNwb25zZT4ge1xuICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cudmVyYm9zZShgJHt0aGlzLmxvZ0hlYWRlcn0gY3JlYXRlKCkgLT4gQmVnaW5gKTtcbiAgICAvLyBSZWNvcmRzU2VydmljZSBtYXkgcHJlLWFzc2lnbiB0aGUgT0lEIHNvIGF0dGFjaG1lbnQgam91cm5hbCByb3dzIGNhblxuICAgIC8vIGJlIHByZXBhcmVkIGJlZm9yZSB0aGUgcHJpbWFyeSBtZXRhZGF0YSBjb21taXQuIFByZXNlcnZlIGl0IHdoZW5cbiAgICAvLyBzdXBwbGllZCwgd2hpbGUgcmV0YWluaW5nIHRoZSBoaXN0b3JpY2FsIGdlbmVyYXRlZC1PSUQgYmVoYXZpb3IuXG4gICAgcmVjb3JkLnJlZGJveE9pZCA9IHJlY29yZC5yZWRib3hPaWQgPz8gdGhpcy5nZXRVdWlkKCk7XG4gICAgY29uc3QgcmVzcG9uc2UgPSB0aGlzLmNyZWF0ZU11dGF0aW9uUmVzcG9uc2UoU3RyaW5nKHJlY29yZC5yZWRib3hPaWQpLCBvcHRpb25zKTtcbiAgICBjb25zdCBwcmVjb25kaXRpb24gPSBvcHRpb25zPy5wcmVjb25kaXRpb247XG4gICAgLy8gQSBjcmVhdGUgaGFzIG5vIHByaW9yIHJldmlzaW9uIHRvIGNvbXBhcmUsIHNvIGEgY2FsbGVyIGFzc2VydGluZyBvbmUgaXNcbiAgICAvLyBhZGRyZXNzaW5nIGEgcmVjb3JkIHRoYXQgdGhpcyBjYWxsIGNhbm5vdCBiZS4gQW4gZW1wdHkgcHJlY29uZGl0aW9uIGlzXG4gICAgLy8gYWNjZXB0ZWQgc28gY2FsbGVycyBjYW4gcGFzcyBvbmUgbm9ybWFsaXplZCBvcHRpb25zIG9iamVjdCBldmVyeXdoZXJlLlxuICAgIGlmIChwcmVjb25kaXRpb24gJiYgKHByZWNvbmRpdGlvbi5yZXF1aXJlUmV2aXNpb24gfHwgcHJlY29uZGl0aW9uLmV4cGVjdGVkUmV2aXNpb24gIT09IHVuZGVmaW5lZCkpIHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdsaWZlY3ljbGUtY29uZmxpY3QnLCAnUmVjb3JkIGNyZWF0aW9uIGRvZXMgbm90IGFjY2VwdCBhbiBleGlzdGluZyByZXZpc2lvbicpO1xuICAgIH1cbiAgICBjb25zdCBzZXJ2ZXJSZWNvcmQgPSBfLmNsb25lRGVlcChyZWNvcmQpO1xuICAgIC8vIFRoZSBzdG9yYWdlIGJvdW5kYXJ5IG93bnMgY3JlYXRpb24gcmV2aXNpb24gcmVnYXJkbGVzcyBvZiBhbnl0aGluZyBhXG4gICAgLy8gcmVxdWVzdCBjYW5kaWRhdGUgc3VwcGxpZWQuXG4gICAgc2VydmVyUmVjb3JkLnJldmlzaW9uID0gSU5JVElBTF9SRUNPUkRfUkVWSVNJT047XG4gICAgc2VydmVyUmVjb3JkLnJlY29yZFZlcnNpb24gPSAxO1xuICAgIGRlbGV0ZSBzZXJ2ZXJSZWNvcmQuZmlnc2hhcmVTeW5jSW50ZW50O1xuICAgIGlmIChvcHRpb25zPy5maWdzaGFyZUludGVudCkge1xuICAgICAgY29uc3QgeyBzYXZlVG9rZW4sIHJlYWRpbmVzcywgaW50ZW50cyB9ID0gb3B0aW9ucy5maWdzaGFyZUludGVudDtcbiAgICAgIGNvbnN0IHJlcXVlc3RlZEF0ID0gbmV3IERhdGUoKS50b0lTT1N0cmluZygpO1xuICAgICAgc2VydmVyUmVjb3JkLmZpZ3NoYXJlU3luY0ludGVudCA9IHtcbiAgICAgICAgLi4ub3B0aW9ucy5maWdzaGFyZUludGVudCxcbiAgICAgICAgZ2VuZXJhdGlvbjogMSxcbiAgICAgICAgcGVuZGluZzogdHJ1ZSxcbiAgICAgICAgcmVxdWVzdGVkQXQsXG4gICAgICAgIHNhdmVzOiBbeyBzYXZlVG9rZW4sIHJlYWRpbmVzcywgcmVxdWVzdGVkQXQsIGludGVudHMgfV0sXG4gICAgICB9O1xuICAgIH1cbiAgICBfLnVuc2V0KHNlcnZlclJlY29yZCwgJ19pZCcpO1xuICAgIF8udW5zZXQoc2VydmVyUmVjb3JkLCAnaWQnKTtcbiAgICBfLnVuc2V0KHNlcnZlclJlY29yZCwgJ2luY2FybmF0aW9uSWQnKTtcbiAgICBfLnVuc2V0KHNlcnZlclJlY29yZCwgJ2xpZmVjeWNsZU9wZXJhdGlvbklkJyk7XG5cbiAgICBjb25zdCByZWNvcmRzID0gdGhpcy5yZWNvcmRDb2w7XG4gICAgaWYgKHR5cGVvZiByZWNvcmRzPy5pbnNlcnRPbmUgIT09ICdmdW5jdGlvbicpIHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJywgJ0F0b21pYyBhY3RpdmUgcmVjb3JkIGNyZWF0aW9uIGlzIHVuYXZhaWxhYmxlJyk7XG4gICAgfVxuXG4gICAgbGV0IGlkZW50aXR5OiB7IGluY2FybmF0aW9uSWQ6IHN0cmluZyB9IHwgeyBjb2xsaXNpb246IHRydWUgfSB8IHVuZGVmaW5lZDtcbiAgICB0cnkge1xuICAgICAgaWRlbnRpdHkgPSBhd2FpdCB0aGlzLmNsYWltTmV3UmVjb3JkSWRlbnRpdHkoU3RyaW5nKHJlY29yZC5yZWRib3hPaWQpKTtcbiAgICB9IGNhdGNoIHtcbiAgICAgIHJldHVybiB0aGlzLnVua25vd25NdXRhdGlvbihyZXNwb25zZSwgJ0R1cmFibGUgcmVjb3JkIGlkZW50aXR5IG93bmVyc2hpcCBjb3VsZCBub3QgYmUgY29uZmlybWVkJyk7XG4gICAgfVxuICAgIGlmICghaWRlbnRpdHkpIHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJywgJ0R1cmFibGUgcmVjb3JkIGlkZW50aXR5IG93bmVyc2hpcCBpcyB1bmF2YWlsYWJsZScpO1xuICAgIH1cbiAgICBpZiAoJ2NvbGxpc2lvbicgaW4gaWRlbnRpdHkpIHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdsaWZlY3ljbGUtY29uZmxpY3QnLCAnVGhlIHJlY29yZCBPSUQgYWxyZWFkeSBoYXMgYSBkdXJhYmxlIGluY2FybmF0aW9uJyk7XG4gICAgfVxuICAgIGNvbnN0IG5vdyA9IG5ldyBEYXRlKCkudG9JU09TdHJpbmcoKTtcbiAgICBjb25zdCBjbGFpbWVkSW5jYXJuYXRpb25JZCA9IGlkZW50aXR5LmluY2FybmF0aW9uSWQ7XG4gICAgc2VydmVyUmVjb3JkLmluY2FybmF0aW9uSWQgPSBjbGFpbWVkSW5jYXJuYXRpb25JZDtcbiAgICBzZXJ2ZXJSZWNvcmQuZGF0ZUNyZWF0ZWQgPSBzZXJ2ZXJSZWNvcmQuZGF0ZUNyZWF0ZWQgPz8gbm93O1xuICAgIHNlcnZlclJlY29yZC5sYXN0U2F2ZURhdGUgPSBub3c7XG5cbiAgICB0cnkge1xuICAgICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy52ZXJib3NlKGAke3RoaXMubG9nSGVhZGVyfSBTYXZpbmcgdG8gREIuLi5gKTtcbiAgICAgIGF3YWl0IHJlY29yZHMuaW5zZXJ0T25lKHNlcnZlclJlY29yZCk7XG4gICAgICB0aGlzLmNvbW1pdHRlZChyZXNwb25zZSwgc2VydmVyUmVjb3JkLCAndXBkYXRlZCcpO1xuICAgICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy52ZXJib3NlKGAke3RoaXMubG9nSGVhZGVyfSBSZWNvcmQgY3JlYXRlZC4uLmApO1xuICAgIH0gY2F0Y2ggKGVycikge1xuICAgICAgaWYgKHRoaXMuaXNEdXBsaWNhdGVLZXlFcnJvcihlcnIpKSB7XG4gICAgICAgIC8vIEFub3RoZXIgd3JpdGVyIG93bnMgdGhpcyBPSUQncyBzdGF0ZSwgc28gaXRzIGxlZGdlciByb3cgaXMgY29ycmVjdC5cbiAgICAgICAgcmV0dXJuIHRoaXMubm90QXBwbGllZChyZXNwb25zZSwgJ2xpZmVjeWNsZS1jb25mbGljdCcsICdUaGUgcmVjb3JkIE9JRCBhbHJlYWR5IGV4aXN0cycpO1xuICAgICAgfVxuICAgICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy5lcnJvcihgJHt0aGlzLmxvZ0hlYWRlcn0gcmVjb3JkX2NyZWF0ZV9vdXRjb21lX3Vua25vd25gLCB7XG4gICAgICAgIGV2ZW50OiAncmVjb3JkX2NyZWF0ZV9vdXRjb21lX3Vua25vd24nLFxuICAgICAgICBlcnJvcl90eXBlOiBlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5uYW1lIDogJ3Vua25vd24nLFxuICAgICAgfSk7XG4gICAgICBsZXQgb2JzZXJ2ZWQ6IHsgYWN0aXZlOiBKc29uTWFwIHwgbnVsbDsgdG9tYnN0b25lOiBKc29uTWFwIHwgbnVsbCB9IHwgdW5kZWZpbmVkO1xuICAgICAgdHJ5IHtcbiAgICAgICAgb2JzZXJ2ZWQgPSBhd2FpdCB0aGlzLnJlYWRDdXJyZW50U3RhdGUoU3RyaW5nKHJlY29yZC5yZWRib3hPaWQpKTtcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICBvYnNlcnZlZCA9IHVuZGVmaW5lZDtcbiAgICAgIH1cbiAgICAgIGlmIChvYnNlcnZlZD8uYWN0aXZlICYmIHRoaXMuc3RvcmVkSW5jYXJuYXRpb25JZChvYnNlcnZlZC5hY3RpdmUpID09PSBjbGFpbWVkSW5jYXJuYXRpb25JZCkge1xuICAgICAgICByZXR1cm4gdGhpcy5jb21taXR0ZWQocmVzcG9uc2UsIG9ic2VydmVkLmFjdGl2ZSwgJ3VwZGF0ZWQnKTtcbiAgICAgIH1cbiAgICAgIC8vIEEgZGlzcGF0Y2hlZC9hbWJpZ3VvdXMgZmFpbHVyZSBtYXkgc3RpbGwgbWF0ZXJpYWxpemUgbGF0ZXIsIHNvIG9ubHlcbiAgICAgIC8vIGEgZGVmaW5pdGl2ZSBkcml2ZXIgcmVqZWN0aW9uIGlzIGVsaWdpYmxlIGZvciBjb21wZW5zYXRpbmcgcmVsZWFzZS5cbiAgICAgIGlmICh0aGlzLmlzQ2VydGlmaWVkQ3JlYXRlTm9uQXBwbGljYXRpb24oZXJyKSkge1xuICAgICAgICBhd2FpdCB0aGlzLnJlbGVhc2VVbnVzZWRSZWNvcmRJZGVudGl0eShTdHJpbmcocmVjb3JkLnJlZGJveE9pZCksIGNsYWltZWRJbmNhcm5hdGlvbklkKTtcbiAgICAgIH1cbiAgICAgIHRoaXMudW5rbm93bk11dGF0aW9uKHJlc3BvbnNlLCAnUmVjb3JkIGNyZWF0aW9uIGNvdWxkIG5vdCBiZSBjb25maXJtZWQnKTtcbiAgICAgIHJldHVybiByZXNwb25zZTtcbiAgICB9XG4gICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy52ZXJib3NlKGAke3RoaXMubG9nSGVhZGVyfSBjcmVhdGUoKSAtPiBFbmRgKTtcbiAgICByZXR1cm4gcmVzcG9uc2U7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgdXBkYXRlTWV0YShcbiAgICBicmFuZDogQnJhbmRpbmdNb2RlbCB8IG51bGwgfCB1bmRlZmluZWQsXG4gICAgb2lkOiBzdHJpbmcsXG4gICAgcmVjb3JkOiBKc29uTWFwLFxuICAgIHVzZXI/OiBVc2VyTW9kZWwsXG4gICAgb3B0aW9ucz86IFJlY29yZFN0b3JhZ2VNdXRhdGlvbk9wdGlvbnNcbiAgKTogUHJvbWlzZTxTdG9yYWdlTXV0YXRpb25SZXNwb25zZT4ge1xuICAgIGNvbnN0IHJlc3BvbnNlID0gdGhpcy5jcmVhdGVNdXRhdGlvblJlc3BvbnNlKG9pZCwgb3B0aW9ucyk7XG4gICAgY29uc3QgZXhwZWN0ZWRSZXZpc2lvbiA9IHRoaXMuZXhwZWN0ZWRSZXZpc2lvbihvcHRpb25zLCByZXNwb25zZSk7XG4gICAgaWYgKGV4cGVjdGVkUmV2aXNpb24gPT09IG51bGwpIHJldHVybiByZXNwb25zZTtcbiAgICBpZiAoZXhwZWN0ZWRSZXZpc2lvbiA9PT0gTnVtYmVyLk1BWF9TQUZFX0lOVEVHRVIpIHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJywgJ1RoZSByZWNvcmQgcmV2aXNpb24gY2Fubm90IGJlIGFkdmFuY2VkIHNhZmVseScpO1xuICAgIH1cblxuICAgIGNvbnN0IGNvbGxlY3Rpb24gPSB0aGlzLnJlY29yZENvbDtcbiAgICBpZiAoIXRoaXMuc3VwcG9ydHNBdG9taWNNdXRhdGlvbihjb2xsZWN0aW9uKSkge1xuICAgICAgcmV0dXJuIHRoaXMubm90QXBwbGllZChcbiAgICAgICAgcmVzcG9uc2UsXG4gICAgICAgICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJyxcbiAgICAgICAgJ1RoZSBzdG9yYWdlIGFkYXB0ZXIgY2Fubm90IHBlcmZvcm0gYW4gYXRvbWljIHJlY29yZCByZXZpc2lvbiB1cGRhdGUnXG4gICAgICApO1xuICAgIH1cblxuICAgIGNvbnN0IGNhbmRpZGF0ZSA9IF8uY2xvbmVEZWVwKHJlY29yZCk7XG4gICAgLy8gSWRlbnRpdHksIGNyZWF0aW9uLCBhbmQgcmV2aXNpb24gYXJlIG93bmVkIGJ5IHN0b3JhZ2UsIG5ldmVyIGJ5IHRoZVxuICAgIC8vIGNhbmRpZGF0ZTsgbGFzdFNhdmVEYXRlIGlzIHJlaXNzdWVkIHdpdGggdGhlIGNvbW1pdHRpbmcgd3JpdGUuXG4gICAgZm9yIChjb25zdCBmaWVsZCBvZiBbXG4gICAgICAnX2lkJyxcbiAgICAgICdpZCcsXG4gICAgICAncmVkYm94T2lkJyxcbiAgICAgICdyZXZpc2lvbicsXG4gICAgICAncmVjb3JkVmVyc2lvbicsXG4gICAgICAnZmlnc2hhcmVTeW5jSW50ZW50JyxcbiAgICAgICdpbmNhcm5hdGlvbklkJyxcbiAgICAgICdsaWZlY3ljbGVPcGVyYXRpb25JZCcsXG4gICAgICAnZGF0ZUNyZWF0ZWQnLFxuICAgICAgJ2xhc3RTYXZlRGF0ZScsXG4gICAgXSkge1xuICAgICAgXy51bnNldChjYW5kaWRhdGUsIGZpZWxkKTtcbiAgICB9XG5cbiAgICBpZiAodGhpcy51bnNhZmVDYW5kaWRhdGVGaWVsZChjYW5kaWRhdGUpICE9PSB1bmRlZmluZWQpIHtcbiAgICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cuZXJyb3IoXG4gICAgICAgIGAke3RoaXMubG9nSGVhZGVyfSByZWZ1c2luZyBhbiB1cGRhdGUgZm9yIG9pZCAke29pZH06IHVuc3VwcG9ydGVkIGNhbmRpZGF0ZSBmaWVsZCBuYW1lYFxuICAgICAgKTtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJywgJ1JlY29yZCBjYW5kaWRhdGUgY29udGFpbnMgYW4gdW5zdXBwb3J0ZWQgZmllbGQnKTtcbiAgICB9XG5cbiAgICBjb25zdCBhY3RpdmVCcmFuZElkID0gdGhpcy5icmFuZElkT2YoYnJhbmQpO1xuICAgIGNvbnN0IGNhbmRpZGF0ZVN1cHBsaWVzTWV0YU1ldGFkYXRhID0gT2JqZWN0LnByb3RvdHlwZS5oYXNPd25Qcm9wZXJ0eS5jYWxsKGNhbmRpZGF0ZSwgJ21ldGFNZXRhZGF0YScpO1xuICAgIGNvbnN0IGNhbmRpZGF0ZUJyYW5kSWQgPSBTdHJpbmcoXy5nZXQoY2FuZGlkYXRlLCAnbWV0YU1ldGFkYXRhLmJyYW5kSWQnLCAnJykgPz8gJycpLnRyaW0oKTtcbiAgICBpZiAoYWN0aXZlQnJhbmRJZCAmJiBjYW5kaWRhdGVTdXBwbGllc01ldGFNZXRhZGF0YSAmJiBjYW5kaWRhdGVCcmFuZElkICE9PSBhY3RpdmVCcmFuZElkKSB7XG4gICAgICByZXR1cm4gdGhpcy5ub3RBcHBsaWVkKHJlc3BvbnNlLCAnYnJhbmQtbWlzbWF0Y2gnLCAnUmVjb3JkIHdhcyBub3QgZm91bmQnKTtcbiAgICB9XG5cbiAgICBjb25zdCBzZWxlY3RvcjogSnNvbk1hcCA9IHRoaXMubXV0YXRpb25TZWxlY3Rvcih0aGlzLmFjdGl2ZUlkZW50aXR5KGJyYW5kLCBvaWQpLCBleHBlY3RlZFJldmlzaW9uKTtcbiAgICBpZiAob3B0aW9ucz8uZXhwZWN0ZWRWZXJzaW9uICE9IG51bGwpXG4gICAgICBzZWxlY3Rvci5yZWNvcmRWZXJzaW9uID0gb3B0aW9ucy5leHBlY3RlZFZlcnNpb24gPT09IDAgPyB7ICRpbjogWzAsIG51bGxdIH0gOiBvcHRpb25zLmV4cGVjdGVkVmVyc2lvbjtcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCB0aGlzLmNvbW1pdENvbmRpdGlvbmFsTXV0YXRpb24oe1xuICAgICAgcmVzcG9uc2UsXG4gICAgICBraW5kOiAndXBkYXRlZCcsXG4gICAgICBkaXNwYXRjaDogKCkgPT4gdGhpcy5jb21taXRSZWNvcmRTYXZlKGNvbGxlY3Rpb24sIHNlbGVjdG9yLCBjYW5kaWRhdGUsIG9wdGlvbnMpLFxuICAgICAgY2xhc3NpZnk6ICgpID0+IHRoaXMuY2xhc3NpZnlBY3RpdmVOb01hdGNoKGJyYW5kLCBvaWQsIGV4cGVjdGVkUmV2aXNpb24pLFxuICAgICAgZXhwZWN0ZWRSZXZpc2lvbixcbiAgICAgIG9uRGlzcGF0Y2hFcnJvcjogX2VyciA9PiB7XG4gICAgICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cuZXJyb3IoYCR7dGhpcy5sb2dIZWFkZXJ9IHVwZGF0ZU1ldGEoKSBmYWlsZWQgZm9yIG9pZCAke29pZH0uYCk7XG4gICAgICB9LFxuICAgIH0pO1xuICAgIGlmIChvcHRpb25zPy5leHBlY3RlZFZlcnNpb24gIT0gbnVsbCAmJiByZXN1bHQuYXBwbGljYXRpb25TdGF0ZSA9PT0gJ25vdC1hcHBsaWVkJykgdGhyb3cgbmV3IFJlY29yZFdyaXRlQ29uZmxpY3QoKTtcbiAgICByZXR1cm4gcmVzdWx0O1xuICB9XG5cbiAgcHJpdmF0ZSBhc3luYyBjb21taXRDb25kaXRpb25hbE11dGF0aW9uKG9wZXJhdGlvbjoge1xuICAgIHJlc3BvbnNlOiBTdG9yYWdlTXV0YXRpb25SZXNwb25zZTtcbiAgICBraW5kOiAndXBkYXRlZCcgfCAncmVtb3ZlZCc7XG4gICAgZGlzcGF0Y2g6ICgpID0+IFByb21pc2U8dW5rbm93bj47XG4gICAgY2xhc3NpZnk6ICgpID0+IFByb21pc2U8U3RvcmFnZU11dGF0aW9uTm9uQXBwbGljYXRpb25SZWFzb24+O1xuICAgIGV4cGVjdGVkUmV2aXNpb24/OiBudW1iZXI7XG4gICAgb25EaXNwYXRjaEVycm9yPzogKGVycjogdW5rbm93bikgPT4gdm9pZDtcbiAgfSk6IFByb21pc2U8U3RvcmFnZU11dGF0aW9uUmVzcG9uc2U+IHtcbiAgICBjb25zdCB7IHJlc3BvbnNlLCBraW5kLCBkaXNwYXRjaCwgY2xhc3NpZnksIGV4cGVjdGVkUmV2aXNpb24sIG9uRGlzcGF0Y2hFcnJvciB9ID0gb3BlcmF0aW9uO1xuICAgIGxldCBkb2N1bWVudDogSnNvbk1hcCB8IG51bGwgfCB1bmRlZmluZWQ7XG4gICAgdHJ5IHtcbiAgICAgIGRvY3VtZW50ID0gdGhpcy5tdXRhdGlvbkRvY3VtZW50KGF3YWl0IGRpc3BhdGNoKCkpO1xuICAgIH0gY2F0Y2ggKGVycikge1xuICAgICAgb25EaXNwYXRjaEVycm9yPy4oZXJyKTtcbiAgICAgIHJldHVybiB0aGlzLnVua25vd25NdXRhdGlvbihyZXNwb25zZSwgdGhpcy5nZXRFcnJvck1lc3NhZ2UoZXJyKSk7XG4gICAgfVxuICAgIGlmIChkb2N1bWVudCA9PT0gdW5kZWZpbmVkKSB7XG4gICAgICByZXR1cm4gdGhpcy51bmtub3duTXV0YXRpb24ocmVzcG9uc2UsICdTdG9yYWdlIHJldHVybmVkIGFuIHVucmVjb2duaXplZCBtdXRhdGlvbiByZXN1bHQnKTtcbiAgICB9XG4gICAgaWYgKGRvY3VtZW50ICE9PSBudWxsKSB7XG4gICAgICByZXR1cm4gdGhpcy5jb21taXR0ZWQocmVzcG9uc2UsIGRvY3VtZW50LCBraW5kLCBleHBlY3RlZFJldmlzaW9uKTtcbiAgICB9XG4gICAgdHJ5IHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsIGF3YWl0IGNsYXNzaWZ5KCkpO1xuICAgIH0gY2F0Y2ggKF9lcnIpIHtcbiAgICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cuZXJyb3IoXG4gICAgICAgIGAke3RoaXMubG9nSGVhZGVyfSBjb3VsZCBub3QgY2xhc3NpZnkgYSBjZXJ0aWZpZWQgbm8tbWF0Y2ggZm9yIG9pZCAke3Jlc3BvbnNlLm9pZH0uYFxuICAgICAgKTtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJyk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIGFzeW5jIHJlbW92ZUFjdGl2ZVJlY29yZChcbiAgICBicmFuZDogQnJhbmRpbmdNb2RlbCB8IG51bGwgfCB1bmRlZmluZWQsXG4gICAgb2lkOiBzdHJpbmcsXG4gICAgb3B0aW9ucz86IFJlY29yZFN0b3JhZ2VNdXRhdGlvbk9wdGlvbnNcbiAgKTogUHJvbWlzZTxTdG9yYWdlTXV0YXRpb25SZXNwb25zZT4ge1xuICAgIGNvbnN0IHJlc3BvbnNlID0gdGhpcy5jcmVhdGVNdXRhdGlvblJlc3BvbnNlKG9pZCwgb3B0aW9ucyk7XG4gICAgY29uc3QgZXhwZWN0ZWRSZXZpc2lvbiA9IHRoaXMuZXhwZWN0ZWRSZXZpc2lvbihvcHRpb25zLCByZXNwb25zZSk7XG4gICAgaWYgKGV4cGVjdGVkUmV2aXNpb24gPT09IG51bGwpIHJldHVybiByZXNwb25zZTtcbiAgICBjb25zdCBjb2xsZWN0aW9uID0gdGhpcy5yZWNvcmRDb2w7XG4gICAgaWYgKCF0aGlzLnN1cHBvcnRzQXRvbWljTXV0YXRpb24oY29sbGVjdGlvbikpIHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJywgJ0F0b21pYyBhY3RpdmUgcmVjb3JkIHJlbW92YWwgaXMgdW5hdmFpbGFibGUnKTtcbiAgICB9XG5cbiAgICBsZXQgY3VycmVudDogSnNvbk1hcCB8IG51bGwgfCB1bmRlZmluZWQ7XG4gICAgdHJ5IHtcbiAgICAgIGN1cnJlbnQgPSB0aGlzLm11dGF0aW9uRG9jdW1lbnQoXG4gICAgICAgIGF3YWl0IGNvbGxlY3Rpb24uZmluZE9uZSh0aGlzLm11dGF0aW9uU2VsZWN0b3IodGhpcy5hY3RpdmVJZGVudGl0eShicmFuZCwgb2lkKSwgZXhwZWN0ZWRSZXZpc2lvbikpXG4gICAgICApO1xuICAgICAgaWYgKGN1cnJlbnQgJiYgIShhd2FpdCB0aGlzLmVuc3VyZVJlY29yZElkZW50aXR5KG9pZCwgY3VycmVudCkpKSB7XG4gICAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJywgJ0R1cmFibGUgcmVjb3JkIGlkZW50aXR5IG93bmVyc2hpcCBpcyB1bmF2YWlsYWJsZScpO1xuICAgICAgfVxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICByZXR1cm4gdGhpcy51bmtub3duTXV0YXRpb24ocmVzcG9uc2UsIHRoaXMuZ2V0RXJyb3JNZXNzYWdlKGVycm9yKSk7XG4gICAgfVxuXG4gICAgcmV0dXJuIHRoaXMuY29tbWl0Q29uZGl0aW9uYWxNdXRhdGlvbih7XG4gICAgICByZXNwb25zZSxcbiAgICAgIGtpbmQ6ICdyZW1vdmVkJyxcbiAgICAgIGRpc3BhdGNoOiAoKSA9PlxuICAgICAgICBjb2xsZWN0aW9uLmZpbmRPbmVBbmREZWxldGUodGhpcy5tdXRhdGlvblNlbGVjdG9yKHRoaXMuYWN0aXZlSWRlbnRpdHkoYnJhbmQsIG9pZCksIGV4cGVjdGVkUmV2aXNpb24pLCB7XG4gICAgICAgICAgaW5jbHVkZVJlc3VsdE1ldGFkYXRhOiBmYWxzZSxcbiAgICAgICAgfSksXG4gICAgICBjbGFzc2lmeTogKCkgPT4gdGhpcy5jbGFzc2lmeUFjdGl2ZU5vTWF0Y2goYnJhbmQsIG9pZCwgZXhwZWN0ZWRSZXZpc2lvbiksXG4gICAgICBleHBlY3RlZFJldmlzaW9uLFxuICAgIH0pO1xuICB9XG5cbiAgcHVibGljIGFzeW5jIGNyZWF0ZVRvbWJzdG9uZShcbiAgICBicmFuZDogQnJhbmRpbmdNb2RlbCB8IG51bGwgfCB1bmRlZmluZWQsXG4gICAgb2lkOiBzdHJpbmcsXG4gICAgcmVjb3JkOiBKc29uTWFwLFxuICAgIG9wdGlvbnM/OiBSZWNvcmRTdG9yYWdlTXV0YXRpb25PcHRpb25zXG4gICk6IFByb21pc2U8U3RvcmFnZU11dGF0aW9uUmVzcG9uc2U+IHtcbiAgICBjb25zdCByZXNwb25zZSA9IHRoaXMuY3JlYXRlTXV0YXRpb25SZXNwb25zZShvaWQsIG9wdGlvbnMpO1xuICAgIGNvbnN0IGV4cGVjdGVkUmV2aXNpb24gPSB0aGlzLmV4cGVjdGVkUmV2aXNpb24ob3B0aW9ucywgcmVzcG9uc2UpO1xuICAgIGlmIChleHBlY3RlZFJldmlzaW9uID09PSBudWxsKSByZXR1cm4gcmVzcG9uc2U7XG4gICAgaWYgKGV4cGVjdGVkUmV2aXNpb24gPT09IHVuZGVmaW5lZCB8fCAhaXNDYW5vbmljYWxTYXZlUmVxdWVzdElkKG9wdGlvbnM/LmxpZmVjeWNsZT8ub3BlcmF0aW9uSWQpKSB7XG4gICAgICByZXR1cm4gdGhpcy5ub3RBcHBsaWVkKHJlc3BvbnNlLCAnY2FwYWJpbGl0eS11bmF2YWlsYWJsZScsICdFeGFjdCBsaWZlY3ljbGUgaW50ZW50IG93bmVyc2hpcCBpcyByZXF1aXJlZCcpO1xuICAgIH1cbiAgICBjb25zdCBjb2xsZWN0aW9uID0gdGhpcy5kZWxldGVkUmVjb3JkQ29sO1xuICAgIGlmICghdGhpcy5zdXBwb3J0c0F0b21pY011dGF0aW9uKGNvbGxlY3Rpb24pIHx8IHR5cGVvZiBjb2xsZWN0aW9uLmluc2VydE9uZSAhPT0gJ2Z1bmN0aW9uJykge1xuICAgICAgcmV0dXJuIHRoaXMubm90QXBwbGllZChyZXNwb25zZSwgJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnLCAnQXRvbWljIHRvbWJzdG9uZSBjcmVhdGlvbiBpcyB1bmF2YWlsYWJsZScpO1xuICAgIH1cblxuICAgIGNvbnN0IGNhbmRpZGF0ZSA9IF8uY2xvbmVEZWVwKHJlY29yZCk7XG4gICAgZm9yIChjb25zdCBmaWVsZCBvZiBbJ19pZCcsICdpZCddKSBfLnVuc2V0KGNhbmRpZGF0ZSwgZmllbGQpO1xuICAgIGNvbnN0IG9wZXJhdGlvbiA9IGNhbmRpZGF0ZS5saWZlY3ljbGVPcGVyYXRpb247XG4gICAgY29uc3QgdGFyZ2V0UmV2aXNpb24gPSBuZXh0UmVjb3JkUmV2aXNpb24oZXhwZWN0ZWRSZXZpc2lvbik7XG4gICAgY29uc3QgZXhwZWN0ZWRTdGF0ZSA9IG9wdGlvbnMubGlmZWN5Y2xlLmV4cGVjdGVkU3RhdGU7XG4gICAgaWYgKFxuICAgICAgY2FuZGlkYXRlLnJlZGJveE9pZCAhPT0gb2lkIHx8XG4gICAgICBjYW5kaWRhdGUucmV2aXNpb24gIT09IHRhcmdldFJldmlzaW9uIHx8XG4gICAgICAhaXNEZWxldGVkUmVjb3JkTGlmZWN5Y2xlU3RhdGUoY2FuZGlkYXRlLmxpZmVjeWNsZVN0YXRlKSB8fFxuICAgICAgIWlzRGVsZXRlZFJlY29yZExpZmVjeWNsZU9wZXJhdGlvbihvcGVyYXRpb24pIHx8XG4gICAgICAoZXhwZWN0ZWRTdGF0ZSAhPT0gJ2RlbGV0ZS1wZW5kaW5nJyAmJiBleHBlY3RlZFN0YXRlICE9PSAncHVyZ2UtcGVuZGluZycpIHx8XG4gICAgICBjYW5kaWRhdGUubGlmZWN5Y2xlU3RhdGUgIT09IGV4cGVjdGVkU3RhdGUgfHxcbiAgICAgICFpc0RlbGV0ZWRSZWNvcmRMaWZlY3ljbGVPcGVyYXRpb25Gb3JTdGF0ZShjYW5kaWRhdGUubGlmZWN5Y2xlU3RhdGUsIG9wZXJhdGlvbi5raW5kKSB8fFxuICAgICAgb3BlcmF0aW9uLm9wZXJhdGlvbklkICE9PSBvcHRpb25zLmxpZmVjeWNsZS5vcGVyYXRpb25JZCB8fFxuICAgICAgb3BlcmF0aW9uLnNvdXJjZVJldmlzaW9uICE9PSBleHBlY3RlZFJldmlzaW9uIHx8XG4gICAgICBvcGVyYXRpb24udGFyZ2V0UmV2aXNpb24gIT09IHRhcmdldFJldmlzaW9uXG4gICAgKSB7XG4gICAgICByZXR1cm4gdGhpcy5ub3RBcHBsaWVkKHJlc3BvbnNlLCAnbGlmZWN5Y2xlLWNvbmZsaWN0JywgJ1RvbWJzdG9uZSBsaWZlY3ljbGUgaW50ZW50IGlzIGludmFsaWQnKTtcbiAgICB9XG4gICAgY29uc3QgcmVxdWVzdGVkQnJhbmRJZCA9IHRoaXMuYnJhbmRJZE9mKGJyYW5kKTtcbiAgICBjb25zdCBjYW5kaWRhdGVCcmFuZElkID0gU3RyaW5nKGNhbmRpZGF0ZS5icmFuZElkID8/ICcnKS50cmltKCk7XG4gICAgY29uc3Qgc25hcHNob3RCcmFuZElkID0gU3RyaW5nKF8uZ2V0KGNhbmRpZGF0ZSwgJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5tZXRhTWV0YWRhdGEuYnJhbmRJZCcsICcnKSA/PyAnJykudHJpbSgpO1xuICAgIGlmIChyZXF1ZXN0ZWRCcmFuZElkICYmIChjYW5kaWRhdGVCcmFuZElkICE9PSByZXF1ZXN0ZWRCcmFuZElkIHx8IHNuYXBzaG90QnJhbmRJZCAhPT0gcmVxdWVzdGVkQnJhbmRJZCkpIHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdicmFuZC1taXNtYXRjaCcsICdUb21ic3RvbmUgd2FzIG5vdCBmb3VuZCcpO1xuICAgIH1cbiAgICBpZiAoXG4gICAgICAhY2FuZGlkYXRlLmRlbGV0ZWRSZWNvcmRNZXRhZGF0YSB8fFxuICAgICAgdHlwZW9mIGNhbmRpZGF0ZS5kZWxldGVkUmVjb3JkTWV0YWRhdGEgIT09ICdvYmplY3QnIHx8XG4gICAgICBBcnJheS5pc0FycmF5KGNhbmRpZGF0ZS5kZWxldGVkUmVjb3JkTWV0YWRhdGEpIHx8XG4gICAgICBfLmdldChjYW5kaWRhdGUsICdkZWxldGVkUmVjb3JkTWV0YWRhdGEucmVkYm94T2lkJykgIT09IG9pZFxuICAgICkge1xuICAgICAgcmV0dXJuIHRoaXMubm90QXBwbGllZChyZXNwb25zZSwgJ2xpZmVjeWNsZS1jb25mbGljdCcsICdUb21ic3RvbmUgcmVjb3JkIHNuYXBzaG90IGlzIGludmFsaWQnKTtcbiAgICB9XG4gICAgXy51bnNldChjYW5kaWRhdGUsICdkZWxldGVkUmVjb3JkTWV0YWRhdGEucmV2aXNpb24nKTtcbiAgICBsZXQgaW5jYXJuYXRpb25JZDogc3RyaW5nIHwgdW5kZWZpbmVkO1xuICAgIHRyeSB7XG4gICAgICBpbmNhcm5hdGlvbklkID0gYXdhaXQgdGhpcy5lbnN1cmVSZWNvcmRJZGVudGl0eShvaWQsIGNhbmRpZGF0ZS5kZWxldGVkUmVjb3JkTWV0YWRhdGEgYXMgSnNvbk1hcCk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIHJldHVybiB0aGlzLnVua25vd25NdXRhdGlvbihyZXNwb25zZSwgdGhpcy5nZXRFcnJvck1lc3NhZ2UoZXJyb3IpKTtcbiAgICB9XG4gICAgaWYgKCFpbmNhcm5hdGlvbklkKSB7XG4gICAgICByZXR1cm4gdGhpcy5ub3RBcHBsaWVkKHJlc3BvbnNlLCAnY2FwYWJpbGl0eS11bmF2YWlsYWJsZScsICdEdXJhYmxlIHJlY29yZCBpZGVudGl0eSBvd25lcnNoaXAgaXMgdW5hdmFpbGFibGUnKTtcbiAgICB9XG4gICAgY29uc3Qgc3VwcGxpZWRJbmNhcm5hdGlvbklkID1cbiAgICAgIHRoaXMuc3RvcmVkSW5jYXJuYXRpb25JZChjYW5kaWRhdGUpID8/IHRoaXMuc3RvcmVkSW5jYXJuYXRpb25JZChjYW5kaWRhdGUuZGVsZXRlZFJlY29yZE1ldGFkYXRhIGFzIEpzb25NYXApO1xuICAgIGlmIChzdXBwbGllZEluY2FybmF0aW9uSWQgJiYgc3VwcGxpZWRJbmNhcm5hdGlvbklkICE9PSBpbmNhcm5hdGlvbklkKSB7XG4gICAgICByZXR1cm4gdGhpcy5ub3RBcHBsaWVkKHJlc3BvbnNlLCAnbGlmZWN5Y2xlLWNvbmZsaWN0JywgJ1RvbWJzdG9uZSBpbmNhcm5hdGlvbiBpZGVudGl0eSBkaXZlcmdlZCcpO1xuICAgIH1cbiAgICBjYW5kaWRhdGUuaW5jYXJuYXRpb25JZCA9IGluY2FybmF0aW9uSWQ7XG4gICAgKGNhbmRpZGF0ZS5kZWxldGVkUmVjb3JkTWV0YWRhdGEgYXMgSnNvbk1hcCkuaW5jYXJuYXRpb25JZCA9IGluY2FybmF0aW9uSWQ7XG5cbiAgICB0cnkge1xuICAgICAgYXdhaXQgY29sbGVjdGlvbi5pbnNlcnRPbmUoY2FuZGlkYXRlKTtcbiAgICAgIHJldHVybiB0aGlzLmNvbW1pdHRlZChyZXNwb25zZSwgY2FuZGlkYXRlLCAndXBkYXRlZCcsIGV4cGVjdGVkUmV2aXNpb24pO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBpZiAoIXRoaXMuaXNEdXBsaWNhdGVLZXlFcnJvcihlcnJvcikpIHtcbiAgICAgICAgcmV0dXJuIHRoaXMudW5rbm93bk11dGF0aW9uKHJlc3BvbnNlLCB0aGlzLmdldEVycm9yTWVzc2FnZShlcnJvcikpO1xuICAgICAgfVxuICAgICAgdHJ5IHtcbiAgICAgICAgY29uc3QgZXhpc3RpbmcgPSB0aGlzLm11dGF0aW9uRG9jdW1lbnQoYXdhaXQgY29sbGVjdGlvbi5maW5kT25lKHsgcmVkYm94T2lkOiBvaWQgfSkpO1xuICAgICAgICBpZiAoZXhpc3RpbmcgPT09IHVuZGVmaW5lZCkgcmV0dXJuIHRoaXMudW5rbm93bk11dGF0aW9uKHJlc3BvbnNlLCAnVG9tYnN0b25lIG93bmVyc2hpcCBjb3VsZCBub3QgYmUgb2JzZXJ2ZWQnKTtcbiAgICAgICAgaWYgKGV4aXN0aW5nID09PSBudWxsKSByZXR1cm4gdGhpcy5ub3RBcHBsaWVkKHJlc3BvbnNlLCAnbGlmZWN5Y2xlLWNvbmZsaWN0Jyk7XG4gICAgICAgIGlmICghdGhpcy5pc1JlcXVlc3RlZEJyYW5kKGV4aXN0aW5nLCByZXF1ZXN0ZWRCcmFuZElkKSkgcmV0dXJuIHRoaXMubm90QXBwbGllZChyZXNwb25zZSwgJ2JyYW5kLW1pc21hdGNoJyk7XG4gICAgICAgIGNvbnN0IGV4aXN0aW5nT3BlcmF0aW9uID0gZXhpc3RpbmcubGlmZWN5Y2xlT3BlcmF0aW9uO1xuICAgICAgICBpZiAoXG4gICAgICAgICAgIWlzUmVjb3JkUmV2aXNpb24oZXhpc3RpbmcucmV2aXNpb24pIHx8XG4gICAgICAgICAgZXhpc3RpbmcucmV2aXNpb24gPCB0YXJnZXRSZXZpc2lvbiB8fFxuICAgICAgICAgICFpc0RlbGV0ZWRSZWNvcmRMaWZlY3ljbGVTdGF0ZShleGlzdGluZy5saWZlY3ljbGVTdGF0ZSkgfHxcbiAgICAgICAgICAhaXNEZWxldGVkUmVjb3JkTGlmZWN5Y2xlT3BlcmF0aW9uKGV4aXN0aW5nT3BlcmF0aW9uKSB8fFxuICAgICAgICAgICFpc0RlbGV0ZWRSZWNvcmRMaWZlY3ljbGVPcGVyYXRpb25Gb3JTdGF0ZShleGlzdGluZy5saWZlY3ljbGVTdGF0ZSwgZXhpc3RpbmdPcGVyYXRpb24ua2luZCkgfHxcbiAgICAgICAgICBleGlzdGluZ09wZXJhdGlvbi5vcGVyYXRpb25JZCAhPT0gb3B0aW9ucy5saWZlY3ljbGUub3BlcmF0aW9uSWQgfHxcbiAgICAgICAgICBleGlzdGluZ09wZXJhdGlvbi5raW5kICE9PSBvcGVyYXRpb24ua2luZFxuICAgICAgICApIHtcbiAgICAgICAgICByZXR1cm4gdGhpcy5ub3RBcHBsaWVkKHJlc3BvbnNlLCAnbGlmZWN5Y2xlLWNvbmZsaWN0Jyk7XG4gICAgICAgIH1cbiAgICAgICAgcmV0dXJuIHRoaXMuY29tbWl0dGVkKHJlc3BvbnNlLCBleGlzdGluZywgJ3VwZGF0ZWQnKTtcbiAgICAgIH0gY2F0Y2ggKHJlYWRFcnJvcikge1xuICAgICAgICByZXR1cm4gdGhpcy51bmtub3duTXV0YXRpb24ocmVzcG9uc2UsIHRoaXMuZ2V0RXJyb3JNZXNzYWdlKHJlYWRFcnJvcikpO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBhc3luYyB1cGRhdGVUb21ic3RvbmUoXG4gICAgYnJhbmQ6IEJyYW5kaW5nTW9kZWwgfCBudWxsIHwgdW5kZWZpbmVkLFxuICAgIG9pZDogc3RyaW5nLFxuICAgIHJlY29yZDogSnNvbk1hcCxcbiAgICBvcHRpb25zPzogUmVjb3JkU3RvcmFnZU11dGF0aW9uT3B0aW9uc1xuICApOiBQcm9taXNlPFN0b3JhZ2VNdXRhdGlvblJlc3BvbnNlPiB7XG4gICAgY29uc3QgcmVzcG9uc2UgPSB0aGlzLmNyZWF0ZU11dGF0aW9uUmVzcG9uc2Uob2lkLCBvcHRpb25zKTtcbiAgICBjb25zdCBleHBlY3RlZFJldmlzaW9uID0gdGhpcy5leHBlY3RlZFJldmlzaW9uKG9wdGlvbnMsIHJlc3BvbnNlKTtcbiAgICBpZiAoZXhwZWN0ZWRSZXZpc2lvbiA9PT0gbnVsbCkgcmV0dXJuIHJlc3BvbnNlO1xuICAgIGlmIChleHBlY3RlZFJldmlzaW9uID09PSBOdW1iZXIuTUFYX1NBRkVfSU5URUdFUikge1xuICAgICAgcmV0dXJuIHRoaXMubm90QXBwbGllZChyZXNwb25zZSwgJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnLCAnVGhlIHRvbWJzdG9uZSByZXZpc2lvbiBjYW5ub3QgYmUgYWR2YW5jZWQgc2FmZWx5Jyk7XG4gICAgfVxuICAgIGNvbnN0IGNvbGxlY3Rpb24gPSB0aGlzLmRlbGV0ZWRSZWNvcmRDb2w7XG4gICAgaWYgKCF0aGlzLnN1cHBvcnRzQXRvbWljTXV0YXRpb24oY29sbGVjdGlvbikpIHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJywgJ0F0b21pYyB0b21ic3RvbmUgdXBkYXRlIGlzIHVuYXZhaWxhYmxlJyk7XG4gICAgfVxuICAgIGlmIChleHBlY3RlZFJldmlzaW9uID09PSB1bmRlZmluZWQgfHwgIW9wdGlvbnM/LmxpZmVjeWNsZT8uZXhwZWN0ZWRTdGF0ZSkge1xuICAgICAgcmV0dXJuIHRoaXMubm90QXBwbGllZChyZXNwb25zZSwgJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnLCAnRXhhY3QgbGlmZWN5Y2xlIHN0YXRlIGFuZCByZXZpc2lvbiBhcmUgcmVxdWlyZWQnKTtcbiAgICB9XG5cbiAgICBjb25zdCBjYW5kaWRhdGUgPSBfLmNsb25lRGVlcChyZWNvcmQpO1xuICAgIGZvciAoY29uc3QgZmllbGQgb2YgWydfaWQnLCAnaWQnLCAncmVkYm94T2lkJywgJ3JldmlzaW9uJywgJ2luY2FybmF0aW9uSWQnLCAnZGF0ZURlbGV0ZWQnXSlcbiAgICAgIF8udW5zZXQoY2FuZGlkYXRlLCBmaWVsZCk7XG4gICAgaWYgKHRoaXMudW5zYWZlQ2FuZGlkYXRlRmllbGQoY2FuZGlkYXRlKSAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLmVycm9yKFxuICAgICAgICBgJHt0aGlzLmxvZ0hlYWRlcn0gcmVmdXNpbmcgYSB0b21ic3RvbmUgdXBkYXRlIGZvciBvaWQgJHtvaWR9OiB1bnN1cHBvcnRlZCBjYW5kaWRhdGUgZmllbGRgXG4gICAgICApO1xuICAgICAgcmV0dXJuIHRoaXMubm90QXBwbGllZChyZXNwb25zZSwgJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnLCAnVG9tYnN0b25lIGNhbmRpZGF0ZSBjb250YWlucyBhbiB1bnN1cHBvcnRlZCBmaWVsZCcpO1xuICAgIH1cbiAgICBpZiAoIWlzRGVsZXRlZFJlY29yZExpZmVjeWNsZVN0YXRlKGNhbmRpZGF0ZS5saWZlY3ljbGVTdGF0ZSkpIHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdsaWZlY3ljbGUtY29uZmxpY3QnLCAnVG9tYnN0b25lIGxpZmVjeWNsZSBzdGF0ZSBpcyBpbnZhbGlkJyk7XG4gICAgfVxuICAgIGNvbnN0IG9wZXJhdGlvbiA9IGNhbmRpZGF0ZS5saWZlY3ljbGVPcGVyYXRpb247XG4gICAgaWYgKFxuICAgICAgIWlzRGVsZXRlZFJlY29yZExpZmVjeWNsZU9wZXJhdGlvbihvcGVyYXRpb24pIHx8XG4gICAgICAhaXNEZWxldGVkUmVjb3JkTGlmZWN5Y2xlT3BlcmF0aW9uRm9yU3RhdGUoY2FuZGlkYXRlLmxpZmVjeWNsZVN0YXRlLCBvcGVyYXRpb24ua2luZCkgfHxcbiAgICAgIG9wZXJhdGlvbi5zb3VyY2VSZXZpc2lvbiA+IGV4cGVjdGVkUmV2aXNpb24gfHxcbiAgICAgIG9wZXJhdGlvbi50YXJnZXRSZXZpc2lvbiAhPT0gbmV4dFJlY29yZFJldmlzaW9uKGV4cGVjdGVkUmV2aXNpb24pIHx8XG4gICAgICAob3B0aW9ucy5saWZlY3ljbGUub3BlcmF0aW9uSWQgIT09IHVuZGVmaW5lZCAmJiBvcGVyYXRpb24ub3BlcmF0aW9uSWQgIT09IG9wdGlvbnMubGlmZWN5Y2xlLm9wZXJhdGlvbklkKVxuICAgICkge1xuICAgICAgcmV0dXJuIHRoaXMubm90QXBwbGllZChyZXNwb25zZSwgJ2xpZmVjeWNsZS1jb25mbGljdCcsICdUb21ic3RvbmUgbGlmZWN5Y2xlIG9wZXJhdGlvbiBpcyBpbnZhbGlkJyk7XG4gICAgfVxuICAgIGlmIChcbiAgICAgIGNhbmRpZGF0ZS5kZWxldGVkUmVjb3JkTWV0YWRhdGEgIT09IHVuZGVmaW5lZCAmJlxuICAgICAgKGNhbmRpZGF0ZS5kZWxldGVkUmVjb3JkTWV0YWRhdGEgPT09IG51bGwgfHxcbiAgICAgICAgdHlwZW9mIGNhbmRpZGF0ZS5kZWxldGVkUmVjb3JkTWV0YWRhdGEgIT09ICdvYmplY3QnIHx8XG4gICAgICAgIEFycmF5LmlzQXJyYXkoY2FuZGlkYXRlLmRlbGV0ZWRSZWNvcmRNZXRhZGF0YSkpXG4gICAgKSB7XG4gICAgICByZXR1cm4gdGhpcy5ub3RBcHBsaWVkKHJlc3BvbnNlLCAnbGlmZWN5Y2xlLWNvbmZsaWN0JywgJ1RvbWJzdG9uZSByZWNvcmQgc25hcHNob3QgaXMgaW52YWxpZCcpO1xuICAgIH1cbiAgICBpZiAoY2FuZGlkYXRlLmRlbGV0ZWRSZWNvcmRNZXRhZGF0YSAmJiB0eXBlb2YgY2FuZGlkYXRlLmRlbGV0ZWRSZWNvcmRNZXRhZGF0YSA9PT0gJ29iamVjdCcpIHtcbiAgICAgIC8vIFRoZSB3cmFwcGVyIGlzIHRoZSBzb2xlIGN1cnJlbnQgbGlmZWN5Y2xlIHJldmlzaW9uIGF1dGhvcml0eS4gU291cmNlXG4gICAgICAvLyBsaW5lYWdlIGxpdmVzIGluIGxpZmVjeWNsZU9wZXJhdGlvbi5zb3VyY2VSZXZpc2lvbi5cbiAgICAgIF8udW5zZXQoY2FuZGlkYXRlLCAnZGVsZXRlZFJlY29yZE1ldGFkYXRhLnJldmlzaW9uJyk7XG4gICAgfVxuXG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IGN1cnJlbnQgPSB0aGlzLm11dGF0aW9uRG9jdW1lbnQoXG4gICAgICAgIGF3YWl0IGNvbGxlY3Rpb24uZmluZE9uZShcbiAgICAgICAgICB0aGlzLmxpZmVjeWNsZU11dGF0aW9uU2VsZWN0b3IodGhpcy50b21ic3RvbmVJZGVudGl0eShicmFuZCwgb2lkKSwgZXhwZWN0ZWRSZXZpc2lvbiwgb3B0aW9ucylcbiAgICAgICAgKVxuICAgICAgKTtcbiAgICAgIGlmIChjdXJyZW50KSB7XG4gICAgICAgIGNvbnN0IGluY2FybmF0aW9uSWQgPSBhd2FpdCB0aGlzLmVuc3VyZVJlY29yZElkZW50aXR5KG9pZCwgY3VycmVudCk7XG4gICAgICAgIGlmICghaW5jYXJuYXRpb25JZCkge1xuICAgICAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQoXG4gICAgICAgICAgICByZXNwb25zZSxcbiAgICAgICAgICAgICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJyxcbiAgICAgICAgICAgICdEdXJhYmxlIHJlY29yZCBpZGVudGl0eSBvd25lcnNoaXAgaXMgdW5hdmFpbGFibGUnXG4gICAgICAgICAgKTtcbiAgICAgICAgfVxuICAgICAgICBpZiAoY2FuZGlkYXRlLmRlbGV0ZWRSZWNvcmRNZXRhZGF0YSAmJiB0eXBlb2YgY2FuZGlkYXRlLmRlbGV0ZWRSZWNvcmRNZXRhZGF0YSA9PT0gJ29iamVjdCcpIHtcbiAgICAgICAgICAoY2FuZGlkYXRlLmRlbGV0ZWRSZWNvcmRNZXRhZGF0YSBhcyBKc29uTWFwKS5pbmNhcm5hdGlvbklkID0gaW5jYXJuYXRpb25JZDtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICByZXR1cm4gdGhpcy51bmtub3duTXV0YXRpb24ocmVzcG9uc2UsIHRoaXMuZ2V0RXJyb3JNZXNzYWdlKGVycm9yKSk7XG4gICAgfVxuXG4gICAgY29uc3QgYWN0aXZlQnJhbmRJZCA9IHRoaXMuYnJhbmRJZE9mKGJyYW5kKTtcbiAgICBjb25zdCBjYW5kaWRhdGVCcmFuZElkID0gU3RyaW5nKGNhbmRpZGF0ZS5icmFuZElkID8/ICcnKS50cmltKCk7XG4gICAgY29uc3QgY2FuZGlkYXRlU3VwcGxpZXNCcmFuZElkID0gT2JqZWN0LnByb3RvdHlwZS5oYXNPd25Qcm9wZXJ0eS5jYWxsKGNhbmRpZGF0ZSwgJ2JyYW5kSWQnKTtcbiAgICBjb25zdCBjYW5kaWRhdGVTdXBwbGllc1NuYXBzaG90ID0gT2JqZWN0LnByb3RvdHlwZS5oYXNPd25Qcm9wZXJ0eS5jYWxsKGNhbmRpZGF0ZSwgJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YScpO1xuICAgIGNvbnN0IGNhbmRpZGF0ZVNuYXBzaG90QnJhbmRJZCA9IFN0cmluZyhcbiAgICAgIF8uZ2V0KGNhbmRpZGF0ZSwgJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5tZXRhTWV0YWRhdGEuYnJhbmRJZCcsICcnKSA/PyAnJ1xuICAgICkudHJpbSgpO1xuICAgIGlmIChcbiAgICAgIGFjdGl2ZUJyYW5kSWQgJiZcbiAgICAgICgoY2FuZGlkYXRlU3VwcGxpZXNCcmFuZElkICYmIGNhbmRpZGF0ZUJyYW5kSWQgIT09IGFjdGl2ZUJyYW5kSWQpIHx8XG4gICAgICAgIChjYW5kaWRhdGVTdXBwbGllc1NuYXBzaG90ICYmIGNhbmRpZGF0ZVNuYXBzaG90QnJhbmRJZCAhPT0gYWN0aXZlQnJhbmRJZCkpXG4gICAgKSB7XG4gICAgICByZXR1cm4gdGhpcy5ub3RBcHBsaWVkKHJlc3BvbnNlLCAnYnJhbmQtbWlzbWF0Y2gnLCAnVG9tYnN0b25lIHdhcyBub3QgZm91bmQnKTtcbiAgICB9XG5cbiAgICByZXR1cm4gdGhpcy5jb21taXRDb25kaXRpb25hbE11dGF0aW9uKHtcbiAgICAgIHJlc3BvbnNlLFxuICAgICAga2luZDogJ3VwZGF0ZWQnLFxuICAgICAgZGlzcGF0Y2g6ICgpID0+XG4gICAgICAgIGNvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZShcbiAgICAgICAgICB0aGlzLmxpZmVjeWNsZU11dGF0aW9uU2VsZWN0b3IodGhpcy50b21ic3RvbmVJZGVudGl0eShicmFuZCwgb2lkKSwgZXhwZWN0ZWRSZXZpc2lvbiwgb3B0aW9ucyksXG4gICAgICAgICAgeyAkc2V0OiBjYW5kaWRhdGUsICRpbmM6IHsgcmV2aXNpb246IDEgfSB9LFxuICAgICAgICAgIHsgcmV0dXJuRG9jdW1lbnQ6ICdhZnRlcicsIGluY2x1ZGVSZXN1bHRNZXRhZGF0YTogZmFsc2UgfVxuICAgICAgICApLFxuICAgICAgY2xhc3NpZnk6ICgpID0+IHRoaXMuY2xhc3NpZnlMaWZlY3ljbGVUb21ic3RvbmVOb01hdGNoKGJyYW5kLCBvaWQsIGV4cGVjdGVkUmV2aXNpb24sIG9wdGlvbnMpLFxuICAgICAgZXhwZWN0ZWRSZXZpc2lvbixcbiAgICB9KTtcbiAgfVxuXG4gIHB1YmxpYyBhc3luYyByZW1vdmVUb21ic3RvbmUoXG4gICAgYnJhbmQ6IEJyYW5kaW5nTW9kZWwgfCBudWxsIHwgdW5kZWZpbmVkLFxuICAgIG9pZDogc3RyaW5nLFxuICAgIG9wdGlvbnM/OiBSZWNvcmRTdG9yYWdlTXV0YXRpb25PcHRpb25zXG4gICk6IFByb21pc2U8U3RvcmFnZU11dGF0aW9uUmVzcG9uc2U+IHtcbiAgICBjb25zdCByZXNwb25zZSA9IHRoaXMuY3JlYXRlTXV0YXRpb25SZXNwb25zZShvaWQsIG9wdGlvbnMpO1xuICAgIGNvbnN0IGV4cGVjdGVkUmV2aXNpb24gPSB0aGlzLmV4cGVjdGVkUmV2aXNpb24ob3B0aW9ucywgcmVzcG9uc2UpO1xuICAgIGlmIChleHBlY3RlZFJldmlzaW9uID09PSBudWxsKSByZXR1cm4gcmVzcG9uc2U7XG4gICAgaWYgKFxuICAgICAgZXhwZWN0ZWRSZXZpc2lvbiA9PT0gdW5kZWZpbmVkIHx8XG4gICAgICAhb3B0aW9ucz8ubGlmZWN5Y2xlPy5leHBlY3RlZFN0YXRlIHx8XG4gICAgICAhaXNDYW5vbmljYWxTYXZlUmVxdWVzdElkKG9wdGlvbnMubGlmZWN5Y2xlLm9wZXJhdGlvbklkKVxuICAgICkge1xuICAgICAgcmV0dXJuIHRoaXMubm90QXBwbGllZChyZXNwb25zZSwgJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnLCAnRXhhY3QgbGlmZWN5Y2xlIHJlbW92YWwgb3duZXJzaGlwIGlzIHJlcXVpcmVkJyk7XG4gICAgfVxuICAgIGNvbnN0IGNvbGxlY3Rpb24gPSB0aGlzLmRlbGV0ZWRSZWNvcmRDb2w7XG4gICAgaWYgKCF0aGlzLnN1cHBvcnRzQXRvbWljTXV0YXRpb24oY29sbGVjdGlvbikpIHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJywgJ0F0b21pYyB0b21ic3RvbmUgcmVtb3ZhbCBpcyB1bmF2YWlsYWJsZScpO1xuICAgIH1cblxuICAgIHRyeSB7XG4gICAgICBjb25zdCBjdXJyZW50ID0gdGhpcy5tdXRhdGlvbkRvY3VtZW50KFxuICAgICAgICBhd2FpdCBjb2xsZWN0aW9uLmZpbmRPbmUoXG4gICAgICAgICAgdGhpcy5saWZlY3ljbGVNdXRhdGlvblNlbGVjdG9yKHRoaXMudG9tYnN0b25lSWRlbnRpdHkoYnJhbmQsIG9pZCksIGV4cGVjdGVkUmV2aXNpb24sIG9wdGlvbnMpXG4gICAgICAgIClcbiAgICAgICk7XG4gICAgICBpZiAoY3VycmVudCAmJiAhKGF3YWl0IHRoaXMuZW5zdXJlUmVjb3JkSWRlbnRpdHkob2lkLCBjdXJyZW50KSkpIHtcbiAgICAgICAgcmV0dXJuIHRoaXMubm90QXBwbGllZChyZXNwb25zZSwgJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnLCAnRHVyYWJsZSByZWNvcmQgaWRlbnRpdHkgb3duZXJzaGlwIGlzIHVuYXZhaWxhYmxlJyk7XG4gICAgICB9XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIHJldHVybiB0aGlzLnVua25vd25NdXRhdGlvbihyZXNwb25zZSwgdGhpcy5nZXRFcnJvck1lc3NhZ2UoZXJyb3IpKTtcbiAgICB9XG5cbiAgICByZXR1cm4gdGhpcy5jb21taXRDb25kaXRpb25hbE11dGF0aW9uKHtcbiAgICAgIHJlc3BvbnNlLFxuICAgICAga2luZDogJ3JlbW92ZWQnLFxuICAgICAgZGlzcGF0Y2g6ICgpID0+XG4gICAgICAgIGNvbGxlY3Rpb24uZmluZE9uZUFuZERlbGV0ZShcbiAgICAgICAgICB0aGlzLmxpZmVjeWNsZU11dGF0aW9uU2VsZWN0b3IodGhpcy50b21ic3RvbmVJZGVudGl0eShicmFuZCwgb2lkKSwgZXhwZWN0ZWRSZXZpc2lvbiwgb3B0aW9ucyksXG4gICAgICAgICAgeyBpbmNsdWRlUmVzdWx0TWV0YWRhdGE6IGZhbHNlIH1cbiAgICAgICAgKSxcbiAgICAgIGNsYXNzaWZ5OiAoKSA9PiB0aGlzLmNsYXNzaWZ5TGlmZWN5Y2xlVG9tYnN0b25lTm9NYXRjaChicmFuZCwgb2lkLCBleHBlY3RlZFJldmlzaW9uLCBvcHRpb25zKSxcbiAgICAgIGV4cGVjdGVkUmV2aXNpb24sXG4gICAgfSk7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgY3JlYXRlQWN0aXZlUmVjb3JkRnJvbVRvbWJzdG9uZShcbiAgICBicmFuZDogQnJhbmRpbmdNb2RlbCB8IG51bGwgfCB1bmRlZmluZWQsXG4gICAgb2lkOiBzdHJpbmcsXG4gICAgcmVjb3JkOiBKc29uTWFwLFxuICAgIG9wdGlvbnM/OiBSZWNvcmRTdG9yYWdlTXV0YXRpb25PcHRpb25zXG4gICk6IFByb21pc2U8U3RvcmFnZU11dGF0aW9uUmVzcG9uc2U+IHtcbiAgICBjb25zdCByZXNwb25zZSA9IHRoaXMuY3JlYXRlTXV0YXRpb25SZXNwb25zZShvaWQsIG9wdGlvbnMpO1xuICAgIGNvbnN0IGV4cGVjdGVkUmV2aXNpb24gPSB0aGlzLmV4cGVjdGVkUmV2aXNpb24ob3B0aW9ucywgcmVzcG9uc2UpO1xuICAgIGNvbnN0IG9wZXJhdGlvbklkID0gb3B0aW9ucz8ubGlmZWN5Y2xlPy5vcGVyYXRpb25JZDtcbiAgICBpZiAoXG4gICAgICBleHBlY3RlZFJldmlzaW9uID09PSBudWxsIHx8XG4gICAgICBleHBlY3RlZFJldmlzaW9uID09PSB1bmRlZmluZWQgfHxcbiAgICAgICFpc0Nhbm9uaWNhbFNhdmVSZXF1ZXN0SWQob3BlcmF0aW9uSWQpIHx8XG4gICAgICAob3B0aW9ucz8ubGlmZWN5Y2xlPy5leHBlY3RlZFN0YXRlICE9PSAncmVzdG9yZS1wZW5kaW5nJyAmJlxuICAgICAgICBvcHRpb25zPy5saWZlY3ljbGU/LmV4cGVjdGVkU3RhdGUgIT09ICdyZWNvdmVyeS1yZXF1aXJlZCcpXG4gICAgKSB7XG4gICAgICByZXR1cm4gdGhpcy5ub3RBcHBsaWVkKHJlc3BvbnNlLCAnY2FwYWJpbGl0eS11bmF2YWlsYWJsZScsICdFeGFjdCByZXN0b3JlIG93bmVyc2hpcCBpcyByZXF1aXJlZCcpO1xuICAgIH1cbiAgICBjb25zdCByZWNvcmRzID0gdGhpcy5yZWNvcmRDb2w7XG4gICAgY29uc3QgdG9tYnN0b25lcyA9IHRoaXMuZGVsZXRlZFJlY29yZENvbDtcbiAgICBpZiAoXG4gICAgICAhdGhpcy5zdXBwb3J0c0F0b21pY011dGF0aW9uKHJlY29yZHMpIHx8XG4gICAgICAhdGhpcy5zdXBwb3J0c0F0b21pY011dGF0aW9uKHRvbWJzdG9uZXMpIHx8XG4gICAgICB0eXBlb2YgcmVjb3Jkcy5pbnNlcnRPbmUgIT09ICdmdW5jdGlvbidcbiAgICApIHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJywgJ0F0b21pYyByZXN0b3JlIGNyZWF0aW9uIGlzIHVuYXZhaWxhYmxlJyk7XG4gICAgfVxuXG4gICAgbGV0IGNsYWltZWQ6IEpzb25NYXAgfCBudWxsIHwgdW5kZWZpbmVkO1xuICAgIHRyeSB7XG4gICAgICBjbGFpbWVkID0gdGhpcy5tdXRhdGlvbkRvY3VtZW50KFxuICAgICAgICBhd2FpdCB0b21ic3RvbmVzLmZpbmRPbmUoXG4gICAgICAgICAgdGhpcy5saWZlY3ljbGVNdXRhdGlvblNlbGVjdG9yKHRoaXMudG9tYnN0b25lSWRlbnRpdHkoYnJhbmQsIG9pZCksIGV4cGVjdGVkUmV2aXNpb24sIG9wdGlvbnMpXG4gICAgICAgIClcbiAgICAgICk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIHJldHVybiB0aGlzLnVua25vd25NdXRhdGlvbihyZXNwb25zZSwgdGhpcy5nZXRFcnJvck1lc3NhZ2UoZXJyb3IpKTtcbiAgICB9XG4gICAgaWYgKGNsYWltZWQgPT09IHVuZGVmaW5lZCkgcmV0dXJuIHRoaXMudW5rbm93bk11dGF0aW9uKHJlc3BvbnNlLCAnUmVzdG9yZSBvd25lcnNoaXAgY291bGQgbm90IGJlIG9ic2VydmVkJyk7XG4gICAgaWYgKGNsYWltZWQgPT09IG51bGwpIHtcbiAgICAgIGNvbnN0IHJlYXNvbiA9IGF3YWl0IHRoaXMuY2xhc3NpZnlMaWZlY3ljbGVUb21ic3RvbmVOb01hdGNoKGJyYW5kLCBvaWQsIGV4cGVjdGVkUmV2aXNpb24sIG9wdGlvbnMpLmNhdGNoKFxuICAgICAgICAoKSA9PiAnY2FwYWJpbGl0eS11bmF2YWlsYWJsZScgYXMgY29uc3RcbiAgICAgICk7XG4gICAgICByZXR1cm4gdGhpcy5ub3RBcHBsaWVkKHJlc3BvbnNlLCByZWFzb24pO1xuICAgIH1cblxuICAgIGNvbnN0IHRhcmdldFJldmlzaW9uID0gbmV4dFJlY29yZFJldmlzaW9uKGV4cGVjdGVkUmV2aXNpb24pO1xuICAgIGNvbnN0IGNsYWltZWRPcGVyYXRpb24gPSBjbGFpbWVkLmxpZmVjeWNsZU9wZXJhdGlvbjtcbiAgICBjb25zdCBjbGFpbWVkU25hcHNob3QgPSBjbGFpbWVkLmRlbGV0ZWRSZWNvcmRNZXRhZGF0YTtcbiAgICBpZiAoXG4gICAgICAhaXNEZWxldGVkUmVjb3JkTGlmZWN5Y2xlU3RhdGUoY2xhaW1lZC5saWZlY3ljbGVTdGF0ZSkgfHxcbiAgICAgICFpc0RlbGV0ZWRSZWNvcmRMaWZlY3ljbGVPcGVyYXRpb24oY2xhaW1lZE9wZXJhdGlvbikgfHxcbiAgICAgICFpc0RlbGV0ZWRSZWNvcmRMaWZlY3ljbGVPcGVyYXRpb25Gb3JTdGF0ZShjbGFpbWVkLmxpZmVjeWNsZVN0YXRlLCBjbGFpbWVkT3BlcmF0aW9uLmtpbmQpIHx8XG4gICAgICBjbGFpbWVkT3BlcmF0aW9uLmtpbmQgIT09ICdyZXN0b3JlJyB8fFxuICAgICAgY2xhaW1lZE9wZXJhdGlvbi5vcGVyYXRpb25JZCAhPT0gb3BlcmF0aW9uSWQgfHxcbiAgICAgIGNsYWltZWRPcGVyYXRpb24udGFyZ2V0UmV2aXNpb24gIT09IGV4cGVjdGVkUmV2aXNpb24gfHxcbiAgICAgICFjbGFpbWVkU25hcHNob3QgfHxcbiAgICAgIHR5cGVvZiBjbGFpbWVkU25hcHNob3QgIT09ICdvYmplY3QnIHx8XG4gICAgICBBcnJheS5pc0FycmF5KGNsYWltZWRTbmFwc2hvdClcbiAgICApIHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdsaWZlY3ljbGUtY29uZmxpY3QnLCAnQ2xhaW1lZCByZXN0b3JlIHN0YXRlIGlzIGludmFsaWQnKTtcbiAgICB9XG4gICAgbGV0IGluY2FybmF0aW9uSWQ6IHN0cmluZyB8IHVuZGVmaW5lZDtcbiAgICB0cnkge1xuICAgICAgaW5jYXJuYXRpb25JZCA9IGF3YWl0IHRoaXMuZW5zdXJlUmVjb3JkSWRlbnRpdHkob2lkLCBjbGFpbWVkKTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgcmV0dXJuIHRoaXMudW5rbm93bk11dGF0aW9uKHJlc3BvbnNlLCB0aGlzLmdldEVycm9yTWVzc2FnZShlcnJvcikpO1xuICAgIH1cbiAgICBpZiAoIWluY2FybmF0aW9uSWQpIHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJywgJ0R1cmFibGUgcmVjb3JkIGlkZW50aXR5IG93bmVyc2hpcCBpcyB1bmF2YWlsYWJsZScpO1xuICAgIH1cbiAgICBjb25zdCBjbGFpbWVkSW5jYXJuYXRpb25JZCA9XG4gICAgICB0aGlzLnN0b3JlZEluY2FybmF0aW9uSWQoY2xhaW1lZCkgPz8gdGhpcy5zdG9yZWRJbmNhcm5hdGlvbklkKGNsYWltZWRTbmFwc2hvdCBhcyBKc29uTWFwKTtcbiAgICBpZiAoY2xhaW1lZEluY2FybmF0aW9uSWQgJiYgY2xhaW1lZEluY2FybmF0aW9uSWQgIT09IGluY2FybmF0aW9uSWQpIHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdsaWZlY3ljbGUtY29uZmxpY3QnLCAnUmVzdG9yZSBpbmNhcm5hdGlvbiBpZGVudGl0eSBkaXZlcmdlZCcpO1xuICAgIH1cblxuICAgIGNvbnN0IHJlc3RvcmVkSW5wdXQgPSBfLmNsb25lRGVlcChyZWNvcmQpO1xuICAgIGNvbnN0IHJlc3RvcmVkID0gXy5jbG9uZURlZXAoY2xhaW1lZFNuYXBzaG90IGFzIEpzb25NYXApO1xuICAgIGZvciAoY29uc3QgZmllbGQgb2YgWydfaWQnLCAnaWQnLCAncmV2aXNpb24nLCAnaW5jYXJuYXRpb25JZCcsICdsaWZlY3ljbGVPcGVyYXRpb25JZCcsICdsYXN0U2F2ZURhdGUnXSkge1xuICAgICAgXy51bnNldChyZXN0b3JlZCwgZmllbGQpO1xuICAgIH1cbiAgICBjb25zdCByZXF1ZXN0ZWRCcmFuZElkID0gdGhpcy5icmFuZElkT2YoYnJhbmQpO1xuICAgIGlmIChcbiAgICAgIHJlc3RvcmVkSW5wdXQucmVkYm94T2lkICE9PSBvaWQgfHxcbiAgICAgIHJlc3RvcmVkLnJlZGJveE9pZCAhPT0gb2lkIHx8XG4gICAgICAocmVxdWVzdGVkQnJhbmRJZCAmJlxuICAgICAgICAoU3RyaW5nKF8uZ2V0KHJlc3RvcmVkSW5wdXQsICdtZXRhTWV0YWRhdGEuYnJhbmRJZCcsICcnKSA/PyAnJykudHJpbSgpICE9PSByZXF1ZXN0ZWRCcmFuZElkIHx8XG4gICAgICAgICAgU3RyaW5nKF8uZ2V0KHJlc3RvcmVkLCAnbWV0YU1ldGFkYXRhLmJyYW5kSWQnLCAnJykgPz8gJycpLnRyaW0oKSAhPT0gcmVxdWVzdGVkQnJhbmRJZCkpXG4gICAgKSB7XG4gICAgICByZXR1cm4gdGhpcy5ub3RBcHBsaWVkKHJlc3BvbnNlLCAnYnJhbmQtbWlzbWF0Y2gnLCAnUmVjb3JkIHdhcyBub3QgZm91bmQnKTtcbiAgICB9XG4gICAgaWYgKHRoaXMudW5zYWZlQ2FuZGlkYXRlRmllbGQocmVzdG9yZWQpICE9PSB1bmRlZmluZWQpIHtcbiAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdsaWZlY3ljbGUtY29uZmxpY3QnLCAnUmVzdG9yZWQgcmVjb3JkIGNvbnRhaW5zIGFuIHVuc3VwcG9ydGVkIGZpZWxkJyk7XG4gICAgfVxuICAgIGNvbnN0IGNhbmRpZGF0ZSA9IHtcbiAgICAgIC4uLnJlc3RvcmVkLFxuICAgICAgcmVkYm94T2lkOiBvaWQsXG4gICAgICByZXZpc2lvbjogdGFyZ2V0UmV2aXNpb24sXG4gICAgICBpbmNhcm5hdGlvbklkLFxuICAgICAgbGlmZWN5Y2xlT3BlcmF0aW9uSWQ6IG9wZXJhdGlvbklkLFxuICAgICAgbGFzdFNhdmVEYXRlOiBuZXcgRGF0ZSgpLnRvSVNPU3RyaW5nKCksXG4gICAgfTtcbiAgICB0cnkge1xuICAgICAgYXdhaXQgcmVjb3Jkcy5pbnNlcnRPbmUoY2FuZGlkYXRlKTtcbiAgICAgIHJldHVybiB0aGlzLmNvbW1pdHRlZChyZXNwb25zZSwgY2FuZGlkYXRlLCAndXBkYXRlZCcsIGV4cGVjdGVkUmV2aXNpb24pO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBpZiAoIXRoaXMuaXNEdXBsaWNhdGVLZXlFcnJvcihlcnJvcikpIHtcbiAgICAgICAgcmV0dXJuIHRoaXMudW5rbm93bk11dGF0aW9uKHJlc3BvbnNlLCB0aGlzLmdldEVycm9yTWVzc2FnZShlcnJvcikpO1xuICAgICAgfVxuICAgICAgdHJ5IHtcbiAgICAgICAgY29uc3QgZXhpc3RpbmcgPSB0aGlzLm11dGF0aW9uRG9jdW1lbnQoYXdhaXQgcmVjb3Jkcy5maW5kT25lKHsgcmVkYm94T2lkOiBvaWQgfSkpO1xuICAgICAgICBpZiAoZXhpc3RpbmcgPT09IHVuZGVmaW5lZClcbiAgICAgICAgICByZXR1cm4gdGhpcy51bmtub3duTXV0YXRpb24ocmVzcG9uc2UsICdSZXN0b3JlZCBhY3RpdmUgc3RhdGUgY291bGQgbm90IGJlIG9ic2VydmVkJyk7XG4gICAgICAgIGlmIChleGlzdGluZyA9PT0gbnVsbCkgcmV0dXJuIHRoaXMubm90QXBwbGllZChyZXNwb25zZSwgJ2xpZmVjeWNsZS1jb25mbGljdCcpO1xuICAgICAgICBpZiAoIXRoaXMuaXNSZXF1ZXN0ZWRCcmFuZChleGlzdGluZywgcmVxdWVzdGVkQnJhbmRJZCkpIHJldHVybiB0aGlzLm5vdEFwcGxpZWQocmVzcG9uc2UsICdicmFuZC1taXNtYXRjaCcpO1xuICAgICAgICBpZiAoXG4gICAgICAgICAgZXhpc3RpbmcubGlmZWN5Y2xlT3BlcmF0aW9uSWQgIT09IG9wZXJhdGlvbklkIHx8XG4gICAgICAgICAgIWlzUmVjb3JkUmV2aXNpb24oZXhpc3RpbmcucmV2aXNpb24pIHx8XG4gICAgICAgICAgZXhpc3RpbmcucmV2aXNpb24gPCB0YXJnZXRSZXZpc2lvblxuICAgICAgICApIHtcbiAgICAgICAgICByZXR1cm4gdGhpcy5ub3RBcHBsaWVkKHJlc3BvbnNlLCAnbGlmZWN5Y2xlLWNvbmZsaWN0Jyk7XG4gICAgICAgIH1cbiAgICAgICAgcmV0dXJuIHRoaXMuY29tbWl0dGVkKHJlc3BvbnNlLCBleGlzdGluZywgJ3VwZGF0ZWQnKTtcbiAgICAgIH0gY2F0Y2ggKHJlYWRFcnJvcikge1xuICAgICAgICByZXR1cm4gdGhpcy51bmtub3duTXV0YXRpb24ocmVzcG9uc2UsIHRoaXMuZ2V0RXJyb3JNZXNzYWdlKHJlYWRFcnJvcikpO1xuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBhc3luYyBnZXRUb21ic3RvbmUoYnJhbmQ6IEJyYW5kaW5nTW9kZWwgfCBudWxsIHwgdW5kZWZpbmVkLCBvaWQ6IHN0cmluZyk6IFByb21pc2U8RGVsZXRlZFJlY29yZE1vZGVsIHwgbnVsbD4ge1xuICAgIGlmICghb2lkLnRyaW0oKSkgdGhyb3cgbmV3IEVycm9yKGAke3RoaXMubG9nSGVhZGVyfSBnZXRUb21ic3RvbmUoKSAtPiByZWZ1c2luZyB0byBzZWFyY2ggdXNpbmcgYW4gZW1wdHkgT0lEYCk7XG4gICAgY29uc3QgY29sbGVjdGlvbiA9IHRoaXMuZGVsZXRlZFJlY29yZENvbDtcbiAgICBpZiAodHlwZW9mIGNvbGxlY3Rpb24/LmZpbmRPbmUgIT09ICdmdW5jdGlvbicpIHRocm93IG5ldyBFcnJvcignVG9tYnN0b25lIHJlYWRzIGFyZSB1bmF2YWlsYWJsZScpO1xuICAgIGNvbnN0IHJlc3VsdCA9IHRoaXMubXV0YXRpb25Eb2N1bWVudChhd2FpdCBjb2xsZWN0aW9uLmZpbmRPbmUodGhpcy50b21ic3RvbmVJZGVudGl0eShicmFuZCwgb2lkKSkpO1xuICAgIGlmIChyZXN1bHQgPT09IHVuZGVmaW5lZCkgdGhyb3cgbmV3IEVycm9yKCdTdG9yYWdlIHJldHVybmVkIGFuIHVucmVjb2duaXplZCB0b21ic3RvbmUgcmVzdWx0Jyk7XG4gICAgcmV0dXJuIHJlc3VsdCBhcyB1bmtub3duIGFzIERlbGV0ZWRSZWNvcmRNb2RlbCB8IG51bGw7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgZ2V0TGlmZWN5Y2xlVG9tYnN0b25lcyhzdGF0ZXM6IHJlYWRvbmx5IHN0cmluZ1tdLCBsaW1pdCA9IDEwMCk6IFByb21pc2U8RGVsZXRlZFJlY29yZE1vZGVsW10+IHtcbiAgICBjb25zdCBub3JtYWxpemVkU3RhdGVzID0gc3RhdGVzLmZpbHRlcihpc0RlbGV0ZWRSZWNvcmRMaWZlY3ljbGVTdGF0ZSk7XG4gICAgaWYgKG5vcm1hbGl6ZWRTdGF0ZXMubGVuZ3RoID09PSAwKSByZXR1cm4gW107XG4gICAgY29uc3QgY29sbGVjdGlvbiA9IHRoaXMuZGVsZXRlZFJlY29yZENvbDtcbiAgICBpZiAoIWNvbGxlY3Rpb24pIHRocm93IG5ldyBFcnJvcignTGlmZWN5Y2xlIHJlY292ZXJ5IHNjYW5zIGFyZSB1bmF2YWlsYWJsZScpO1xuICAgIGNvbnN0IGJvdW5kZWRMaW1pdCA9IE1hdGgubWF4KDEsIE1hdGgubWluKE51bWJlci5pc1NhZmVJbnRlZ2VyKGxpbWl0KSA/IGxpbWl0IDogMTAwLCAxMDAwKSk7XG4gICAgcmV0dXJuIChhd2FpdCBjb2xsZWN0aW9uLmxpc3QoXG4gICAgICB7IGxpZmVjeWNsZVN0YXRlOiB7ICRpbjogbm9ybWFsaXplZFN0YXRlcyB9IH0sXG4gICAgICB7IGxpbWl0OiBib3VuZGVkTGltaXQgfVxuICAgICkpIGFzIHVua25vd24gYXMgRGVsZXRlZFJlY29yZE1vZGVsW107XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgc2NhbkZpZ3NoYXJlUmVjb3JkcyhhZnRlck9pZDogc3RyaW5nLCBsaW1pdDogbnVtYmVyKTogUHJvbWlzZTxSZWNvcmRNb2RlbFtdPiB7XG4gICAgcmV0dXJuIHRoaXMucmVjb3JkQ29sLmxpc3Q8UmVjb3JkTW9kZWw+KHsgcmVkYm94T2lkOiB7ICRndDogYWZ0ZXJPaWQgfSB9LCB7IHNvcnQ6IHsgcmVkYm94T2lkOiAxIH0sIGxpbWl0OiBsaW1pdCB9KTtcbiAgfVxuXG4gIHB1YmxpYyBhc3luYyBmaW5kRmlnc2hhcmVBcnRpY2xlUmVjb3JkcyhwYXRoOiBzdHJpbmcsIGFydGljbGVJZDogc3RyaW5nKTogUHJvbWlzZTxSZWNvcmRNb2RlbFtdPiB7XG4gICAgYXNzZXJ0UmVjb3JkRmllbGRQYXRocyh7IFtwYXRoXTogYXJ0aWNsZUlkIH0sIFtwYXRoXSk7XG4gICAgcmV0dXJuIHRoaXMucmVjb3JkQ29sLmxpc3Q8UmVjb3JkTW9kZWw+KHsgW3BhdGhdOiB7ICRpbjogW2FydGljbGVJZCwgTnVtYmVyKGFydGljbGVJZCldIH0gfSk7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgc2V0UmVjb3JkRmllbGRzKFxuICAgIG9pZDogc3RyaW5nLFxuICAgIGZpZWxkczogSnNvbk1hcCxcbiAgICBleHBlY3RlZFZlcnNpb246IG51bWJlcixcbiAgICBhbGxvd2VkUGF0aHM6IHN0cmluZ1tdXG4gICk6IFByb21pc2U8UmVjb3JkRmllbGRXcml0ZVJlc3VsdD4ge1xuICAgIGFzc2VydFJlY29yZEZpZWxkUGF0aHMoZmllbGRzLCBhbGxvd2VkUGF0aHMpO1xuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHRoaXMucmVjb3JkQ29sLmZpbmRPbmVBbmRVcGRhdGUoXG4gICAgICB7XG4gICAgICAgIC4uLnRoaXMubXV0YXRpb25TZWxlY3Rvcih7IHJlZGJveE9pZDogb2lkIH0sIHVuZGVmaW5lZCksXG4gICAgICAgIHJlY29yZFZlcnNpb246IGV4cGVjdGVkVmVyc2lvbiA9PT0gMCA/IHsgJGluOiBbMCwgbnVsbF0gfSA6IGV4cGVjdGVkVmVyc2lvbixcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgICRzZXQ6IHsgLi4uZmllbGRzLCBsYXN0U2F2ZURhdGU6IG5ldyBEYXRlKCkudG9JU09TdHJpbmcoKSB9LFxuICAgICAgICAkaW5jOiB7IHJlY29yZFZlcnNpb246IDEsIHJldmlzaW9uOiAxIH0sXG4gICAgICB9LFxuICAgICAgeyByZXR1cm5Eb2N1bWVudDogJ2FmdGVyJywgaW5jbHVkZVJlc3VsdE1ldGFkYXRhOiBmYWxzZSB9XG4gICAgKTtcbiAgICByZXR1cm4geyB1cGRhdGVkOiByZXN1bHQgIT0gbnVsbCwgcmVjb3JkVmVyc2lvbjogcmVzdWx0Py5yZWNvcmRWZXJzaW9uIH07XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgcGVuZGluZ0ZpZ3NoYXJlSW50ZW50cyhsaW1pdDogbnVtYmVyLCBhZnRlck9pZCA9ICcnKTogUHJvbWlzZTxSZWNvcmRNb2RlbFtdPiB7XG4gICAgcmV0dXJuIHRoaXMucmVjb3JkQ29sLmxpc3Q8UmVjb3JkTW9kZWw+KFxuICAgICAge1xuICAgICAgICByZWRib3hPaWQ6IHsgJGd0OiBhZnRlck9pZCB9LFxuICAgICAgICAnZmlnc2hhcmVTeW5jSW50ZW50LnBlbmRpbmcnOiB0cnVlLFxuICAgICAgICAnZmlnc2hhcmVTeW5jSW50ZW50LnJlYWRpbmVzcyc6ICdyZWFkeScsXG4gICAgICB9LFxuICAgICAgeyBzb3J0OiB7IHJlZGJveE9pZDogMSB9LCBsaW1pdDogbGltaXQgfVxuICAgICk7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgYWNrbm93bGVkZ2VGaWdzaGFyZUludGVudChvaWQ6IHN0cmluZywgZ2VuZXJhdGlvbjogbnVtYmVyKTogUHJvbWlzZTxib29sZWFuPiB7XG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgdGhpcy5yZWNvcmRDb2wudXBkYXRlT25lKFxuICAgICAgeyByZWRib3hPaWQ6IG9pZCwgJ2ZpZ3NoYXJlU3luY0ludGVudC5nZW5lcmF0aW9uJzogZ2VuZXJhdGlvbiwgJ2ZpZ3NoYXJlU3luY0ludGVudC5yZWFkaW5lc3MnOiAncmVhZHknIH0sXG4gICAgICB7ICRzZXQ6IHsgJ2ZpZ3NoYXJlU3luY0ludGVudC5wZW5kaW5nJzogZmFsc2UgfSB9XG4gICAgKTtcbiAgICByZXR1cm4gcmVzdWx0Lm1hdGNoZWRDb3VudCA9PT0gMTtcbiAgfVxuXG4gIHB1YmxpYyBhc3luYyBjcmVhdGVCYXRjaCh0eXBlOiBzdHJpbmcsIGRhdGE6IEpzb25NYXBbXSwgaGFydmVzdElkRmxkTmFtZTogc3RyaW5nKTogUHJvbWlzZTxTdG9yYWdlTXV0YXRpb25SZXNwb25zZT4ge1xuICAgIGNvbnN0IHJlc3BvbnNlID0gbmV3IFN0b3JhZ2VNdXRhdGlvblJlc3BvbnNlKCk7XG4gICAgbGV0IG5vdEFwcGxpZWRDb3VudCA9IDA7XG4gICAgbGV0IHVua25vd25Db3VudCA9IDA7XG4gICAgZm9yIChjb25zdCBbcm93SW5kZXgsIGRhdGFJdGVtXSBvZiBkYXRhLmVudHJpZXMoKSkge1xuICAgICAgZGF0YUl0ZW0uaGFydmVzdElkID0gXy5nZXQoZGF0YUl0ZW0sIGhhcnZlc3RJZEZsZE5hbWUsICcnKTtcbiAgICAgIF8uc2V0KGRhdGFJdGVtLCAnbWV0YU1ldGFkYXRhLnR5cGUnLCB0eXBlKTtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbnN0IHJvd1Jlc3BvbnNlID0gYXdhaXQgdGhpcy5jcmVhdGUobnVsbCwgZGF0YUl0ZW0sIG51bGwsIG51bGwpO1xuICAgICAgICBpZiAocm93UmVzcG9uc2UuYXBwbGljYXRpb25TdGF0ZSA9PT0gJ2FwcGxpZWQnICYmIHJvd1Jlc3BvbnNlLnN1Y2Nlc3MgPT09IHRydWUpIHtcbiAgICAgICAgICBjb250aW51ZTtcbiAgICAgICAgfVxuICAgICAgICBpZiAocm93UmVzcG9uc2UuYXBwbGljYXRpb25TdGF0ZSA9PT0gJ25vdC1hcHBsaWVkJykge1xuICAgICAgICAgIG5vdEFwcGxpZWRDb3VudCArPSAxO1xuICAgICAgICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cuZXJyb3IoYCR7dGhpcy5sb2dIZWFkZXJ9IGNyZWF0ZUJhdGNoIHJvdyB3YXMgbm90IGFwcGxpZWRgLCB7XG4gICAgICAgICAgICBldmVudDogJ3JlY29yZF9iYXRjaF9jcmVhdGVfcm93X25vdF9hcHBsaWVkJyxcbiAgICAgICAgICAgIHJvd19pbmRleDogcm93SW5kZXgsXG4gICAgICAgICAgfSk7XG4gICAgICAgICAgY29udGludWU7XG4gICAgICAgIH1cbiAgICAgICAgdW5rbm93bkNvdW50ICs9IDE7XG4gICAgICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cuZXJyb3IoYCR7dGhpcy5sb2dIZWFkZXJ9IGNyZWF0ZUJhdGNoIHJvdyBvdXRjb21lIGlzIHVua25vd25gLCB7XG4gICAgICAgICAgZXZlbnQ6ICdyZWNvcmRfYmF0Y2hfY3JlYXRlX3Jvd191bmtub3duJyxcbiAgICAgICAgICByb3dfaW5kZXg6IHJvd0luZGV4LFxuICAgICAgICB9KTtcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICB1bmtub3duQ291bnQgKz0gMTtcbiAgICAgICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy5lcnJvcihgJHt0aGlzLmxvZ0hlYWRlcn0gY3JlYXRlQmF0Y2ggcm93IG91dGNvbWUgaXMgdW5rbm93bmAsIHtcbiAgICAgICAgICBldmVudDogJ3JlY29yZF9iYXRjaF9jcmVhdGVfcm93X3Vua25vd24nLFxuICAgICAgICAgIHJvd19pbmRleDogcm93SW5kZXgsXG4gICAgICAgIH0pO1xuICAgICAgfVxuICAgIH1cbiAgICByZXNwb25zZS5zdWNjZXNzID0gbm90QXBwbGllZENvdW50ID09PSAwICYmIHVua25vd25Db3VudCA9PT0gMDtcbiAgICByZXNwb25zZS5hcHBsaWNhdGlvblN0YXRlID0gdW5rbm93bkNvdW50ID4gMCA/ICd1bmtub3duJyA6IG5vdEFwcGxpZWRDb3VudCA+IDAgPyAnbm90LWFwcGxpZWQnIDogJ2FwcGxpZWQnO1xuICAgIHJlc3BvbnNlLm1lc3NhZ2UgPSByZXNwb25zZS5zdWNjZXNzXG4gICAgICA/ICcnXG4gICAgICA6IGBCYXRjaCBjcmVhdGUgaW5jb21wbGV0ZSAoJHtub3RBcHBsaWVkQ291bnR9IG5vdCBhcHBsaWVkLCAke3Vua25vd25Db3VudH0gdW5rbm93bikuYDtcbiAgICByZXR1cm4gcmVzcG9uc2U7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgcHJvdmlkZVVzZXJBY2Nlc3NBbmRSZW1vdmVQZW5kaW5nQWNjZXNzKFxuICAgIG9pZDogc3RyaW5nLFxuICAgIF91c2VyaWQ6IHVua25vd24sXG4gICAgX3BlbmRpbmdWYWx1ZTogdW5rbm93blxuICApOiBQcm9taXNlPFN0b3JhZ2VNdXRhdGlvblJlc3BvbnNlPiB7XG4gICAgcmV0dXJuIHRoaXMubm90QXBwbGllZChcbiAgICAgIHRoaXMuY3JlYXRlTXV0YXRpb25SZXNwb25zZShvaWQpLFxuICAgICAgJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnLFxuICAgICAgJ1Blcm1pc3Npb24gcmV3cml0ZXMgcmVxdWlyZSB0aGUgYXV0aG9yaXRhdGl2ZSBSZWNvcmRzU2VydmljZSBtdXRhdGlvbiBwaXBlbGluZSdcbiAgICApO1xuICB9XG5cbiAgcHVibGljIGFzeW5jIGdldFJlbGF0ZWRSZWNvcmRzKFxuICAgIG9pZDogc3RyaW5nLFxuICAgIGJyYW5kOiBCcmFuZGluZ01vZGVsLFxuICAgIG9wdGlvbnM6IFJlY29yZFJlbGF0aW9uc2hpcEV4cGFuZE9wdGlvbnMgPSB7fVxuICApOiBQcm9taXNlPFJlY29yZFJlbGF0aW9uc2hpcEdyYXBoPiB7XG4gICAgY29uc3QgbWFwcGluZ0NvbnRleHQgPSBhd2FpdCB0aGlzLndhbGtSZWxhdGVkUmVjb3JkcyhTdHJpbmcob2lkID8/ICcnKSwgYnJhbmQsIG9wdGlvbnMpO1xuICAgIHJldHVybiB7XG4gICAgICByb290T2lkOiBtYXBwaW5nQ29udGV4dC5yb290T2lkLFxuICAgICAgZWRnZXM6IG1hcHBpbmdDb250ZXh0LmVkZ2VzLFxuICAgICAgcmVsYXRlZE9iamVjdHM6IG1hcHBpbmdDb250ZXh0LnJlbGF0ZWRPYmplY3RzLFxuICAgICAgb21pdHRlZEJ5QWNjZXNzOiBtYXBwaW5nQ29udGV4dC5vbWl0dGVkQnlBY2Nlc3MsXG4gICAgfTtcbiAgfVxuXG4gIHByaXZhdGUgYXN5bmMgd2Fsa1JlbGF0ZWRSZWNvcmRzKFxuICAgIG9pZDogc3RyaW5nLFxuICAgIGJyYW5kOiBCcmFuZGluZ01vZGVsLFxuICAgIG9wdGlvbnM6IFJlY29yZFJlbGF0aW9uc2hpcEV4cGFuZE9wdGlvbnMsXG4gICAgcmVjb3JkVHlwZU5hbWU6IHN0cmluZyB8IG51bGwgPSBudWxsLFxuICAgIG1hcHBpbmdDb250ZXh0OiBSZWxhdGVkUmVjb3Jkc0NvbnRleHQgfCBudWxsID0gbnVsbCxcbiAgICBjdXJyZW50RGVwdGggPSAwXG4gICk6IFByb21pc2U8UmVsYXRlZFJlY29yZHNDb250ZXh0PiB7XG4gICAgY29uc3Qgbm9ybWFsaXplZE9pZCA9IFN0cmluZyhvaWQgPz8gJycpLnRyaW0oKTtcbiAgICBpZiAoIW5vcm1hbGl6ZWRPaWQpIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcignUmVjb3JkIG9pZCBpcyByZXF1aXJlZCB0byBsb2FkIHJlbGF0ZWQgcmVjb3Jkcy4nKTtcbiAgICB9XG5cbiAgICBjb25zdCByZWNvcmQgPSAoYXdhaXQgdGhpcy5nZXRNZXRhKG5vcm1hbGl6ZWRPaWQpKSBhcyBKc29uTWFwO1xuICAgIGNvbnN0IGN1cnJlbnRSZWNvcmRUeXBlTmFtZSA9IFN0cmluZyhyZWNvcmRUeXBlTmFtZSA/PyBfLmdldChyZWNvcmQsICdtZXRhTWV0YWRhdGEudHlwZScsICcnKSkudHJpbSgpO1xuICAgIGNvbnN0IG1heERlcHRoID0gdHlwZW9mIG9wdGlvbnMuZGVwdGggPT09ICdudW1iZXInICYmIG9wdGlvbnMuZGVwdGggPj0gMCA/IG9wdGlvbnMuZGVwdGggOiBOdW1iZXIuUE9TSVRJVkVfSU5GSU5JVFk7XG4gICAgY29uc3QgaW5jbHVkZVJlY29yZFR5cGVzID0gbmV3IFNldChcbiAgICAgIChvcHRpb25zLmluY2x1ZGVSZWNvcmRUeXBlcyA/PyBbXSkubWFwKHZhbHVlID0+IFN0cmluZyh2YWx1ZSA/PyAnJykudHJpbSgpKS5maWx0ZXIoQm9vbGVhbilcbiAgICApO1xuICAgIGNvbnN0IGluY2x1ZGVSZWxhdGlvbklkcyA9IG5ldyBTZXQoXG4gICAgICAob3B0aW9ucy5pbmNsdWRlUmVsYXRpb25JZHMgPz8gW10pLm1hcCh2YWx1ZSA9PiBTdHJpbmcodmFsdWUgPz8gJycpLnRyaW0oKSkuZmlsdGVyKEJvb2xlYW4pXG4gICAgKTtcblxuICAgIGlmIChfLmlzRW1wdHkobWFwcGluZ0NvbnRleHQpKSB7XG4gICAgICBtYXBwaW5nQ29udGV4dCA9IHtcbiAgICAgICAgcm9vdE9pZDogbm9ybWFsaXplZE9pZCxcbiAgICAgICAgcHJvY2Vzc2VkUmVsYXRpb25zaGlwczogW10sXG4gICAgICAgIHJlbGF0ZWRPYmplY3RzOiB7fSxcbiAgICAgICAgZWRnZXM6IFtdLFxuICAgICAgICBvbWl0dGVkQnlBY2Nlc3M6IHt9LFxuICAgICAgICB2aXNpdGVkVHJhdmVyc2FsS2V5czogbmV3IFNldDxzdHJpbmc+KCksXG4gICAgICAgIHZpc2l0ZWRFZGdlS2V5czogbmV3IFNldDxzdHJpbmc+KCksXG4gICAgICAgIHZpc2l0ZWRSZWxhdGVkT2JqZWN0S2V5czogbmV3IFNldDxzdHJpbmc+KCksXG4gICAgICB9O1xuICAgIH1cblxuICAgIHRoaXMuYWRkUmVsYXRlZE9iamVjdChtYXBwaW5nQ29udGV4dCwgY3VycmVudFJlY29yZFR5cGVOYW1lLCByZWNvcmQgYXMgTW9uZ29SZWNvcmREb2N1bWVudCk7XG4gICAgaWYgKCFfLmluY2x1ZGVzKG1hcHBpbmdDb250ZXh0LnByb2Nlc3NlZFJlbGF0aW9uc2hpcHMsIGN1cnJlbnRSZWNvcmRUeXBlTmFtZSkpIHtcbiAgICAgIG1hcHBpbmdDb250ZXh0LnByb2Nlc3NlZFJlbGF0aW9uc2hpcHMucHVzaChjdXJyZW50UmVjb3JkVHlwZU5hbWUpO1xuICAgIH1cblxuICAgIGlmIChjdXJyZW50RGVwdGggPj0gbWF4RGVwdGgpIHtcbiAgICAgIHJldHVybiBtYXBwaW5nQ29udGV4dDtcbiAgICB9XG5cbiAgICBjb25zdCByZWNvcmRUeXBlID0gYXdhaXQgZmlyc3RWYWx1ZUZyb20odGhpcy5jb2xsYWJvcmF0b3JzLnJlY29yZFR5cGVzLmdldChicmFuZCwgY3VycmVudFJlY29yZFR5cGVOYW1lKSk7XG4gICAgY29uc3QgcmVsYXRlZFRvID0gbm9ybWFsaXplUmVjb3JkUmVsYXRpb25zKGN1cnJlbnRSZWNvcmRUeXBlTmFtZSwgXy5nZXQocmVjb3JkVHlwZSwgJ3JlbGF0ZWRUbycsIFtdKSk7XG4gICAgaWYgKF8uaXNFbXB0eShyZWxhdGVkVG8pKSB7XG4gICAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLnZlcmJvc2UoYCR7dGhpcy5sb2dIZWFkZXJ9IFJlY29yZFR5cGUgaGFzIG5vIHJlbGF0aW9uc2hpcHM6ICR7Y3VycmVudFJlY29yZFR5cGVOYW1lfWApO1xuICAgICAgcmV0dXJuIG1hcHBpbmdDb250ZXh0O1xuICAgIH1cblxuICAgIGZvciAoY29uc3QgcmVsYXRpb25zaGlwIG9mIHJlbGF0ZWRUbykge1xuICAgICAgaWYgKGluY2x1ZGVSZWxhdGlvbklkcy5zaXplID4gMCAmJiAhaW5jbHVkZVJlbGF0aW9uSWRzLmhhcyhyZWxhdGlvbnNoaXAuaWQpKSB7XG4gICAgICAgIGNvbnRpbnVlO1xuICAgICAgfVxuICAgICAgaWYgKGluY2x1ZGVSZWNvcmRUeXBlcy5zaXplID4gMCAmJiAhaW5jbHVkZVJlY29yZFR5cGVzLmhhcyhyZWxhdGlvbnNoaXAucmVjb3JkVHlwZSkpIHtcbiAgICAgICAgY29udGludWU7XG4gICAgICB9XG5cbiAgICAgIGNvbnN0IHRyYXZlcnNhbEtleSA9IGAke25vcm1hbGl6ZWRPaWR9Ojoke3JlbGF0aW9uc2hpcC5pZH1gO1xuICAgICAgaWYgKG1hcHBpbmdDb250ZXh0LnZpc2l0ZWRUcmF2ZXJzYWxLZXlzLmhhcyh0cmF2ZXJzYWxLZXkpKSB7XG4gICAgICAgIGNvbnRpbnVlO1xuICAgICAgfVxuICAgICAgbWFwcGluZ0NvbnRleHQudmlzaXRlZFRyYXZlcnNhbEtleXMuYWRkKHRyYXZlcnNhbEtleSk7XG5cbiAgICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cudmVyYm9zZShgJHt0aGlzLmxvZ0hlYWRlcn0gUHJvY2Vzc2luZyByZWxhdGlvbnNoaXA6YCk7XG4gICAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLnZlcmJvc2UoSlNPTi5zdHJpbmdpZnkocmVsYXRpb25zaGlwKSk7XG5cbiAgICAgIGNvbnN0IGxvY2FsVmFsdWVzID0gdGhpcy5leHRyYWN0UmVsYXRpb25zaGlwTG9jYWxWYWx1ZXMocmVjb3JkLCByZWxhdGlvbnNoaXApO1xuICAgICAgaWYgKF8uaXNFbXB0eShsb2NhbFZhbHVlcykpIHtcbiAgICAgICAgY29udGludWU7XG4gICAgICB9XG5cbiAgICAgIGNvbnN0IGNyaXRlcmlhID0gdGhpcy5idWlsZFJlbGF0aW9uc2hpcENyaXRlcmlhKHJlbGF0aW9uc2hpcCwgbG9jYWxWYWx1ZXMpO1xuICAgICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy52ZXJib3NlKGAke3RoaXMubG9nSGVhZGVyfSBGaW5kaW5nIHJlbGF0ZWQgcmVjb3JkcyBjcml0ZXJpYTpgKTtcbiAgICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cudmVyYm9zZShKU09OLnN0cmluZ2lmeShjcml0ZXJpYSkpO1xuXG4gICAgICBjb25zdCByZWxhdGVkUmVjb3JkcyA9IGF3YWl0IHRoaXMuZmluZFJlbGF0ZWRSZWNvcmRzKHJlbGF0aW9uc2hpcCwgY3JpdGVyaWEpO1xuICAgICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy52ZXJib3NlKGAke3RoaXMubG9nSGVhZGVyfSBHb3QgcmVsYXRlZCByZWNvcmRzOmApO1xuICAgICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy52ZXJib3NlKEpTT04uc3RyaW5naWZ5KHJlbGF0ZWRSZWNvcmRzKSk7XG5cbiAgICAgIGZvciAoY29uc3QgcmVsYXRlZFJlY29yZCBvZiByZWxhdGVkUmVjb3JkcyBhcyBKc29uTWFwW10pIHtcbiAgICAgICAgY29uc3QgZWRnZSA9IHRoaXMuYnVpbGRSZWxhdGlvbnNoaXBFZGdlKHJlbGF0aW9uc2hpcCwgY3VycmVudFJlY29yZFR5cGVOYW1lLCBub3JtYWxpemVkT2lkLCByZWxhdGVkUmVjb3JkKTtcbiAgICAgICAgaWYgKF8uaXNOaWwoZWRnZSkpIHtcbiAgICAgICAgICBjb250aW51ZTtcbiAgICAgICAgfVxuICAgICAgICBjb25zdCByZWxhdGVkUmVjb3JkT2lkID0gZWRnZS5yZWxhdGVkUmVjb3JkT2lkO1xuXG4gICAgICAgIHRoaXMuYWRkUmVsYXRlZE9iamVjdChtYXBwaW5nQ29udGV4dCwgcmVsYXRpb25zaGlwLnJlY29yZFR5cGUsIHJlbGF0ZWRSZWNvcmQgYXMgTW9uZ29SZWNvcmREb2N1bWVudCk7XG4gICAgICAgIGlmICghXy5pbmNsdWRlcyhtYXBwaW5nQ29udGV4dC5wcm9jZXNzZWRSZWxhdGlvbnNoaXBzLCByZWxhdGlvbnNoaXAucmVjb3JkVHlwZSkpIHtcbiAgICAgICAgICBtYXBwaW5nQ29udGV4dC5wcm9jZXNzZWRSZWxhdGlvbnNoaXBzLnB1c2gocmVsYXRpb25zaGlwLnJlY29yZFR5cGUpO1xuICAgICAgICB9XG5cbiAgICAgICAgY29uc3QgZWRnZUtleSA9IGAke3JlbGF0aW9uc2hpcC5pZH06OiR7ZWRnZS5zb3VyY2VPaWR9Ojoke2VkZ2UudGFyZ2V0T2lkfWA7XG4gICAgICAgIGlmICghbWFwcGluZ0NvbnRleHQudmlzaXRlZEVkZ2VLZXlzLmhhcyhlZGdlS2V5KSkge1xuICAgICAgICAgIG1hcHBpbmdDb250ZXh0LnZpc2l0ZWRFZGdlS2V5cy5hZGQoZWRnZUtleSk7XG4gICAgICAgICAgbWFwcGluZ0NvbnRleHQuZWRnZXMucHVzaCh7XG4gICAgICAgICAgICByZWxhdGlvbklkOiByZWxhdGlvbnNoaXAuaWQsXG4gICAgICAgICAgICBsYWJlbDogcmVsYXRpb25zaGlwLmxhYmVsLFxuICAgICAgICAgICAgc291cmNlT2lkOiBlZGdlLnNvdXJjZU9pZCxcbiAgICAgICAgICAgIHRhcmdldE9pZDogZWRnZS50YXJnZXRPaWQsXG4gICAgICAgICAgICB0YXJnZXRSZWNvcmRUeXBlOiBlZGdlLnRhcmdldFJlY29yZFR5cGUsXG4gICAgICAgICAgfSk7XG4gICAgICAgIH1cblxuICAgICAgICBtYXBwaW5nQ29udGV4dCA9IGF3YWl0IHRoaXMud2Fsa1JlbGF0ZWRSZWNvcmRzKFxuICAgICAgICAgIHJlbGF0ZWRSZWNvcmRPaWQsXG4gICAgICAgICAgYnJhbmQsXG4gICAgICAgICAgb3B0aW9ucyxcbiAgICAgICAgICBudWxsLFxuICAgICAgICAgIG1hcHBpbmdDb250ZXh0LFxuICAgICAgICAgIGN1cnJlbnREZXB0aCArIDFcbiAgICAgICAgKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICByZXR1cm4gbWFwcGluZ0NvbnRleHQ7XG4gIH1cblxuICBwcml2YXRlIGFkZFJlbGF0ZWRPYmplY3QobWFwcGluZ0NvbnRleHQ6IFJlbGF0ZWRSZWNvcmRzQ29udGV4dCwgcmVjb3JkVHlwZU5hbWU6IHN0cmluZywgcmVjb3JkOiBNb25nb1JlY29yZERvY3VtZW50KSB7XG4gICAgY29uc3Qgbm9ybWFsaXplZFJlY29yZFR5cGVOYW1lID0gU3RyaW5nKHJlY29yZFR5cGVOYW1lID8/ICcnKS50cmltKCk7XG4gICAgY29uc3QgcmVjb3JkT2lkID0gU3RyaW5nKChyZWNvcmQgYXMgSnNvbk1hcCkucmVkYm94T2lkID8/ICcnKS50cmltKCk7XG4gICAgaWYgKCFub3JtYWxpemVkUmVjb3JkVHlwZU5hbWUgfHwgIXJlY29yZE9pZCkge1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGNvbnN0IHJlbGF0ZWRPYmplY3RLZXkgPSBgJHtub3JtYWxpemVkUmVjb3JkVHlwZU5hbWV9Ojoke3JlY29yZE9pZH1gO1xuICAgIGlmIChtYXBwaW5nQ29udGV4dC52aXNpdGVkUmVsYXRlZE9iamVjdEtleXMuaGFzKHJlbGF0ZWRPYmplY3RLZXkpKSB7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIG1hcHBpbmdDb250ZXh0LnZpc2l0ZWRSZWxhdGVkT2JqZWN0S2V5cy5hZGQocmVsYXRlZE9iamVjdEtleSk7XG5cbiAgICBpZiAoXy5pc0VtcHR5KG1hcHBpbmdDb250ZXh0LnJlbGF0ZWRPYmplY3RzW25vcm1hbGl6ZWRSZWNvcmRUeXBlTmFtZV0pKSB7XG4gICAgICBtYXBwaW5nQ29udGV4dC5yZWxhdGVkT2JqZWN0c1tub3JtYWxpemVkUmVjb3JkVHlwZU5hbWVdID0gW107XG4gICAgfVxuICAgIG1hcHBpbmdDb250ZXh0LnJlbGF0ZWRPYmplY3RzW25vcm1hbGl6ZWRSZWNvcmRUeXBlTmFtZV0ucHVzaChyZWNvcmQpO1xuICB9XG5cbiAgcHJpdmF0ZSBleHRyYWN0UmVsYXRpb25zaGlwTG9jYWxWYWx1ZXMocmVjb3JkOiBKc29uTWFwLCByZWxhdGlvbnNoaXA6IE5vcm1hbGl6ZWRSZWNvcmRSZWxhdGlvbik6IHN0cmluZ1tdIHtcbiAgICBjb25zdCByYXdWYWx1ZSA9IF8uZ2V0KFxuICAgICAgcmVjb3JkLFxuICAgICAgcmVsYXRpb25zaGlwLmxvY2FsRmllbGQsXG4gICAgICByZWxhdGlvbnNoaXAubG9jYWxGaWVsZCA9PT0gJ3JlZGJveE9pZCcgPyByZWNvcmQucmVkYm94T2lkIDogdW5kZWZpbmVkXG4gICAgKTtcbiAgICBjb25zdCB2YWx1ZXMgPSBBcnJheS5pc0FycmF5KHJhd1ZhbHVlKSA/IHJhd1ZhbHVlIDogW3Jhd1ZhbHVlXTtcbiAgICByZXR1cm4gdmFsdWVzLm1hcCh2YWx1ZSA9PiBTdHJpbmcodmFsdWUgPz8gJycpLnRyaW0oKSkuZmlsdGVyKHZhbHVlID0+IHZhbHVlICE9PSAnJyk7XG4gIH1cblxuICBwcml2YXRlIGJ1aWxkUmVsYXRpb25zaGlwQ3JpdGVyaWEocmVsYXRpb25zaGlwOiBOb3JtYWxpemVkUmVjb3JkUmVsYXRpb24sIGxvY2FsVmFsdWVzOiBzdHJpbmdbXSk6IEpzb25NYXAge1xuICAgIGNvbnN0IGNyaXRlcmlhOiBKc29uTWFwID0ge1xuICAgICAgJ21ldGFNZXRhZGF0YS50eXBlJzogcmVsYXRpb25zaGlwLnJlY29yZFR5cGUsXG4gICAgfTtcblxuICAgIGNyaXRlcmlhW3JlbGF0aW9uc2hpcC5mb3JlaWduRmllbGRdID0gbG9jYWxWYWx1ZXMubGVuZ3RoID09PSAxID8gbG9jYWxWYWx1ZXNbMF0gOiB7ICRpbjogbG9jYWxWYWx1ZXMgfTtcblxuICAgIHJldHVybiBjcml0ZXJpYTtcbiAgfVxuXG4gIHByaXZhdGUgYnVpbGRSZWxhdGlvbnNoaXBFZGdlKFxuICAgIHJlbGF0aW9uc2hpcDogTm9ybWFsaXplZFJlY29yZFJlbGF0aW9uLFxuICAgIGN1cnJlbnRSZWNvcmRUeXBlTmFtZTogc3RyaW5nLFxuICAgIGN1cnJlbnRPaWQ6IHN0cmluZyxcbiAgICByZWxhdGVkUmVjb3JkOiBKc29uTWFwXG4gICk6IHsgcmVsYXRlZFJlY29yZE9pZDogc3RyaW5nOyBzb3VyY2VPaWQ6IHN0cmluZzsgdGFyZ2V0T2lkOiBzdHJpbmc7IHRhcmdldFJlY29yZFR5cGU6IHN0cmluZyB9IHwgdW5kZWZpbmVkIHtcbiAgICBjb25zdCByZWxhdGVkUmVjb3JkT2lkID0gU3RyaW5nKF8uZ2V0KHJlbGF0ZWRSZWNvcmQsICdyZWRib3hPaWQnLCAnJykpLnRyaW0oKTtcbiAgICBpZiAoIXJlbGF0ZWRSZWNvcmRPaWQpIHtcbiAgICAgIHJldHVybiB1bmRlZmluZWQ7XG4gICAgfVxuXG4gICAgaWYgKHJlbGF0aW9uc2hpcC5kaXJlY3Rpb24gPT09ICdpbmJvdW5kJykge1xuICAgICAgcmV0dXJuIHtcbiAgICAgICAgcmVsYXRlZFJlY29yZE9pZCxcbiAgICAgICAgc291cmNlT2lkOiByZWxhdGVkUmVjb3JkT2lkLFxuICAgICAgICB0YXJnZXRPaWQ6IGN1cnJlbnRPaWQsXG4gICAgICAgIHRhcmdldFJlY29yZFR5cGU6IGN1cnJlbnRSZWNvcmRUeXBlTmFtZSxcbiAgICAgIH07XG4gICAgfVxuXG4gICAgcmV0dXJuIHtcbiAgICAgIHJlbGF0ZWRSZWNvcmRPaWQsXG4gICAgICBzb3VyY2VPaWQ6IGN1cnJlbnRPaWQsXG4gICAgICB0YXJnZXRPaWQ6IHJlbGF0ZWRSZWNvcmRPaWQsXG4gICAgICB0YXJnZXRSZWNvcmRUeXBlOiByZWxhdGlvbnNoaXAucmVjb3JkVHlwZSxcbiAgICB9O1xuICB9XG5cbiAgcHVibGljIGFzeW5jIGRlbGV0ZShcbiAgICBvaWQ6IHN0cmluZyxcbiAgICBfcGVybWFuZW50bHlEZWxldGU6IGJvb2xlYW4gPSBmYWxzZSxcbiAgICBvcHRpb25zPzogUmVjb3JkU3RvcmFnZU11dGF0aW9uT3B0aW9uc1xuICApOiBQcm9taXNlPFN0b3JhZ2VTZXJ2aWNlUmVzcG9uc2U+IHtcbiAgICByZXR1cm4gdGhpcy5ub3RBcHBsaWVkKFxuICAgICAgdGhpcy5jcmVhdGVNdXRhdGlvblJlc3BvbnNlKG9pZCwgb3B0aW9ucyksXG4gICAgICAnY2FwYWJpbGl0eS11bmF2YWlsYWJsZScsXG4gICAgICAnUmVjb3JkIGRlbGV0aW9uIHJlcXVpcmVzIHN0YWdlZCBsaWZlY3ljbGUgb3JjaGVzdHJhdGlvbidcbiAgICApO1xuICB9XG5cbiAgcHJvdGVjdGVkIG1ldFRyaWdnZXJDb25kaXRpb24ob2lkOiBzdHJpbmcgfCBudWxsLCByZWNvcmQ6IEpzb25NYXAsIG9wdGlvbnM6IEpzb25NYXApOiBzdHJpbmcge1xuICAgIHJldHVybiBtZXRUcmlnZ2VyQ29uZGl0aW9uKG9pZCwgcmVjb3JkLCBvcHRpb25zKTtcbiAgfVxuXG4gIHB1YmxpYyBhc3luYyB1cGRhdGVOb3RpZmljYXRpb25Mb2cob2lkOiBzdHJpbmcsIHJlY29yZDogSnNvbk1hcCwgb3B0aW9uczogSnNvbk1hcCk6IFByb21pc2U8dW5rbm93bj4ge1xuICAgIGlmICh0aGlzLm1ldFRyaWdnZXJDb25kaXRpb24ob2lkLCByZWNvcmQsIG9wdGlvbnMpID09ICd0cnVlJykge1xuICAgICAgaWYgKF8uZ2V0KG9wdGlvbnMsICdzYXZlUmVjb3JkJywgZmFsc2UpKSB7XG4gICAgICAgIHJldHVybiB0aGlzLm5vdEFwcGxpZWQoXG4gICAgICAgICAgdGhpcy5jcmVhdGVNdXRhdGlvblJlc3BvbnNlKG9pZCksXG4gICAgICAgICAgJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnLFxuICAgICAgICAgICdOb3RpZmljYXRpb24gd3JpdGVzIHJlcXVpcmUgdGhlIGF1dGhvcml0YXRpdmUgUmVjb3Jkc1NlcnZpY2UgbXV0YXRpb24gcGlwZWxpbmUnXG4gICAgICAgICk7XG4gICAgICB9XG4gICAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLnZlcmJvc2UoYCR7dGhpcy5sb2dIZWFkZXJ9IFVwZGF0aW5nIG5vdGlmaWNhdGlvbiBsb2cgZm9yIG9pZDogJHtvaWR9YCk7XG4gICAgICBjb25zdCBsb2dOYW1lID0gXy5nZXQob3B0aW9ucywgJ2xvZ05hbWUnLCBudWxsKTtcbiAgICAgIGlmIChsb2dOYW1lKSB7XG4gICAgICAgIGxldCBsb2cgPSBfLmdldChyZWNvcmQsIGxvZ05hbWUsIG51bGwpO1xuICAgICAgICBjb25zdCBlbnRyeSA9IHsgZGF0ZTogRGF0ZVRpbWUubm93KCkudG9Gb3JtYXQoXCJ5eXl5LUxMLWRkJ1QnSEg6bW06c3NcIikgfTtcbiAgICAgICAgaWYgKGxvZykge1xuICAgICAgICAgIGxvZy5wdXNoKGVudHJ5KTtcbiAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICBsb2cgPSBbZW50cnldO1xuICAgICAgICB9XG4gICAgICAgIF8uc2V0KHJlY29yZCwgbG9nTmFtZSwgbG9nKTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IHVwZGF0ZUZsYWdOYW1lID0gXy5nZXQob3B0aW9ucywgJ2ZsYWdOYW1lJywgbnVsbCk7XG4gICAgICBpZiAodXBkYXRlRmxhZ05hbWUpIHtcbiAgICAgICAgXy5zZXQocmVjb3JkLCB1cGRhdGVGbGFnTmFtZSwgXy5nZXQob3B0aW9ucywgJ2ZsYWdWYWwnLCBudWxsKSk7XG4gICAgICB9XG4gICAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLnZlcmJvc2UoYD09PT09PT09IE5vdGlmaWNhdGlvbiBsb2cgdXBkYXRlcyA9PT09PT09PT1gKTtcbiAgICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cudmVyYm9zZShKU09OLnN0cmluZ2lmeShyZWNvcmQpKTtcbiAgICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cudmVyYm9zZShgPT09PT09PT0gRW5kIHVwZGF0ZSA9PT09PT09PT1gKTtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy52ZXJib3NlKFxuICAgICAgICBgTm90aWZpY2F0aW9uIGxvZyBuYW1lOiAnJHtvcHRpb25zLm5hbWV9JywgZm9yIG9pZDogJHtvaWR9LCBub3QgcnVubmluZywgY29uZGl0aW9uIG5vdCBtZXQ6ICR7b3B0aW9ucy50cmlnZ2VyQ29uZGl0aW9ufWBcbiAgICAgICk7XG4gICAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLnZlcmJvc2UoSlNPTi5zdHJpbmdpZnkocmVjb3JkKSk7XG4gICAgfVxuICAgIHJldHVybiByZWNvcmQ7XG4gIH1cblxuICBwcml2YXRlIGdldFNvcnREaXJlY3Rpb24oZGlyZWN0aW9uOiB1bmtub3duKTogU29ydERpcmVjdGlvbiB7XG4gICAgaWYgKHR5cGVvZiBkaXJlY3Rpb24gPT09ICdudW1iZXInIHx8IHR5cGVvZiBkaXJlY3Rpb24gPT09ICdzdHJpbmcnKSB7XG4gICAgICBzd2l0Y2ggKFN0cmluZyhkaXJlY3Rpb24pLnRvTG93ZXJDYXNlKCkpIHtcbiAgICAgICAgY2FzZSAnMSc6XG4gICAgICAgIGNhc2UgJ2FzYyc6XG4gICAgICAgIGNhc2UgJ2FzY2VuZGluZyc6XG4gICAgICAgICAgcmV0dXJuIDE7XG4gICAgICAgIGNhc2UgJy0xJzpcbiAgICAgICAgY2FzZSAnZGVzYyc6XG4gICAgICAgIGNhc2UgJ2Rlc2NlbmRpbmcnOlxuICAgICAgICAgIHJldHVybiAtMTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKFxuICAgICAgZGlyZWN0aW9uICE9PSBudWxsICYmXG4gICAgICB0eXBlb2YgZGlyZWN0aW9uID09PSAnb2JqZWN0JyAmJlxuICAgICAgIUFycmF5LmlzQXJyYXkoZGlyZWN0aW9uKSAmJlxuICAgICAgJyRtZXRhJyBpbiBkaXJlY3Rpb24gJiZcbiAgICAgIHR5cGVvZiBkaXJlY3Rpb24uJG1ldGEgPT09ICdzdHJpbmcnXG4gICAgKSB7XG4gICAgICByZXR1cm4geyAkbWV0YTogZGlyZWN0aW9uLiRtZXRhIH07XG4gICAgfVxuICAgIHRocm93IG5ldyBSQlZhbGlkYXRpb25FcnJvcih7XG4gICAgICBtZXNzYWdlOiAnSW52YWxpZCByZWNvcmQgc29ydCBkaXJlY3Rpb24nLFxuICAgICAgZGlzcGxheUVycm9yczogW1xuICAgICAgICB7XG4gICAgICAgICAgc3RhdHVzOiAnNDAwJyxcbiAgICAgICAgICBkZXRhaWw6ICdTb3J0IGRpcmVjdGlvbiBtdXN0IGJlIDEsIC0xLCBhc2MsIGRlc2MsIGFzY2VuZGluZywgZGVzY2VuZGluZywgb3IgYSAkbWV0YSBleHByZXNzaW9uLicsXG4gICAgICAgIH0sXG4gICAgICBdLFxuICAgIH0pO1xuICB9XG5cbiAgcHJpdmF0ZSBnZXRSZWNvcmRTb3J0KHNvcnQ/OiBzdHJpbmcsIHNlY29uZGFyeVNvcnQ/OiBzdHJpbmcpOiBSZWNvcmQ8c3RyaW5nLCBTb3J0RGlyZWN0aW9uPiB7XG4gICAgY29uc3QgZXhwcmVzc2lvbiA9IF8uaXNFbXB0eShzb3J0KSA/ICd7XCJsYXN0U2F2ZURhdGVcIjogLTF9JyA6IHNvcnQ7XG4gICAgbGV0IHBhcnNlZDogdW5rbm93bjtcbiAgICB0cnkge1xuICAgICAgcGFyc2VkID0gSlNPTi5wYXJzZShleHByZXNzaW9uKTtcbiAgICB9IGNhdGNoIChfZXJyb3IpIHtcbiAgICAgIGNvbnN0IHBhcnRzID0gZXhwcmVzc2lvbi5zcGxpdCgnOicpO1xuICAgICAgaWYgKHBhcnRzLmxlbmd0aCA+IDIgfHwgcGFydHMuc29tZShwYXJ0ID0+IHBhcnQubGVuZ3RoID09PSAwKSkge1xuICAgICAgICB0aHJvdyBuZXcgUkJWYWxpZGF0aW9uRXJyb3Ioe1xuICAgICAgICAgIG1lc3NhZ2U6ICdJbnZhbGlkIHJlY29yZCBzb3J0IGV4cHJlc3Npb24nLFxuICAgICAgICAgIGRpc3BsYXlFcnJvcnM6IFt7IHN0YXR1czogJzQwMCcsIGRldGFpbDogJ1NvcnQgbXVzdCBiZSBmaWVsZCBvciBmaWVsZDpkaXJlY3Rpb24gd2l0aCBubyBlbXB0eSBzZWdtZW50cy4nIH1dLFxuICAgICAgICB9KTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IFtmaWVsZCwgZGlyZWN0aW9uID0gJy0xJ10gPSBwYXJ0cztcbiAgICAgIHBhcnNlZCA9IHsgW2ZpZWxkXTogZGlyZWN0aW9uIH07XG4gICAgfVxuICAgIGlmIChcbiAgICAgIHBhcnNlZCA9PT0gbnVsbCB8fFxuICAgICAgdHlwZW9mIHBhcnNlZCAhPT0gJ29iamVjdCcgfHxcbiAgICAgIChBcnJheS5pc0FycmF5KHBhcnNlZCkgJiZcbiAgICAgICAgIXBhcnNlZC5ldmVyeShcbiAgICAgICAgICBlbnRyeSA9PiBBcnJheS5pc0FycmF5KGVudHJ5KSAmJiBlbnRyeS5sZW5ndGggPT09IDIgJiYgdHlwZW9mIGVudHJ5WzBdID09PSAnc3RyaW5nJyAmJiBlbnRyeVswXS5sZW5ndGggPiAwXG4gICAgICAgICkpXG4gICAgKSB7XG4gICAgICB0aHJvdyBuZXcgUkJWYWxpZGF0aW9uRXJyb3Ioe1xuICAgICAgICBtZXNzYWdlOiAnSW52YWxpZCByZWNvcmQgc29ydCBleHByZXNzaW9uJyxcbiAgICAgICAgZGlzcGxheUVycm9yczogW3sgc3RhdHVzOiAnNDAwJywgZGV0YWlsOiAnU29ydCBtdXN0IGJlIGFuIG9iamVjdCBvciBhbiBhcnJheSBvZiBbZmllbGQsIGRpcmVjdGlvbl0gcGFpcnMuJyB9XSxcbiAgICAgIH0pO1xuICAgIH1cbiAgICBjb25zdCBmaWVsZHM6IFJlY29yZDxzdHJpbmcsIFNvcnREaXJlY3Rpb24+ID0gT2JqZWN0LmZyb21FbnRyaWVzKFxuICAgICAgKEFycmF5LmlzQXJyYXkocGFyc2VkKSA/IHBhcnNlZCA6IE9iamVjdC5lbnRyaWVzKHBhcnNlZCkpLm1hcCgoW2ZpZWxkLCBkaXJlY3Rpb25dKSA9PiBbXG4gICAgICAgIGZpZWxkLFxuICAgICAgICB0aGlzLmdldFNvcnREaXJlY3Rpb24oZGlyZWN0aW9uKSxcbiAgICAgIF0pXG4gICAgKTtcbiAgICBpZiAoIV8uaXNFbXB0eShzZWNvbmRhcnlTb3J0KSkge1xuICAgICAgY29uc3QgcGFydHMgPSBzZWNvbmRhcnlTb3J0LnNwbGl0KCc6Jyk7XG4gICAgICBpZiAocGFydHMubGVuZ3RoICE9PSAyIHx8IHBhcnRzLnNvbWUocGFydCA9PiBwYXJ0Lmxlbmd0aCA9PT0gMCkpIHtcbiAgICAgICAgdGhyb3cgbmV3IFJCVmFsaWRhdGlvbkVycm9yKHtcbiAgICAgICAgICBtZXNzYWdlOiAnSW52YWxpZCBzZWNvbmRhcnkgcmVjb3JkIHNvcnQgZXhwcmVzc2lvbicsXG4gICAgICAgICAgZGlzcGxheUVycm9yczogW3sgc3RhdHVzOiAnNDAwJywgZGV0YWlsOiAnU2Vjb25kYXJ5IHNvcnQgbXVzdCBiZSBmaWVsZDpkaXJlY3Rpb24gd2l0aCBubyBlbXB0eSBzZWdtZW50cy4nIH1dLFxuICAgICAgICB9KTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IFtmaWVsZCwgZGlyZWN0aW9uXSA9IHBhcnRzO1xuICAgICAgZmllbGRzW2ZpZWxkXSA9IHRoaXMuZ2V0U29ydERpcmVjdGlvbihkaXJlY3Rpb24pO1xuICAgIH1cbiAgICAvLyBNb25nb0RCIGRvZXMgbm90IGtlZXAgZXF1YWwgc29ydCB2YWx1ZXMgaW4gYSBjb25zaXN0ZW50IG9yZGVyIGFjcm9zc1xuICAgIC8vIHNraXAvbGltaXQgcXVlcmllcy4gQSB1bmlxdWUgZmluYWwga2V5IHByZXZlbnRzIGR1cGxpY2F0ZXMgYW5kIG9taXNzaW9ucy5cbiAgICBpZiAoIU9iamVjdC5oYXNPd24oZmllbGRzLCAnX2lkJykpIHtcbiAgICAgIGZpZWxkcy5faWQgPSAxO1xuICAgIH1cbiAgICByZXR1cm4gZmllbGRzO1xuICB9XG5cbiAgcHVibGljIGFzeW5jIGdldERlbGV0ZWRSZWNvcmRzKFxuICAgIHdvcmtmbG93U3RhdGU6IHN0cmluZyxcbiAgICByZWNvcmRUeXBlID0gdW5kZWZpbmVkLFxuICAgIHN0YXJ0OiBudW1iZXIsXG4gICAgcm93cyA9IDEwLFxuICAgIHVzZXJuYW1lOiBzdHJpbmcsXG4gICAgcm9sZXM6IFJvbGVNb2RlbFtdLFxuICAgIGJyYW5kOiBCcmFuZGluZ01vZGVsLFxuICAgIF9lZGl0QWNjZXNzT25seSA9IHVuZGVmaW5lZCxcbiAgICBwYWNrYWdlVHlwZSA9IHVuZGVmaW5lZCxcbiAgICBzb3J0ID0gdW5kZWZpbmVkLFxuICAgIGZpbHRlckZpZWxkcyA9IHVuZGVmaW5lZCxcbiAgICBmaWx0ZXJTdHJpbmcgPSB1bmRlZmluZWQsXG4gICAgZmlsdGVyTW9kZTogc3RyaW5nID0gJ3JlZ2V4JyxcbiAgICBzZWNvbmRhcnlTb3J0ID0gdW5kZWZpbmVkXG4gICkge1xuICAgIGNvbnN0IHF1ZXJ5ID0ge1xuICAgICAgJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5tZXRhTWV0YWRhdGEuYnJhbmRJZCc6IGJyYW5kLmlkLFxuICAgIH07XG4gICAgY29uc3QgZGlyZWN0U29ydEZpZWxkcyA9IFsnX2lkJywgJ3JlZGJveE9pZCcsICdkYXRlRGVsZXRlZCcsICdkZWxldGVkUmVjb3JkTWV0YWRhdGEnXTtcbiAgICBjb25zdCBzb3J0QWxpYXNlcyA9IG5ldyBNYXAoW1xuICAgICAgWyd0aXRsZScsICdkZWxldGVkUmVjb3JkTWV0YWRhdGEubWV0YWRhdGEudGl0bGUnXSxcbiAgICAgIFsnZGF0ZUNyZWF0ZWREaXNwbGF5JywgJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5kYXRlQ3JlYXRlZCddLFxuICAgICAgWydkYXRlTW9kaWZpZWREaXNwbGF5JywgJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5sYXN0U2F2ZURhdGUnXSxcbiAgICAgIFsnZGF0ZURlbGV0ZWREaXNwbGF5JywgJ2RhdGVEZWxldGVkJ10sXG4gICAgXSk7XG4gICAgY29uc3Qgb3B0aW9ucyA9IHtcbiAgICAgIGxpbWl0OiBfLnRvTnVtYmVyKHJvd3MpLFxuICAgICAgc2tpcDogXy50b051bWJlcihzdGFydCksXG4gICAgICBzb3J0OiBPYmplY3QuZnJvbUVudHJpZXMoXG4gICAgICAgIE9iamVjdC5lbnRyaWVzKHRoaXMuZ2V0UmVjb3JkU29ydChzb3J0LCBzZWNvbmRhcnlTb3J0KSkubWFwKChbZmllbGQsIGRpcmVjdGlvbl0pID0+IFtcbiAgICAgICAgICBzb3J0QWxpYXNlcy5nZXQoZmllbGQpID8/XG4gICAgICAgICAgICAoZGlyZWN0U29ydEZpZWxkcy5pbmNsdWRlcyhmaWVsZCkgfHwgZmllbGQuc3RhcnRzV2l0aCgnZGVsZXRlZFJlY29yZE1ldGFkYXRhLicpXG4gICAgICAgICAgICAgID8gZmllbGRcbiAgICAgICAgICAgICAgOiBgZGVsZXRlZFJlY29yZE1ldGFkYXRhLiR7ZmllbGR9YCksXG4gICAgICAgICAgZGlyZWN0aW9uLFxuICAgICAgICBdKVxuICAgICAgKSxcbiAgICB9O1xuXG4gICAgY29uc3Qgcm9sZU5hbWVzID0gdGhpcy5nZXRSb2xlTmFtZXMocm9sZXMsIGJyYW5kKTtcbiAgICBjb25zdCBhbmRBcnJheSA9IFtdO1xuICAgIGNvbnN0IHBlcm1pc3Npb25zID0ge1xuICAgICAgJG9yOiBbXG4gICAgICAgIHsgJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5hdXRob3JpemF0aW9uLnZpZXcnOiB1c2VybmFtZSB9LFxuICAgICAgICB7ICdkZWxldGVkUmVjb3JkTWV0YWRhdGEuYXV0aG9yaXphdGlvbi5lZGl0JzogdXNlcm5hbWUgfSxcbiAgICAgICAgeyAnZGVsZXRlZFJlY29yZE1ldGFkYXRhLmF1dGhvcml6YXRpb24uZWRpdFJvbGVzJzogeyAkaW46IHJvbGVOYW1lcyB9IH0sXG4gICAgICAgIHsgJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5hdXRob3JpemF0aW9uLnZpZXdSb2xlcyc6IHsgJGluOiByb2xlTmFtZXMgfSB9LFxuICAgICAgXSxcbiAgICB9O1xuICAgIGFuZEFycmF5LnB1c2gocGVybWlzc2lvbnMpO1xuICAgIGlmICghXy5pc1VuZGVmaW5lZChyZWNvcmRUeXBlKSAmJiAhXy5pc0VtcHR5KHJlY29yZFR5cGUpKSB7XG4gICAgICBjb25zdCB0eXBlQXJyYXkgPSBbXTtcbiAgICAgIF8uZWFjaChyZWNvcmRUeXBlLCByVHlwZSA9PiB7XG4gICAgICAgIHR5cGVBcnJheS5wdXNoKHsgJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5tZXRhTWV0YWRhdGEudHlwZSc6IHJUeXBlIH0pO1xuICAgICAgfSk7XG4gICAgICBhbmRBcnJheS5wdXNoKHsgJG9yOiB0eXBlQXJyYXkgfSk7XG4gICAgfVxuICAgIGlmICghXy5pc1VuZGVmaW5lZChwYWNrYWdlVHlwZSkgJiYgIV8uaXNFbXB0eShwYWNrYWdlVHlwZSkpIHtcbiAgICAgIGNvbnN0IHR5cGVBcnJheSA9IFtdO1xuICAgICAgXy5lYWNoKHBhY2thZ2VUeXBlLCByVHlwZSA9PiB7XG4gICAgICAgIHR5cGVBcnJheS5wdXNoKHsgJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5tZXRhTWV0YWRhdGEucGFja2FnZVR5cGUnOiByVHlwZSB9KTtcbiAgICAgIH0pO1xuICAgICAgYW5kQXJyYXkucHVzaCh7ICRvcjogdHlwZUFycmF5IH0pO1xuICAgIH1cbiAgICBpZiAod29ya2Zsb3dTdGF0ZSAhPSB1bmRlZmluZWQpIHtcbiAgICAgIHF1ZXJ5WydkZWxldGVkUmVjb3JkTWV0YWRhdGEud29ya2Zsb3cuc3RhZ2UnXSA9IHdvcmtmbG93U3RhdGU7XG4gICAgfVxuICAgIGlmICghXy5pc0VtcHR5KGZpbHRlclN0cmluZykgJiYgIV8uaXNFbXB0eShmaWx0ZXJGaWVsZHMpKSB7XG4gICAgICBjb25zdCBlc2NhcGVkRmlsdGVyU3RyaW5nID0gdGhpcy5lc2NhcGVSZWdFeHAoZmlsdGVyU3RyaW5nKTtcbiAgICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cudmVyYm9zZSgnZXNjYXBlZEZpbHRlclN0cmluZyAnICsgZXNjYXBlZEZpbHRlclN0cmluZyk7XG4gICAgICBmb3IgKGNvbnN0IGZpbHRlckZpZWxkIG9mIGZpbHRlckZpZWxkcykge1xuICAgICAgICBjb25zdCBmaWx0ZXJRdWVyeSA9IHt9O1xuICAgICAgICBpZiAoZmlsdGVyTW9kZSA9PSAnZXF1YWwnKSB7XG4gICAgICAgICAgZmlsdGVyUXVlcnlbZmlsdGVyRmllbGRdID0gZmlsdGVyU3RyaW5nO1xuICAgICAgICB9IGVsc2UgaWYgKGZpbHRlck1vZGUgPT0gJ3JlZ2V4Jykge1xuICAgICAgICAgIGZpbHRlclF1ZXJ5W2ZpbHRlckZpZWxkXSA9IG5ldyBSZWdFeHAoYC4qJHtlc2NhcGVkRmlsdGVyU3RyaW5nfS4qYCk7XG4gICAgICAgICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy52ZXJib3NlKGZpbHRlclF1ZXJ5KTtcbiAgICAgICAgfVxuICAgICAgICBhbmRBcnJheS5wdXNoKGZpbHRlclF1ZXJ5KTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICBxdWVyeVsnJGFuZCddID0gYW5kQXJyYXk7XG5cbiAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLnZlcmJvc2UoYFF1ZXJ5OiAke0pTT04uc3RyaW5naWZ5KHF1ZXJ5KX1gKTtcbiAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLnZlcmJvc2UoYE9wdGlvbnM6ICR7SlNPTi5zdHJpbmdpZnkob3B0aW9ucyl9YCk7XG4gICAgY29uc3QgeyBpdGVtcywgdG90YWxJdGVtcyB9ID0gYXdhaXQgdGhpcy5ydW5EZWxldGVkUmVjb3JkUXVlcnkoJ3JlY29yZCcsIHF1ZXJ5LCBvcHRpb25zKTtcbiAgICBjb25zdCByZXNwb25zZSA9IG5ldyBTdG9yYWdlU2VydmljZVJlc3BvbnNlKCk7XG4gICAgcmVzcG9uc2Uuc3VjY2VzcyA9IHRydWU7XG4gICAgcmVzcG9uc2UuaXRlbXMgPSBpdGVtcztcbiAgICByZXNwb25zZS50b3RhbEl0ZW1zID0gdG90YWxJdGVtcztcbiAgICByZXR1cm4gcmVzcG9uc2U7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgZ2V0UmVjb3JkcyhcbiAgICB3b3JrZmxvd1N0YXRlOiBzdHJpbmcsXG4gICAgcmVjb3JkVHlwZTogc3RyaW5nID0gdW5kZWZpbmVkLFxuICAgIHN0YXJ0OiBudW1iZXIsXG4gICAgcm93czogbnVtYmVyID0gMTAsXG4gICAgdXNlcm5hbWU6IHN0cmluZyxcbiAgICByb2xlczogUm9sZU1vZGVsW10sXG4gICAgYnJhbmQ6IEJyYW5kaW5nTW9kZWwsXG4gICAgX2VkaXRBY2Nlc3NPbmx5ID0gdW5kZWZpbmVkLFxuICAgIHBhY2thZ2VUeXBlID0gdW5kZWZpbmVkLFxuICAgIHNvcnQgPSB1bmRlZmluZWQsXG4gICAgZmlsdGVyRmllbGRzID0gdW5kZWZpbmVkLFxuICAgIGZpbHRlclN0cmluZyA9IHVuZGVmaW5lZCxcbiAgICBmaWx0ZXJNb2RlID0gdW5kZWZpbmVkLFxuICAgIHNlY29uZGFyeVNvcnQgPSB1bmRlZmluZWRcbiAgKSB7XG4gICAgaWYgKF8uaXNVbmRlZmluZWQoZmlsdGVyTW9kZSkgfHwgXy5pc051bGwoZmlsdGVyTW9kZSkgfHwgXy5pc0VtcHR5KGZpbHRlck1vZGUpKSB7XG4gICAgICBmaWx0ZXJNb2RlID0gJ3JlZ2V4JztcbiAgICB9XG4gICAgY29uc3QgcXVlcnkgPSB7XG4gICAgICAnbWV0YU1ldGFkYXRhLmJyYW5kSWQnOiBicmFuZC5pZCxcbiAgICB9O1xuICAgIGNvbnN0IG9wdGlvbnMgPSB7XG4gICAgICBsaW1pdDogXy50b051bWJlcihyb3dzKSxcbiAgICAgIHNraXA6IF8udG9OdW1iZXIoc3RhcnQpLFxuICAgICAgc29ydDogdGhpcy5nZXRSZWNvcmRTb3J0KHNvcnQsIHNlY29uZGFyeVNvcnQpLFxuICAgIH07XG5cbiAgICBjb25zdCByb2xlTmFtZXMgPSB0aGlzLmdldFJvbGVOYW1lcyhyb2xlcywgYnJhbmQpO1xuICAgIGNvbnN0IGFuZEFycmF5ID0gW107XG4gICAgY29uc3QgcGVybWlzc2lvbnMgPSB7XG4gICAgICAkb3I6IFtcbiAgICAgICAgeyAnYXV0aG9yaXphdGlvbi52aWV3JzogdXNlcm5hbWUgfSxcbiAgICAgICAgeyAnYXV0aG9yaXphdGlvbi5lZGl0JzogdXNlcm5hbWUgfSxcbiAgICAgICAgeyAnYXV0aG9yaXphdGlvbi5lZGl0Um9sZXMnOiB7ICRpbjogcm9sZU5hbWVzIH0gfSxcbiAgICAgICAgeyAnYXV0aG9yaXphdGlvbi52aWV3Um9sZXMnOiB7ICRpbjogcm9sZU5hbWVzIH0gfSxcbiAgICAgIF0sXG4gICAgfTtcbiAgICBhbmRBcnJheS5wdXNoKHBlcm1pc3Npb25zKTtcbiAgICBpZiAoXy5pc0FycmF5KHJlY29yZFR5cGUpKSB7XG4gICAgICBpZiAocmVjb3JkVHlwZS5sZW5ndGggPiAxKSB7XG4gICAgICAgIGNvbnN0IHR5cGVBcnJheSA9IFtdO1xuICAgICAgICBfLmVhY2gocmVjb3JkVHlwZSwgclR5cGUgPT4ge1xuICAgICAgICAgIHR5cGVBcnJheS5wdXNoKHsgJ21ldGFNZXRhZGF0YS50eXBlJzogclR5cGUgfSk7XG4gICAgICAgIH0pO1xuICAgICAgICBxdWVyeVsnJG9yJ10gPSB0eXBlQXJyYXk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBjb25zdCByZWNUeXBlID0gcmVjb3JkVHlwZVswXTtcbiAgICAgICAgaWYgKCFfLmlzVW5kZWZpbmVkKHJlY1R5cGUpICYmICFfLmlzRW1wdHkocmVjVHlwZSkpIHtcbiAgICAgICAgICBxdWVyeVsnbWV0YU1ldGFkYXRhLnR5cGUnXSA9IHJlY1R5cGU7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKHJlY29yZFR5cGUgIT0gdW5kZWZpbmVkICYmIHJlY29yZFR5cGUgIT0gJycpIHtcbiAgICAgIHF1ZXJ5WydtZXRhTWV0YWRhdGEudHlwZSddID0gcmVjb3JkVHlwZTtcbiAgICB9XG4gICAgaWYgKF8uaXNBcnJheShwYWNrYWdlVHlwZSkpIHtcbiAgICAgIGlmIChwYWNrYWdlVHlwZS5sZW5ndGggPiAxKSB7XG4gICAgICAgIGNvbnN0IHR5cGVBcnJheSA9IFtdO1xuICAgICAgICBfLmVhY2gocGFja2FnZVR5cGUsIHJUeXBlID0+IHtcbiAgICAgICAgICB0eXBlQXJyYXkucHVzaCh7ICdtZXRhTWV0YWRhdGEucGFja2FnZVR5cGUnOiByVHlwZSB9KTtcbiAgICAgICAgfSk7XG4gICAgICAgIHF1ZXJ5WydtZXRhTWV0YWRhdGEucGFja2FnZVR5cGUnXSA9IHsgJG9yOiB0eXBlQXJyYXkgfTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGNvbnN0IHBhY2tUeXBlID0gcGFja2FnZVR5cGVbMF07XG4gICAgICAgIGlmICghXy5pc1VuZGVmaW5lZChwYWNrVHlwZSkgJiYgIV8uaXNFbXB0eShwYWNrVHlwZSkpIHtcbiAgICAgICAgICBxdWVyeVsnbWV0YU1ldGFkYXRhLnBhY2thZ2VUeXBlJ10gPSBwYWNrVHlwZTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH0gZWxzZSBpZiAocGFja2FnZVR5cGUgIT0gdW5kZWZpbmVkICYmIHBhY2thZ2VUeXBlICE9ICcnKSB7XG4gICAgICBxdWVyeVsnbWV0YU1ldGFkYXRhLnBhY2thZ2VUeXBlJ10gPSBwYWNrYWdlVHlwZTtcbiAgICB9XG4gICAgaWYgKHdvcmtmbG93U3RhdGUgIT0gdW5kZWZpbmVkICYmIHdvcmtmbG93U3RhdGUgIT0gJycpIHtcbiAgICAgIHF1ZXJ5Wyd3b3JrZmxvdy5zdGFnZSddID0gd29ya2Zsb3dTdGF0ZTtcbiAgICB9XG4gICAgaWYgKCFfLmlzRW1wdHkoZmlsdGVyU3RyaW5nKSAmJiAhXy5pc0VtcHR5KGZpbHRlckZpZWxkcykpIHtcbiAgICAgIGNvbnN0IGVzY2FwZWRGaWx0ZXJTdHJpbmcgPSB0aGlzLmVzY2FwZVJlZ0V4cChmaWx0ZXJTdHJpbmcpO1xuICAgICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy52ZXJib3NlKCdlc2NhcGVkRmlsdGVyU3RyaW5nICcgKyBlc2NhcGVkRmlsdGVyU3RyaW5nKTtcbiAgICAgIGZvciAoY29uc3QgZmlsdGVyRmllbGQgb2YgZmlsdGVyRmllbGRzKSB7XG4gICAgICAgIGlmIChmaWx0ZXJNb2RlID09ICdlcXVhbCcpIHtcbiAgICAgICAgICBhbmRBcnJheS5wdXNoKHsgW2ZpbHRlckZpZWxkXTogZmlsdGVyU3RyaW5nIH0pO1xuICAgICAgICB9IGVsc2UgaWYgKGZpbHRlck1vZGUgPT0gJ3JlZ2V4Jykge1xuICAgICAgICAgIGFuZEFycmF5LnB1c2goeyBbZmlsdGVyRmllbGRdOiBuZXcgUmVnRXhwKGAuKiR7ZXNjYXBlZEZpbHRlclN0cmluZ30uKmAsICdpJykgfSk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG5cbiAgICBxdWVyeVsnJGFuZCddID0gYW5kQXJyYXk7XG5cbiAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLnZlcmJvc2UocXVlcnkpO1xuICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cudmVyYm9zZShgUXVlcnk6ICR7SlNPTi5zdHJpbmdpZnkocXVlcnkpfWApO1xuICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cudmVyYm9zZShgT3B0aW9uczogJHtKU09OLnN0cmluZ2lmeShvcHRpb25zKX1gKTtcbiAgICBjb25zdCB7IGl0ZW1zLCB0b3RhbEl0ZW1zIH0gPSBhd2FpdCB0aGlzLnJ1blJlY29yZFF1ZXJ5KCdyZWNvcmQnLCBxdWVyeSwgb3B0aW9ucyk7XG4gICAgY29uc3QgcmVzcG9uc2UgPSBuZXcgU3RvcmFnZVNlcnZpY2VSZXNwb25zZSgpO1xuICAgIHJlc3BvbnNlLnN1Y2Nlc3MgPSB0cnVlO1xuICAgIHJlc3BvbnNlLml0ZW1zID0gaXRlbXM7XG4gICAgcmVzcG9uc2UudG90YWxJdGVtcyA9IHRvdGFsSXRlbXM7XG4gICAgcmV0dXJuIHJlc3BvbnNlO1xuICB9XG5cbiAgcHJpdmF0ZSBlc2NhcGVSZWdFeHAoc3RyaW5nKSB7XG4gICAgcmV0dXJuIHN0cmluZy5yZXBsYWNlKC9bLiorP14ke30oKXxbXFxdXFxcXF0vZywgJ1xcXFwkJicpO1xuICB9XG5cbiAgcHJvdGVjdGVkIGFzeW5jIHJ1blJlY29yZFF1ZXJ5KGNvbE5hbWUsIHF1ZXJ5LCBvcHRpb25zKSB7XG4gICAgcmV0dXJuIHtcbiAgICAgIGl0ZW1zOiBhd2FpdCB0aGlzLnJlY29yZENvbC5saXN0KHF1ZXJ5LCB7IC4uLm9wdGlvbnMgfSksXG4gICAgICB0b3RhbEl0ZW1zOiBhd2FpdCB0aGlzLnJlY29yZENvbC5jb3VudChxdWVyeSksXG4gICAgfTtcbiAgfVxuXG4gIHByb3RlY3RlZCBhc3luYyBydW5EZWxldGVkUmVjb3JkUXVlcnkoY29sTmFtZSwgcXVlcnksIG9wdGlvbnMpIHtcbiAgICByZXR1cm4ge1xuICAgICAgaXRlbXM6IGF3YWl0IHRoaXMuZGVsZXRlZFJlY29yZENvbC5saXN0KHF1ZXJ5LCB7IC4uLm9wdGlvbnMgfSksXG4gICAgICB0b3RhbEl0ZW1zOiBhd2FpdCB0aGlzLmRlbGV0ZWRSZWNvcmRDb2wuY291bnQocXVlcnkpLFxuICAgIH07XG4gIH1cblxuICBwcml2YXRlIGFzeW5jICpmZXRjaEFsbFJlY29yZHMocXVlcnksIG9wdGlvbnMsIHN0cmluZ2lmeUpTT046IGJvb2xlYW4gPSBmYWxzZSkge1xuICAgIGxldCBza2lwID0gMDtcbiAgICBjb25zdCBsaW1pdCA9IG9wdGlvbnMubGltaXQ7XG4gICAgb3B0aW9ucy5za2lwID0gc2tpcDtcbiAgICBsZXQgcmVzdWx0ID0gYXdhaXQgdGhpcy5yZWNvcmRDb2wubGlzdChxdWVyeSwgeyAuLi5vcHRpb25zIH0pO1xuXG4gICAgd2hpbGUgKHJlc3VsdC5sZW5ndGggPiAwKSB7XG4gICAgICBmb3IgKGNvbnN0IHJlY29yZCBvZiByZXN1bHQpIHtcbiAgICAgICAgaWYgKHN0cmluZ2lmeUpTT04pIHtcbiAgICAgICAgICB5aWVsZCBKU09OLnN0cmluZ2lmeShyZWNvcmQpO1xuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIHlpZWxkIHJlY29yZDtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgc2tpcCA9IHNraXAgKyBsaW1pdDtcbiAgICAgIG9wdGlvbnMuc2tpcCA9IHNraXA7XG4gICAgICByZXN1bHQgPSBhd2FpdCB0aGlzLnJlY29yZENvbC5saXN0KHF1ZXJ5LCB7IC4uLm9wdGlvbnMgfSk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIGV4cG9ydEFsbFBsYW5zKHVzZXJuYW1lLCByb2xlcywgYnJhbmQsIGZvcm1hdCwgbW9kQmVmb3JlLCBtb2RBZnRlciwgcmVjVHlwZSk6IHN0cmVhbS5SZWFkYWJsZSB7XG4gICAgY29uc3QgYW5kQXJyYXkgPSBbXTtcbiAgICBjb25zdCBxdWVyeSA9IHtcbiAgICAgICdtZXRhTWV0YWRhdGEuYnJhbmRJZCc6IGJyYW5kLmlkLFxuICAgICAgJ21ldGFNZXRhZGF0YS50eXBlJzogcmVjVHlwZSxcbiAgICB9O1xuICAgIGNvbnN0IHJvbGVOYW1lcyA9IHRoaXMuZ2V0Um9sZU5hbWVzKHJvbGVzLCBicmFuZCk7XG4gICAgY29uc3QgcGVybWlzc2lvbnMgPSB7XG4gICAgICAkb3I6IFtcbiAgICAgICAgeyAnYXV0aG9yaXphdGlvbi52aWV3JzogdXNlcm5hbWUgfSxcbiAgICAgICAgeyAnYXV0aG9yaXphdGlvbi5lZGl0JzogdXNlcm5hbWUgfSxcbiAgICAgICAgeyAnYXV0aG9yaXphdGlvbi5lZGl0Um9sZXMnOiB7ICRpbjogcm9sZU5hbWVzIH0gfSxcbiAgICAgICAgeyAnYXV0aG9yaXphdGlvbi52aWV3Um9sZXMnOiB7ICRpbjogcm9sZU5hbWVzIH0gfSxcbiAgICAgIF0sXG4gICAgfTtcbiAgICBhbmRBcnJheS5wdXNoKHBlcm1pc3Npb25zKTtcbiAgICBjb25zdCBvcHRpb25zID0ge1xuICAgICAgbGltaXQ6IF8udG9OdW1iZXIodGhpcy5jb2xsYWJvcmF0b3JzLmV4cG9ydE1heFJlY29yZHMoKSksXG4gICAgICBzb3J0OiB0aGlzLmdldFJlY29yZFNvcnQoKSxcbiAgICB9O1xuICAgIGlmICghXy5pc0VtcHR5KG1vZEFmdGVyKSkge1xuICAgICAgYW5kQXJyYXkucHVzaCh7XG4gICAgICAgIGxhc3RTYXZlRGF0ZToge1xuICAgICAgICAgICRndGU6IGAke21vZEFmdGVyfWAsXG4gICAgICAgIH0sXG4gICAgICB9KTtcbiAgICB9XG4gICAgaWYgKCFfLmlzRW1wdHkobW9kQmVmb3JlKSkge1xuICAgICAgYW5kQXJyYXkucHVzaCh7XG4gICAgICAgIGxhc3RTYXZlRGF0ZToge1xuICAgICAgICAgICRsdGU6IGAke21vZEJlZm9yZX1gLFxuICAgICAgICB9LFxuICAgICAgfSk7XG4gICAgfVxuICAgIHF1ZXJ5WyckYW5kJ10gPSBhbmRBcnJheTtcbiAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLnZlcmJvc2UoYFF1ZXJ5OiAke0pTT04uc3RyaW5naWZ5KHF1ZXJ5KX1gKTtcbiAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLnZlcmJvc2UoYE9wdGlvbnM6ICR7SlNPTi5zdHJpbmdpZnkob3B0aW9ucyl9YCk7XG4gICAgaWYgKGZvcm1hdCA9PSAnY3N2Jykge1xuICAgICAgLy8gQ1NWIG5lZWRzIHRoZSBjb21wbGV0ZSBjb2x1bW4gc2V0IGJlZm9yZSB0aGUgaGVhZGVyIHJvdywgYnV0IHN0cmVhbWluZyBqc29uMmNzdiBkZXJpdmVzXG4gICAgICAvLyBpdHMgY29sdW1ucyBmcm9tIHRoZSBmaXJzdCByZWNvcmQgb25seSwgZHJvcHBpbmcgZmllbGRzIHRoYXQgYXBwZWFyIGluIGxhdGVyIHJlY29yZHMuXG4gICAgICAvLyBTdHJlYW0gdGhlIGV4cG9ydCBpbiB0d28gcGFzc2VzIG92ZXIgTW9uZ28sIGJvdGggYm91bmRlZCB0byBhIHNpbmdsZSBwYWdlIG9mIHJlY29yZHMgaW5cbiAgICAgIC8vIG1lbW9yeTogcGFzcyAxIGNvbGxlY3RzIHRoZSB1bmlvbiBvZiBmbGF0dGVuZWQgY29sdW1uIGtleXMsIHBhc3MgMiBzdHJlYW1zIHRoZSBDU1Ygd2l0aFxuICAgICAgLy8gdGhhdCBmdWxsIGZpZWxkIHNldCBzbyBldmVyeSByZWNvcmQncyBjb2x1bW5zIGFyZSByZXByZXNlbnRlZC5cbiAgICAgIC8vIFJlYWRhYmxlLmZyb20gb3ducyB0aGUgZ2VuZXJhdG9yJ3MgcGVuZGluZyBwYWdlIGV2ZW4gd2hlbiB0aGUgY29uc3VtZXJcbiAgICAgIC8vIGRpc2Nvbm5lY3RzIGR1cmluZyBjb2x1bW4gZGlzY292ZXJ5LiBEbyBub3QgZGV0YWNoIHRoYXQgZmlyc3QgcGFzcy5cbiAgICAgIGNvbnN0IGNzdiA9IGFzeW5jIGZ1bmN0aW9uKiAoc3RvcmFnZTogUHJpc21hU3RvcmFnZSkge1xuICAgICAgICBjb25zdCBpc0NhbmNlbGxlZCA9ICgpID0+IG91dHB1dC5kZXN0cm95ZWQ7XG4gICAgICAgIGNvbnN0IGZpZWxkcyA9IGF3YWl0IHN0b3JhZ2UuY29sbGVjdENzdkZpZWxkcyhxdWVyeSwgb3B0aW9ucywgaXNDYW5jZWxsZWQpO1xuICAgICAgICBpZiAoaXNDYW5jZWxsZWQoKSB8fCBfLmlzRW1wdHkoZmllbGRzKSkgcmV0dXJuO1xuICAgICAgICB5aWVsZCBVVEY4X0JPTTtcbiAgICAgICAgY29uc3Qgc2FuaXRpemUgPSBuZXcgc3RyZWFtLlRyYW5zZm9ybSh7XG4gICAgICAgICAgb2JqZWN0TW9kZTogdHJ1ZSxcbiAgICAgICAgICB0cmFuc2Zvcm0ocmVjb3JkOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgX2VuY29kaW5nLCBjYWxsYmFjaykge1xuICAgICAgICAgICAgY2FsbGJhY2sobnVsbCwgc2FuaXRpemVDc3ZSZWNvcmQocmVjb3JkKSk7XG4gICAgICAgICAgfSxcbiAgICAgICAgfSk7XG4gICAgICAgIC8vIGNvbXBvc2UgcHJvcGFnYXRlcyBjYW5jZWxsYXRpb24gYW5kIHNvdXJjZSBlcnJvcnMgdGhyb3VnaCBldmVyeSBzdGFnZS5cbiAgICAgICAgeWllbGQqIHN0cmVhbS5SZWFkYWJsZS5mcm9tKHN0b3JhZ2UuZmV0Y2hBbGxSZWNvcmRzKHF1ZXJ5LCB7IC4uLm9wdGlvbnMgfSkpXG4gICAgICAgICAgLmNvbXBvc2Uoc2FuaXRpemUpXG4gICAgICAgICAgLmNvbXBvc2UobmV3IFRyYW5zZm9ybSh7IGZpZWxkcywgdHJhbnNmb3JtczogW2ZsYXR0ZW4oKV0gfSwgeyBvYmplY3RNb2RlOiB0cnVlIH0pKTtcbiAgICAgIH07XG4gICAgICBjb25zdCBvdXRwdXQgPSBzdHJlYW0uUmVhZGFibGUuZnJvbShjc3YodGhpcykpO1xuICAgICAgcmV0dXJuIG91dHB1dDtcbiAgICB9XG5cbiAgICByZXR1cm4gc3RyZWFtLlJlYWRhYmxlLmZyb20odGhpcy5mZXRjaEFsbFJlY29yZHMocXVlcnksIG9wdGlvbnMsIHRydWUpKS5jb21wb3NlKFxuICAgICAgbmV3IEV4cG9ydEpTT05UcmFuc2Zvcm1lcihyZWNUeXBlLCBtb2RCZWZvcmUsIG1vZEFmdGVyKVxuICAgICk7XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIGNvbGxlY3RDc3ZGaWVsZHMocXVlcnksIG9wdGlvbnMsIGlzQ2FuY2VsbGVkOiAoKSA9PiBib29sZWFuID0gKCkgPT4gZmFsc2UpOiBQcm9taXNlPHN0cmluZ1tdPiB7XG4gICAgY29uc3QgZmxhdHRlbmVyID0gZmxhdHRlbigpO1xuICAgIGNvbnN0IGZpZWxkcyA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICAgIGZvciBhd2FpdCAoY29uc3QgcmVjb3JkIG9mIHRoaXMuZmV0Y2hBbGxSZWNvcmRzKHF1ZXJ5LCB7IC4uLm9wdGlvbnMgfSkpIHtcbiAgICAgIC8vIFN0b3AgcGFnaW5nIE1vbmdvIGlmIHRoZSBjb25zdW1lciBoYXMgZGlzY29ubmVjdGVkIHNvIGNhbmNlbGxlZCBleHBvcnRzIGRvbid0IGtlZXBcbiAgICAgIC8vIHNjYW5uaW5nIGV2ZXJ5IG1hdGNoaW5nIHJlY29yZC5cbiAgICAgIGlmIChpc0NhbmNlbGxlZCgpKSB7XG4gICAgICAgIGJyZWFrO1xuICAgICAgfVxuICAgICAgZm9yIChjb25zdCBmaWVsZCBvZiBPYmplY3Qua2V5cyhmbGF0dGVuZXIocmVjb3JkKSkpIHtcbiAgICAgICAgZmllbGRzLmFkZChmaWVsZCk7XG4gICAgICB9XG4gICAgfVxuICAgIHJldHVybiBbLi4uZmllbGRzXTtcbiAgfVxuXG4gIHByb3RlY3RlZCBnZXRSb2xlTmFtZXMocm9sZXMsIGJyYW5kKSB7XG4gICAgY29uc3Qgcm9sZU5hbWVzID0gW107XG5cbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IHJvbGVzLmxlbmd0aDsgaSsrKSB7XG4gICAgICBjb25zdCByb2xlID0gcm9sZXNbaV07XG4gICAgICBpZiAocm9sZS5icmFuZGluZyA9PSBicmFuZC5pZCkge1xuICAgICAgICByb2xlTmFtZXMucHVzaChyb2xlc1tpXS5uYW1lKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICByZXR1cm4gcm9sZU5hbWVzO1xuICB9XG5cbiAgcHVibGljIGFzeW5jIGFkZERhdGFzdHJlYW1zKG9pZDogc3RyaW5nLCBmaWxlSWRzOiBEYXRhc3RyZWFtW10pOiBQcm9taXNlPERhdGFzdHJlYW1TZXJ2aWNlUmVzcG9uc2U+IHtcbiAgICBjb25zdCByZXNwb25zZSA9IG5ldyBEYXRhc3RyZWFtU2VydmljZVJlc3BvbnNlKCk7XG4gICAgcmVzcG9uc2UubWVzc2FnZSA9ICcnO1xuICAgIGxldCBoYXNGYWlsdXJlID0gZmFsc2U7XG4gICAgZm9yIChjb25zdCBmaWxlSWQgb2YgZmlsZUlkcykge1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgdGhpcy5hZGREYXRhc3RyZWFtKG9pZCwgZmlsZUlkLCB0aGlzLmNvbGxhYm9yYXRvcnMuZGlza3Muc3RhZ2luZ0Rpc2soKSk7XG4gICAgICAgIGNvbnN0IHN1Y2Nlc3NNZXNzYWdlID0gYFN1Y2Nlc3NmdWxseSB1cGxvYWRlZDogJHtKU09OLnN0cmluZ2lmeShmaWxlSWQpfWA7XG4gICAgICAgIHJlc3BvbnNlLm1lc3NhZ2UgPSBfLmlzRW1wdHkocmVzcG9uc2UubWVzc2FnZSkgPyBzdWNjZXNzTWVzc2FnZSA6IGAke3Jlc3BvbnNlLm1lc3NhZ2V9XFxuJHtzdWNjZXNzTWVzc2FnZX1gO1xuICAgICAgfSBjYXRjaCAoZXJyKSB7XG4gICAgICAgIGhhc0ZhaWx1cmUgPSB0cnVlO1xuICAgICAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLmVycm9yKGAke3RoaXMubG9nSGVhZGVyfSBGYWlsZWQgdG8gdXBsb2FkIGRhdGFzdHJlYW0gZm9yIG9pZCAnJHtvaWR9JzpgKTtcbiAgICAgICAgY29uc3QgZmFpbHVyZU1lc3NhZ2UgPSBgRmFpbGVkIHRvIHVwbG9hZDogJHtKU09OLnN0cmluZ2lmeShmaWxlSWQpfSwgZXJyb3IgaXM6XFxuJHt0aGlzLmdldEVycm9yTWVzc2FnZShlcnIpfWA7XG4gICAgICAgIHJlc3BvbnNlLm1lc3NhZ2UgPSBfLmlzRW1wdHkocmVzcG9uc2UubWVzc2FnZSkgPyBmYWlsdXJlTWVzc2FnZSA6IGAke3Jlc3BvbnNlLm1lc3NhZ2V9XFxuJHtmYWlsdXJlTWVzc2FnZX1gO1xuICAgICAgfVxuICAgIH1cbiAgICByZXNwb25zZS5zdWNjZXNzID0gIWhhc0ZhaWx1cmU7XG4gICAgcmV0dXJuIHJlc3BvbnNlO1xuICB9XG5cbiAgcHVibGljIHVwZGF0ZURhdGFzdHJlYW0oXG4gICAgb2lkOiBzdHJpbmcsXG4gICAgcmVjb3JkOiBTdG9yYWdlUmVjb3JkLFxuICAgIG5ld01ldGFkYXRhOiBKc29uTWFwLFxuICAgIGZpbGVSb290OiBzdHJpbmcgfCBTdG9yYWdlTWFuYWdlclNlcnZpY2VUeXBlcy5TZXJ2aWNlcy5JRGlzayB8IG51bGwsXG4gICAgZmlsZUlkc0FkZGVkOiBEYXRhc3RyZWFtW11cbiAgKTogT2JzZXJ2YWJsZTxQcm9taXNlPHVua25vd24+W10+IHtcbiAgICBsZXQgc3RhZ2luZ0Rpc2s6IFN0b3JhZ2VNYW5hZ2VyU2VydmljZVR5cGVzLlNlcnZpY2VzLklEaXNrO1xuICAgIGlmICh0eXBlb2YgZmlsZVJvb3QgPT09ICdzdHJpbmcnKSB7XG4gICAgICBzdGFnaW5nRGlzayA9IHRoaXMuY29sbGFib3JhdG9ycy5kaXNrcy5kaXNrKGZpbGVSb290KTtcbiAgICB9IGVsc2UgaWYgKGZpbGVSb290ICYmIHR5cGVvZiBmaWxlUm9vdC5nZXRTdHJlYW0gPT09ICdmdW5jdGlvbicpIHtcbiAgICAgIHN0YWdpbmdEaXNrID0gZmlsZVJvb3QgYXMgU3RvcmFnZU1hbmFnZXJTZXJ2aWNlVHlwZXMuU2VydmljZXMuSURpc2s7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgICAgYCR7dGhpcy5sb2dIZWFkZXJ9IHVwZGF0ZURhdGFzdHJlYW0gcmVxdWlyZXMgZmlsZVJvb3QgdG8gYmUgYSBkaXNrIG5hbWUgb3IgYW4gSURpc2sgaW5zdGFuY2Ugd2l0aCBnZXRTdHJlYW0oKWBcbiAgICAgICk7XG4gICAgfVxuICAgIHJldHVybiB0aGlzLmNvbGxhYm9yYXRvcnMuZm9ybXMuZ2V0Rm9ybUJ5TmFtZShyZWNvcmQubWV0YU1ldGFkYXRhLmZvcm0sIHRydWUsIHJlY29yZC5tZXRhTWV0YWRhdGEuYnJhbmRJZCkucGlwZShcbiAgICAgIG1lcmdlTWFwKGZvcm0gPT4ge1xuICAgICAgICBjb25zdCBmb3JtQ29uZmlnID0gZm9ybTtcbiAgICAgICAgY29uc3QgYXR0YWNobWVudEZpZWxkcyA9IF8uZ2V0KFxuICAgICAgICAgIGZvcm1Db25maWcsXG4gICAgICAgICAgJ2NvbmZpZ3VyYXRpb24uYXR0YWNobWVudEZpZWxkcycsXG4gICAgICAgICAgXy5nZXQoZm9ybUNvbmZpZywgJ2F0dGFjaG1lbnRGaWVsZHMnLCBbXSlcbiAgICAgICAgKSBhcyBzdHJpbmdbXTtcbiAgICAgICAgY29uc3QgcmVxczogUHJvbWlzZTx1bmtub3duPltdID0gW107XG4gICAgICAgIHJlY29yZC5tZXRhTWV0YWRhdGEuYXR0YWNobWVudEZpZWxkcyA9IGF0dGFjaG1lbnRGaWVsZHM7XG4gICAgICAgIF8uZWFjaChhdHRhY2htZW50RmllbGRzLCBhc3luYyBhdHRGaWVsZCA9PiB7XG4gICAgICAgICAgY29uc3Qgb2xkQXR0YWNobWVudHMgPSByZWNvcmQubWV0YWRhdGFbYXR0RmllbGRdIGFzIEF0dGFjaG1lbnREZXNjcmlwdG9yW10gfCB1bmRlZmluZWQ7XG4gICAgICAgICAgY29uc3QgbmV3QXR0YWNobWVudHMgPSBuZXdNZXRhZGF0YVthdHRGaWVsZF0gYXMgQXR0YWNobWVudERlc2NyaXB0b3JbXSB8IHVuZGVmaW5lZDtcbiAgICAgICAgICBjb25zdCByZW1vdmVJZHM6IERhdGFzdHJlYW1bXSA9IFtdO1xuICAgICAgICAgIGlmICghXy5pc1VuZGVmaW5lZChvbGRBdHRhY2htZW50cykgJiYgIV8uaXNOdWxsKG9sZEF0dGFjaG1lbnRzKSAmJiAhXy5pc051bGwobmV3QXR0YWNobWVudHMpKSB7XG4gICAgICAgICAgICBjb25zdCB0b1JlbW92ZSA9IF8uZGlmZmVyZW5jZUJ5KG9sZEF0dGFjaG1lbnRzLCBuZXdBdHRhY2htZW50cywgJ2ZpbGVJZCcpO1xuICAgICAgICAgICAgXy5lYWNoKHRvUmVtb3ZlLCByZW1vdmVBdHQgPT4ge1xuICAgICAgICAgICAgICBpZiAocmVtb3ZlQXR0LnR5cGUgPT0gJ2F0dGFjaG1lbnQnKSB7XG4gICAgICAgICAgICAgICAgcmVtb3ZlSWRzLnB1c2gobmV3IERhdGFzdHJlYW0ocmVtb3ZlQXR0KSk7XG4gICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH0pO1xuICAgICAgICAgIH1cbiAgICAgICAgICBpZiAoIV8uaXNVbmRlZmluZWQobmV3QXR0YWNobWVudHMpICYmICFfLmlzTnVsbChuZXdBdHRhY2htZW50cykpIHtcbiAgICAgICAgICAgIGNvbnN0IHRvQWRkID0gXy5kaWZmZXJlbmNlQnkobmV3QXR0YWNobWVudHMsIG9sZEF0dGFjaG1lbnRzLCAnZmlsZUlkJyk7XG4gICAgICAgICAgICBfLmVhY2godG9BZGQsIGFkZEF0dCA9PiB7XG4gICAgICAgICAgICAgIGlmIChhZGRBdHQudHlwZSA9PSAnYXR0YWNobWVudCcpIHtcbiAgICAgICAgICAgICAgICBmaWxlSWRzQWRkZWQucHVzaChuZXcgRGF0YXN0cmVhbShhZGRBdHQpKTtcbiAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgfSk7XG4gICAgICAgICAgfVxuICAgICAgICAgIHJlcXMucHVzaCh0aGlzLmFkZEFuZFJlbW92ZURhdGFzdHJlYW1zKG9pZCwgZmlsZUlkc0FkZGVkLCByZW1vdmVJZHMsIHN0YWdpbmdEaXNrKSk7XG4gICAgICAgIH0pO1xuICAgICAgICBpZiAoXy5pc0VtcHR5KHJlcXMpKSB7XG4gICAgICAgICAgcmVxcy5wdXNoKFByb21pc2UucmVzb2x2ZSh7IHJlcXVlc3Q6ICdkdW1teScgfSkpO1xuICAgICAgICB9XG4gICAgICAgIHJldHVybiBvZihyZXFzKTtcbiAgICAgIH0pXG4gICAgKTtcbiAgfVxuXG4gIHB1YmxpYyBhc3luYyByZW1vdmVEYXRhc3RyZWFtKG9pZCwgZGF0YXN0cmVhbTogRGF0YXN0cmVhbSkge1xuICAgIHJldHVybiB0aGlzLmJpbmFyeU9wZXJhdGlvbigoKSA9PiB0aGlzLnJlbW92ZURhdGFzdHJlYW1JbnRlcm5hbChvaWQsIGRhdGFzdHJlYW0pKTtcbiAgfVxuXG4gIHByaXZhdGUgYXN5bmMgcmVtb3ZlRGF0YXN0cmVhbUludGVybmFsKG9pZCwgZGF0YXN0cmVhbTogRGF0YXN0cmVhbSkge1xuICAgIGNvbnN0IGZpbGVJZCA9IGRhdGFzdHJlYW0uZmlsZUlkO1xuICAgIGNvbnN0IGZpbGVOYW1lID0gYCR7b2lkfS8ke2ZpbGVJZH1gO1xuICAgIGNvbnN0IGZpbGVSZXMgPSBhd2FpdCB0aGlzLmdldEZpbGVXaXRoTmFtZShmaWxlTmFtZSkudG9BcnJheSgpO1xuICAgIGlmICghXy5pc0VtcHR5KGZpbGVSZXMpKSB7XG4gICAgICBjb25zdCBmaWxlRG9jID0gZmlsZVJlc1swXTtcbiAgICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cudmVyYm9zZShgJHt0aGlzLmxvZ0hlYWRlcn0gcmVtb3ZlRGF0YXN0cmVhbSgpIC0+IERlbGV0aW5nOmApO1xuICAgICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy52ZXJib3NlKEpTT04uc3RyaW5naWZ5KGZpbGVEb2MpKTtcbiAgICAgIHRyeSB7XG4gICAgICAgIGF3YWl0IHRoaXMuZ3JpZEZzQnVja2V0LmRlbGV0ZShmaWxlRG9jLl9pZCk7XG4gICAgICB9IGNhdGNoIChfZXJyKSB7XG4gICAgICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cuZXJyb3IoYEVycm9yIGRlbGV0aW5nOiAke2ZpbGVEb2MuX2lkfWApO1xuICAgICAgfVxuICAgICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy52ZXJib3NlKGAke3RoaXMubG9nSGVhZGVyfSByZW1vdmVEYXRhc3RyZWFtKCkgLT4gRGVsZXRlIHN1Y2Nlc3NmdWwuYCk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cudmVyYm9zZShgJHt0aGlzLmxvZ0hlYWRlcn0gcmVtb3ZlRGF0YXN0cmVhbSgpIC0+IEZpbGUgbm90IGZvdW5kOiAke2ZpbGVOYW1lfWApO1xuICAgIH1cbiAgfVxuXG4gIHB1YmxpYyBhc3luYyByZW1vdmVTdGFnZWREYXRhc3RyZWFtKFxuICAgIGZpbGVJZDogc3RyaW5nLFxuICAgIGNvbnRleHQ/OiBEYXRhc3RyZWFtUmVxdWVzdENvbnRleHQgJiB7IG9pZDogc3RyaW5nIH1cbiAgKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY29uc3Qgbm9ybWFsaXplZEZpbGVJZCA9IG5vcm1hbGl6ZUF0dGFjaG1lbnRTdGFnaW5nRmlsZUlkKGZpbGVJZCk7XG4gICAgaWYgKCFub3JtYWxpemVkRmlsZUlkKSB0aHJvdyBuZXcgRXJyb3IoJ0ludmFsaWQgc3RhZ2VkIGF0dGFjaG1lbnQgaWRlbnRpdHkuJyk7XG4gICAgaWYgKCFjb250ZXh0Py5vaWQgfHwgIWNvbnRleHQuYWN0b3JJZCB8fCAhY29udGV4dC5icmFuZElkKSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoJ1N0YWdlZCBhdHRhY2htZW50IGNsZWFudXAgcmVxdWlyZXMgaXRzIHBlcnNpc3RlZCBvd25lcnNoaXAgY29udGV4dCcpO1xuICAgIH1cbiAgICBjb25zdCBzdGFnaW5nRGlzayA9IHRoaXMuY29sbGFib3JhdG9ycy5kaXNrcy5zdGFnaW5nRGlzaygpO1xuICAgIGNvbnN0IHVwbG9hZHMgPSBuZXcgVHVzU3RvcmFnZU1hbmFnZXJEYXRhU3RvcmUoeyBkaXNrOiBzdGFnaW5nRGlzayB9KTtcbiAgICBjb25zdCB1cGxvYWQgPSBhd2FpdCB1cGxvYWRzLmdldFVwbG9hZChub3JtYWxpemVkRmlsZUlkKTtcbiAgICBpZiAoXG4gICAgICB1cGxvYWQubWV0YWRhdGE/LnJlZGJveEFjdG9yICE9PSBjb250ZXh0LmFjdG9ySWQgfHxcbiAgICAgIHVwbG9hZC5tZXRhZGF0YT8ucmVkYm94QnJhbmQgIT09IGNvbnRleHQuYnJhbmRJZCB8fFxuICAgICAgIVtjb250ZXh0Lm9pZCwgJ3BlbmRpbmctb2lkJ10uaW5jbHVkZXModXBsb2FkLm1ldGFkYXRhPy5yZWRib3hSZWNvcmQgPz8gJycpXG4gICAgKSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoJ1N0YWdlZCBhdHRhY2htZW50IG93bmVyc2hpcCBkb2VzIG5vdCBtYXRjaCB0aGUgYWN0b3IsIGJyYW5kIGFuZCByZWNvcmQnKTtcbiAgICB9XG4gICAgYXdhaXQgdXBsb2Fkcy5yZW1vdmUobm9ybWFsaXplZEZpbGVJZCk7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgYWRkRGF0YXN0cmVhbShvaWQsIGRhdGFzdHJlYW06IERhdGFzdHJlYW0sIHN0YWdpbmdEaXNrPzogU3RvcmFnZU1hbmFnZXJTZXJ2aWNlVHlwZXMuU2VydmljZXMuSURpc2spIHtcbiAgICByZXR1cm4gdGhpcy5iaW5hcnlPcGVyYXRpb24oKCkgPT4gdGhpcy5hZGREYXRhc3RyZWFtSW50ZXJuYWwob2lkLCBkYXRhc3RyZWFtLCBzdGFnaW5nRGlzaykpO1xuICB9XG5cbiAgcHJpdmF0ZSBhc3luYyBhZGREYXRhc3RyZWFtSW50ZXJuYWwoXG4gICAgb2lkLFxuICAgIGRhdGFzdHJlYW06IERhdGFzdHJlYW0sXG4gICAgc3RhZ2luZ0Rpc2s/OiBTdG9yYWdlTWFuYWdlclNlcnZpY2VUeXBlcy5TZXJ2aWNlcy5JRGlza1xuICApIHtcbiAgICBjb25zdCBmaWxlSWQgPSBkYXRhc3RyZWFtLmZpbGVJZDtcbiAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLnZlcmJvc2UoYCR7dGhpcy5sb2dIZWFkZXJ9IGFkZERhdGFzdHJlYW0oKSAtPiBNZXRhOiAke2ZpbGVJZH1gKTtcbiAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLnZlcmJvc2UoSlNPTi5zdHJpbmdpZnkoZGF0YXN0cmVhbSkpO1xuICAgIGNvbnN0IG1ldGFkYXRhID0gXy5tZXJnZShkYXRhc3RyZWFtLm1ldGFkYXRhLCB7IHJlZGJveE9pZDogb2lkIH0pO1xuICAgIGNvbnN0IGZpbGVOYW1lID0gYCR7b2lkfS8ke2ZpbGVJZH1gO1xuICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cudmVyYm9zZShgJHt0aGlzLmxvZ0hlYWRlcn0gYWRkRGF0YXN0cmVhbSgpIC0+IEFkZGluZzogJHtmaWxlTmFtZX1gKTtcbiAgICBjb25zdCBlZmZlY3RpdmVTdGFnaW5nRGlzayA9IHN0YWdpbmdEaXNrID8/IHRoaXMuY29sbGFib3JhdG9ycy5kaXNrcy5zdGFnaW5nRGlzaygpO1xuICAgIGNvbnN0IHJlYWRhYmxlID0gYXdhaXQgZWZmZWN0aXZlU3RhZ2luZ0Rpc2suZ2V0U3RyZWFtKGZpbGVJZCk7XG4gICAgYXdhaXQgdGhpcy5zdHJlYW1GaWxlVG9CdWNrZXQocmVhZGFibGUsIGZpbGVOYW1lLCBtZXRhZGF0YSk7XG4gICAgdGhpcy5jb2xsYWJvcmF0b3JzLmxvZy52ZXJib3NlKGAke3RoaXMubG9nSGVhZGVyfSBhZGREYXRhc3RyZWFtKCkgLT4gU3VjY2Vzc2Z1bGx5IGFkZGVkOiAke2ZpbGVOYW1lfWApO1xuICB9XG5cbiAgcHJpdmF0ZSBhc3luYyBzdHJlYW1GaWxlVG9CdWNrZXQocmVhZGFibGU6IE5vZGVKUy5SZWFkYWJsZVN0cmVhbSwgZmlsZU5hbWU6IHN0cmluZywgbWV0YWRhdGE6IHVua25vd24pIHtcbiAgICBsZXQgdXBsb2FkU3RyZWFtOiBtb25nb2RiLkdyaWRGU0J1Y2tldFdyaXRlU3RyZWFtIHwgdW5kZWZpbmVkO1xuICAgIHRyeSB7XG4gICAgICB1cGxvYWRTdHJlYW0gPSB0aGlzLmdyaWRGc0J1Y2tldC5vcGVuVXBsb2FkU3RyZWFtKGZpbGVOYW1lLCB7IG1ldGFkYXRhIH0pO1xuICAgICAgYXdhaXQgd3JpdGVHcmlkRlNTdHJlYW0ocmVhZGFibGUgYXMgc3RyZWFtLlJlYWRhYmxlLCB1cGxvYWRTdHJlYW0sIHVwbG9hZFN0cmVhbS5jaHVua1NpemVCeXRlcyk7XG4gICAgICByZXR1cm4gdXBsb2FkU3RyZWFtLmdyaWRGU0ZpbGU7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIC8vIEJlZm9yZSBlbmQoKSwgbm8gZmlsZSBpbnNlcnQgd2FzIGRpc3BhdGNoZWQuIEZpbmFsaXphdGlvbiBmYWlsdXJlcyBtYXlcbiAgICAgIC8vIGhhdmUgY29tbWl0dGVkOyBwcmVzZXJ2ZSB0aG9zZSBieXRlcyBmb3IgdGhlIGV4aXN0aW5nIHN0YWdlZCByZWNvdmVyeS5cbiAgICAgIGlmICh1cGxvYWRTdHJlYW0gJiYgIXVwbG9hZFN0cmVhbS53cml0YWJsZUVuZGVkKSB7XG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgYXdhaXQgdGhpcy5ncmlkRnNCdWNrZXQuZGVsZXRlKHVwbG9hZFN0cmVhbS5pZCk7XG4gICAgICAgIH0gY2F0Y2gge1xuICAgICAgICAgIC8qIEJlc3QgZWZmb3J0IGNsZWFudXAgYWZ0ZXIgYWxsIGRpc3BhdGNoZWQgd3JpdGVzIHNldHRsZS4gKi9cbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgdGhyb3cgZXJyb3I7XG4gICAgfSBmaW5hbGx5IHtcbiAgICAgIChyZWFkYWJsZSBhcyBzdHJlYW0uUmVhZGFibGUpLmRlc3Ryb3koKTtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgYWRkQW5kUmVtb3ZlRGF0YXN0cmVhbXMoXG4gICAgb2lkLFxuICAgIGFkZElkczogRGF0YXN0cmVhbVtdLFxuICAgIHJlbW92ZUlkczogRGF0YXN0cmVhbVtdLFxuICAgIHN0YWdpbmdEaXNrPzogU3RvcmFnZU1hbmFnZXJTZXJ2aWNlVHlwZXMuU2VydmljZXMuSURpc2tcbiAgKSB7XG4gICAgcmV0dXJuIHRoaXMuYmluYXJ5T3BlcmF0aW9uKGFzeW5jICgpID0+IHtcbiAgICAgIGlmICghc3RhZ2luZ0Rpc2spIHtcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKCdNb25nb1N0b3JhZ2VTZXJ2aWNlLmFkZEFuZFJlbW92ZURhdGFzdHJlYW1zIHJlcXVpcmVzIGEgc3RhZ2luZyBkaXNrJyk7XG4gICAgICB9XG4gICAgICBmb3IgKGNvbnN0IGFkZElkIG9mIGFkZElkcykge1xuICAgICAgICBhd2FpdCB0aGlzLmFkZERhdGFzdHJlYW1JbnRlcm5hbChvaWQsIGFkZElkLCBzdGFnaW5nRGlzayk7XG4gICAgICB9XG4gICAgICBmb3IgKGNvbnN0IHJlbW92ZUlkIG9mIHJlbW92ZUlkcykge1xuICAgICAgICBhd2FpdCB0aGlzLnJlbW92ZURhdGFzdHJlYW1JbnRlcm5hbChvaWQsIHJlbW92ZUlkKTtcbiAgICAgIH1cbiAgICB9KTtcbiAgfVxuXG4gIHB1YmxpYyBhc3luYyBnZXREYXRhc3RyZWFtKG9pZDogc3RyaW5nLCBmaWxlSWQ6IHN0cmluZyk6IFByb21pc2U8RGF0YXN0cmVhbUNvbnRlbnQ+IHtcbiAgICByZXR1cm4gdGhpcy5iaW5hcnlPcGVyYXRpb24oKCkgPT4gdGhpcy5nZXREYXRhc3RyZWFtQXN5bmMob2lkLCBmaWxlSWQpKTtcbiAgfVxuXG4gIHByaXZhdGUgYXN5bmMgZ2V0RGF0YXN0cmVhbUFzeW5jKG9pZDogc3RyaW5nLCBmaWxlSWQ6IHN0cmluZyk6IFByb21pc2U8RGF0YXN0cmVhbUNvbnRlbnQ+IHtcbiAgICBjb25zdCBmaWxlTmFtZSA9IGAke29pZH0vJHtmaWxlSWR9YDtcbiAgICBjb25zdCBmaWxlUmVzID0gYXdhaXQgdGhpcy5nZXRGaWxlV2l0aE5hbWUoZmlsZU5hbWUpLnRvQXJyYXkoKTtcbiAgICBpZiAoXy5pc0FycmF5KGZpbGVSZXMpICYmIGZpbGVSZXMubGVuZ3RoID09PSAwKSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IodGhpcy5jb2xsYWJvcmF0b3JzLnRyYW5zbGF0ZSgnYXR0YWNobWVudC1ub3QtZm91bmQnKSk7XG4gICAgfVxuICAgIGNvbnN0IHJlc3BvbnNlID0gbmV3IEF0dGFjaG1lbnQoKSBhcyBBdHRhY2htZW50ICYgRGF0YXN0cmVhbUNvbnRlbnQ7XG4gICAgY29uc3QgcmVhZHN0cmVhbSA9IHRoaXMuZ3JpZEZzQnVja2V0Lm9wZW5Eb3dubG9hZFN0cmVhbUJ5TmFtZShmaWxlTmFtZSk7XG4gICAgcmVzcG9uc2UucmVhZHN0cmVhbSA9IHJlYWRzdHJlYW07XG4gICAgLy8gQSBkZXN0cm95ZWQgR3JpZEZTIHN0cmVhbSBzdGlsbCBvd25zIGl0cyBjdXJzb3IgdW50aWwgYWJvcnQgY29tcGxldGVzLlxuICAgIHRoaXMudHJhY2tCaW5hcnkob3duR3JpZEZTRG93bmxvYWQocmVhZHN0cmVhbSkpO1xuICAgIHJldHVybiByZXNwb25zZTtcbiAgfVxuXG4gIHB1YmxpYyBhc3luYyBsaXN0RGF0YXN0cmVhbXMob2lkOiBzdHJpbmcsIGZpbGVJZD86IHN0cmluZyB8IG51bGwpOiBQcm9taXNlPFJlY29yZDxzdHJpbmcsIHVua25vd24+W10+IHtcbiAgICByZXR1cm4gdGhpcy5iaW5hcnlPcGVyYXRpb24oYXN5bmMgKCkgPT4ge1xuICAgICAgbGV0IHF1ZXJ5OiBKc29uTWFwID0geyAnbWV0YWRhdGEucmVkYm94T2lkJzogb2lkIH07XG4gICAgICBpZiAoIV8uaXNFbXB0eShmaWxlSWQpKSB7XG4gICAgICAgIGNvbnN0IGZpbGVOYW1lID0gYCR7b2lkfS8ke2ZpbGVJZH1gO1xuICAgICAgICBxdWVyeSA9IHsgZmlsZW5hbWU6IGZpbGVOYW1lIH07XG4gICAgICB9XG4gICAgICB0aGlzLmNvbGxhYm9yYXRvcnMubG9nLnZlcmJvc2UoYCR7dGhpcy5sb2dIZWFkZXJ9IGxpc3REYXRhc3RyZWFtcygpIC0+IExpc3RpbmcgYXR0YWNobWVudHMgb2Ygb2lkOiAke29pZH1gKTtcbiAgICAgIHRoaXMuY29sbGFib3JhdG9ycy5sb2cudmVyYm9zZShKU09OLnN0cmluZ2lmeShxdWVyeSkpO1xuICAgICAgcmV0dXJuIChhd2FpdCB0aGlzLmdyaWRGc0J1Y2tldC5maW5kKHF1ZXJ5LCB7fSkudG9BcnJheSgpKSBhcyB1bmtub3duIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+W107XG4gICAgfSk7XG4gIH1cblxuICBwcml2YXRlIHRvSnNvblNhZmUodmFsdWU6IHVua25vd24pOiB1bmtub3duIHtcbiAgICBpZiAoXy5pc1VuZGVmaW5lZCh2YWx1ZSkpIHtcbiAgICAgIHJldHVybiB1bmRlZmluZWQ7XG4gICAgfVxuICAgIGlmIChfLmlzT2JqZWN0KHZhbHVlKSAmJiAhXy5pc1BsYWluT2JqZWN0KHZhbHVlKSAmJiAhXy5pc0FycmF5KHZhbHVlKSkge1xuICAgICAgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICB9XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IGpzb24gPSBKU09OLnN0cmluZ2lmeSh2YWx1ZSk7XG4gICAgICBpZiAoXy5pc1VuZGVmaW5lZChqc29uKSkge1xuICAgICAgICByZXR1cm4gdW5kZWZpbmVkO1xuICAgICAgfVxuICAgICAgcmV0dXJuIEpTT04ucGFyc2UoanNvbik7XG4gICAgfSBjYXRjaCAoX2Vycikge1xuICAgICAgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHNhbml0aXplUmVjb3JkSG9va0V4ZWN1dGlvblN1bW1hcnkodmFsdWU6IHVua25vd24pOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IHVuZGVmaW5lZCB7XG4gICAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnIHx8IEFycmF5LmlzQXJyYXkodmFsdWUpKSB7XG4gICAgICByZXR1cm4gdW5kZWZpbmVkO1xuICAgIH1cbiAgICBjb25zdCBzb3VyY2UgPSB2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPjtcbiAgICBpZiAoc291cmNlLnNjaGVtYVZlcnNpb24gIT09IDEgfHwgc291cmNlLnRyaWdnZXIgIT09ICdyZWNvcmQtaG9vaycpIHtcbiAgICAgIHJldHVybiB1bmRlZmluZWQ7XG4gICAgfVxuICAgIGNvbnN0IHNhZmVTdGF0dXNlcyA9IG5ldyBTZXQoWydzdWNjZWVkZWQnLCAnZmFpbGVkJywgJ3RpbWVkX291dCcsICdpbnRlcnJ1cHRlZCcsICdza2lwcGVkJywgJ2Rpc3BhdGNoZWQnXSk7XG4gICAgY29uc3Qgc2FmZUtpbmRzID0gbmV3IFNldChbXG4gICAgICAnY29uZmlndXJhdGlvbicsXG4gICAgICAndmFsaWRhdGlvbicsXG4gICAgICAnZG9tYWluJyxcbiAgICAgICd0cmFuc2llbnQnLFxuICAgICAgJ3RpbWVvdXQnLFxuICAgICAgJ2ludGVycnVwdGVkJyxcbiAgICAgICd1bmV4cGVjdGVkJyxcbiAgICBdKTtcbiAgICBjb25zdCBzYWZlUmVhc29ucyA9IG5ldyBTZXQoWydwcmlvcl9hY3Rpb25fZmFpbGVkJywgJ3BoYXNlX25vdF9yZWFjaGVkJywgJ3NhdmVfbm90X3BlcnNpc3RlZCcsICd0cmlnZ2VyX2Rpc2FibGVkJ10pO1xuICAgIGNvbnN0IGFjdGlvbnMgPSBBcnJheS5pc0FycmF5KHNvdXJjZS5hY3Rpb25zKVxuICAgICAgPyBzb3VyY2UuYWN0aW9ucy5zbGljZSgwLCAxMDApLmZsYXRNYXAoaXRlbSA9PiB7XG4gICAgICAgICAgaWYgKCFpdGVtIHx8IHR5cGVvZiBpdGVtICE9PSAnb2JqZWN0JyB8fCBBcnJheS5pc0FycmF5KGl0ZW0pKSByZXR1cm4gW107XG4gICAgICAgICAgY29uc3QgYWN0aW9uID0gaXRlbSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPjtcbiAgICAgICAgICBpZiAoXG4gICAgICAgICAgICB0eXBlb2YgYWN0aW9uLmFjdGlvbklkICE9PSAnc3RyaW5nJyB8fFxuICAgICAgICAgICAgdHlwZW9mIGFjdGlvbi5tb2RlICE9PSAnc3RyaW5nJyB8fFxuICAgICAgICAgICAgdHlwZW9mIGFjdGlvbi5waGFzZSAhPT0gJ3N0cmluZycgfHxcbiAgICAgICAgICAgIHR5cGVvZiBhY3Rpb24uc3RhdHVzICE9PSAnc3RyaW5nJyB8fFxuICAgICAgICAgICAgIXNhZmVTdGF0dXNlcy5oYXMoYWN0aW9uLnN0YXR1cylcbiAgICAgICAgICApXG4gICAgICAgICAgICByZXR1cm4gW107XG4gICAgICAgICAgY29uc3QgcmVzdWx0OiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9IHtcbiAgICAgICAgICAgIGFjdGlvbklkOiBhY3Rpb24uYWN0aW9uSWQuc2xpY2UoMCwgMTI4KSxcbiAgICAgICAgICAgIG1vZGU6IGFjdGlvbi5tb2RlLFxuICAgICAgICAgICAgcGhhc2U6IGFjdGlvbi5waGFzZSxcbiAgICAgICAgICAgIHN0YXR1czogYWN0aW9uLnN0YXR1cyxcbiAgICAgICAgICAgIGF0dGVtcHRzOiBOdW1iZXIuaXNJbnRlZ2VyKGFjdGlvbi5hdHRlbXB0cykgJiYgTnVtYmVyKGFjdGlvbi5hdHRlbXB0cykgPj0gMCA/IE51bWJlcihhY3Rpb24uYXR0ZW1wdHMpIDogMCxcbiAgICAgICAgICAgIGR1cmF0aW9uTXM6XG4gICAgICAgICAgICAgIE51bWJlci5pc0ludGVnZXIoYWN0aW9uLmR1cmF0aW9uTXMpICYmIE51bWJlcihhY3Rpb24uZHVyYXRpb25NcykgPj0gMCA/IE51bWJlcihhY3Rpb24uZHVyYXRpb25NcykgOiAwLFxuICAgICAgICAgIH07XG4gICAgICAgICAgaWYgKHR5cGVvZiBhY3Rpb24uZmFpbHVyZUtpbmQgPT09ICdzdHJpbmcnICYmIHNhZmVLaW5kcy5oYXMoYWN0aW9uLmZhaWx1cmVLaW5kKSlcbiAgICAgICAgICAgIHJlc3VsdC5mYWlsdXJlS2luZCA9IGFjdGlvbi5mYWlsdXJlS2luZDtcbiAgICAgICAgICBpZiAodHlwZW9mIGFjdGlvbi5mYWlsdXJlQ29kZSA9PT0gJ3N0cmluZycgJiYgYWN0aW9uLmZhaWx1cmVDb2RlLmxlbmd0aCA8PSAxMjgpXG4gICAgICAgICAgICByZXN1bHQuZmFpbHVyZUNvZGUgPSBhY3Rpb24uZmFpbHVyZUNvZGU7XG4gICAgICAgICAgaWYgKHR5cGVvZiBhY3Rpb24uc2tpcHBlZFJlYXNvbiA9PT0gJ3N0cmluZycgJiYgc2FmZVJlYXNvbnMuaGFzKGFjdGlvbi5za2lwcGVkUmVhc29uKSlcbiAgICAgICAgICAgIHJlc3VsdC5za2lwcGVkUmVhc29uID0gYWN0aW9uLnNraXBwZWRSZWFzb247XG4gICAgICAgICAgcmV0dXJuIFtyZXN1bHRdO1xuICAgICAgICB9KVxuICAgICAgOiBbXTtcbiAgICBjb25zdCBjb3VudHM6IFJlY29yZDxzdHJpbmcsIG51bWJlcj4gPSB7fTtcbiAgICBpZiAoc291cmNlLmNvdW50cyAmJiB0eXBlb2Ygc291cmNlLmNvdW50cyA9PT0gJ29iamVjdCcgJiYgIUFycmF5LmlzQXJyYXkoc291cmNlLmNvdW50cykpIHtcbiAgICAgIGZvciAoY29uc3QgW2tleSwgY291bnRdIG9mIE9iamVjdC5lbnRyaWVzKHNvdXJjZS5jb3VudHMgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pKSB7XG4gICAgICAgIGlmIChzYWZlU3RhdHVzZXMuaGFzKGtleSkgJiYgTnVtYmVyLmlzSW50ZWdlcihjb3VudCkgJiYgTnVtYmVyKGNvdW50KSA+PSAwKSBjb3VudHNba2V5XSA9IE51bWJlcihjb3VudCk7XG4gICAgICB9XG4gICAgfVxuICAgIGNvbnN0IHN1bW1hcnk6IFJlY29yZDxzdHJpbmcsIHVua25vd24+ID0ge1xuICAgICAgc2NoZW1hVmVyc2lvbjogMSxcbiAgICAgIGV4ZWN1dGlvbklkOiB0eXBlb2Ygc291cmNlLmV4ZWN1dGlvbklkID09PSAnc3RyaW5nJyA/IHNvdXJjZS5leGVjdXRpb25JZC5zbGljZSgwLCAxMjgpIDogJycsXG4gICAgICB0cmlnZ2VyOiAncmVjb3JkLWhvb2snLFxuICAgICAgb3BlcmF0aW9uOiBbJ2NyZWF0ZScsICd1cGRhdGUnLCAnZGVsZXRlJywgJ3RyYW5zaXRpb24nXS5pbmNsdWRlcyhTdHJpbmcoc291cmNlLm9wZXJhdGlvbikpXG4gICAgICAgID8gc291cmNlLm9wZXJhdGlvblxuICAgICAgICA6ICd1cGRhdGUnLFxuICAgICAgcGFydGlhbDogc291cmNlLnBhcnRpYWwgPT09IHRydWUsXG4gICAgICBkdXJhdGlvbk1zOiBOdW1iZXIuaXNJbnRlZ2VyKHNvdXJjZS5kdXJhdGlvbk1zKSAmJiBOdW1iZXIoc291cmNlLmR1cmF0aW9uTXMpID49IDAgPyBOdW1iZXIoc291cmNlLmR1cmF0aW9uTXMpIDogMCxcbiAgICAgIHRvdGFsQWN0aW9uczpcbiAgICAgICAgTnVtYmVyLmlzSW50ZWdlcihzb3VyY2UudG90YWxBY3Rpb25zKSAmJiBOdW1iZXIoc291cmNlLnRvdGFsQWN0aW9ucykgPj0gMFxuICAgICAgICAgID8gTnVtYmVyKHNvdXJjZS50b3RhbEFjdGlvbnMpXG4gICAgICAgICAgOiBhY3Rpb25zLmxlbmd0aCxcbiAgICAgIGNvdW50cyxcbiAgICAgIGFjdGlvbnMsXG4gICAgICB0cnVuY2F0ZWQ6IHNvdXJjZS50cnVuY2F0ZWQgPT09IHRydWUsXG4gICAgfTtcbiAgICBpZiAodHlwZW9mIHNvdXJjZS5yZXF1ZXN0SWQgPT09ICdzdHJpbmcnICYmIHNvdXJjZS5yZXF1ZXN0SWQubGVuZ3RoIDw9IDEyOCkgc3VtbWFyeS5yZXF1ZXN0SWQgPSBzb3VyY2UucmVxdWVzdElkO1xuICAgIGlmIChbJ3ByZScsICdwZXJzaXN0ZW5jZScsICdwb3N0U3luYycsICdwb3N0LWRpc3BhdGNoJ10uaW5jbHVkZXMoU3RyaW5nKHNvdXJjZS5jb21wbGV0ZWRUaHJvdWdoKSkpIHtcbiAgICAgIHN1bW1hcnkuY29tcGxldGVkVGhyb3VnaCA9IHNvdXJjZS5jb21wbGV0ZWRUaHJvdWdoO1xuICAgIH1cbiAgICBpZiAoWydjb21wbGV0ZScsICdncmFjZS1leHBpcmVkJ10uaW5jbHVkZXMoU3RyaW5nKHNvdXJjZS5kZXRhY2hlZEZpbmFsaXphdGlvbikpKSB7XG4gICAgICBzdW1tYXJ5LmRldGFjaGVkRmluYWxpemF0aW9uID0gc291cmNlLmRldGFjaGVkRmluYWxpemF0aW9uO1xuICAgIH1cbiAgICBpZiAoTnVtYmVyLmlzSW50ZWdlcihzb3VyY2UuZGV0YWNoZWRQZW5kaW5nKSAmJiBOdW1iZXIoc291cmNlLmRldGFjaGVkUGVuZGluZykgPiAwKSB7XG4gICAgICBzdW1tYXJ5LmRldGFjaGVkUGVuZGluZyA9IE51bWJlcihzb3VyY2UuZGV0YWNoZWRQZW5kaW5nKTtcbiAgICB9XG4gICAgcmV0dXJuIHN1bW1hcnk7XG4gIH1cblxuICBwcm90ZWN0ZWQgc2FuaXRpemVSZWNvcmRBdWRpdChyZWNvcmRBdWRpdDogUmVjb3JkQXVkaXRNb2RlbCk6IFJlY29yZEF1ZGl0TW9kZWwge1xuICAgIGNvbnN0IHBheWxvYWQ6IFJlY29yZEF1ZGl0TW9kZWwgPSB7XG4gICAgICByZWRib3hPaWQ6IHJlY29yZEF1ZGl0LnJlZGJveE9pZCxcbiAgICAgIGFjdGlvbjogcmVjb3JkQXVkaXQuYWN0aW9uLFxuICAgICAgLi4uKHJlY29yZEF1ZGl0Lm9jY3VycmVkQXQgPyB7IG9jY3VycmVkQXQ6IHJlY29yZEF1ZGl0Lm9jY3VycmVkQXQgfSA6IHt9KSxcbiAgICAgIHVzZXI6IHRoaXMudG9Kc29uU2FmZShyZWNvcmRBdWRpdC51c2VyKSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IHVuZGVmaW5lZCxcbiAgICAgIHJlY29yZDogdGhpcy50b0pzb25TYWZlKHJlY29yZEF1ZGl0LnJlY29yZCkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCB1bmRlZmluZWQsXG4gICAgICBleGVjdXRpb25TdW1tYXJ5OiB0aGlzLnNhbml0aXplUmVjb3JkSG9va0V4ZWN1dGlvblN1bW1hcnkoXG4gICAgICAgIHJlY29yZEF1ZGl0LmV4ZWN1dGlvblN1bW1hcnlcbiAgICAgICkgYXMgdW5rbm93biBhcyBSZWNvcmRBdWRpdE1vZGVsWydleGVjdXRpb25TdW1tYXJ5J10sXG4gICAgfTtcblxuICAgIGlmIChfLmlzVW5kZWZpbmVkKHBheWxvYWQudXNlcikpIHtcbiAgICAgIGRlbGV0ZSBwYXlsb2FkLnVzZXI7XG4gICAgfVxuXG4gICAgaWYgKF8uaXNVbmRlZmluZWQocGF5bG9hZC5yZWNvcmQpKSB7XG4gICAgICBkZWxldGUgcGF5bG9hZC5yZWNvcmQ7XG4gICAgfVxuXG4gICAgaWYgKF8uaXNVbmRlZmluZWQocGF5bG9hZC5leGVjdXRpb25TdW1tYXJ5KSkge1xuICAgICAgZGVsZXRlIHBheWxvYWQuZXhlY3V0aW9uU3VtbWFyeTtcbiAgICB9XG5cbiAgICByZXR1cm4gcGF5bG9hZDtcbiAgfVxuXG4gIHByb3RlY3RlZCBzYW5pdGl6ZUludGVncmF0aW9uQXVkaXQoYXVkaXQ6IEludGVncmF0aW9uQXVkaXRNb2RlbCk6IFBhcnRpYWw8SW50ZWdyYXRpb25BdWRpdE1vZGVsPiB7XG4gICAgY29uc3QgcGF5bG9hZDogUGFydGlhbDxJbnRlZ3JhdGlvbkF1ZGl0TW9kZWw+ID0ge1xuICAgICAgcmVkYm94T2lkOiBhdWRpdC5yZWRib3hPaWQsXG4gICAgICBicmFuZElkOiBhdWRpdC5icmFuZElkLFxuICAgICAgaW50ZWdyYXRpb25OYW1lOiBhdWRpdC5pbnRlZ3JhdGlvbk5hbWUsXG4gICAgICBpbnRlZ3JhdGlvbkFjdGlvbjogYXVkaXQuaW50ZWdyYXRpb25BY3Rpb24sXG4gICAgICB0cmlnZ2VyZWRCeTogYXVkaXQudHJpZ2dlcmVkQnksXG4gICAgICBzdGF0dXM6IGF1ZGl0LnN0YXR1cyxcbiAgICAgIG1lc3NhZ2U6IGF1ZGl0Lm1lc3NhZ2UsXG4gICAgICBlcnJvckRldGFpbDogYXVkaXQuZXJyb3JEZXRhaWwsXG4gICAgICBodHRwU3RhdHVzQ29kZTogYXVkaXQuaHR0cFN0YXR1c0NvZGUsXG4gICAgICB0cmFjZUlkOiBhdWRpdC50cmFjZUlkLFxuICAgICAgc3BhbklkOiBhdWRpdC5zcGFuSWQsXG4gICAgICBwYXJlbnRTcGFuSWQ6IGF1ZGl0LnBhcmVudFNwYW5JZCxcbiAgICAgIHN0YXJ0ZWRBdDogYXVkaXQuc3RhcnRlZEF0LFxuICAgICAgY29tcGxldGVkQXQ6IGF1ZGl0LmNvbXBsZXRlZEF0LFxuICAgICAgZHVyYXRpb25NczogYXVkaXQuZHVyYXRpb25NcyxcbiAgICAgIHJlcXVlc3RTdW1tYXJ5OiB0aGlzLnRvSnNvblNhZmUoYXVkaXQucmVxdWVzdFN1bW1hcnkpIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgdW5kZWZpbmVkLFxuICAgICAgcmVzcG9uc2VTdW1tYXJ5OiB0aGlzLnRvSnNvblNhZmUoYXVkaXQucmVzcG9uc2VTdW1tYXJ5KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IHVuZGVmaW5lZCxcbiAgICB9O1xuXG4gICAgaWYgKF8uaXNVbmRlZmluZWQocGF5bG9hZC5yZXF1ZXN0U3VtbWFyeSkpIHtcbiAgICAgIGRlbGV0ZSBwYXlsb2FkLnJlcXVlc3RTdW1tYXJ5O1xuICAgIH1cbiAgICBpZiAoXy5pc1VuZGVmaW5lZChwYXlsb2FkLmJyYW5kSWQpKSB7XG4gICAgICBkZWxldGUgcGF5bG9hZC5icmFuZElkO1xuICAgIH1cbiAgICBpZiAoXy5pc1VuZGVmaW5lZChwYXlsb2FkLnRyaWdnZXJlZEJ5KSkge1xuICAgICAgZGVsZXRlIHBheWxvYWQudHJpZ2dlcmVkQnk7XG4gICAgfVxuICAgIGlmIChfLmlzVW5kZWZpbmVkKHBheWxvYWQubWVzc2FnZSkpIHtcbiAgICAgIGRlbGV0ZSBwYXlsb2FkLm1lc3NhZ2U7XG4gICAgfVxuICAgIGlmIChfLmlzVW5kZWZpbmVkKHBheWxvYWQuZXJyb3JEZXRhaWwpKSB7XG4gICAgICBkZWxldGUgcGF5bG9hZC5lcnJvckRldGFpbDtcbiAgICB9XG4gICAgaWYgKF8uaXNVbmRlZmluZWQocGF5bG9hZC5odHRwU3RhdHVzQ29kZSkpIHtcbiAgICAgIGRlbGV0ZSBwYXlsb2FkLmh0dHBTdGF0dXNDb2RlO1xuICAgIH1cbiAgICBpZiAoXy5pc1VuZGVmaW5lZChwYXlsb2FkLnBhcmVudFNwYW5JZCkpIHtcbiAgICAgIGRlbGV0ZSBwYXlsb2FkLnBhcmVudFNwYW5JZDtcbiAgICB9XG4gICAgaWYgKF8uaXNVbmRlZmluZWQocGF5bG9hZC5jb21wbGV0ZWRBdCkpIHtcbiAgICAgIGRlbGV0ZSBwYXlsb2FkLmNvbXBsZXRlZEF0O1xuICAgIH1cbiAgICBpZiAoXy5pc1VuZGVmaW5lZChwYXlsb2FkLmR1cmF0aW9uTXMpKSB7XG4gICAgICBkZWxldGUgcGF5bG9hZC5kdXJhdGlvbk1zO1xuICAgIH1cbiAgICBpZiAoXy5pc1VuZGVmaW5lZChwYXlsb2FkLnJlc3BvbnNlU3VtbWFyeSkpIHtcbiAgICAgIGRlbGV0ZSBwYXlsb2FkLnJlc3BvbnNlU3VtbWFyeTtcbiAgICB9XG5cbiAgICByZXR1cm4gcGF5bG9hZDtcbiAgfVxuXG4gIHByaXZhdGUgYnVpbGRJbnRlZ3JhdGlvbkF1ZGl0U3RhcnRlZEF0Q3JpdGVyaWEocGFyYW1zOiBJbnRlZ3JhdGlvbkF1ZGl0UGFyYW1zKTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCB1bmRlZmluZWQge1xuICAgIGNvbnN0IGNyaXRlcmlhOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9IHt9O1xuICAgIGlmIChfLmlzRGF0ZShwYXJhbXMuZGF0ZUZyb20pKSB7XG4gICAgICBjcml0ZXJpYVsnPj0nXSA9IHBhcmFtcy5kYXRlRnJvbS50b0lTT1N0cmluZygpO1xuICAgIH1cbiAgICBpZiAoXy5pc0RhdGUocGFyYW1zLmRhdGVUbykpIHtcbiAgICAgIGNyaXRlcmlhWyc8PSddID0gcGFyYW1zLmRhdGVUby50b0lTT1N0cmluZygpO1xuICAgIH1cblxuICAgIHJldHVybiBPYmplY3Qua2V5cyhjcml0ZXJpYSkubGVuZ3RoID4gMCA/IGNyaXRlcmlhIDogdW5kZWZpbmVkO1xuICB9XG5cbiAgYXN5bmMgcmVzdG9yZVJlY29yZChvaWQ6IHN0cmluZywgb3B0aW9ucz86IFJlY29yZFN0b3JhZ2VNdXRhdGlvbk9wdGlvbnMpOiBQcm9taXNlPFN0b3JhZ2VTZXJ2aWNlUmVzcG9uc2U+IHtcbiAgICByZXR1cm4gdGhpcy5ub3RBcHBsaWVkKFxuICAgICAgdGhpcy5jcmVhdGVNdXRhdGlvblJlc3BvbnNlKG9pZCwgb3B0aW9ucyksXG4gICAgICAnY2FwYWJpbGl0eS11bmF2YWlsYWJsZScsXG4gICAgICAnUmVjb3JkIHJlc3RvcmF0aW9uIHJlcXVpcmVzIHN0YWdlZCBsaWZlY3ljbGUgb3JjaGVzdHJhdGlvbidcbiAgICApO1xuICB9XG5cbiAgYXN5bmMgZGVzdHJveURlbGV0ZWRSZWNvcmQob2lkOiBzdHJpbmcsIG9wdGlvbnM/OiBSZWNvcmRTdG9yYWdlTXV0YXRpb25PcHRpb25zKTogUHJvbWlzZTxTdG9yYWdlU2VydmljZVJlc3BvbnNlPiB7XG4gICAgcmV0dXJuIHRoaXMubm90QXBwbGllZChcbiAgICAgIHRoaXMuY3JlYXRlTXV0YXRpb25SZXNwb25zZShvaWQsIG9wdGlvbnMpLFxuICAgICAgJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnLFxuICAgICAgJ1RvbWJzdG9uZSBkZXN0cnVjdGlvbiByZXF1aXJlcyBzdGFnZWQgbGlmZWN5Y2xlIG9yY2hlc3RyYXRpb24nXG4gICAgKTtcbiAgfVxuXG4gIHByb3RlY3RlZCBnZXRGaWxlV2l0aE5hbWUoZmlsZU5hbWU6IHN0cmluZywgb3B0aW9uczogRmluZE9wdGlvbnMgPSB7IGxpbWl0OiAxIH0pOiBGaW5kQ3Vyc29yPEdyaWRGU0ZpbGU+IHtcbiAgICByZXR1cm4gdGhpcy5ncmlkRnNCdWNrZXQuZmluZCh7IGZpbGVuYW1lOiBmaWxlTmFtZSB9LCBvcHRpb25zKTtcbiAgfVxuXG4gIHByaXZhdGUgY2xpZW50PzogU3RvcmFnZVByaXNtYUNsaWVudDtcblxuICBwcm90ZWN0ZWQgc2NoZW1hQXJ0aWZhY3RSZXBvc2l0b3J5KCk6IFNjaGVtYURvY3VtZW50UmVwb3NpdG9yeSB7XG4gICAgcmV0dXJuIHByaXNtYVNjaGVtYURvY3VtZW50cyh0aGlzLnJlcXVpcmVDbGllbnQoKSwgJ3JlY29yZHNjaGVtYWFydGlmYWN0Jyk7XG4gIH1cblxuICBwcm90ZWN0ZWQgc2NoZW1hUmVmZXJlbmNlUmVwb3NpdG9yeSgpOiBTY2hlbWFEb2N1bWVudFJlcG9zaXRvcnkge1xuICAgIHJldHVybiBwcmlzbWFTY2hlbWFEb2N1bWVudHModGhpcy5yZXF1aXJlQ2xpZW50KCksICdyZWNvcmRzY2hlbWFyZWZlcmVuY2UnKTtcbiAgfVxuXG4gIHByb3RlY3RlZCByZXF1aXJlQ2xpZW50KCk6IFN0b3JhZ2VQcmlzbWFDbGllbnQge1xuICAgIGlmICghdGhpcy5jbGllbnQpIHRocm93IG5ldyBQZXJzaXN0ZW5jZUVycm9yKCdub3QtaW5pdGlhbGl6ZWQnLCAnQXdhaXQgc3RhZ2VkIHN0b3JhZ2UgaW5pdGlhbGl6YXRpb24uJyk7XG4gICAgcmV0dXJuIHRoaXMuY2xpZW50O1xuICB9XG5cbiAgcHVibGljIGFzeW5jIGluaXQoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgKGF3YWl0IGluc3BlY3RQcmlzbWFTdGFnZWRTdG9yYWdlKHRoaXMuYmluYXJ5QXBwKSkuZm9yRWFjaChyZXF1aXJlUGVyc2lzdGVuY2VJbmRleCk7XG4gICAgdGhpcy5jbGllbnQgPSBhd2FpdCBwcmlzbWFEYXRhYmFzZSh0aGlzLmJpbmFyeUFwcCwgJ3JlZGJveFN0b3JhZ2UnKTtcbiAgICBjb25zdCBjbGllbnQgPSB0aGlzLnJlcXVpcmVDbGllbnQoKTtcbiAgICB0aGlzLnJlY29yZENvbCA9IHByaXNtYVJlY29yZERvY3VtZW50cyhjbGllbnQsICdyZWNvcmQnKTtcbiAgICB0aGlzLmRlbGV0ZWRSZWNvcmRDb2wgPSBwcmlzbWFSZWNvcmREb2N1bWVudHMoY2xpZW50LCAnZGVsZXRlZHJlY29yZCcpO1xuICAgIHRoaXMucmVjb3JkSWRlbnRpdHlDb2wgPSBwcmlzbWFSZWNvcmREb2N1bWVudHMoY2xpZW50LCAncmVjb3JkaWRlbnRpdHknKTtcbiAgICBhd2FpdCB0aGlzLnByZXBhcmVHcmlkRnMoKTtcbiAgICB0aGlzLl9yZXF1aXJlZEluZGljZXNSZWFkeSA9IHRydWU7XG4gIH1cblxuICBwcml2YXRlIGF1ZGl0TW9kZWwobmFtZTogJ3JlY29yZGF1ZGl0JyB8ICdpbnRlZ3JhdGlvbmF1ZGl0Jykge1xuICAgIHJldHVybiB0aGlzLnJlcXVpcmVDbGllbnQoKS5vcm1bbmFtZV07XG4gIH1cblxuICBwcml2YXRlIGFzeW5jIGFwcGVuZEF1ZGl0KFxuICAgIGNvbGxlY3Rpb246ICdyZWNvcmRhdWRpdCcgfCAnaW50ZWdyYXRpb25hdWRpdCcsXG4gICAgcGF5bG9hZDogb2JqZWN0XG4gICk6IFByb21pc2U8U3RvcmFnZVNlcnZpY2VSZXNwb25zZT4ge1xuICAgIGNvbnN0IHJlc3BvbnNlID0gbmV3IFN0b3JhZ2VTZXJ2aWNlUmVzcG9uc2UoKTtcbiAgICB0cnkge1xuICAgICAgYXdhaXQgdGhpcy5hdWRpdE1vZGVsKGNvbGxlY3Rpb24pLmNyZWF0ZShhdWRpdERvY3VtZW50KGNvbGxlY3Rpb24sIHBheWxvYWQpKTtcbiAgICAgIC8vIFdhdGVybGluZSByZXR1cm5zIGlkLCB3aGVyZWFzIHRoaXMgbGVnYWN5IHNlcnZpY2UgcmVhZHMgX2lkOyBwcmVzZXJ2ZSBpdHMgZW1wdHkgb2lkLlxuICAgICAgcmVzcG9uc2Uuc3VjY2VzcyA9IHRydWU7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIHJlc3BvbnNlLnN1Y2Nlc3MgPSBmYWxzZTtcbiAgICAgIHJlc3BvbnNlLm1lc3NhZ2UgPVxuICAgICAgICBlcnJvciBpbnN0YW5jZW9mIFBlcnNpc3RlbmNlRXJyb3JcbiAgICAgICAgICA/IGVycm9yLm1lc3NhZ2VcbiAgICAgICAgICA6ICdBdWRpdCBhcHBlbmQgaGFzIGFuIHVua25vd24gb3V0Y29tZS4gUmVjb25jaWxlIGJlZm9yZSByZXRyeWluZy4nO1xuICAgIH1cbiAgICByZXR1cm4gcmVzcG9uc2U7XG4gIH1cblxuICBwdWJsaWMgY3JlYXRlUmVjb3JkQXVkaXQoYXVkaXQ6IFJlY29yZEF1ZGl0TW9kZWwpOiBQcm9taXNlPFN0b3JhZ2VTZXJ2aWNlUmVzcG9uc2U+IHtcbiAgICByZXR1cm4gdGhpcy5hcHBlbmRBdWRpdCgncmVjb3JkYXVkaXQnLCB0aGlzLnNhbml0aXplUmVjb3JkQXVkaXQoYXVkaXQpKTtcbiAgfVxuXG4gIHB1YmxpYyBjcmVhdGVJbnRlZ3JhdGlvbkF1ZGl0KGF1ZGl0OiBJbnRlZ3JhdGlvbkF1ZGl0TW9kZWwpOiBQcm9taXNlPFN0b3JhZ2VTZXJ2aWNlUmVzcG9uc2U+IHtcbiAgICByZXR1cm4gdGhpcy5hcHBlbmRBdWRpdCgnaW50ZWdyYXRpb25hdWRpdCcsIHRoaXMuc2FuaXRpemVJbnRlZ3JhdGlvbkF1ZGl0KGF1ZGl0KSk7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgZ2V0UmVjb3JkQXVkaXQocGFyYW1zOiBSZWNvcmRBdWRpdFBhcmFtcyk6IFByb21pc2U8dW5rbm93bj4ge1xuICAgIGlmIChfLmlzRW1wdHkocGFyYW1zLm9pZCkpIHRocm93IG5ldyBQZXJzaXN0ZW5jZUVycm9yKCdzdG9yYWdlLXZhbGlkYXRpb24nLCAnUmVjb3JkIGF1ZGl0IHJlYWRzIHJlcXVpcmUgYW4gT0lELicpO1xuICAgIGNvbnN0IGNyaXRlcmlhOiBEb2N1bWVudCA9IHsgcmVkYm94T2lkOiBwYXJhbXMub2lkIH07XG4gICAgY29uc3QgcmFuZ2U6IERvY3VtZW50ID0ge307XG4gICAgaWYgKF8uaXNEYXRlKHBhcmFtcy5kYXRlRnJvbSkpIHJhbmdlLiRndGUgPSBwYXJhbXMuZGF0ZUZyb20udG9JU09TdHJpbmcoKTtcbiAgICBpZiAoXy5pc0RhdGUocGFyYW1zLmRhdGVUbykpIHJhbmdlLiRsdGUgPSBwYXJhbXMuZGF0ZVRvLnRvSVNPU3RyaW5nKCk7XG4gICAgaWYgKE9iamVjdC5rZXlzKHJhbmdlKS5sZW5ndGgpIGNyaXRlcmlhLmNyZWF0ZWRBdCA9IHJhbmdlO1xuICAgIHJldHVybiAoYXdhaXQgdGhpcy5hdWRpdE1vZGVsKCdyZWNvcmRhdWRpdCcpLndoZXJlKHByaXNtYU1vZGVsRmlsdGVyKGNyaXRlcmlhKSkuYWxsKCkudG9BcnJheSgpKS5tYXAoXG4gICAgICByb3cgPT4gcHJpc21hTW9kZWxSb3cocm93KSFcbiAgICApO1xuICB9XG5cbiAgcHJpdmF0ZSBpbnRlZ3JhdGlvbkNyaXRlcmlhKHBhcmFtczogSW50ZWdyYXRpb25BdWRpdFBhcmFtcyk6IERvY3VtZW50IHtcbiAgICBpZiAoXy5pc0VtcHR5KHBhcmFtcy5vaWQpKVxuICAgICAgdGhyb3cgbmV3IFBlcnNpc3RlbmNlRXJyb3IoJ3N0b3JhZ2UtdmFsaWRhdGlvbicsICdJbnRlZ3JhdGlvbiBhdWRpdCByZWFkcyByZXF1aXJlIGFuIE9JRC4nKTtcbiAgICBjb25zdCBjcml0ZXJpYTogRG9jdW1lbnQgPSB7IHJlZGJveE9pZDogcGFyYW1zLm9pZCB9O1xuICAgIGlmICghXy5pc0VtcHR5KHBhcmFtcy5zdGF0dXMpKSBjcml0ZXJpYS5zdGF0dXMgPSBwYXJhbXMuc3RhdHVzO1xuICAgIGNvbnN0IHJhbmdlOiBEb2N1bWVudCA9IHt9O1xuICAgIGlmIChfLmlzRGF0ZShwYXJhbXMuZGF0ZUZyb20pKSByYW5nZS4kZ3RlID0gcGFyYW1zLmRhdGVGcm9tLnRvSVNPU3RyaW5nKCk7XG4gICAgaWYgKF8uaXNEYXRlKHBhcmFtcy5kYXRlVG8pKSByYW5nZS4kbHRlID0gcGFyYW1zLmRhdGVUby50b0lTT1N0cmluZygpO1xuICAgIGlmIChPYmplY3Qua2V5cyhyYW5nZSkubGVuZ3RoKSBjcml0ZXJpYS5zdGFydGVkQXQgPSByYW5nZTtcbiAgICByZXR1cm4gY3JpdGVyaWE7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgZ2V0SW50ZWdyYXRpb25BdWRpdChwYXJhbXM6IEludGVncmF0aW9uQXVkaXRQYXJhbXMpOiBQcm9taXNlPHVua25vd24+IHtcbiAgICBjb25zdCBjcml0ZXJpYSA9IHRoaXMuaW50ZWdyYXRpb25Dcml0ZXJpYShwYXJhbXMpO1xuICAgIGNvbnN0IHBhZ2UgPSBfLnRvSW50ZWdlcihwYXJhbXMucGFnZSkgPiAwID8gXy50b0ludGVnZXIocGFyYW1zLnBhZ2UpIDogMTtcbiAgICBjb25zdCBzaXplID0gXy50b0ludGVnZXIocGFyYW1zLnBhZ2VTaXplKSA+IDAgPyBfLnRvSW50ZWdlcihwYXJhbXMucGFnZVNpemUpIDogMjA7XG4gICAgcmV0dXJuIChcbiAgICAgIGF3YWl0IHRoaXMuYXVkaXRNb2RlbCgnaW50ZWdyYXRpb25hdWRpdCcpXG4gICAgICAgIC53aGVyZShwcmlzbWFNb2RlbEZpbHRlcihjcml0ZXJpYSkpXG4gICAgICAgIC5vcmRlckJ5KHsgc3RhcnRlZEF0OiAtMSwgZGF0ZUNyZWF0ZWQ6IC0xIH0pXG4gICAgICAgIC5vZmZzZXQoKHBhZ2UgLSAxKSAqIHNpemUpXG4gICAgICAgIC5saW1pdChzaXplKVxuICAgICAgICAuYWxsKClcbiAgICAgICAgLnRvQXJyYXkoKVxuICAgICkubWFwKHJvdyA9PiBwcmlzbWFNb2RlbFJvdyhyb3cpISk7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgY291bnRJbnRlZ3JhdGlvbkF1ZGl0KHBhcmFtczogSW50ZWdyYXRpb25BdWRpdFBhcmFtcyk6IFByb21pc2U8bnVtYmVyPiB7XG4gICAgY29uc3QgY2xpZW50ID0gdGhpcy5yZXF1aXJlQ2xpZW50KCk7XG4gICAgY29uc3QgcGxhbiA9IGNsaWVudC5xdWVyeVxuICAgICAgLmZyb20oJ2ludGVncmF0aW9uYXVkaXQnKVxuICAgICAgLm1hdGNoKHByaXNtYU1vZGVsRmlsdGVyKHRoaXMuaW50ZWdyYXRpb25Dcml0ZXJpYShwYXJhbXMpKSlcbiAgICAgIC5jb3VudCgndG90YWwnKVxuICAgICAgLmJ1aWxkKCk7XG4gICAgcmV0dXJuIChhd2FpdCAoYXdhaXQgY2xpZW50LnJ1bnRpbWUoKSkucXVlcnkocGxhbikudG9BcnJheSgpKVswXT8udG90YWwgPz8gMDtcbiAgfVxuXG4gIHByb3RlY3RlZCBhc3luYyBncmlkRnNEYXRhYmFzZSgpIHtcbiAgICByZXR1cm4gbW9uZ29EYXRhYmFzZSh0aGlzLmJpbmFyeUFwcCwgJ3JlZGJveFN0b3JhZ2UnKTtcbiAgfVxuXG4gIHByb3RlY3RlZCBhc3luYyBjb21taXRSZWNvcmRTYXZlKFxuICAgIGNvbGxlY3Rpb246IFJlY29yZERvY3VtZW50cyxcbiAgICBzZWxlY3RvcjogRG9jdW1lbnQsXG4gICAgY2FuZGlkYXRlOiBEb2N1bWVudCxcbiAgICBvcHRpb25zPzogUmVjb3JkU3RvcmFnZU11dGF0aW9uT3B0aW9uc1xuICApOiBQcm9taXNlPHVua25vd24+IHtcbiAgICBpZiAoIW9wdGlvbnM/LmZpZ3NoYXJlSW50ZW50KVxuICAgICAgcmV0dXJuIGNvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZShzZWxlY3Rvciwge1xuICAgICAgICAkc2V0OiB7IC4uLmNhbmRpZGF0ZSwgbGFzdFNhdmVEYXRlOiBuZXcgRGF0ZSgpLnRvSVNPU3RyaW5nKCkgfSxcbiAgICAgICAgJGluYzogeyByZXZpc2lvbjogMSwgcmVjb3JkVmVyc2lvbjogMSB9LFxuICAgICAgfSk7XG4gICAgLy8gQSBjb25jdXJyZW50IGludGVudCB0cmFuc2l0aW9uIGRvZXMgbm90IGFkdmFuY2UgcmV2aXNpb24uIEZlbmNlIHRoZSB3aG9sZVxuICAgIC8vIG9ic2VydmVkIGludGVudCBhcyB3ZWxsIGFzIHRoZSBvcmlnaW5hbCByZXZpc2lvbi92ZXJzaW9uL2JyYW5kIHNlbGVjdG9yLlxuICAgIGZvciAobGV0IGF0dGVtcHQgPSAwOyBhdHRlbXB0IDwgNjQ7IGF0dGVtcHQrKykge1xuICAgICAgY29uc3QgY3VycmVudCA9IGF3YWl0IGNvbGxlY3Rpb24uZmluZE9uZShzZWxlY3Rvcik7XG4gICAgICBpZiAoIWN1cnJlbnQpIHJldHVybiBudWxsO1xuICAgICAgY29uc3QgcHJpb3IgPSBjdXJyZW50LmZpZ3NoYXJlU3luY0ludGVudCA/PyB7fTtcbiAgICAgIGNvbnN0IGludGVudCA9IG9wdGlvbnMuZmlnc2hhcmVJbnRlbnQ7XG4gICAgICBjb25zdCByZXF1ZXN0ZWRBdCA9IG5ldyBEYXRlKCkudG9JU09TdHJpbmcoKTtcbiAgICAgIGNvbnN0IG5leHQgPSBkZXJpdmVkKHsgLi4uaW50ZW50LCBnZW5lcmF0aW9uOiAocHJpb3IuZ2VuZXJhdGlvbiA/PyAwKSArIDEsIHBlbmRpbmc6IHRydWUsIHJlcXVlc3RlZEF0IH0sIFtcbiAgICAgICAgLi4uc2F2ZXNPZihwcmlvciksXG4gICAgICAgIHsgc2F2ZVRva2VuOiBpbnRlbnQuc2F2ZVRva2VuLCByZWFkaW5lc3M6IGludGVudC5yZWFkaW5lc3MsIHJlcXVlc3RlZEF0LCBpbnRlbnRzOiBpbnRlbnQuaW50ZW50cyB9LFxuICAgICAgXSk7XG4gICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBjb2xsZWN0aW9uLmZpbmRPbmVBbmRVcGRhdGUoXG4gICAgICAgIHtcbiAgICAgICAgICAkYW5kOiBbXG4gICAgICAgICAgICBzZWxlY3RvcixcbiAgICAgICAgICAgIHtcbiAgICAgICAgICAgICAgX2lkOiBjdXJyZW50Ll9pZCxcbiAgICAgICAgICAgICAgcmV2aXNpb246IGN1cnJlbnQucmV2aXNpb24sXG4gICAgICAgICAgICAgIHJlY29yZFZlcnNpb246IGN1cnJlbnQucmVjb3JkVmVyc2lvbixcbiAgICAgICAgICAgICAgZmlnc2hhcmVTeW5jSW50ZW50OiBjdXJyZW50LmZpZ3NoYXJlU3luY0ludGVudCxcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgXSxcbiAgICAgICAgfSxcbiAgICAgICAge1xuICAgICAgICAgICRzZXQ6IHtcbiAgICAgICAgICAgIC4uLmNhbmRpZGF0ZSxcbiAgICAgICAgICAgIGxhc3RTYXZlRGF0ZTogcmVxdWVzdGVkQXQsXG4gICAgICAgICAgICBmaWdzaGFyZVN5bmNJbnRlbnQ6IG5leHQsXG4gICAgICAgICAgICByZXZpc2lvbjogKGN1cnJlbnQucmV2aXNpb24gPz8gSU5JVElBTF9SRUNPUkRfUkVWSVNJT04pICsgMSxcbiAgICAgICAgICAgIHJlY29yZFZlcnNpb246IChjdXJyZW50LnJlY29yZFZlcnNpb24gPz8gMCkgKyAxLFxuICAgICAgICAgIH0sXG4gICAgICAgIH1cbiAgICAgICk7XG4gICAgICBpZiAocmVzdWx0KSByZXR1cm4gcmVzdWx0O1xuICAgIH1cbiAgICB0aHJvdyBuZXcgUGVyc2lzdGVuY2VFcnJvcignc3RvcmFnZS1jb250ZW50aW9uJywgJ1JlY29yZCBpbnRlbnQgY29udGVudGlvbiBwcmV2ZW50ZWQgYSBjb25kaXRpb25hbCB3cml0ZS4nKTtcbiAgfVxuXG4gIHByaXZhdGUgYXN5bmMgY2hhbmdlSW50ZW50KG9pZDogc3RyaW5nLCBjaGFuZ2U6IChpbnRlbnQ6IERvY3VtZW50KSA9PiBEb2N1bWVudCB8IHVuZGVmaW5lZCk6IFByb21pc2U8Ym9vbGVhbj4ge1xuICAgIGZvciAobGV0IGF0dGVtcHQgPSAwOyBhdHRlbXB0IDwgNjQ7IGF0dGVtcHQrKykge1xuICAgICAgY29uc3Qgcm93ID0gYXdhaXQgdGhpcy5yZWNvcmRDb2wuZmluZE9uZSh7IHJlZGJveE9pZDogb2lkIH0pO1xuICAgICAgaWYgKCFyb3cpIHJldHVybiBmYWxzZTtcbiAgICAgIGNvbnN0IG5leHQgPSBjaGFuZ2Uocm93LmZpZ3NoYXJlU3luY0ludGVudCA/PyB7fSk7XG4gICAgICBpZiAoIW5leHQpIHJldHVybiBmYWxzZTtcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHRoaXMucmVjb3JkQ29sLnVwZGF0ZU9uZShcbiAgICAgICAgeyBfaWQ6IHJvdy5faWQsIGZpZ3NoYXJlU3luY0ludGVudDogcm93LmZpZ3NoYXJlU3luY0ludGVudCB9LFxuICAgICAgICB7ICRzZXQ6IHsgZmlnc2hhcmVTeW5jSW50ZW50OiBuZXh0IH0gfVxuICAgICAgKTtcbiAgICAgIGlmIChyZXN1bHQubWF0Y2hlZENvdW50KSByZXR1cm4gdHJ1ZTtcbiAgICB9XG4gICAgdGhyb3cgbmV3IFBlcnNpc3RlbmNlRXJyb3IoJ3N0b3JhZ2UtY29udGVudGlvbicsICdSZWNvcmQgaW50ZW50IGNvbnRlbnRpb24gcHJldmVudGVkIGEgY29uZGl0aW9uYWwgd3JpdGUuJyk7XG4gIH1cblxuICBwdWJsaWMgcmVhZHlGaWdzaGFyZUludGVudChvaWQ6IHN0cmluZywgc2F2ZVRva2VuOiBzdHJpbmcpOiBQcm9taXNlPGJvb2xlYW4+IHtcbiAgICByZXR1cm4gdGhpcy5jaGFuZ2VJbnRlbnQob2lkLCBpbnRlbnQgPT4ge1xuICAgICAgY29uc3Qgc2F2ZXMgPSBzYXZlc09mKGludGVudCk7XG4gICAgICBpZiAoIXNhdmVzLnNvbWUoc2F2ZSA9PiBzYXZlLnNhdmVUb2tlbiA9PT0gc2F2ZVRva2VuKSkgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICAgIHJldHVybiBkZXJpdmVkKFxuICAgICAgICBpbnRlbnQsXG4gICAgICAgIHNhdmVzLm1hcChzYXZlID0+IChzYXZlLnNhdmVUb2tlbiA9PT0gc2F2ZVRva2VuID8geyAuLi5zYXZlLCByZWFkaW5lc3M6ICdyZWFkeScgfSA6IHNhdmUpKVxuICAgICAgKTtcbiAgICB9KTtcbiAgfVxuXG4gIHB1YmxpYyBhYmFuZG9uRmlnc2hhcmVJbnRlbnQob2lkOiBzdHJpbmcsIHNhdmVUb2tlbjogc3RyaW5nKTogUHJvbWlzZTxib29sZWFuPiB7XG4gICAgcmV0dXJuIHRoaXMuY2hhbmdlSW50ZW50KG9pZCwgaW50ZW50ID0+IHtcbiAgICAgIGNvbnN0IHNhdmVzID0gc2F2ZXNPZihpbnRlbnQpO1xuICAgICAgaWYgKCFzYXZlcy5zb21lKHNhdmUgPT4gc2F2ZS5zYXZlVG9rZW4gPT09IHNhdmVUb2tlbiAmJiBzYXZlLnJlYWRpbmVzcyA9PT0gJ2luaXRpYWxpc2luZycpKSByZXR1cm4gdW5kZWZpbmVkO1xuICAgICAgcmV0dXJuIGRlcml2ZWQoXG4gICAgICAgIGludGVudCxcbiAgICAgICAgc2F2ZXMuZmlsdGVyKHNhdmUgPT4gc2F2ZS5zYXZlVG9rZW4gIT09IHNhdmVUb2tlbilcbiAgICAgICk7XG4gICAgfSk7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgcmVjb3ZlclN0YWxlRmlnc2hhcmVJbnRlbnRzKHN0YWxlQmVmb3JlOiBzdHJpbmcpOiBQcm9taXNlPG51bWJlcj4ge1xuICAgIGxldCBtb2RpZmllZCA9IDAsXG4gICAgICBhZnRlck9pZCA9ICcnO1xuICAgIGZvciAoOzspIHtcbiAgICAgIGNvbnN0IHBhZ2UgPSBhd2FpdCB0aGlzLnJlY29yZENvbC5saXN0KFxuICAgICAgICB7XG4gICAgICAgICAgcmVkYm94T2lkOiB7ICRndDogYWZ0ZXJPaWQgfSxcbiAgICAgICAgICAnZmlnc2hhcmVTeW5jSW50ZW50LnBlbmRpbmcnOiB0cnVlLFxuICAgICAgICAgICdmaWdzaGFyZVN5bmNJbnRlbnQucmVhZGluZXNzJzogJ2luaXRpYWxpc2luZycsXG4gICAgICAgIH0sXG4gICAgICAgIHsgc29ydDogeyByZWRib3hPaWQ6IDEgfSwgbGltaXQ6IDEwMCB9XG4gICAgICApO1xuICAgICAgaWYgKCFwYWdlLmxlbmd0aCkgcmV0dXJuIG1vZGlmaWVkO1xuICAgICAgZm9yIChjb25zdCByb3cgb2YgcGFnZSkge1xuICAgICAgICBpZiAoXG4gICAgICAgICAgYXdhaXQgdGhpcy5jaGFuZ2VJbnRlbnQocm93LnJlZGJveE9pZCwgaW50ZW50ID0+IHtcbiAgICAgICAgICAgIGlmIChpbnRlbnQucGVuZGluZyAhPT0gdHJ1ZSB8fCBpbnRlbnQucmVhZGluZXNzICE9PSAnaW5pdGlhbGlzaW5nJykgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICAgICAgICAgIGNvbnN0IHNhdmVzID0gc2F2ZXNPZihpbnRlbnQpO1xuICAgICAgICAgICAgaWYgKCFzYXZlcy5zb21lKHNhdmUgPT4gc2F2ZS5yZWFkaW5lc3MgPT09ICdpbml0aWFsaXNpbmcnICYmIHNhdmUucmVxdWVzdGVkQXQgPCBzdGFsZUJlZm9yZSkpXG4gICAgICAgICAgICAgIHJldHVybiB1bmRlZmluZWQ7XG4gICAgICAgICAgICByZXR1cm4gZGVyaXZlZChcbiAgICAgICAgICAgICAgaW50ZW50LFxuICAgICAgICAgICAgICBzYXZlcy5tYXAoc2F2ZSA9PlxuICAgICAgICAgICAgICAgIHNhdmUucmVhZGluZXNzID09PSAnaW5pdGlhbGlzaW5nJyAmJiBzYXZlLnJlcXVlc3RlZEF0IDwgc3RhbGVCZWZvcmVcbiAgICAgICAgICAgICAgICAgID8geyAuLi5zYXZlLCByZWFkaW5lc3M6ICdyZWFkeScgfVxuICAgICAgICAgICAgICAgICAgOiBzYXZlXG4gICAgICAgICAgICAgIClcbiAgICAgICAgICAgICk7XG4gICAgICAgICAgfSlcbiAgICAgICAgKVxuICAgICAgICAgIG1vZGlmaWVkKys7XG4gICAgICB9XG4gICAgICBhZnRlck9pZCA9IHBhZ2VbcGFnZS5sZW5ndGggLSAxXS5yZWRib3hPaWQ7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIGFzeW5jIGdldE1ldGEob2lkOiBzdHJpbmcpOiBQcm9taXNlPFJlY29yZE1vZGVsPiB7XG4gICAgaWYgKCFvaWQpIHRocm93IG5ldyBFcnJvcignUmVmdXNpbmcgYW4gZW1wdHkgcmVjb3JkIE9JRC4nKTtcbiAgICBjb25zdCByb3cgPSBhd2FpdCBwcmlzbWFSZWNvcmRTbmFwc2hvdCh0aGlzLnJlcXVpcmVDbGllbnQoKSwgeyByZWRib3hPaWQ6IG9pZCB9KTtcbiAgICBpZiAoIXJvdykgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICBjb25zdCB7IF9pZCwgLi4udmFsdWVzIH0gPSByb3c7XG4gICAgcmV0dXJuIHsgLi4udmFsdWVzLCBpZDogX2lkIH0gYXMgUmVjb3JkTW9kZWw7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgZ2V0RGVsZXRlZFJlY29yZE1ldGEob2lkOiBzdHJpbmcpOiBQcm9taXNlPFJlY29yZE1vZGVsIHwgbnVsbD4ge1xuICAgIGlmICghb2lkKSB0aHJvdyBuZXcgRXJyb3IoJ1JlZnVzaW5nIGFuIGVtcHR5IHJlY29yZCBPSUQuJyk7XG4gICAgY29uc3Qgcm93ID0gYXdhaXQgdGhpcy5kZWxldGVkUmVjb3JkQ29sLmZpbmRPbmUoeyByZWRib3hPaWQ6IG9pZCB9KTtcbiAgICByZXR1cm4gcm93Py5kZWxldGVkUmVjb3JkTWV0YWRhdGFcbiAgICAgID8ge1xuICAgICAgICAgIC4uLnJvdy5kZWxldGVkUmVjb3JkTWV0YWRhdGEsXG4gICAgICAgICAgcmV2aXNpb246IGlzUmVjb3JkUmV2aXNpb24ocm93LnJldmlzaW9uKSA/IHJvdy5yZXZpc2lvbiA6IElOSVRJQUxfUkVDT1JEX1JFVklTSU9OLFxuICAgICAgICB9XG4gICAgICA6IG51bGw7XG4gIH1cblxuICBwcm90ZWN0ZWQgYXN5bmMgZmluZFJlbGF0ZWRSZWNvcmRzKFxuICAgIHJlbGF0aW9uc2hpcDogaW1wb3J0KCdAcmVzZWFyY2hkYXRhYm94L3JlZGJveC1jb3JlJykuTm9ybWFsaXplZFJlY29yZFJlbGF0aW9uLFxuICAgIGNyaXRlcmlhOiBEb2N1bWVudFxuICApOiBQcm9taXNlPERvY3VtZW50W10+IHtcbiAgICByZXR1cm4gdGhpcy5yZWNvcmRDb2wubGlzdChjcml0ZXJpYSwge1xuICAgICAgc29ydDogeyByZWRib3hPaWQ6IDEgfSxcbiAgICAgIGxpbWl0OiByZWxhdGlvbnNoaXAuY2FyZGluYWxpdHkgPT09ICdvbmUnID8gMSA6IDAsXG4gICAgfSk7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgZmluZEhhcnZlc3RSZWNvcmRzKFxuICAgIGhhcnZlc3RJZHM6IHJlYWRvbmx5IHN0cmluZ1tdLFxuICAgIHJlY29yZFR5cGU6IHN0cmluZyxcbiAgICBicmFuZElkPzogc3RyaW5nXG4gICk6IFByb21pc2U8RG9jdW1lbnRbXT4ge1xuICAgIGlmICghaGFydmVzdElkcy5sZW5ndGgpIHJldHVybiBbXTtcbiAgICByZXR1cm4gdGhpcy5yZWNvcmRDb2wubGlzdCh7XG4gICAgICBoYXJ2ZXN0SWQ6IHsgJGluOiBbLi4uaGFydmVzdElkc10gfSxcbiAgICAgICdtZXRhTWV0YWRhdGEudHlwZSc6IHJlY29yZFR5cGUsXG4gICAgICAuLi4oYnJhbmRJZCA9PT0gdW5kZWZpbmVkID8ge30gOiB7ICdtZXRhTWV0YWRhdGEuYnJhbmRJZCc6IGJyYW5kSWQgfSksXG4gICAgfSk7XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgZXhpc3RzKG9pZDogc3RyaW5nKTogUHJvbWlzZTxib29sZWFuPiB7XG4gICAgcmV0dXJuIChhd2FpdCB0aGlzLnJlY29yZENvbC5jb3VudCh7IHJlZGJveE9pZDogb2lkIH0pKSA+IDA7XG4gIH1cblxuICBwcm90ZWN0ZWQgYXN5bmMgZmluZEF1dGhvcml6ZWRTY2hlbWFHcmFudChcbiAgICBjcml0ZXJpYTogRG9jdW1lbnQsXG4gICAgcmVjb3JkQnJhbmRJZDogc3RyaW5nLFxuICAgIGVkaXRDb25kaXRpb25zOiBEb2N1bWVudFtdXG4gICk6IFByb21pc2U8UmVjb3JkU2NoZW1hUmVmZXJlbmNlTW9kZWwgfCBudWxsPiB7XG4gICAgLy8gUmVzdHJ1Y3R1cmUgdGhlIG5hdGl2ZSBsb29rdXAgaW50byBib3VuZGVkIG1vZGVsIHBhZ2VzIGFuZCBwb2ludCByZWFkcy5cbiAgICBjb25zdCBkZWFkbGluZSA9IERhdGUubm93KCkgKyBSRUNPUkRfU0NIRU1BX0FVVEhPUklaQVRJT05fTE9PS1VQX01BWF9USU1FX01TO1xuICAgIGNvbnN0IGNoZWNrRGVhZGxpbmUgPSAoKSA9PiB7XG4gICAgICBpZiAoRGF0ZS5ub3coKSA+IGRlYWRsaW5lKVxuICAgICAgICB0aHJvdyBuZXcgUGVyc2lzdGVuY2VFcnJvcignc3RvcmFnZS1yZWFkJywgJ1JlY29yZCBzY2hlbWEgYXV0aG9yaXphdGlvbiBsb29rdXAgaXMgdW5hdmFpbGFibGUuJyk7XG4gICAgfTtcbiAgICBmb3IgKDs7KSB7XG4gICAgICBjb25zdCBwYWdlID0gYXdhaXQgdGhpcy5zY2hlbWFSZWZlcmVuY2VSZXBvc2l0b3J5KCkubGlzdChjcml0ZXJpYSwgeyBzb3J0OiB7IHJlZmVyZW5jZUtleTogMSB9LCBsaW1pdDogMTAwIH0pO1xuICAgICAgY2hlY2tEZWFkbGluZSgpO1xuICAgICAgaWYgKCFwYWdlLmxlbmd0aCkgcmV0dXJuIG51bGw7XG4gICAgICBmb3IgKGNvbnN0IGdyYW50IG9mIHBhZ2UpIHtcbiAgICAgICAgY2hlY2tEZWFkbGluZSgpO1xuICAgICAgICBjb25zdCBhdXRob3JpemVkID0gYXdhaXQgdGhpcy5yZWNvcmRDb2wuZmluZE9uZSh7XG4gICAgICAgICAgcmVkYm94T2lkOiBncmFudC5vaWQsXG4gICAgICAgICAgJ21ldGFNZXRhZGF0YS5icmFuZElkJzogcmVjb3JkQnJhbmRJZCxcbiAgICAgICAgICAkb3I6IGVkaXRDb25kaXRpb25zLFxuICAgICAgICB9KTtcbiAgICAgICAgY2hlY2tEZWFkbGluZSgpO1xuICAgICAgICBpZiAoYXV0aG9yaXplZCkgcmV0dXJuIHJlZmVyZW5jZU1vZGVsRnJvbURvY3VtZW50KGdyYW50KTtcbiAgICAgIH1cbiAgICAgIGNyaXRlcmlhID0geyAuLi5jcml0ZXJpYSwgcmVmZXJlbmNlS2V5OiB7ICRndDogcGFnZVtwYWdlLmxlbmd0aCAtIDFdLnJlZmVyZW5jZUtleSB9IH07XG4gICAgfVxuICB9XG59XG4iXX0=