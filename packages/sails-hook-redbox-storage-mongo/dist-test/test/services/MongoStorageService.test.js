import { createRequire as _createRequire } from "module";
const __require = _createRequire(import.meta.url);
import { createRequire } from 'node:module';
const _ = __require("lodash");
const require = createRequire(import.meta.url);
const { expect } = require('chai');
const sinon = require('sinon');
const { of, firstValueFrom } = require('rxjs');
const { PassThrough, Readable, Writable } = require('node:stream');
const mongodb = require('mongodb');
import { inspect } from 'node:util';
async function expectRejects(fn, message) {
    let rejection;
    try {
        await fn();
    }
    catch (error) {
        rejection = error;
    }
    expect(rejection, `Expected rejection containing: ${message}`).not.to.equal(undefined);
    expect(rejection instanceof Error ? rejection.message : String(rejection)).to.include(message);
}
function institutionRecord(oid, institution) {
    const grants = { edit: [], view: [], editRoles: [], viewRoles: [], editPending: [], viewPending: [] };
    return {
        id: oid, redboxOid: oid, harvestId: '', metadata: { institution },
        metaMetadata: { brandId: 'brand-1', createdBy: 'fixture', type: 'rdmp', searchCore: 'default', form: 'rdmp', attachmentFields: [] },
        workflow: { stage: 'draft', stageLabel: 'Draft' },
        authorization: { ...grants, stored: { ...grants } }, dateCreated: '2026-01-01', lastSaveDate: '2026-01-01',
    };
}
describe('MongoStorageService', function () {
    let sandbox;
    let owner;
    let service;
    let collaborators;
    let mockDb;
    let mockBucket;
    let Record;
    let DeletedRecord;
    let RecordAudit;
    let IntegrationAudit;
    let recordCollection;
    let deletedRecordCollection;
    let recordIdentityCollection;
    let RecordSchemaArtifact;
    let RecordSchemaReference;
    beforeEach(async function () {
        sandbox = sinon.createSandbox();
        owner = {
            config: {
                storage: {
                    mongodb: {
                        indices: [{ key: { redboxOid: 1 } }],
                        deletedRecordIndices: [{ key: { lifecycleState: 1, 'lifecycleOperation.requestId': 1 } }],
                    },
                },
                record: {
                    export: {
                        maxRecords: 2,
                    },
                },
                log: {
                    createNamespaceLogger: () => ({
                        verbose: sandbox.stub(),
                        debug: sandbox.stub(),
                        info: sandbox.stub(),
                        warn: sandbox.stub(),
                        error: sandbox.stub(),
                        trace: sandbox.stub(),
                    }),
                    customLogger: {
                        verbose: sandbox.stub(),
                        debug: sandbox.stub(),
                        info: sandbox.stub(),
                        warn: sandbox.stub(),
                        error: sandbox.stub(),
                        trace: sandbox.stub(),
                    },
                },
            },
            log: {
                verbose: sandbox.stub(),
                debug: sandbox.stub(),
                info: sandbox.stub(),
                warn: sandbox.stub(),
                error: sandbox.stub(),
                trace: sandbox.stub(),
            },
            services: {},
            on: sandbox.stub(),
            emit: sandbox.stub(),
        };
        mockDb = {
            collection: sandbox.stub(),
        };
        recordCollection = {
            createIndex: sandbox.stub().resolves('figshareSyncIntent_pending_readiness_requestedAt'),
            findOneAndUpdate: sandbox.stub().resolves({ redboxOid: 'oid-1', revision: 1 }),
            findOneAndDelete: sandbox.stub().resolves({ redboxOid: 'oid-1', revision: 0 }),
            findOne: sandbox.stub().resolves(null),
            insertOne: sandbox.stub().resolves({ acknowledged: true }),
        };
        deletedRecordCollection = {
            findOneAndUpdate: sandbox.stub().resolves({ redboxOid: 'oid-1', revision: 1, lifecycleState: 'deleted' }),
            findOneAndDelete: sandbox.stub().resolves({ redboxOid: 'oid-1', revision: 0, lifecycleState: 'deleted' }),
            findOne: sandbox.stub().resolves(null),
            find: sandbox.stub().returns({
                limit: sandbox.stub().returnsThis(),
                toArray: sandbox.stub().resolves([]),
            }),
            insertOne: sandbox.stub().resolves({ acknowledged: true }),
        };
        recordIdentityCollection = {
            findOne: sandbox.stub().resolves(null),
            insertOne: sandbox.stub().resolves({ acknowledged: true }),
            deleteOne: sandbox.stub().resolves({ acknowledged: true, deletedCount: 1 }),
            createIndexes: sandbox.stub().resolves([]),
        };
        mockDb.collection.callsFake((name) => {
            if (name === 'record')
                return recordCollection;
            if (name === 'deletedrecord')
                return deletedRecordCollection;
            return recordIdentityCollection;
        });
        Record = {
            tableName: 'record',
            create: sandbox.stub().resolves({}),
            destroyOne: sandbox.stub().resolves({}),
            updateOne: sandbox.stub(),
            findOne: sandbox.stub().resolves(null),
            find: sandbox.stub(),
            count: sandbox.stub().resolves(0),
        };
        DeletedRecord = {
            tableName: 'deletedrecord',
            create: sandbox.stub().resolves({}),
            findOne: sandbox.stub().resolves(null),
            destroyOne: sandbox.stub().resolves({}),
        };
        RecordAudit = {
            tableName: 'recordaudit',
            create: sandbox.stub().resolves({}),
            find: sandbox.stub().resolves([]),
        };
        IntegrationAudit = {
            create: sandbox.stub().resolves({}),
            count: sandbox.stub().resolves(0),
            find: sandbox.stub().returns({
                sort: sandbox.stub().returnsThis(),
                skip: sandbox.stub().returnsThis(),
                limit: sandbox.stub().returnsThis(),
                then: (onFulfilled) => Promise.resolve(onFulfilled([])),
            }),
        };
        RecordSchemaArtifact = {
            tableName: 'recordschemaartifact',
        };
        RecordSchemaReference = {
            tableName: 'recordschemareference',
        };
        mockBucket = {
            find: sandbox.stub(),
            delete: sandbox.stub(),
            openUploadStream: sandbox.stub(),
            openDownloadStreamByName: sandbox.stub().returns(new PassThrough()),
        };
        collaborators = {
            log: owner.log,
            translate: sandbox.stub().returns('missing attachment'),
            recordTypes: { get: sandbox.stub() },
            forms: { getFormByName: sandbox.stub().returns(of({ attachmentFields: [] })) },
            disks: { stagingDisk: sandbox.stub(), disk: sandbox.stub() },
            exportMaxRecords: () => owner.config.record.export.maxRecords,
        };
        sandbox.stub(mongodb, 'GridFSBucket').callsFake(function () {
            return mockBucket;
        });
        service = new (require('../../src/persistence/PrismaStorage').PrismaStorage)(owner, collaborators);
        service.recordCol = recordCollection;
        service.deletedRecordCol = deletedRecordCollection;
        service.recordIdentityCol = recordIdentityCollection;
        service._requiredIndicesReady = true;
        recordCollection.count = (...args) => Record.count(...args);
        recordCollection.list = async (criteria, options = {}) => {
            const query = Record.find(criteria, options);
            const rows = [...((await (query?.meta ? query.meta({ enableExperimentalDeepTargets: true }) : query)) ?? [])];
            rows.sort((a, b) => {
                for (const [key, direction] of Object.entries(options.sort ?? {})) {
                    const result = String(_.get(a, key)).localeCompare(String(_.get(b, key)));
                    if (result)
                        return result * Number(direction);
                }
                return 0;
            });
            return rows.slice(0, options.limit > 0 ? options.limit : Infinity);
        };
        deletedRecordCollection.list = async (criteria, options = {}) => {
            const cursor = deletedRecordCollection.find(criteria, options);
            if (options.sort)
                cursor.sort(options.sort);
            if (options.limit)
                cursor.limit(options.limit);
            return cursor.toArray();
        };
        // Inject physical read/audit ports for shared-protocol unit tests. The live
        // suite exercises their actual Prisma encoders, plans and stored format.
        service.requireClient = () => ({ orm: { recordaudit: RecordAudit, integrationaudit: IntegrationAudit } });
        service.getMeta = (oid) => {
            if (!oid)
                return Promise.reject(new Error('refusing to search using an empty OID'));
            return Record.findOne({ redboxOid: oid });
        };
        service.getDeletedRecordMeta = async (oid) => {
            if (!oid)
                throw new Error('refusing to search using an empty OID');
            const row = await DeletedRecord.findOne({ redboxOid: oid });
            return row?.deletedRecordMetadata ? { ...row.deletedRecordMetadata, revision: row.revision ?? 0 } : null;
        };
        sandbox.stub(service, 'gridFsDatabase').resolves(mockDb);
        service.gridFsBucket = mockBucket;
    });
    afterEach(function () {
        sandbox.restore();
    });
    it('allows institution services to override an owned operation with an arrow method', async () => {
        const { PrismaStorage } = require('../../src/persistence/PrismaStorage');
        class InstitutionStorageService extends PrismaStorage {
            getMeta = async (oid) => institutionRecord(oid, true);
        }
        const exported = new InstitutionStorageService(owner, collaborators);
        expect(await exported.getMeta('institution-oid')).to.deep.equal(institutionRecord('institution-oid', true));
    });
    it('allows institution services to override an owned operation with an ordinary method', async () => {
        const { PrismaStorage } = require('../../src/persistence/PrismaStorage');
        class InstitutionStorageService extends PrismaStorage {
            async getMeta(oid) {
                return institutionRecord(oid, 'method');
            }
        }
        const exported = new InstitutionStorageService(owner, collaborators);
        expect(await exported.getMeta('institution-oid')).to.deep.equal(institutionRecord('institution-oid', 'method'));
    });
    it('keeps harvest enrichment scoped by tracked brand and record type', async () => {
        const rows = [{ redboxOid: 'opaque', harvestId: 'item' }];
        recordCollection.list = sandbox.stub().resolves(rows);
        expect(await service.findHarvestRecords(['item'], 'data', 'brand')).to.deep.equal(rows);
        expect(recordCollection.list.firstCall.args[0]).to.deep.equal({
            harvestId: { $in: ['item'] },
            'metaMetadata.type': 'data',
            'metaMetadata.brandId': 'brand',
        });
        expect(await service.findHarvestRecords([], 'data', 'brand')).to.deep.equal([]);
        expect(recordCollection.list.calledOnce).to.equal(true);
    });
    it('selects the next update grant after an exclusive authorization cursor through the current-edit ACL join', async function () {
        const digest = 'a'.repeat(64);
        const afterReferenceKey = 'grant:update:' + 'a'.repeat(64);
        const grant = {
            referenceKey: 'grant:update:' + 'b'.repeat(64),
            digest,
            kind: 'grant',
            schemaKind: 'update',
            brand: 'default',
            portal: 'portal',
            recordType: 'dataset',
            operation: 'strict-all',
            oid: 'oid-1',
            createdAt: new Date('2026-08-27T00:00:00.000Z'),
            updatedAt: new Date('2026-08-27T00:00:00.000Z'),
        };
        const list = sandbox.stub().resolves([grant]);
        service.schemaReferenceRepository = () => ({ list });
        recordCollection.findOne.resolves({ redboxOid: 'oid-1' });
        const result = await service.findRecordSchemaGrantForAuthorization({
            digest,
            brand: 'default',
            portal: 'portal',
            schemaKind: 'update',
            recordType: 'dataset',
            operation: 'strict-all',
            recordBrandId: 'brand-1',
            username: 'alice',
            roleNames: ['Researcher'],
            afterReferenceKey,
        });
        expect(result).to.deep.include({ referenceKey: grant.referenceKey, oid: 'oid-1' });
        expect(list.firstCall.args[0].referenceKey).to.deep.equal({ $gt: afterReferenceKey });
        expect(recordCollection.findOne.firstCall.args[0]).to.deep.equal({
            redboxOid: 'oid-1',
            'metaMetadata.brandId': 'brand-1',
            $or: [{ 'authorization.edit': 'alice' }, { 'authorization.editRoles': { $in: ['Researcher'] } }],
        });
    });
    it('selects the next create grant after an exclusive authorization cursor by exact public context', async function () {
        const digest = 'a'.repeat(64);
        const afterReferenceKey = 'grant:create:' + 'a'.repeat(64);
        const grant = {
            referenceKey: 'grant:create:' + 'b'.repeat(64),
            digest,
            kind: 'grant',
            schemaKind: 'create',
            brand: 'default',
            portal: 'portal',
            recordType: 'dataset',
            operation: 'strict-all',
            createdAt: new Date('2026-08-27T00:00:00.000Z'),
            updatedAt: new Date('2026-08-27T00:00:00.000Z'),
        };
        const findOne = sandbox.stub().resolves(grant);
        service.schemaReferenceRepository = () => ({ findOne });
        const result = await service.findRecordSchemaGrantForAuthorization({
            digest,
            brand: 'default',
            portal: 'portal',
            schemaKind: 'create',
            recordType: 'dataset',
            operation: 'strict-all',
            recordBrandId: 'brand-1',
            username: 'alice',
            roleNames: [],
            afterReferenceKey,
        });
        expect(result).to.deep.include({ referenceKey: grant.referenceKey, schemaKind: 'create' });
        expect(findOne.calledOnceWithExactly({
            digest,
            kind: 'grant',
            brand: 'default',
            portal: 'portal',
            schemaKind: 'create',
            recordType: 'dataset',
            operation: 'strict-all',
            referenceKey: { $gt: afterReferenceKey },
        }, {
            sort: { referenceKey: 1 },
        })).to.equal(true);
    });
    it('creates a record and assigns a generated oid', async function () {
        sandbox.stub(service, 'getUuid').returns('12345678901234567890123456789012');
        const response = await service.create(null, { metadata: {} }, null);
        expect(response.success).to.equal(true);
        expect(response.oid).to.equal('12345678901234567890123456789012');
        expect(response.committedRevision).to.equal(0);
        expect(recordCollection.insertOne.firstCall.args[0]).to.include({
            redboxOid: '12345678901234567890123456789012',
            revision: 0,
        });
        expect(recordCollection.insertOne.firstCall.args[0].incarnationId).to.match(/^[0-9a-f-]{36}$/);
    });
    it('overwrites a client-supplied create revision', async function () {
        const candidate = {
            redboxOid: 'oid-client',
            revision: 72,
            incarnationId: '22222222-2222-4222-8222-222222222222',
            metadata: {},
        };
        const response = await service.create(null, candidate, null);
        expect(response.committedRevision).to.equal(0);
        expect(recordCollection.insertOne.firstCall.args[0].revision).to.equal(0);
        expect(recordCollection.insertOne.firstCall.args[0].incarnationId).not.to.equal(candidate.incarnationId);
        expect(candidate.revision).to.equal(72);
    });
    it('preserves a preassigned record oid instead of generating a replacement', async function () {
        const getUuid = sandbox.stub(service, 'getUuid').throws(new Error('unexpected generated oid'));
        const redboxOid = 'preassigned-record-oid';
        const response = await service.create(null, { redboxOid, metadata: {} }, null);
        expect(response.success).to.equal(true);
        expect(response.oid).to.equal(redboxOid);
        expect(getUuid.notCalled).to.equal(true);
        expect(recordCollection.insertOne.firstCall.args[0]).to.include({ redboxOid });
    });
    it('returns a failed response when create throws', async function () {
        sandbox.stub(service, 'getUuid').returns('12345678901234567890123456789012');
        recordCollection.insertOne.rejects(new Error('create failed'));
        const response = await service.create(null, { metadata: {} }, null);
        expect(response.success).to.equal(false);
        expect(response.message).to.equal('Record creation could not be confirmed');
        expect(response.message).not.to.include('create failed');
    });
    it('releases only this failed create reservation and permits an explicit-OID retry', async function () {
        recordCollection.insertOne
            .onFirstCall()
            .rejects(new mongodb.MongoServerError({ message: 'document validation rejected', code: 121 }));
        recordCollection.insertOne.onSecondCall().resolves({ acknowledged: true });
        const first = await service.create(null, { redboxOid: 'retryable-oid', metadata: {} }, null);
        const firstReservation = recordIdentityCollection.insertOne.firstCall.args[0];
        const second = await service.create(null, { redboxOid: 'retryable-oid', metadata: {} }, null);
        expect(first).to.include({ applicationState: 'unknown', success: false });
        expect(first.message).not.to.include('document validation rejected');
        expect(recordIdentityCollection.deleteOne.calledOnceWith({
            redboxOid: 'retryable-oid',
            incarnationId: firstReservation.incarnationId,
        })).to.equal(true);
        expect(second).to.include({ applicationState: 'applied', success: true });
        expect(recordIdentityCollection.insertOne.callCount).to.equal(2);
    });
    it('keeps a failed create reservation when competing active state is observed', async function () {
        recordCollection.findOne.onFirstCall().resolves(null);
        recordCollection.findOne.onSecondCall().resolves({
            redboxOid: 'raced-oid',
            revision: 0,
            incarnationId: '22222222-2222-4222-8222-222222222222',
        });
        recordCollection.insertOne.rejects(new Error('ambiguous insert failure'));
        const response = await service.create(null, { redboxOid: 'raced-oid', metadata: {} }, null);
        expect(response).to.include({ applicationState: 'unknown', success: false });
        expect(recordIdentityCollection.deleteOne.notCalled).to.equal(true);
    });
    it('retains an ambiguous unused reservation so a retry cannot race a late commit', async function () {
        recordCollection.insertOne.rejects(new mongodb.MongoNetworkError('connection reset after dispatch'));
        recordIdentityCollection.findOne
            .onSecondCall()
            .callsFake(() => Promise.resolve(recordIdentityCollection.insertOne.firstCall.args[0]));
        const first = await service.create(null, { redboxOid: 'ambiguous-oid', metadata: {} }, null);
        const retry = await service.create(null, { redboxOid: 'ambiguous-oid', metadata: {} }, null);
        expect(first).to.include({ applicationState: 'unknown', success: false });
        expect(recordIdentityCollection.deleteOne.notCalled).to.equal(true);
        expect(retry).to.include({ applicationState: 'not-applied', nonApplicationReason: 'lifecycle-conflict' });
        expect(recordCollection.insertOne.calledOnce).to.equal(true);
    });
    it('reconciles an ambiguous insert as applied when the active record carries this reservation', async function () {
        recordCollection.insertOne.rejects(new mongodb.MongoNetworkError('connection reset after dispatch'));
        recordCollection.findOne.onSecondCall().callsFake(() => {
            const reservation = recordIdentityCollection.insertOne.firstCall.args[0];
            return Promise.resolve({
                redboxOid: 'reconciled-oid',
                revision: 0,
                incarnationId: reservation.incarnationId,
                metadata: {},
            });
        });
        const response = await service.create(null, { redboxOid: 'reconciled-oid', metadata: {} }, null);
        expect(response).to.include({ applicationState: 'applied', success: true, committedRevision: 0 });
        expect(recordIdentityCollection.deleteOne.notCalled).to.equal(true);
    });
    it('refuses an explicit OID that already has a durable owner without issuing an active create', async function () {
        recordIdentityCollection.findOne.resolves({
            redboxOid: 'owned-oid',
            incarnationId: '11111111-1111-4111-8111-111111111111',
        });
        const response = await service.create(null, { redboxOid: 'owned-oid', metadata: {} }, null);
        expect(response).to.include({ applicationState: 'not-applied', nonApplicationReason: 'lifecycle-conflict' });
        expect(recordCollection.insertOne.notCalled).to.equal(true);
    });
    it('durably reserves a legacy tombstone OID before rejecting explicit recreation', async function () {
        deletedRecordCollection.findOne.resolves({
            redboxOid: 'deleted-oid',
            revision: 7,
            lifecycleState: 'deleted',
            deletedRecordMetadata: { redboxOid: 'deleted-oid' },
        });
        const response = await service.create(null, { redboxOid: 'deleted-oid', metadata: {} }, null);
        expect(response).to.include({ applicationState: 'not-applied', nonApplicationReason: 'lifecycle-conflict' });
        expect(recordIdentityCollection.insertOne.calledOnce).to.equal(true);
        expect(recordIdentityCollection.insertOne.firstCall.args[0]).to.include({ redboxOid: 'deleted-oid' });
        expect(recordCollection.insertOne.notCalled).to.equal(true);
    });
    it('strips immutable fields before updateMeta persists', async function () {
        const record = {
            id: 'a',
            _id: 'b',
            redboxOid: 'client-oid',
            revision: 99,
            dateCreated: 'c',
            lastSaveDate: 'd',
            keep: true,
            recordVersion: 999,
            figshareSyncIntent: { pending: false },
        };
        const response = await service.updateMeta(null, 'oid-1', record);
        expect(response.success).to.equal(true);
        const update = recordCollection.findOneAndUpdate.firstCall.args[1];
        expect(update.$set.keep).to.equal(true);
        expect(update.$set).to.not.have.keys('id', '_id', 'redboxOid', 'revision', 'dateCreated', 'recordVersion', 'figshareSyncIntent');
        expect(update.$set.lastSaveDate).to.be.a('string');
        expect(update.$inc).to.deep.equal({ revision: 1, recordVersion: 1 });
        expect(record).to.include({ redboxOid: 'client-oid', revision: 99, lastSaveDate: 'd' });
    });
    it('classifies an atomic update no-match result as not-applied', async function () {
        recordCollection.findOneAndUpdate.resolves(null);
        const response = await service.updateMeta(null, 'missing-oid', { keep: true });
        expect(response.success).to.equal(false);
        expect(response.applicationState).to.equal('not-applied');
        expect(response.nonApplicationReason).to.equal('not-found');
    });
    it('scopes branded updates to the stored record brand', async function () {
        const response = await service.updateMeta({ id: 'brand-1' }, 'oid-1', {
            metadata: { title: 'Updated' },
            metaMetadata: { brandId: 'brand-1' },
        });
        expect(response.success).to.equal(true);
        expect(recordCollection.findOneAndUpdate.firstCall.args[0]).to.deep.include({
            $and: [
                { redboxOid: 'oid-1', 'metaMetadata.brandId': 'brand-1' },
                {
                    $or: [{ revision: { $lt: Number.MAX_SAFE_INTEGER } }, { revision: { $exists: false } }],
                },
            ],
        });
    });
    it('refuses a candidate that names a different active brand without issuing an update', async function () {
        const response = await service.updateMeta({ id: 'brand-1' }, 'oid-1', {
            metadata: {},
            metaMetadata: { brandId: 'brand-2' },
        });
        expect(response.success).to.equal(false);
        expect(response.applicationState).to.equal('not-applied');
        expect(response.nonApplicationReason).to.equal('brand-mismatch');
        expect(recordCollection.findOneAndUpdate.notCalled).to.equal(true);
    });
    it('refuses branded replacement metadata without a candidate brandId', async function () {
        const response = await service.updateMeta({ id: 'brand-1' }, 'oid-1', {
            metadata: {},
            metaMetadata: { form: 'dataset-2.4-draft' },
        });
        expect(response.success).to.equal(false);
        expect(response.applicationState).to.equal('not-applied');
        expect(response.nonApplicationReason).to.equal('brand-mismatch');
        expect(recordCollection.findOneAndUpdate.notCalled).to.equal(true);
    });
    it('bounds failed mutation diagnostics without serializing actor credentials', async function () {
        const secret = 'private-mongo-mutation-provider-credential';
        recordCollection.findOneAndUpdate.rejects(Object.assign(new Error(secret), { credentials: secret }));
        const response = await service.updateMeta({ id: 'brand-1' }, 'oid-1', { metadata: {} }, { username: 'alice', password: secret, token: secret });
        expect(response.success).to.equal(false);
        expect(response.applicationState).to.equal('unknown');
        expect(owner.log.error.called).to.equal(true);
        expect(JSON.stringify(owner.log.error.args)).not.to.include(secret);
    });
    it('returns an unsuccessful response when updateMeta fails', async function () {
        recordCollection.findOneAndUpdate.rejects(new Error('update failed'));
        recordCollection.findOneAndUpdate.rejects(new Error('update failed'));
        const response = await service.updateMeta('brand', 'oid-1', { keep: true }, 'user');
        expect(response.success).to.equal(false);
        expect(response.applicationState).to.equal('unknown');
        expect(String(response.message.message || response.message)).to.include('update failed');
        expect(owner.log.error.calledWithMatch('updateMeta() failed for oid oid-1.')).to.equal(true);
    });
    it('declares concurrency capability only after required indices and typed handles are ready', function () {
        service._requiredIndicesReady = false;
        expect(service.getCapabilities()).to.deep.equal({});
        service._requiredIndicesReady = true;
        expect(service.getCapabilities().recordConcurrency).to.equal(1);
        service.recordCol = undefined;
        expect(service.getCapabilities()).to.deep.equal({});
    });
    it('applies a matching CAS once and returns committed state plus request linkage', async function () {
        recordCollection.findOneAndUpdate.resolves({
            redboxOid: 'oid-1',
            revision: 5,
            metaMetadata: { brandId: 'brand-1' },
            metadata: { title: 'Updated' },
        });
        const options = {
            precondition: { expectedRevision: 4, requireRevision: true },
            requestId: '123e4567-e89b-42d3-a456-426614174000',
            resolution: 'internal',
        };
        const response = await service.updateMeta({ id: 'brand-1' }, 'oid-1', { metaMetadata: { brandId: 'brand-1' }, metadata: { title: 'Updated' }, revision: 100 }, null, options);
        expect(response).to.include({
            success: true,
            applicationState: 'applied',
            committedRevision: 5,
            requestId: options.requestId,
            resolution: 'internal',
        });
        expect(response.committedRecord.metadata).to.deep.equal({ title: 'Updated' });
        expect(recordCollection.findOneAndUpdate.firstCall.args[0]).to.deep.equal({
            $and: [{ redboxOid: 'oid-1', 'metaMetadata.brandId': 'brand-1' }, { revision: 4 }],
        });
        expect(recordCollection.findOneAndUpdate.firstCall.args[1].$inc).to.deep.equal({ revision: 1, recordVersion: 1 });
        expect(recordCollection.findOneAndUpdate.firstCall.args[1].$set).to.not.have.property('revision');
    });
    it('certifies stale and deleted CAS no-match outcomes without a fallback write', async function () {
        recordCollection.findOneAndUpdate.resolves(null);
        recordCollection.findOne.onFirstCall().resolves({
            redboxOid: 'oid-1',
            revision: 8,
            metaMetadata: { brandId: 'brand-1' },
        });
        const stale = await service.updateMeta({ id: 'brand-1' }, 'oid-1', { metadata: {} }, null, {
            precondition: { expectedRevision: 7, requireRevision: true },
        });
        expect(stale).to.include({ applicationState: 'not-applied', nonApplicationReason: 'stale-revision' });
        expect(recordCollection.findOneAndUpdate.callCount).to.equal(1);
        recordCollection.findOne.resetBehavior();
        recordCollection.findOne.resolves(null);
        deletedRecordCollection.findOne.resolves({
            redboxOid: 'oid-1',
            revision: 9,
            brandId: 'brand-1',
            lifecycleState: 'deleted',
        });
        const deleted = await service.updateMeta({ id: 'brand-1' }, 'oid-1', { metadata: {} }, null, {
            precondition: { expectedRevision: 7, requireRevision: true },
        });
        expect(deleted).to.include({ applicationState: 'not-applied', nonApplicationReason: 'deleted' });
        expect(recordCollection.findOneAndUpdate.callCount).to.equal(2);
    });
    it('classifies a no-match in another brand without exposing its record state', async function () {
        recordCollection.findOneAndUpdate.resolves(null);
        recordCollection.findOne.resolves({
            redboxOid: 'oid-1',
            revision: 22,
            metaMetadata: { brandId: 'brand-2' },
            metadata: { secret: 'must not be returned' },
        });
        const result = await service.updateMeta({ id: 'brand-1' }, 'oid-1', { metadata: {} }, null, {
            precondition: { expectedRevision: 3, requireRevision: true },
        });
        expect(result.nonApplicationReason).to.equal('brand-mismatch');
        expect(result.committedRecord).to.equal(undefined);
        expect(result.metadata).to.equal(null);
    });
    it('keeps tokenless compatibility while advancing a server revision atomically', async function () {
        recordCollection.findOneAndUpdate.resolves({ redboxOid: 'oid-1', revision: 12, metadata: {} });
        const result = await service.updateMeta(null, 'oid-1', { revision: 1, metadata: {} });
        expect(result).to.include({ applicationState: 'applied', committedRevision: 12 });
        expect(recordCollection.findOneAndUpdate.firstCall.args[0].$and[1]).to.deep.equal({
            $or: [{ revision: { $lt: Number.MAX_SAFE_INTEGER } }, { revision: { $exists: false } }],
        });
        expect(recordCollection.findOneAndUpdate.firstCall.args[1].$inc).to.deep.equal({ revision: 1, recordVersion: 1 });
        expect(recordCollection.findOneAndUpdate.firstCall.args[1].$set).to.not.have.property('revision');
    });
    it('does not certify an unrecognized or thrown post-dispatch driver fact', async function () {
        recordCollection.findOneAndUpdate.resolves({ ok: 1 });
        const unrecognized = await service.updateMeta(null, 'oid-1', { metadata: {} }, null, {
            precondition: { expectedRevision: 0, requireRevision: true },
        });
        expect(unrecognized.applicationState).to.equal('unknown');
        expect(unrecognized.nonApplicationReason).to.equal(undefined);
        recordCollection.findOneAndUpdate.resolves(undefined);
        const missingDriverFact = await service.updateMeta(null, 'oid-1', { metadata: {} }, null, {
            precondition: { expectedRevision: 0, requireRevision: true },
        });
        expect(missingDriverFact.applicationState).to.equal('unknown');
        expect(missingDriverFact.nonApplicationReason).to.equal(undefined);
        recordCollection.findOneAndUpdate.rejects(new Error('connection closed after dispatch'));
        const thrown = await service.updateMeta(null, 'oid-1', { metadata: {} }, null, {
            precondition: { expectedRevision: 0, requireRevision: true },
        });
        expect(thrown.applicationState).to.equal('unknown');
        expect(thrown.nonApplicationReason).to.equal(undefined);
    });
    it('does not certify a driver document with an inconsistent advanced revision', async function () {
        recordCollection.findOneAndUpdate.resolves({ redboxOid: 'oid-1', revision: 9 });
        const result = await service.updateMeta(null, 'oid-1', { metadata: {} }, null, {
            precondition: { expectedRevision: 4, requireRevision: true },
        });
        expect(result.applicationState).to.equal('unknown');
        expect(result.nonApplicationReason).to.equal(undefined);
    });
    it('refuses mutation before the typed record handle is initialized', async function () {
        service.recordCol = undefined;
        const response = await service.updateMeta(null, 'oid-1', { metadata: {} }, null, {
            precondition: { expectedRevision: 0, requireRevision: true },
        });
        expect(response).to.include({
            applicationState: 'not-applied',
            nonApplicationReason: 'capability-unavailable',
        });
        expect(Record.updateOne.notCalled).to.equal(true);
    });
    it('fails closed before dispatch when an exact revision cannot be advanced', async function () {
        const response = await service.updateMeta(null, 'oid-1', { metadata: {} }, null, {
            precondition: { expectedRevision: Number.MAX_SAFE_INTEGER, requireRevision: true },
        });
        expect(response).to.include({
            applicationState: 'not-applied',
            nonApplicationReason: 'capability-unavailable',
        });
        expect(recordCollection.findOneAndUpdate.notCalled).to.equal(true);
    });
    it('rejects malformed runtime preconditions without dispatch', async function () {
        const missingRequireFlag = await service.updateMeta(null, 'oid-1', { metadata: {} }, null, {
            precondition: { expectedRevision: 0 },
        });
        const invalidRevision = await service.updateMeta(null, 'oid-1', { metadata: {} }, null, {
            precondition: { expectedRevision: '0', requireRevision: true },
        });
        expect(missingRequireFlag.nonApplicationReason).to.equal('capability-unavailable');
        expect(invalidRevision.nonApplicationReason).to.equal('capability-unavailable');
        expect(recordCollection.findOneAndUpdate.notCalled).to.equal(true);
    });
    it('allows exactly one of two clients to initialize a missing legacy revision', async function () {
        let stored = {
            redboxOid: 'oid-legacy',
            metaMetadata: { brandId: 'brand-1' },
            metadata: { title: 'Original' },
        };
        const atomicCollection = {
            findOneAndUpdate: sandbox.stub().callsFake(async (_filter, update) => {
                if (!stored || stored.revision !== undefined)
                    return null;
                stored = { ...stored, ...update.$set, revision: 1 };
                return { ...stored };
            }),
            findOneAndDelete: sandbox.stub(),
            findOne: sandbox.stub().callsFake(async () => (stored ? { ...stored } : null)),
        };
        const tombstoneCollection = {
            findOneAndUpdate: sandbox.stub(),
            findOneAndDelete: sandbox.stub(),
            findOne: sandbox.stub().resolves(null),
        };
        const ServiceClass = service.constructor;
        const firstService = new ServiceClass(owner, collaborators);
        const secondService = new ServiceClass(owner, collaborators);
        firstService._requiredIndicesReady = true;
        secondService._requiredIndicesReady = true;
        firstService.recordCol = atomicCollection;
        firstService.deletedRecordCol = tombstoneCollection;
        secondService.recordCol = atomicCollection;
        secondService.deletedRecordCol = tombstoneCollection;
        const options = { precondition: { expectedRevision: 0, requireRevision: true } };
        const results = await Promise.all([
            firstService.updateMeta({ id: 'brand-1' }, 'oid-legacy', { metadata: { title: 'First' } }, null, options),
            secondService.updateMeta({ id: 'brand-1' }, 'oid-legacy', { metadata: { title: 'Second' } }, null, options),
        ]);
        expect(results.filter((result) => result.applicationState === 'applied')).to.have.length(1);
        expect(results.filter((result) => result.nonApplicationReason === 'stale-revision')).to.have.length(1);
        expect(stored.revision).to.equal(1);
        expect(atomicCollection.findOneAndUpdate.firstCall.args[0].$and[1]).to.deep.equal({
            $or: [{ revision: 0 }, { revision: { $exists: false } }],
        });
    });
    it('makes update/remove races one-winner at the shared native collection', async function () {
        let stored = {
            redboxOid: 'oid-race',
            revision: 3,
            metaMetadata: { brandId: 'brand-1' },
            metadata: { title: 'Original' },
        };
        const expectedFromFilter = (filter) => filter.$and[1].revision;
        const atomicCollection = {
            findOneAndUpdate: sandbox.stub().callsFake(async (filter, update) => {
                if (!stored || stored.revision !== expectedFromFilter(filter))
                    return null;
                stored = { ...stored, ...update.$set, revision: stored.revision + 1 };
                return { ...stored };
            }),
            findOneAndDelete: sandbox.stub().callsFake(async (filter) => {
                if (!stored || stored.revision !== expectedFromFilter(filter))
                    return null;
                const removed = stored;
                stored = null;
                return removed;
            }),
            findOne: sandbox.stub().callsFake(async () => (stored ? { ...stored } : null)),
        };
        service.recordCol = atomicCollection;
        const options = { precondition: { expectedRevision: 3, requireRevision: true } };
        const [update, remove] = await Promise.all([
            service.updateMeta({ id: 'brand-1' }, 'oid-race', { metaMetadata: { brandId: 'brand-1' }, metadata: { title: 'Winner' } }, null, options),
            service.removeActiveRecord({ id: 'brand-1' }, 'oid-race', options),
        ]);
        expect(update.applicationState).to.equal('applied');
        expect(update.committedRevision).to.equal(4);
        expect(remove.applicationState).to.equal('not-applied');
        expect(remove.nonApplicationReason).to.equal('stale-revision');
        expect(stored.revision).to.equal(4);
    });
    it('makes removal the sole winner when it reaches the shared revision first', async function () {
        let stored = {
            redboxOid: 'oid-remove-wins',
            revision: 3,
            metaMetadata: { brandId: 'brand-1' },
            metadata: { title: 'Original' },
        };
        const atomicCollection = {
            findOneAndDelete: sandbox.stub().callsFake(async (filter) => {
                if (!stored || stored.revision !== filter.$and[1].revision)
                    return null;
                const removed = stored;
                stored = null;
                return removed;
            }),
            findOneAndUpdate: sandbox.stub().callsFake(async () => null),
            findOne: sandbox.stub().callsFake(async () => (stored ? { ...stored } : null)),
        };
        service.recordCol = atomicCollection;
        const options = { precondition: { expectedRevision: 3, requireRevision: true } };
        const removed = await service.removeActiveRecord({ id: 'brand-1' }, 'oid-remove-wins', options);
        const update = await service.updateMeta({ id: 'brand-1' }, 'oid-remove-wins', { metaMetadata: { brandId: 'brand-1' }, metadata: { title: 'Too late' } }, null, options);
        expect(removed).to.include({ applicationState: 'applied', committedRevision: 3 });
        expect(update).to.include({ applicationState: 'not-applied', nonApplicationReason: 'not-found' });
        expect(stored).to.equal(null);
    });
    it('conditionally updates/removes tombstones and persists bounded request linkage', async function () {
        const requestId = '123e4567-e89b-42d3-a456-426614174000';
        deletedRecordCollection.findOneAndUpdate.callsFake(async (_filter, update) => ({
            redboxOid: 'oid-1',
            revision: 6,
            brandId: 'brand-1',
            ...update.$set,
        }));
        const operation = {
            operationId: '11111111-1111-4111-8111-111111111111',
            kind: 'restore',
            requestId: '00000000-0000-4000-8000-000000000000',
            sourceRevision: 5,
            targetRevision: 6,
            startedAt: '2026-08-23T00:00:00.000Z',
            updatedAt: '2026-08-23T00:00:01.000Z',
            attempts: 1,
        };
        const options = {
            precondition: { expectedRevision: 5, requireRevision: true },
            requestId,
            lifecycle: { expectedState: 'deleted', operationId: operation.operationId },
        };
        const updated = await service.updateTombstone({ id: 'brand-1' }, 'oid-1', {
            revision: 999,
            lifecycleState: 'restore-pending',
            lifecycleOperation: operation,
            deletedRecordMetadata: {
                redboxOid: 'oid-1',
                revision: 5,
                metaMetadata: { brandId: 'brand-1' },
                metadata: {},
            },
        }, options);
        expect(updated).to.include({ applicationState: 'applied', committedRevision: 6, requestId });
        const persisted = deletedRecordCollection.findOneAndUpdate.firstCall.args[1].$set;
        expect(persisted).to.not.have.property('revision');
        expect(persisted.deletedRecordMetadata).to.not.have.property('revision');
        expect(persisted.lifecycleOperation.requestId).to.equal(operation.requestId);
        expect(updated.requestId).to.equal(requestId);
        expect(deletedRecordCollection.findOneAndUpdate.firstCall.args[0].$and).to.deep.include.members([
            { lifecycleState: 'deleted' },
            { 'lifecycleOperation.operationId': operation.operationId },
        ]);
        deletedRecordCollection.findOneAndDelete.resolves({
            redboxOid: 'oid-1',
            revision: 6,
            brandId: 'brand-1',
            lifecycleState: 'restore-pending',
        });
        const removed = await service.removeTombstone({ id: 'brand-1' }, 'oid-1', {
            precondition: { expectedRevision: 6, requireRevision: true },
            requestId,
            lifecycle: { expectedState: 'restore-pending', operationId: operation.operationId },
        });
        expect(removed).to.include({ applicationState: 'applied', committedRevision: 6, requestId });
        expect(removed.removedRecord.lifecycleState).to.equal('restore-pending');
    });
    it('rejects malformed or inconsistent lifecycle candidates before dispatch', async function () {
        const options = {
            precondition: { expectedRevision: 5, requireRevision: true },
            lifecycle: { expectedState: 'deleted' },
        };
        const malformed = await service.updateTombstone({ id: 'brand-1' }, 'oid-1', { lifecycleOperation: 'client-value' }, options);
        const inconsistent = await service.updateTombstone({ id: 'brand-1' }, 'oid-1', {
            lifecycleOperation: {
                operationId: '11111111-1111-4111-8111-111111111111',
                kind: 'restore',
                requestId: '123e4567-e89b-42d3-a456-426614174000',
                sourceRevision: 4,
                targetRevision: 7,
                startedAt: '2026-08-23T00:00:00.000Z',
                updatedAt: '2026-08-23T00:00:01.000Z',
                attempts: 1,
            },
        }, options);
        expect(malformed.nonApplicationReason).to.equal('lifecycle-conflict');
        expect(inconsistent.nonApplicationReason).to.equal('lifecycle-conflict');
        expect(deletedRecordCollection.findOneAndUpdate.notCalled).to.equal(true);
    });
    it('atomically creates one owned tombstone intent and makes duplicate delivery idempotent', async function () {
        const operationId = '11111111-1111-4111-8111-111111111111';
        const tombstone = {
            redboxOid: 'oid-1',
            revision: 6,
            brandId: 'brand-1',
            lifecycleState: 'delete-pending',
            lifecycleOperation: {
                operationId,
                kind: 'delete',
                requestId: '22222222-2222-4222-8222-222222222222',
                sourceRevision: 5,
                targetRevision: 6,
                startedAt: '2026-08-24T00:00:00.000Z',
                updatedAt: '2026-08-24T00:00:00.000Z',
                attempts: 1,
                resolution: 'direct',
            },
            deletedRecordMetadata: {
                redboxOid: 'oid-1',
                revision: 5,
                metaMetadata: { brandId: 'brand-1' },
                metadata: {},
            },
        };
        const options = {
            precondition: { expectedRevision: 5, requireRevision: true },
            lifecycle: { expectedState: 'delete-pending', operationId },
        };
        const created = await service.createTombstone({ id: 'brand-1' }, 'oid-1', tombstone, options);
        expect(created).to.include({ applicationState: 'applied', committedRevision: 6 });
        expect(deletedRecordCollection.insertOne.firstCall.args[0].deletedRecordMetadata).not.to.have.property('revision');
        deletedRecordCollection.insertOne.rejects(Object.assign(new Error('duplicate'), { code: 11000 }));
        deletedRecordCollection.findOne.resolves(deletedRecordCollection.insertOne.firstCall.args[0]);
        const retry = await service.createTombstone({ id: 'brand-1' }, 'oid-1', tombstone, options);
        expect(retry).to.include({ applicationState: 'applied', committedRevision: 6 });
        const competingOperationId = '33333333-3333-4333-8333-333333333333';
        const competitor = await service.createTombstone({ id: 'brand-1' }, 'oid-1', {
            ...tombstone,
            lifecycleOperation: { ...tombstone.lifecycleOperation, operationId: competingOperationId },
        }, {
            ...options,
            lifecycle: { ...options.lifecycle, operationId: competingOperationId },
        });
        expect(competitor).to.include({
            applicationState: 'not-applied',
            nonApplicationReason: 'lifecycle-conflict',
        });
    });
    it('keeps cross-brand lifecycle intent failures private and never dispatches the insert', async function () {
        const operationId = '11111111-1111-4111-8111-111111111111';
        const response = await service.createTombstone({ id: 'brand-1' }, 'oid-private', {
            redboxOid: 'oid-private',
            revision: 2,
            brandId: 'brand-2',
            lifecycleState: 'delete-pending',
            lifecycleOperation: {
                operationId,
                kind: 'delete',
                requestId: '22222222-2222-4222-8222-222222222222',
                sourceRevision: 1,
                targetRevision: 2,
                startedAt: '2026-08-24T00:00:00.000Z',
                updatedAt: '2026-08-24T00:00:00.000Z',
                attempts: 1,
                resolution: 'direct',
            },
            deletedRecordMetadata: {
                metaMetadata: { brandId: 'brand-2' },
                metadata: { secret: 'private' },
            },
        }, {
            precondition: { expectedRevision: 1, requireRevision: true },
            lifecycle: { expectedState: 'delete-pending', operationId },
        });
        expect(response).to.include({ applicationState: 'not-applied', nonApplicationReason: 'brand-mismatch' });
        expect(response.committedRecord).to.equal(undefined);
        expect(response.metadata).to.equal(null);
        expect(deletedRecordCollection.insertOne.notCalled).to.equal(true);
    });
    it('creates a restored active record once and certifies same-operation retries', async function () {
        const operationId = '11111111-1111-4111-8111-111111111111';
        const options = {
            precondition: { expectedRevision: 6, requireRevision: true },
            lifecycle: { expectedState: 'restore-pending', operationId },
        };
        deletedRecordCollection.findOne.resolves({
            redboxOid: 'oid-1',
            revision: 6,
            brandId: 'brand-1',
            lifecycleState: 'restore-pending',
            lifecycleOperation: {
                operationId,
                kind: 'restore',
                requestId: '22222222-2222-4222-8222-222222222222',
                sourceRevision: 5,
                targetRevision: 6,
                startedAt: '2026-08-24T00:00:00.000Z',
                updatedAt: '2026-08-24T00:00:01.000Z',
                attempts: 1,
                resolution: 'direct',
            },
            deletedRecordMetadata: {
                redboxOid: 'oid-1',
                dateCreated: '2026-08-01T00:00:00.000Z',
                metaMetadata: { brandId: 'brand-1' },
                metadata: { title: 'Authoritative snapshot' },
            },
        });
        const record = {
            redboxOid: 'oid-1',
            revision: 999,
            lifecycleOperationId: 'client-marker',
            metaMetadata: { brandId: 'brand-1' },
            metadata: { title: 'Restored' },
        };
        const created = await service.createActiveRecordFromTombstone({ id: 'brand-1' }, 'oid-1', record, options);
        expect(created).to.include({ applicationState: 'applied', committedRevision: 7 });
        const inserted = recordCollection.insertOne.firstCall.args[0];
        expect(inserted).to.include({
            revision: 7,
            lifecycleOperationId: operationId,
            dateCreated: '2026-08-01T00:00:00.000Z',
        });
        expect(inserted.metadata).to.deep.equal({ title: 'Authoritative snapshot' });
        recordCollection.insertOne.rejects(Object.assign(new Error('duplicate'), { code: 11000 }));
        recordCollection.findOne.resolves(inserted);
        const retry = await service.createActiveRecordFromTombstone({ id: 'brand-1' }, 'oid-1', record, options);
        expect(retry).to.include({ applicationState: 'applied', committedRevision: 7 });
        recordCollection.findOne.resolves({ ...inserted, lifecycleOperationId: 'other-operation' });
        const collision = await service.createActiveRecordFromTombstone({ id: 'brand-1' }, 'oid-1', record, options);
        expect(collision).to.include({
            applicationState: 'not-applied',
            nonApplicationReason: 'lifecycle-conflict',
        });
    });
    it('returns unknown after an unclassified intent insert failure and bounds recovery scans', async function () {
        const operationId = '11111111-1111-4111-8111-111111111111';
        deletedRecordCollection.insertOne.rejects(new Error('network timeout'));
        const unknown = await service.createTombstone({ id: 'brand-1' }, 'oid-1', {
            redboxOid: 'oid-1',
            revision: 2,
            brandId: 'brand-1',
            lifecycleState: 'delete-pending',
            lifecycleOperation: {
                operationId,
                kind: 'delete',
                requestId: '22222222-2222-4222-8222-222222222222',
                sourceRevision: 1,
                targetRevision: 2,
                startedAt: '2026-08-24T00:00:00.000Z',
                updatedAt: '2026-08-24T00:00:00.000Z',
                attempts: 1,
                resolution: 'direct',
            },
            deletedRecordMetadata: { redboxOid: 'oid-1', metaMetadata: { brandId: 'brand-1' }, metadata: {} },
        }, {
            precondition: { expectedRevision: 1, requireRevision: true },
            lifecycle: { expectedState: 'delete-pending', operationId },
        });
        expect(unknown.applicationState).to.equal('unknown');
        const cursor = deletedRecordCollection.find();
        deletedRecordCollection.find.resetHistory();
        deletedRecordCollection.find.returns(cursor);
        await service.getLifecycleTombstones(['delete-pending', 'invalid', 'recovery-required'], 50_000);
        expect(deletedRecordCollection.find.firstCall.args[0]).to.deep.equal({
            lifecycleState: { $in: ['delete-pending', 'recovery-required'] },
        });
        expect(cursor.limit.calledWith(1000)).to.equal(true);
    });
    it('rejects getMeta for an empty oid', async function () {
        await expectRejects(() => service.getMeta(''), 'refusing to search using an empty OID');
    });
    it('checks existence via Record.count', async function () {
        Record.count.resolves(2);
        expect(await service.exists('oid-1')).to.equal(true);
        expect(Record.count.calledOnceWith({ redboxOid: 'oid-1' })).to.be.true;
    });
    it('fails closed instead of performing a direct permission rewrite outside RecordsService', async function () {
        const updateMetaStub = sandbox.stub(service, 'updateMeta');
        const result = await service.provideUserAccessAndRemovePendingAccess('oid-1', 'user@example.com', 'user@example.com');
        expect(result.applicationState).to.equal('not-applied');
        expect(result.nonApplicationReason).to.equal('capability-unavailable');
        expect(updateMetaStub.notCalled).to.be.true;
    });
    it('returns a typed non-application fact for legacy direct permission callers', async function () {
        const result = await service.provideUserAccessAndRemovePendingAccess('oid-1', 'user', 'pending');
        expect(result.success).to.equal(false);
        expect(result.isSuccessful()).to.equal(false);
    });
    it('prepares batch items before dispatching create calls', async function () {
        const createStub = sandbox.stub(service, 'create').resolves({ success: true, applicationState: 'applied' });
        const data = [
            { externalId: 'ext-1', metaMetadata: {} },
            { externalId: 'ext-2', metaMetadata: {} },
        ];
        const response = await service.createBatch('rdmp', data, 'externalId');
        expect(response.success).to.equal(true);
        expect(response.applicationState).to.equal('applied');
        expect(createStub.callCount).to.equal(2);
        expect(data[0]).to.include({ harvestId: 'ext-1' });
        expect(data[0].metaMetadata).to.include({ type: 'rdmp' });
    });
    it('records createBatch failures in the response message when create rejects asynchronously', async function () {
        sandbox.stub(service, 'create').rejects(new Error('bad row'));
        const data = [{ externalId: 'ext-1', metaMetadata: {} }];
        const response = await service.createBatch('rdmp', data, 'externalId');
        expect(response.success).to.equal(false);
        expect(response.applicationState).to.equal('unknown');
        expect(response.message).to.equal('Batch create incomplete (0 not applied, 1 unknown).');
        expect(response.message).not.to.include('bad row');
    });
    it('reports a typed non-applied create as a definite batch failure and still awaits later rows', async function () {
        const createStub = sandbox.stub(service, 'create');
        createStub.onFirstCall().resolves({
            success: false,
            applicationState: 'not-applied',
            nonApplicationReason: 'lifecycle-conflict',
        });
        createStub.onSecondCall().resolves({ success: true, applicationState: 'applied' });
        const data = [
            { externalId: 'ext-1', metaMetadata: {} },
            { externalId: 'ext-2', metaMetadata: {} },
        ];
        const response = await service.createBatch('rdmp', data, 'externalId');
        expect(createStub.callCount).to.equal(2);
        expect(response.success).to.equal(false);
        expect(response.applicationState).to.equal('not-applied');
        expect(response.message).to.equal('Batch create incomplete (1 not applied, 0 unknown).');
    });
    it('lets a typed unknown create take precedence in the aggregate batch result', async function () {
        const createStub = sandbox.stub(service, 'create');
        createStub.onFirstCall().resolves({ success: false, applicationState: 'not-applied' });
        createStub.onSecondCall().resolves({ success: false, applicationState: 'unknown' });
        const response = await service.createBatch('rdmp', [
            { externalId: 'ext-1', metaMetadata: {} },
            { externalId: 'ext-2', metaMetadata: {} },
        ], 'externalId');
        expect(response.success).to.equal(false);
        expect(response.applicationState).to.equal('unknown');
        expect(response.message).to.equal('Batch create incomplete (1 not applied, 1 unknown).');
    });
    it('walks related records recursively when record types define relationships', async function () {
        const getMetaStub = sandbox.stub(service, 'getMeta');
        getMetaStub.onFirstCall().resolves({ redboxOid: 'oid-1', metaMetadata: { type: 'parent' } });
        getMetaStub.onSecondCall().resolves({ redboxOid: 'child-1', metaMetadata: { type: 'child' } });
        collaborators.recordTypes.get.callsFake((_brand, recordTypeName) => of(recordTypeName === 'parent'
            ? { relatedTo: [{ recordType: 'child', foreignField: 'parentId' }] }
            : { relatedTo: [] }));
        const metaQuery = { meta: sandbox.stub().resolves([{ redboxOid: 'child-1', parentId: 'oid-1' }]) };
        Record.find.returns(metaQuery);
        const result = await service.getRelatedRecords('oid-1', { id: 'brand-1' });
        expect(result.rootOid).to.equal('oid-1');
        expect(result.edges).to.deep.equal([
            {
                relationId: 'parent__child__parentId',
                label: undefined,
                sourceOid: 'oid-1',
                targetOid: 'child-1',
                targetRecordType: 'child',
            },
        ]);
        expect(result.relatedObjects.parent).to.have.length(1);
        expect(result.relatedObjects.child).to.have.length(1);
        expect(Record.find.calledOnce).to.be.true;
        expect(metaQuery.meta.calledOnce).to.be.true;
    });
    it('emits inbound relationship edges in reverse while keeping the same lookup query', async function () {
        const getMetaStub = sandbox.stub(service, 'getMeta');
        getMetaStub.onFirstCall().resolves({ redboxOid: 'oid-1', metaMetadata: { type: 'parent' } });
        getMetaStub.onSecondCall().resolves({ redboxOid: 'child-1', metaMetadata: { type: 'child' } });
        collaborators.recordTypes.get.callsFake((_brand, recordTypeName) => of(recordTypeName === 'parent'
            ? {
                relatedTo: [{ recordType: 'child', foreignField: 'parentId', direction: 'inbound', cardinality: 'many' }],
            }
            : { relatedTo: [] }));
        const metaQuery = { meta: sandbox.stub().resolves([{ redboxOid: 'child-1', parentId: 'oid-1' }]) };
        Record.find.returns(metaQuery);
        const result = await service.getRelatedRecords('oid-1', { id: 'brand-1' });
        expect(Record.find.calledOnceWith({ 'metaMetadata.type': 'child', parentId: 'oid-1' })).to.be.true;
        expect(result.edges).to.deep.equal([
            {
                relationId: 'parent__child__parentId',
                label: undefined,
                sourceOid: 'child-1',
                targetOid: 'oid-1',
                targetRecordType: 'parent',
            },
        ]);
        expect(result.relatedObjects.parent).to.have.length(1);
        expect(result.relatedObjects.child).to.have.length(1);
        expect(metaQuery.meta.calledOnce).to.be.true;
    });
    it('keeps only the first deterministic match for one-cardinality relationships', async function () {
        const getMetaStub = sandbox.stub(service, 'getMeta');
        getMetaStub.onFirstCall().resolves({ redboxOid: 'oid-1', metaMetadata: { type: 'parent' } });
        getMetaStub.onSecondCall().resolves({ redboxOid: 'child-1', metaMetadata: { type: 'child' } });
        collaborators.recordTypes.get.callsFake((_brand, recordTypeName) => of(recordTypeName === 'parent'
            ? { relatedTo: [{ recordType: 'child', foreignField: 'parentId', cardinality: 'one' }] }
            : { relatedTo: [] }));
        const metaQuery = {
            meta: sandbox.stub().resolves([
                { redboxOid: 'child-2', parentId: 'oid-1' },
                { redboxOid: 'child-1', parentId: 'oid-1' },
            ]),
        };
        Record.find.returns(metaQuery);
        const result = await service.getRelatedRecords('oid-1', { id: 'brand-1' });
        expect(Record.find.calledOnceWith({ 'metaMetadata.type': 'child', parentId: 'oid-1' })).to.be.true;
        expect(result.edges).to.deep.equal([
            {
                relationId: 'parent__child__parentId',
                label: undefined,
                sourceOid: 'oid-1',
                targetOid: 'child-1',
                targetRecordType: 'child',
            },
        ]);
        expect(result.relatedObjects.child).to.deep.equal([{ redboxOid: 'child-1', parentId: 'oid-1' }]);
        expect(metaQuery.meta.calledOnce).to.be.true;
    });
    it('fails closed for tokenless legacy soft-delete calls', async function () {
        sandbox.stub(service, 'getMeta').resolves({ redboxOid: 'oid-1', revision: 4, metadata: {} });
        const response = await service.delete('oid-1', false);
        expect(response).to.include({
            applicationState: 'not-applied',
            nonApplicationReason: 'capability-unavailable',
        });
        expect(deletedRecordCollection.insertOne.notCalled).to.be.true;
        expect(Record.destroyOne.notCalled).to.be.true;
    });
    it('does not let legacy delete/restore paths ignore a supplied exact revision', async function () {
        const options = { precondition: { expectedRevision: 3, requireRevision: true } };
        const deletion = await service.delete('oid-1', false, options);
        const restoration = await service.restoreRecord('oid-1', options);
        expect(deletion).to.include({
            applicationState: 'not-applied',
            nonApplicationReason: 'capability-unavailable',
        });
        expect(restoration).to.include({
            applicationState: 'not-applied',
            nonApplicationReason: 'capability-unavailable',
        });
        expect(DeletedRecord.create.notCalled).to.equal(true);
        expect(deletedRecordCollection.insertOne.notCalled).to.equal(true);
        expect(Record.destroyOne.notCalled).to.equal(true);
        expect(Record.create.notCalled).to.equal(true);
    });
    it('fails closed for every tokenless legacy lifecycle mutation', async function () {
        const deleted = await service.delete('oid-lineage', false);
        const restored = await service.restoreRecord('oid-lineage');
        const purged = await service.destroyDeletedRecord('oid-lineage');
        for (const response of [deleted, restored, purged]) {
            expect(response).to.include({
                applicationState: 'not-applied',
                nonApplicationReason: 'capability-unavailable',
            });
        }
        expect(deletedRecordCollection.insertOne.notCalled).to.be.true;
        expect(recordCollection.insertOne.notCalled).to.be.true;
        expect(DeletedRecord.destroyOne.notCalled).to.be.true;
    });
    it('does not let the legacy permanent-delete entry point touch GridFS', async function () {
        sandbox.stub(service, 'listDatastreams').resolves([{ _id: 'file-1' }]);
        mockBucket.delete.callsFake((id, cb) => cb(null, {}));
        const response = await service.delete('oid-1', true);
        expect(response).to.include({
            applicationState: 'not-applied',
            nonApplicationReason: 'capability-unavailable',
        });
        expect(mockBucket.delete.notCalled).to.be.true;
    });
    it('does not dispatch legacy delete even when old persistence dependencies would fail', async function () {
        sandbox.stub(service, 'getMeta').resolves({ redboxOid: 'oid-1', metadata: {} });
        Record.destroyOne.rejects(new Error('delete failed'));
        const response = await service.delete('oid-1', false);
        expect(response).to.include({
            applicationState: 'not-applied',
            nonApplicationReason: 'capability-unavailable',
        });
        expect(Record.destroyOne.notCalled).to.be.true;
    });
    it('does not invoke legacy permanent-delete callbacks', async function () {
        sandbox.stub(service, 'listDatastreams').resolves([{ _id: 'file-1' }]);
        mockBucket.delete.callsFake((id, cb) => cb(new Error('gridfs failed')));
        const response = await service.delete('oid-1', true);
        expect(response.nonApplicationReason).to.equal('capability-unavailable');
        expect(mockBucket.delete.notCalled).to.be.true;
    });
    it('refuses direct notification persistence outside the authoritative service pipeline', async function () {
        const updateMetaStub = sandbox.stub(service, 'updateMeta');
        const record = { secret: 'must-not-be-logged-or-mutated' };
        owner.log.verbose.resetHistory();
        const result = await service.updateNotificationLog('oid-1', record, {
            name: 'notify',
            logName: 'notifications',
            flagName: 'status.sent',
            flagVal: true,
            forceRun: true,
            saveRecord: true,
        });
        expect(result.applicationState).to.equal('not-applied');
        expect(result.nonApplicationReason).to.equal('capability-unavailable');
        expect(updateMetaStub.notCalled).to.be.true;
        expect(record).to.deep.equal({ secret: 'must-not-be-logged-or-mutated' });
        expect(JSON.stringify(owner.log.verbose.args)).not.to.include('must-not-be-logged-or-mutated');
    });
    it('returns the record unchanged when a notification condition is not met', async function () {
        sandbox.stub(service, 'metTriggerCondition').returns('false');
        const record = { keep: true };
        const result = await service.updateNotificationLog('oid-1', record, {
            name: 'notify',
            triggerCondition: 'never',
        });
        expect(result).to.equal(record);
    });
    it('returns a typed non-application fact rather than dispatching an unsafe notification write', async function () {
        const updateMetaStub = sandbox.stub(service, 'updateMeta');
        const result = await service.updateNotificationLog('oid-1', {}, {
            name: 'notify',
            forceRun: true,
            saveRecord: true,
        });
        expect(result.applicationState).to.equal('not-applied');
        expect(updateMetaStub.notCalled).to.be.true;
    });
    it('does not route legacy restore through direct collection mutations', async function () {
        DeletedRecord.findOne.resolves({
            redboxOid: 'oid-1',
            revision: 8,
            deletedRecordMetadata: { _id: 'mongo-id', redboxOid: 'oid-1', title: 'Restored' },
        });
        const response = await service.restoreRecord('oid-1');
        expect(response).to.include({
            applicationState: 'not-applied',
            nonApplicationReason: 'capability-unavailable',
        });
        expect(recordCollection.insertOne.notCalled).to.be.true;
        expect(DeletedRecord.destroyOne.notCalled).to.be.true;
    });
    it('returns the metadata of a deleted record', async function () {
        DeletedRecord.findOne.resolves({
            redboxOid: 'oid-1',
            deletedRecordMetadata: { redboxOid: 'oid-1', metaMetadata: { brandId: 'brand-1' } },
        });
        const metadata = await service.getDeletedRecordMeta('oid-1');
        expect(DeletedRecord.findOne.calledWith({ redboxOid: 'oid-1' })).to.be.true;
        expect(metadata).to.deep.equal({ redboxOid: 'oid-1', revision: 0, metaMetadata: { brandId: 'brand-1' } });
    });
    it('returns null when no deleted record exists for the oid', async function () {
        DeletedRecord.findOne.resolves(null);
        expect(await service.getDeletedRecordMeta('oid-1')).to.equal(null);
    });
    it('rejects getDeletedRecordMeta for an empty oid', async function () {
        await expectRejects(() => service.getDeletedRecordMeta(''), 'refusing to search using an empty OID');
    });
    it('queries deleted records through the collection helper', async function () {
        const runStub = sandbox.stub(service, 'runDeletedRecordQuery').resolves({ items: ['x'], totalItems: 1 });
        const response = await service.getDeletedRecords('draft', ['rdmp'], 0, 10, 'user', [], { id: 'brand-1' });
        expect(response.items).to.deep.equal(['x']);
        expect(response.totalItems).to.equal(1);
        expect(runStub.calledOnce).to.be.true;
    });
    for (const method of ['getRecords', 'getDeletedRecords']) {
        for (const { sort, secondarySort, expected, expectedDeleted } of [
            {
                sort: undefined,
                expected: [
                    ['lastSaveDate', -1],
                    ['_id', 1],
                ],
                expectedDeleted: [
                    ['deletedRecordMetadata.lastSaveDate', -1],
                    ['_id', 1],
                ],
            },
            {
                sort: '',
                expected: [
                    ['lastSaveDate', -1],
                    ['_id', 1],
                ],
                expectedDeleted: [
                    ['deletedRecordMetadata.lastSaveDate', -1],
                    ['_id', 1],
                ],
            },
            {
                sort: 'metadata.title',
                expected: [
                    ['metadata.title', -1],
                    ['_id', 1],
                ],
                expectedDeleted: [
                    ['deletedRecordMetadata.metadata.title', -1],
                    ['_id', 1],
                ],
            },
            {
                sort: 'lastSaveDate:1',
                expected: [
                    ['lastSaveDate', 1],
                    ['_id', 1],
                ],
                expectedDeleted: [
                    ['deletedRecordMetadata.lastSaveDate', 1],
                    ['_id', 1],
                ],
            },
            {
                sort: '{"metadata.title":1,"lastSaveDate":-1}',
                expected: [
                    ['metadata.title', 1],
                    ['lastSaveDate', -1],
                    ['_id', 1],
                ],
                expectedDeleted: [
                    ['deletedRecordMetadata.metadata.title', 1],
                    ['deletedRecordMetadata.lastSaveDate', -1],
                    ['_id', 1],
                ],
            },
            {
                sort: '[["metadata.title",1],["lastSaveDate",-1]]',
                expected: [
                    ['metadata.title', 1],
                    ['lastSaveDate', -1],
                    ['_id', 1],
                ],
                expectedDeleted: [
                    ['deletedRecordMetadata.metadata.title', 1],
                    ['deletedRecordMetadata.lastSaveDate', -1],
                    ['_id', 1],
                ],
            },
            {
                sort: 'lastSaveDate:1',
                secondarySort: 'redboxOid:-1',
                expected: [
                    ['lastSaveDate', 1],
                    ['redboxOid', -1],
                    ['_id', 1],
                ],
                expectedDeleted: [
                    ['deletedRecordMetadata.lastSaveDate', 1],
                    ['redboxOid', -1],
                    ['_id', 1],
                ],
            },
            { sort: '{"_id":-1}', expected: [['_id', -1]] },
            {
                sort: 'lastSaveDate:1',
                secondarySort: '_id:-1',
                expected: [
                    ['lastSaveDate', 1],
                    ['_id', -1],
                ],
                expectedDeleted: [
                    ['deletedRecordMetadata.lastSaveDate', 1],
                    ['_id', -1],
                ],
            },
            { sort: '{}', expected: [['_id', 1]] },
            { sort: '[]', expected: [['_id', 1]] },
            {
                sort: '{"metadata.title":"ASC","lastSaveDate":"descending"}',
                expected: [
                    ['metadata.title', 1],
                    ['lastSaveDate', -1],
                    ['_id', 1],
                ],
                expectedDeleted: [
                    ['deletedRecordMetadata.metadata.title', 1],
                    ['deletedRecordMetadata.lastSaveDate', -1],
                    ['_id', 1],
                ],
            },
            {
                sort: '[["lastSaveDate","-1"],["redboxOid","1"]]',
                expected: [
                    ['lastSaveDate', -1],
                    ['redboxOid', 1],
                    ['_id', 1],
                ],
                expectedDeleted: [
                    ['deletedRecordMetadata.lastSaveDate', -1],
                    ['redboxOid', 1],
                    ['_id', 1],
                ],
            },
            {
                sort: 'lastSaveDate:ascending',
                secondarySort: 'redboxOid:desc',
                expected: [
                    ['lastSaveDate', 1],
                    ['redboxOid', -1],
                    ['_id', 1],
                ],
                expectedDeleted: [
                    ['deletedRecordMetadata.lastSaveDate', 1],
                    ['redboxOid', -1],
                    ['_id', 1],
                ],
            },
            {
                sort: '{"score":{"$meta":"textScore"}}',
                expected: [
                    ['score', { $meta: 'textScore' }],
                    ['_id', 1],
                ],
                expectedDeleted: [
                    ['deletedRecordMetadata.score', { $meta: 'textScore' }],
                    ['_id', 1],
                ],
            },
        ]) {
            it(`${method} keeps requested sort precedence and breaks ties for ${sort}, ${secondarySort}`, async function () {
                const queryMethod = method === 'getRecords' ? 'runRecordQuery' : 'runDeletedRecordQuery';
                const runStub = sandbox.stub(service, queryMethod).resolves({ items: [], totalItems: 0 });
                await service[method]('draft', ['rdmp'], 20, 20, 'user', [], { id: 'brand-1' }, undefined, undefined, sort, undefined, undefined, undefined, secondarySort);
                const options = runStub.firstCall.args[2];
                expect(options).to.include({ skip: 20, limit: 20 });
                expect(Object.entries(options.sort)).to.deep.equal(method === 'getDeletedRecords' ? (expectedDeleted ?? expected) : expected);
            });
        }
        for (const sort of [
            'null',
            'true',
            'false',
            '1',
            '"lastSaveDate"',
            '[null]',
            '[1]',
            '[{}]',
            '["lastSaveDate"]',
            '[[null,1]]',
            '[["lastSaveDate"]]',
            '[["lastSaveDate",1,2]]',
            '[["",1]]',
        ]) {
            it(`${method} rejects invalid JSON sort ${sort} as a client validation error`, async function () {
                const queryMethod = method === 'getRecords' ? 'runRecordQuery' : 'runDeletedRecordQuery';
                const runStub = sandbox.stub(service, queryMethod);
                let failure;
                try {
                    await service[method]('draft', ['rdmp'], 0, 20, 'user', [], { id: 'brand-1' }, undefined, undefined, sort);
                }
                catch (error) {
                    failure = error;
                }
                expect(failure).to.have.property('name', 'RBValidationError');
                expect(failure).to.have.nested.property('displayErrors[0].status', '400');
                expect(runStub.notCalled).to.be.true;
            });
        }
        const invalidDirections = [null, true, false, {}, [], [1], 'up', '', 0, 2, { $meta: 1 }];
        const invalidSorts = invalidDirections.flatMap(direction => [
            { sort: JSON.stringify({ lastSaveDate: direction }), secondarySort: undefined },
            { sort: JSON.stringify([['lastSaveDate', direction]]), secondarySort: undefined },
        ]);
        invalidSorts.push(...[
            'lastSaveDate:up',
            'lastSaveDate:0',
            'lastSaveDate:',
            'lastSaveDate:NaN',
            ':asc',
            'field:desc:extra',
            'field:asc:extra',
        ].flatMap(sort => [
            { sort, secondarySort: undefined },
            { sort: 'lastSaveDate:-1', secondarySort: sort },
        ]));
        invalidSorts.push({ sort: 'lastSaveDate:-1', secondarySort: 'field' });
        for (const { sort, secondarySort } of invalidSorts) {
            it(`${method} rejects invalid sort syntax or directions in ${sort}, ${secondarySort}`, async function () {
                const queryMethod = method === 'getRecords' ? 'runRecordQuery' : 'runDeletedRecordQuery';
                const runStub = sandbox.stub(service, queryMethod);
                let failure;
                try {
                    await service[method]('draft', ['rdmp'], 0, 20, 'user', [], { id: 'brand-1' }, undefined, undefined, sort, undefined, undefined, undefined, secondarySort);
                }
                catch (error) {
                    failure = error;
                }
                expect(failure).to.have.property('name', 'RBValidationError');
                expect(failure).to.have.nested.property('displayErrors[0].status', '400');
                expect(runStub.notCalled).to.be.true;
            });
        }
    }
    for (const [field, storedField] of [
        ['title', 'deletedRecordMetadata.metadata.title'],
        ['dateCreatedDisplay', 'deletedRecordMetadata.dateCreated'],
        ['dateModifiedDisplay', 'deletedRecordMetadata.lastSaveDate'],
        ['dateDeletedDisplay', 'dateDeleted'],
    ]) {
        for (const direction of [1, -1]) {
            it(`sorts the deleted-record ${field} column in direction ${direction}`, async function () {
                const runStub = sandbox.stub(service, 'runDeletedRecordQuery').resolves({ items: [], totalItems: 0 });
                await service.getDeletedRecords(undefined, undefined, 0, 20, 'user', [], { id: 'brand-1' }, undefined, undefined, `${field}:${direction}`);
                expect(Object.entries(runStub.firstCall.args[2].sort)).to.deep.equal([
                    [storedField, direction],
                    ['_id', 1],
                ]);
            });
        }
    }
    it('maps deleted-record aliases in JSON and secondary sorts', async function () {
        const runStub = sandbox.stub(service, 'runDeletedRecordQuery').resolves({ items: [], totalItems: 0 });
        await service.getDeletedRecords(undefined, undefined, 0, 20, 'user', [], { id: 'brand-1' }, undefined, undefined, '{"title":1}', undefined, undefined, undefined, 'dateDeletedDisplay:-1');
        expect(Object.entries(runStub.firstCall.args[2].sort)).to.deep.equal([
            ['deletedRecordMetadata.metadata.title', 1],
            ['dateDeleted', -1],
            ['_id', 1],
        ]);
    });
    it('keeps deleted-record fields and already qualified record fields at their requested paths', async function () {
        const runStub = sandbox.stub(service, 'runDeletedRecordQuery').resolves({ items: [], totalItems: 0 });
        await service.getDeletedRecords('draft', ['rdmp'], 0, 20, 'user', [], { id: 'brand-1' }, undefined, undefined, '{"dateDeleted":-1,"redboxOid":1,"deletedRecordMetadata.dateCreated":1,"_id":-1}', undefined, undefined, undefined, 'metadata.title:1');
        expect(Object.entries(runStub.firstCall.args[2].sort)).to.deep.equal([
            ['dateDeleted', -1],
            ['redboxOid', 1],
            ['deletedRecordMetadata.dateCreated', 1],
            ['_id', -1],
            ['deletedRecordMetadata.metadata.title', 1],
        ]);
    });
    it('builds deleted-record queries for equal filters and sort fallbacks', async function () {
        const runStub = sandbox.stub(service, 'runDeletedRecordQuery').resolves({ items: [], totalItems: 0 });
        await service.getDeletedRecords('draft', ['rdmp'], 5, 10, 'user', [{ name: 'Admin', branding: 'brand-1' }], { id: 'brand-1' }, undefined, ['package-a'], 'lastSaveDate:1', ['metadata.title'], 'Exact title', 'equal', 'redboxOid:-1');
        const query = runStub.firstCall.args[1];
        const options = runStub.firstCall.args[2];
        expect(query['deletedRecordMetadata.workflow.stage']).to.equal('draft');
        expect(query.$and.some((entry) => entry['metadata.title'] === 'Exact title')).to.equal(true);
        expect(options.sort['deletedRecordMetadata.lastSaveDate']).to.equal(1);
        expect(options.sort.redboxOid).to.equal(-1);
    });
    it('queries records with escaped regex filters', async function () {
        const runStub = sandbox.stub(service, 'runRecordQuery').resolves({ items: ['x'], totalItems: 1 });
        const response = await service.getRecords('draft', 'rdmp', 0, 10, 'user', [{ name: 'Admin', branding: 'brand-1' }], { id: 'brand-1' }, undefined, undefined, undefined, ['metadata.title'], 'a+b', 'regex');
        expect(response.items).to.deep.equal(['x']);
        const query = runStub.firstCall.args[1];
        expect(`${query.$and[1]['metadata.title']}`).to.include('a\\+b');
        expect(query['metaMetadata.brandId']).to.equal('brand-1');
    });
    it('builds record queries for array filters, package types, workflow, and equal matching', async function () {
        const runStub = sandbox.stub(service, 'runRecordQuery').resolves({ items: [], totalItems: 0 });
        await service.getRecords('review', ['rdmp', 'publication'], 2, 20, 'user', [{ name: 'Admin', branding: 'brand-1' }], { id: 'brand-1' }, undefined, ['package-a', 'package-b'], 'lastSaveDate:1', ['metadata.title'], 'Exact title', 'equal', 'redboxOid:-1');
        const query = runStub.firstCall.args[1];
        const options = runStub.firstCall.args[2];
        expect(query.$or).to.have.length(2);
        expect(query['metaMetadata.packageType'].$or).to.have.length(2);
        expect(query['workflow.stage']).to.equal('review');
        expect(query.$and[1]['metadata.title']).to.equal('Exact title');
        expect(query['metaMetadata.brandId']).to.equal('brand-1');
        expect(options.sort.lastSaveDate).to.equal(1);
        expect(options.sort.redboxOid).to.equal(-1);
    });
    it('applies single-item record and package type filters', async function () {
        const runStub = sandbox.stub(service, 'runRecordQuery').resolves({ items: [], totalItems: 0 });
        await service.getRecords('', ['rdmp'], 0, 5, 'user', [], { id: 'brand-1' }, undefined, ['package-a']);
        const query = runStub.firstCall.args[1];
        expect(query['metaMetadata.type']).to.equal('rdmp');
        expect(query['metaMetadata.packageType']).to.equal('package-a');
    });
    it('runs record and deleted-record collection helpers directly', async function () {
        service.recordCol = {
            list: sandbox.stub().resolves(['record']),
            count: sandbox.stub().resolves(1),
        };
        service.deletedRecordCol = {
            list: sandbox.stub().resolves(['deleted']),
            count: sandbox.stub().resolves(2),
        };
        const records = await service.runRecordQuery('record', { redboxOid: '1' }, { limit: 1 });
        const deleted = await service.runDeletedRecordQuery('deletedrecord', { redboxOid: '2' }, { limit: 1 });
        expect(records).to.deep.equal({ items: ['record'], totalItems: 1 });
        expect(deleted).to.deep.equal({ items: ['deleted'], totalItems: 2 });
    });
    // Paged find stub that serves the same batch to every export pass: returns the batch on the
    // first page (skip 0) and an empty terminating batch afterwards. fetchAllRecords resets skip to
    // 0 on each pass, so both the field-collection pass and the CSV pass receive identical data.
    const pagedList = (batch) => sandbox.stub().callsFake(async (_query, opts) => ((opts.skip ?? 0) === 0 ? batch : []));
    const pagedListPages = (pagesBySkip) => sandbox.stub().callsFake(async (_query, opts) => pagesBySkip[opts.skip ?? 0] ?? []);
    it('exports plans as UTF-8 BOM csv using streamed records', async function () {
        service.recordCol = { list: pagedList([{ redboxOid: '1', metadata: { title: 'Waldenström' } }]) };
        const exportStream = service.exportAllPlans('user', [], { id: 'brand-1' }, 'csv', null, null, 'rdmp');
        const chunks = [];
        for await (const chunk of exportStream) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const outputBuffer = Buffer.concat(chunks);
        expect([...outputBuffer.subarray(0, 3)]).to.deep.equal([0xef, 0xbb, 0xbf]);
        const output = outputBuffer.toString('utf8');
        expect(output).to.include('redboxOid');
        expect(output).to.include('Waldenström');
        // Two streamed passes over Mongo (column collection + CSV), each paging once for data and once
        // for the empty terminating batch.
        expect(service.recordCol.list.callCount).to.equal(4);
        for (const call of service.recordCol.list.getCalls()) {
            expect(Object.entries(call.args[1].sort)).to.deep.equal([
                ['lastSaveDate', -1],
                ['_id', 1],
            ]);
        }
    });
    it('sanitizes formula-prefixed values after nested records are flattened', async function () {
        service.recordCol = {
            list: pagedList([
                {
                    redboxOid: '1',
                    metadata: {
                        title: '=HYPERLINK("https://example.invalid")',
                        contributors: [{ name: '+malicious' }],
                    },
                },
            ]),
        };
        const exportStream = service.exportAllPlans('user', [], { id: 'brand-1' }, 'csv', null, null, 'rdmp');
        const chunks = [];
        for await (const chunk of exportStream) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const output = Buffer.concat(chunks).toString('utf8');
        expect(output).to.include(`'=HYPERLINK`);
        expect(output).to.include(`'+malicious`);
        expect(output).to.not.include(`,"=HYPERLINK`);
    });
    it('includes csv columns from later result pages that the first record lacks', async function () {
        service.recordCol = {
            list: pagedListPages({
                0: [
                    { redboxOid: '1', metadata: { title: 'One' } },
                    { redboxOid: '2', metadata: { title: 'Two' } },
                ],
                2: [{ redboxOid: '3', metadata: { title: 'Three', extraField: 'present' } }],
            }),
        };
        const exportStream = service.exportAllPlans('user', [], { id: 'brand-1' }, 'csv', null, null, 'rdmp');
        const chunks = [];
        for await (const chunk of exportStream) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const outputBuffer = Buffer.concat(chunks);
        expect([...outputBuffer.subarray(0, 3)]).to.deep.equal([0xef, 0xbb, 0xbf]);
        const output = outputBuffer.toString('utf8');
        // Header is the union of every paged record's flattened keys, so the second-page column survives.
        expect(output).to.include('metadata.extraField');
        expect(output).to.include('present');
        expect(output).to.include('"1"');
        expect(output).to.include('"3"');
        // Two export passes, each reading skip 0, skip 2, then the empty terminating page at skip 4.
        expect(service.recordCol.list.callCount).to.equal(6);
    });
    it('produces an empty csv and skips the second pass when there are no records', async function () {
        service.recordCol = { list: pagedList([]) };
        const exportStream = service.exportAllPlans('user', [], { id: 'brand-1' }, 'csv', null, null, 'rdmp');
        const chunks = [];
        for await (const chunk of exportStream) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        // No matching records means no columns to derive a header from, so the stream ends cleanly as a
        // zero-byte file. A BOM on its own is displayed as visible mojibake by some versions of Excel.
        const outputBuffer = Buffer.concat(chunks);
        expect(outputBuffer).to.have.length(0);
        // Only the field-collection pass runs (single page, immediately empty); the CSV pass is skipped.
        expect(service.recordCol.list.callCount).to.equal(1);
    });
    it('stops collecting csv fields once the export has been cancelled', async function () {
        // Each page holds one record; cancellation is signalled after the first record is seen.
        const listStub = sandbox.stub();
        listStub.onFirstCall().resolves([{ redboxOid: '1', metadata: { title: 'One' } }]);
        listStub.onSecondCall().resolves([{ redboxOid: '2', metadata: { extraField: 'present' } }]);
        // A third page is never requested; if it were, this unstubbed call would throw and fail the test.
        service.recordCol = { list: listStub };
        let scanned = 0;
        const isCancelled = () => scanned++ >= 1;
        const fields = await service.collectCsvFields({}, { limit: 1 }, isCancelled);
        // The loop bails out before the second record's columns are collected, so the scan stops short
        // instead of reading every matching record.
        expect(fields).to.include('redboxOid');
        expect(fields).to.not.include('metadata.extraField');
        expect(listStub.callCount).to.equal(2);
    });
    it('errors the export stream when the csv query fails', async function () {
        service.recordCol = {
            list: sandbox.stub().rejects(new Error('mongo query failed')),
        };
        const exportStream = service.exportAllPlans('user', [], { id: 'brand-1' }, 'csv', null, null, 'rdmp');
        await expectRejects(async () => {
            for await (const _chunk of exportStream) {
                // drain
            }
        }, 'mongo query failed');
    });
    it('exports plans as json and iterates over multiple record pages', async function () {
        const listStub = sandbox.stub();
        listStub.onFirstCall().resolves([{ redboxOid: '1' }]);
        listStub.onSecondCall().resolves([{ redboxOid: '2' }]);
        listStub.onThirdCall().resolves([]);
        service.recordCol = { list: listStub };
        const exportStream = service.exportAllPlans('user', [{ name: 'Admin', branding: 'brand-1' }], { id: 'brand-1' }, 'json', '2025-01-10', '2025-01-01', 'rdmp');
        const chunks = [];
        for await (const chunk of exportStream) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const outputBuffer = Buffer.concat(chunks);
        expect([...outputBuffer.subarray(0, 3)]).to.not.deep.equal([0xef, 0xbb, 0xbf]);
        const output = outputBuffer.toString('utf8');
        expect(output).to.include('"redboxOid":"1"');
        expect(output).to.include('"redboxOid":"2"');
        expect(listStub.callCount).to.equal(3);
        for (const call of listStub.getCalls()) {
            expect(Object.entries(call.args[1].sort)).to.deep.equal([
                ['lastSaveDate', -1],
                ['_id', 1],
            ]);
        }
    });
    it('filters role names by brand', function () {
        const roleNames = service.getRoleNames([
            { name: 'Admin', branding: 'brand-1' },
            { name: 'Guest', branding: 'brand-2' },
        ], { id: 'brand-1' });
        expect(roleNames).to.deep.equal(['Admin']);
    });
    it('aggregates success and failure messages when adding multiple datastreams', async function () {
        sandbox.stub(service, 'addDatastream').onFirstCall().resolves(undefined).onSecondCall().rejects(new Error('nope'));
        const response = await service.addDatastreams('oid-1', [{ fileId: '1' }, { fileId: '2' }]);
        expect(response.success).to.equal(false);
        expect(response.message).to.include('Successfully uploaded');
        expect(response.message).to.include('Failed to upload');
    });
    it('adds a datastream using the default staging disk when one is not supplied', async function () {
        const readable = Readable.from(['hello']);
        const stagingDisk = { getStream: sandbox.stub().resolves(readable) };
        collaborators.disks.stagingDisk.returns(stagingDisk);
        const chunks = [];
        const bucketStream = new Writable({
            write(chunk, _encoding, callback) {
                chunks.push(Buffer.from(chunk));
                callback();
            },
        });
        bucketStream.chunkSizeBytes = 255 * 1024;
        bucketStream.gridFSFile = { _id: 'grid-file' };
        mockBucket.openUploadStream.returns(bucketStream);
        await service.addDatastream('oid-1', { fileId: 'file-1', metadata: { name: 'doc' } });
        expect(Buffer.concat(chunks).toString()).to.equal('hello');
        expect(stagingDisk.getStream.calledOnceWith('file-1')).to.be.true;
        expect(mockBucket.openUploadStream.calledOnceWith('oid-1/file-1', { metadata: { name: 'doc', redboxOid: 'oid-1' } })).to.be.true;
    });
    it('uses a named disk and computes attachment add/remove requests in updateDatastream', async function () {
        const disk = { getStream: sandbox.stub() };
        collaborators.disks.disk.returns(disk);
        const addAndRemoveStub = sandbox.stub(service, 'addAndRemoveDatastreams').resolves({ ok: true });
        collaborators.forms.getFormByName.returns(of({ configuration: { attachmentFields: ['files'] } }));
        const result = await firstValueFrom(service.updateDatastream('oid-1', {
            metaMetadata: { form: 'rdmp', brandId: 'brand-1' },
            metadata: { files: [{ fileId: 'old', type: 'attachment' }] },
        }, {
            files: [{ fileId: 'new', type: 'attachment' }],
        }, 'staging', []));
        expect(collaborators.disks.disk.calledOnceWith('staging')).to.be.true;
        expect(collaborators.forms.getFormByName.calledOnceWith('rdmp', true, 'brand-1')).to.be.true;
        await Promise.all(result);
        expect(addAndRemoveStub.calledOnce).to.be.true;
        expect(addAndRemoveStub.firstCall.args[1][0].fileId).to.equal('new');
        expect(addAndRemoveStub.firstCall.args[2][0].fileId).to.equal('old');
    });
    it('returns a dummy request when updateDatastream finds no attachment fields', async function () {
        collaborators.forms.getFormByName.returns(of({ attachmentFields: [] }));
        const disk = { getStream: sandbox.stub() };
        const result = await firstValueFrom(service.updateDatastream('oid-1', { metaMetadata: { form: 'rdmp' }, metadata: {} }, {}, disk, []));
        expect(result).to.have.length(1);
        expect(await result[0]).to.deep.equal({ request: 'dummy' });
    });
    it('requires a staging disk for addAndRemoveDatastreams', async function () {
        await expectRejects(() => service.addAndRemoveDatastreams('oid-1', [], [], undefined), 'requires a staging disk');
    });
    it('adds and removes datastreams when a staging disk is provided', async function () {
        const addStub = sandbox.stub(service, 'addDatastreamInternal').resolves(undefined);
        const removeStub = sandbox.stub(service, 'removeDatastreamInternal').resolves(undefined);
        await service.addAndRemoveDatastreams('oid-1', [{ fileId: 'new' }], [{ fileId: 'old' }], {
            getStream: sandbox.stub(),
        });
        expect(addStub.calledOnce).to.be.true;
        expect(removeStub.calledOnce).to.be.true;
    });
    it('removes a datastream when GridFS finds the file', async function () {
        sandbox.stub(service, 'getFileWithName').returns({
            toArray: sandbox.stub().resolves([{ _id: 'grid-file' }]),
        });
        mockBucket.delete.callsFake((id, cb) => cb(null, {}));
        await service.removeDatastream('oid-1', { fileId: 'file-1' });
        expect(mockBucket.delete.calledOnceWith('grid-file')).to.be.true;
    });
    it('logs and continues when removeDatastream cannot find the file', async function () {
        sandbox.stub(service, 'getFileWithName').returns({
            toArray: sandbox.stub().resolves([]),
        });
        await service.removeDatastream('oid-1', { fileId: 'missing' });
        expect(owner.log.verbose.called).to.be.true;
    });
    it('logs delete callback errors when removing a datastream', async function () {
        sandbox.stub(service, 'getFileWithName').returns({
            toArray: sandbox.stub().resolves([{ _id: 'grid-file' }]),
        });
        mockBucket.delete.callsFake((id, cb) => cb(new Error('delete failed')));
        await service.removeDatastream('oid-1', { fileId: 'file-1' });
        expect(owner.log.error.called).to.be.true;
    });
    it('refuses foreign cancelled staging rather than trusting the journal file id', async function () {
        const disk = {
            exists: sandbox.stub().resolves(true),
            get: sandbox.stub().resolves(JSON.stringify({ id: 'file-1', size: 9, offset: 3,
                metadata: { redboxActor: 'other-actor', redboxBrand: 'other-brand', redboxRecord: 'other-record' } })),
            delete: sandbox.stub().resolves(), deleteAll: sandbox.stub().resolves(),
        };
        collaborators.disks.stagingDisk.returns(disk);
        await expectRejects(() => service.removeStagedDatastream('file-1', { oid: 'record', actorId: 'actor', brandId: 'brand' }), 'Staged attachment ownership does not match the actor, brand and record');
        expect(disk.delete.called).to.equal(false);
        expect(disk.deleteAll.called).to.equal(false);
    });
    it('rejects path-shaped staging cleanup identities before accessing storage', async function () {
        await expectRejects(() => service.removeStagedDatastream('../../outside-staging'), 'Invalid staged attachment identity.');
        expect(collaborators.disks.stagingDisk.notCalled).to.be.true;
    });
    it('throws a translated error when a datastream is missing', async function () {
        sandbox.stub(service, 'getFileWithName').returns({
            toArray: sandbox.stub().resolves([]),
        });
        await expectRejects(() => service.getDatastream('oid-1', 'file-1'), 'missing attachment');
    });
    it('returns an attachment stream when a datastream exists', async function () {
        sandbox.stub(service, 'getFileWithName').returns({
            toArray: sandbox.stub().resolves([{ _id: 'grid-file' }]),
        });
        const result = await service.getDatastream('oid-1', 'file-1');
        expect(result.readstream).to.equal(mockBucket.openDownloadStreamByName.firstCall.returnValue);
    });
    it('lists datastreams by oid and optional file id', async function () {
        mockBucket.find.returns({ toArray: sandbox.stub().resolves([{ filename: 'oid-1/file-1' }]) });
        const byOid = await service.listDatastreams('oid-1', null);
        const byFile = await service.listDatastreams('oid-1', 'file-1');
        expect(byOid).to.have.length(1);
        expect(mockBucket.find.firstCall.args[0]).to.deep.equal({ 'metadata.redboxOid': 'oid-1' });
        expect(mockBucket.find.secondCall.args[0]).to.deep.equal({ filename: 'oid-1/file-1' });
        expect(byFile).to.have.length(1);
    });
    it('validates fileRoot in updateDatastream', function () {
        expect(() => service.updateDatastream('oid-1', { metaMetadata: {}, metadata: {} }, {}, null, [])).to.throw('requires fileRoot');
    });
    it('rejects when streamFileToBucket emits an error', async function () {
        const readable = new PassThrough();
        const uploadStream = new PassThrough();
        uploadStream.gridFSFile = { _id: 'grid-file' };
        mockBucket.openUploadStream.returns(uploadStream);
        const promise = service.streamFileToBucket(readable, 'oid-1/file-1', { redboxOid: 'oid-1' });
        uploadStream.emit('error', new Error('upload failed'));
        await expectRejects(() => promise, 'upload failed');
    });
    it('sanitizes record audits before saving', async function () {
        const response = await service.createRecordAudit({
            redboxOid: 'oid-1',
            action: 'save',
            user: new Date(),
            record: { safe: true },
        });
        expect(response.success).to.equal(true);
        expect(RecordAudit.create.calledOnceWithMatch({ redboxOid: 'oid-1', action: 'save', record: { safe: true } })).to.be
            .true;
    });
    it('preserves event time when the queue persists an audit later', async function () {
        const occurredAt = '2026-03-01T12:00:00Z';
        await service.createRecordAudit({ redboxOid: 'oid-1', action: 'updated', occurredAt, record: {} });
        expect(RecordAudit.create.firstCall.args[0].occurredAt).to.equal(occurredAt);
    });
    it('drops unserializable audit values and handles record-audit persistence failures', async function () {
        const circular = {};
        circular.self = circular;
        RecordAudit.create.rejects(new Error('audit failed'));
        const response = await service.createRecordAudit({
            redboxOid: 'oid-1',
            action: 'save',
            user: circular,
            record: undefined,
        });
        expect(response.success).to.equal(false);
        expect(response.message).to.equal('Audit append has an unknown outcome. Reconcile before retrying.');
        expect(RecordAudit.create.calledOnceWithMatch({ redboxOid: 'oid-1', action: 'save' })).to.be.true;
    });
    it('persists only the bounded execution-summary audit whitelist', async function () {
        const actions = Array.from({ length: 101 }, (_, index) => ({
            actionId: `hook-${index}`,
            mode: 'onCreate',
            phase: 'post',
            status: 'dispatched',
            attempts: 0,
            durationMs: 0,
            secret: 'must-not-persist',
        }));
        await service.createRecordAudit({
            redboxOid: 'oid-1',
            action: 'save',
            user: undefined,
            record: { safe: true },
            executionSummary: {
                schemaVersion: 1,
                executionId: 'execution-1',
                trigger: 'record-hook',
                operation: 'create',
                partial: false,
                durationMs: 4,
                totalActions: 101,
                counts: { dispatched: 101 },
                actions,
                truncated: true,
                detachedFinalization: 'grace-expired',
                detachedPending: 1,
                unsafe: 'must-not-persist',
            },
        });
        const saved = RecordAudit.create.firstCall.args[0].executionSummary;
        expect(saved.actions).to.have.length(100);
        expect(saved.totalActions).to.equal(101);
        expect(saved.truncated).to.equal(true);
        expect(saved.detachedFinalization).to.equal('grace-expired');
        expect(saved.detachedPending).to.equal(1);
        expect(saved.unsafe).to.equal(undefined);
        expect(saved.actions[0].secret).to.equal(undefined);
    });
    it('scopes record audit reads and validates an empty OID', async () => {
        const all = sandbox.stub().returns({ toArray: async () => [] });
        const where = sandbox.stub().returns({ all });
        RecordAudit.where = where;
        const from = new Date('2025-01-01T00:00:00Z');
        await service.getRecordAudit({ oid: 'oid-1', dateFrom: from });
        expect(where.firstCall.args[0]).to.deep.equal(require('@researchdatabox/redbox-core').prismaModelFilter({
            redboxOid: 'oid-1',
            createdAt: { $gte: from.toISOString() },
        }));
        await expectRejects(() => service.getRecordAudit({ oid: '' }), 'require an OID');
    });
    it('sanitizes integration audits before saving', async function () {
        const response = await service.createIntegrationAudit({
            redboxOid: 'oid-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'started',
            traceId: 'trace-1',
            spanId: 'span-1',
            startedAt: '2025-01-01T00:00:00.000Z',
            requestSummary: new Date(),
            responseSummary: { safe: true },
        });
        expect(response.success).to.equal(true);
        expect(IntegrationAudit.create.calledOnce).to.be.true;
        expect(IntegrationAudit.create.firstCall.args[0].constructor).to.equal(Object);
        expect(IntegrationAudit.create.firstCall.args[0]).to.include({
            redboxOid: 'oid-1',
            integrationName: 'figshare',
            integrationAction: 'syncRecordWithFigshare',
            status: 'started',
        });
        expect(IntegrationAudit.create.firstCall.args[0].requestSummary).to.equal(null);
    });
    it('scopes and pages integration audit reads with ISO bounds', async () => {
        const query = {
            orderBy: sandbox.stub().returnsThis(),
            offset: sandbox.stub().returnsThis(),
            limit: sandbox.stub().returnsThis(),
            all: () => ({ toArray: async () => [] }),
        };
        const where = sandbox.stub().returns(query);
        IntegrationAudit.where = where;
        const from = new Date('2025-01-01T00:00:00Z');
        await service.getIntegrationAudit({ oid: 'oid-1', status: 'failed', dateFrom: from, page: 2, pageSize: 5 });
        expect(where.firstCall.args[0]).to.deep.equal(require('@researchdatabox/redbox-core').prismaModelFilter({
            redboxOid: 'oid-1',
            status: 'failed',
            startedAt: { $gte: from.toISOString() },
        }));
        expect(query.offset.calledOnceWith(5)).to.equal(true);
        expect(query.limit.calledOnceWith(5)).to.equal(true);
    });
    it('uses the same scoped count predicate without a payload read', async () => {
        const match = sandbox.stub().returns({ count: () => ({ build: () => ({}) }) });
        const client = {
            query: { from: sandbox.stub().returns({ match }) },
            runtime: async () => ({ query: () => ({ toArray: async () => [{ total: 4 }] }) }),
        };
        service.requireClient = () => client;
        expect(await service.countIntegrationAudit({ oid: 'oid-1', status: 'failed' })).to.equal(4);
        expect(match.firstCall.args[0]).to.deep.equal(require('@researchdatabox/redbox-core').prismaModelFilter({ redboxOid: 'oid-1', status: 'failed' }));
    });
    for (const [method, modelName] of [
        ['createRecordAudit', 'RecordAudit'],
        ['createIntegrationAudit', 'IntegrationAudit'],
    ]) {
        it(`bounds ${method} native failures in responses and logs`, async function () {
            const failure = Object.assign(new Error('private-native-audit'), {
                code: 121,
                errInfo: { document: 'private-native-audit-document' },
                cause: new Error('private-native-audit-credentials'),
            });
            ({ RecordAudit, IntegrationAudit })[modelName].create.rejects(failure);
            const response = await service[method]({ redboxOid: 'audit-oid', action: 'save' });
            expect(response.success).to.equal(false);
            expect(response.message).to.include('unknown outcome');
            expect(inspect({ response, logs: owner.log.error.args }, { depth: 10 })).not.to.include('private-native-audit');
            expect(inspect(response)).not.to.include('private-native-audit');
        });
    }
    for (const method of ['getRecords', 'getDeletedRecords']) {
        it(`preserves invalid sort validation through the deployed ${method} guard`, async () => {
            const runtime = require('@researchdatabox/redbox-core');
            const { guardPrismaStorage } = require('../../src/persistence/PrismaStorage');
            await runtime.initializePersistence(owner);
            const queryMethod = method === 'getRecords' ? 'runRecordQuery' : 'runDeletedRecordQuery';
            const run = sandbox.stub(service, queryMethod);
            const guarded = guardPrismaStorage(owner, service);
            try {
                const failure = await guarded[method]('draft', ['rdmp'], 0, 20, 'user', [], { id: 'brand-1' }, undefined, undefined, 'title:sideways').then(() => undefined, (error) => error);
                expect(failure).to.be.instanceOf(runtime.RBValidationError);
                expect(failure).to.have.property('message', 'Invalid record sort direction');
                expect(failure).to.have.nested.property('displayErrors[0].status', '400');
                expect(run.notCalled).to.equal(true);
            }
            finally {
                await runtime.cleanupPersistence(owner);
            }
        });
    }
    it('bounds audit read errors at the deployed storage boundary', async () => {
        const { PersistenceError } = require('@researchdatabox/redbox-core');
        const { guardPrismaStorage } = require('../../src/persistence/PrismaStorage');
        const runtime = require('@researchdatabox/redbox-core');
        await runtime.initializePersistence(owner);
        const guarded = guardPrismaStorage(owner, service);
        RecordAudit.where = () => {
            throw new Error('private-audit-read');
        };
        IntegrationAudit.where = RecordAudit.where;
        service.countIntegrationAudit = async () => {
            throw new Error('private-audit-read');
        };
        for (const method of ['getRecordAudit', 'getIntegrationAudit']) {
            const rejection = await guarded[method]({ oid: 'private-query-oid' }).then(() => undefined, (error) => error);
            expect(rejection).to.be.instanceOf(PersistenceError).with.property('code', 'storage-read');
            expect(inspect(rejection, { depth: 10 })).not.to.include('private-');
        }
        await runtime.cleanupPersistence(owner);
    });
    it('fails closed for empty and populated legacy restore requests', async function () {
        const empty = await service.restoreRecord('');
        DeletedRecord.findOne.resolves({ deletedRecordMetadata: null });
        const response = await service.restoreRecord('oid-1');
        expect(empty.nonApplicationReason).to.equal('capability-unavailable');
        expect(response.nonApplicationReason).to.equal('capability-unavailable');
        expect(DeletedRecord.findOne.notCalled).to.be.true;
    });
    it('loads deleted record metadata by oid', async function () {
        const metadata = { redboxOid: 'oid-1', metaMetadata: { brandId: 'brand-1' } };
        await expectRejects(() => service.getDeletedRecordMeta(''), 'refusing to search using an empty OID');
        DeletedRecord.findOne.resolves(null);
        expect(await service.getDeletedRecordMeta('missing')).to.equal(null);
        DeletedRecord.findOne.resolves({ deletedRecordMetadata: metadata });
        expect(await service.getDeletedRecordMeta('oid-1')).to.deep.equal({ ...metadata, revision: 0 });
        expect(DeletedRecord.findOne.lastCall.args[0]).to.deep.equal({ redboxOid: 'oid-1' });
    });
    it('fails closed for empty and populated legacy tombstone destruction', async function () {
        const empty = await service.destroyDeletedRecord('');
        DeletedRecord.destroyOne.rejects(new Error('destroy failed'));
        const response = await service.destroyDeletedRecord('oid-1');
        expect(empty.nonApplicationReason).to.equal('capability-unavailable');
        expect(response.nonApplicationReason).to.equal('capability-unavailable');
        expect(DeletedRecord.destroyOne.notCalled).to.be.true;
    });
    it('does not allow conditional callers to bypass staged tombstone purge', async function () {
        deletedRecordCollection.findOneAndDelete.resolves({
            redboxOid: 'oid-1',
            revision: 4,
            lifecycleState: 'purge-pending',
        });
        const result = await service.destroyDeletedRecord('oid-1', {
            precondition: { expectedRevision: 4, requireRevision: true },
        });
        expect(result).to.include({
            applicationState: 'not-applied',
            nonApplicationReason: 'capability-unavailable',
        });
        expect(DeletedRecord.destroyOne.notCalled).to.equal(true);
        expect(deletedRecordCollection.findOneAndDelete.notCalled).to.equal(true);
    });
    it('exposes the bucket lookup helper directly', function () {
        const expectedCursor = {};
        mockBucket.find.returns(expectedCursor);
        const result = service.getFileWithName('oid-1/file-1');
        expect(result).to.equal(expectedCursor);
        expect(mockBucket.find.calledOnceWith({ filename: 'oid-1/file-1' }, { limit: 1 })).to.be.true;
    });
});
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiTW9uZ29TdG9yYWdlU2VydmljZS50ZXN0LmpzIiwic291cmNlUm9vdCI6IiIsInNvdXJjZXMiOlsiLi4vLi4vLi4vdGVzdC9zZXJ2aWNlcy9Nb25nb1N0b3JhZ2VTZXJ2aWNlLnRlc3QudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6Ijs7QUFBQSxPQUFPLEVBQUUsYUFBYSxFQUFFLE1BQU0sYUFBYSxDQUFDO0FBRTVDLDhCQUE2QjtBQUM3QixNQUFNLE9BQU8sR0FBRyxhQUFhLENBQUMsTUFBTSxDQUFDLElBQUksQ0FBQyxHQUFHLENBQUMsQ0FBQztBQUUvQyxNQUFNLEVBQUUsTUFBTSxFQUFFLEdBQUcsT0FBTyxDQUFDLE1BQU0sQ0FBQyxDQUFDO0FBQ25DLE1BQU0sS0FBSyxHQUFHLE9BQU8sQ0FBQyxPQUFPLENBQUMsQ0FBQztBQUMvQixNQUFNLEVBQUUsRUFBRSxFQUFFLGNBQWMsRUFBRSxHQUFHLE9BQU8sQ0FBQyxNQUFNLENBQUMsQ0FBQztBQUMvQyxNQUFNLEVBQUUsV0FBVyxFQUFFLFFBQVEsRUFBRSxRQUFRLEVBQUUsR0FBRyxPQUFPLENBQUMsYUFBYSxDQUFDLENBQUM7QUFDbkUsTUFBTSxPQUFPLEdBQUcsT0FBTyxDQUFDLFNBQVMsQ0FBQyxDQUFDO0FBQ25DLE9BQU8sRUFBRSxPQUFPLEVBQUUsTUFBTSxXQUFXLENBQUM7QUFFcEMsS0FBSyxVQUFVLGFBQWEsQ0FBQyxFQUEwQixFQUFFLE9BQWU7SUFDdEUsSUFBSSxTQUFrQixDQUFDO0lBQ3ZCLElBQUksQ0FBQztRQUNILE1BQU0sRUFBRSxFQUFFLENBQUM7SUFDYixDQUFDO0lBQUMsT0FBTyxLQUFLLEVBQUUsQ0FBQztRQUNmLFNBQVMsR0FBRyxLQUFLLENBQUM7SUFDcEIsQ0FBQztJQUNELE1BQU0sQ0FBQyxTQUFTLEVBQUUsa0NBQWtDLE9BQU8sRUFBRSxDQUFDLENBQUMsR0FBRyxDQUFDLEVBQUUsQ0FBQyxLQUFLLENBQUMsU0FBUyxDQUFDLENBQUM7SUFDdkYsTUFBTSxDQUFDLFNBQVMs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LGNBQWMsQ0FBQyxFQUFFLFFBQVEsRUFBRSxjQUFjLEVBQUUsRUFBRSxFQUFFLEtBQUssRUFBRSxDQUFDLEVBQUUsQ0FBQyxDQUFDLENBQUMsRUFBRSxDQUFDLEVBQUUsQ0FBQyxJQUFJLENBQUM7SUFDaEcsQ0FBQyxDQUFDLENBQUM7QUFDTCxDQUFDLENBQUMsQ0FBQyIsInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IGNyZWF0ZVJlcXVpcmUgfSBmcm9tICdub2RlOm1vZHVsZSc7XG5pbXBvcnQgdHlwZSB7IFJlY29yZE1vZGVsIH0gZnJvbSAnQHJlc2VhcmNoZGF0YWJveC9yZWRib3gtY29yZSc7XG5pbXBvcnQgXyA9IHJlcXVpcmUoJ2xvZGFzaCcpO1xuY29uc3QgcmVxdWlyZSA9IGNyZWF0ZVJlcXVpcmUoaW1wb3J0Lm1ldGEudXJsKTtcblxuY29uc3QgeyBleHBlY3QgfSA9IHJlcXVpcmUoJ2NoYWknKTtcbmNvbnN0IHNpbm9uID0gcmVxdWlyZSgnc2lub24nKTtcbmNvbnN0IHsgb2YsIGZpcnN0VmFsdWVGcm9tIH0gPSByZXF1aXJlKCdyeGpzJyk7XG5jb25zdCB7IFBhc3NUaHJvdWdoLCBSZWFkYWJsZSwgV3JpdGFibGUgfSA9IHJlcXVpcmUoJ25vZGU6c3RyZWFtJyk7XG5jb25zdCBtb25nb2RiID0gcmVxdWlyZSgnbW9uZ29kYicpO1xuaW1wb3J0IHsgaW5zcGVjdCB9IGZyb20gJ25vZGU6dXRpbCc7XG5cbmFzeW5jIGZ1bmN0aW9uIGV4cGVjdFJlamVjdHMoZm46ICgpID0+IFByb21pc2U8dW5rbm93bj4sIG1lc3NhZ2U6IHN0cmluZykge1xuICBsZXQgcmVqZWN0aW9uOiB1bmtub3duO1xuICB0cnkge1xuICAgIGF3YWl0IGZuKCk7XG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgcmVqZWN0aW9uID0gZXJyb3I7XG4gIH1cbiAgZXhwZWN0KHJlamVjdGlvbiwgYEV4cGVjdGVkIHJlamVjdGlvbiBjb250YWluaW5nOiAke21lc3NhZ2V9YCkubm90LnRvLmVxdWFsKHVuZGVmaW5lZCk7XG4gIGV4cGVjdChyZWplY3Rpb24gaW5zdGFuY2VvZiBFcnJvciA/IHJlamVjdGlvbi5tZXNzYWdlIDogU3RyaW5nKHJlamVjdGlvbikpLnRvLmluY2x1ZGUobWVzc2FnZSk7XG59XG5cbmZ1bmN0aW9uIGluc3RpdHV0aW9uUmVjb3JkKG9pZDogc3RyaW5nLCBpbnN0aXR1dGlvbjogYm9vbGVhbiB8IHN0cmluZyk6IFJlY29yZE1vZGVsIHtcbiAgY29uc3QgZ3JhbnRzID0geyBlZGl0OiBbXSwgdmlldzogW10sIGVkaXRSb2xlczogW10sIHZpZXdSb2xlczogW10sIGVkaXRQZW5kaW5nOiBbXSwgdmlld1BlbmRpbmc6IFtdIH07XG4gIHJldHVybiB7XG4gICAgaWQ6IG9pZCwgcmVkYm94T2lkOiBvaWQsIGhhcnZlc3RJZDogJycsIG1ldGFkYXRhOiB7IGluc3RpdHV0aW9uIH0sXG4gICAgbWV0YU1ldGFkYXRhOiB7IGJyYW5kSWQ6ICdicmFuZC0xJywgY3JlYXRlZEJ5OiAnZml4dHVyZScsIHR5cGU6ICdyZG1wJywgc2VhcmNoQ29yZTogJ2RlZmF1bHQnLCBmb3JtOiAncmRtcCcsIGF0dGFjaG1lbnRGaWVsZHM6IFtdIH0sXG4gICAgd29ya2Zsb3c6IHsgc3RhZ2U6ICdkcmFmdCcsIHN0YWdlTGFiZWw6ICdEcmFmdCcgfSxcbiAgICBhdXRob3JpemF0aW9uOiB7IC4uLmdyYW50cywgc3RvcmVkOiB7IC4uLmdyYW50cyB9IH0sIGRhdGVDcmVhdGVkOiAnMjAyNi0wMS0wMScsIGxhc3RTYXZlRGF0ZTogJzIwMjYtMDEtMDEnLFxuICB9O1xufVxuXG5kZXNjcmliZSgnTW9uZ29TdG9yYWdlU2VydmljZScsIGZ1bmN0aW9uICgpIHtcbiAgbGV0IHNhbmRib3g6IGFueTtcbiAgbGV0IG93bmVyOiBhbnk7XG4gIGxldCBzZXJ2aWNlOiBhbnk7XG4gIGxldCBjb2xsYWJvcmF0b3JzOiBhbnk7XG4gIGxldCBtb2NrRGI6IGFueTtcbiAgbGV0IG1vY2tCdWNrZXQ6IGFueTtcbiAgbGV0IFJlY29yZDogYW55O1xuICBsZXQgRGVsZXRlZFJlY29yZDogYW55O1xuICBsZXQgUmVjb3JkQXVkaXQ6IGFueTtcbiAgbGV0IEludGVncmF0aW9uQXVkaXQ6IGFueTtcbiAgbGV0IHJlY29yZENvbGxlY3Rpb246IGFueTtcbiAgbGV0IGRlbGV0ZWRSZWNvcmRDb2xsZWN0aW9uOiBhbnk7XG4gIGxldCByZWNvcmRJZGVudGl0eUNvbGxlY3Rpb246IGFueTtcbiAgbGV0IFJlY29yZFNjaGVtYUFydGlmYWN0OiBhbnk7XG4gIGxldCBSZWNvcmRTY2hlbWFSZWZlcmVuY2U6IGFueTtcblxuICBiZWZvcmVFYWNoKGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBzYW5kYm94ID0gc2lub24uY3JlYXRlU2FuZGJveCgpO1xuICAgIG93bmVyID0ge1xuICAgICAgY29uZmlnOiB7XG4gICAgICAgIHN0b3JhZ2U6IHtcbiAgICAgICAgICBtb25nb2RiOiB7XG4gICAgICAgICAgICBpbmRpY2VzOiBbeyBrZXk6IHsgcmVkYm94T2lkOiAxIH0gfV0sXG4gICAgICAgICAgICBkZWxldGVkUmVjb3JkSW5kaWNlczogW3sga2V5OiB7IGxpZmVjeWNsZVN0YXRlOiAxLCAnbGlmZWN5Y2xlT3BlcmF0aW9uLnJlcXVlc3RJZCc6IDEgfSB9XSxcbiAgICAgICAgICB9LFxuICAgICAgICB9LFxuICAgICAgICByZWNvcmQ6IHtcbiAgICAgICAgICBleHBvcnQ6IHtcbiAgICAgICAgICAgIG1heFJlY29yZHM6IDIsXG4gICAgICAgICAgfSxcbiAgICAgICAgfSxcbiAgICAgICAgbG9nOiB7XG4gICAgICAgICAgY3JlYXRlTmFtZXNwYWNlTG9nZ2VyOiAoKSA9PiAoe1xuICAgICAgICAgICAgdmVyYm9zZTogc2FuZGJveC5zdHViKCksXG4gICAgICAgICAgICBkZWJ1Zzogc2FuZGJveC5zdHViKCksXG4gICAgICAgICAgICBpbmZvOiBzYW5kYm94LnN0dWIoKSxcbiAgICAgICAgICAgIHdhcm46IHNhbmRib3guc3R1YigpLFxuICAgICAgICAgICAgZXJyb3I6IHNhbmRib3guc3R1YigpLFxuICAgICAgICAgICAgdHJhY2U6IHNhbmRib3guc3R1YigpLFxuICAgICAgICAgIH0pLFxuICAgICAgICAgIGN1c3RvbUxvZ2dlcjoge1xuICAgICAgICAgICAgdmVyYm9zZTogc2FuZGJveC5zdHViKCksXG4gICAgICAgICAgICBkZWJ1Zzogc2FuZGJveC5zdHViKCksXG4gICAgICAgICAgICBpbmZvOiBzYW5kYm94LnN0dWIoKSxcbiAgICAgICAgICAgIHdhcm46IHNhbmRib3guc3R1YigpLFxuICAgICAgICAgICAgZXJyb3I6IHNhbmRib3guc3R1YigpLFxuICAgICAgICAgICAgdHJhY2U6IHNhbmRib3guc3R1YigpLFxuICAgICAgICAgIH0sXG4gICAgICAgIH0sXG4gICAgICB9LFxuICAgICAgbG9nOiB7XG4gICAgICAgIHZlcmJvc2U6IHNhbmRib3guc3R1YigpLFxuICAgICAgICBkZWJ1Zzogc2FuZGJveC5zdHViKCksXG4gICAgICAgIGluZm86IHNhbmRib3guc3R1YigpLFxuICAgICAgICB3YXJuOiBzYW5kYm94LnN0dWIoKSxcbiAgICAgICAgZXJyb3I6IHNhbmRib3guc3R1YigpLFxuICAgICAgICB0cmFjZTogc2FuZGJveC5zdHViKCksXG4gICAgICB9LFxuICAgICAgc2VydmljZXM6IHt9LFxuICAgICAgb246IHNhbmRib3guc3R1YigpLFxuICAgICAgZW1pdDogc2FuZGJveC5zdHViKCksXG4gICAgfTtcblxuICAgIG1vY2tEYiA9IHtcbiAgICAgIGNvbGxlY3Rpb246IHNhbmRib3guc3R1YigpLFxuICAgIH07XG5cbiAgICByZWNvcmRDb2xsZWN0aW9uID0ge1xuICAgICAgY3JlYXRlSW5kZXg6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKCdmaWdzaGFyZVN5bmNJbnRlbnRfcGVuZGluZ19yZWFkaW5lc3NfcmVxdWVzdGVkQXQnKSxcbiAgICAgIGZpbmRPbmVBbmRVcGRhdGU6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKHsgcmVkYm94T2lkOiAnb2lkLTEnLCByZXZpc2lvbjogMSB9KSxcbiAgICAgIGZpbmRPbmVBbmREZWxldGU6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKHsgcmVkYm94T2lkOiAnb2lkLTEnLCByZXZpc2lvbjogMCB9KSxcbiAgICAgIGZpbmRPbmU6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKG51bGwpLFxuICAgICAgaW5zZXJ0T25lOiBzYW5kYm94LnN0dWIoKS5yZXNvbHZlcyh7IGFja25vd2xlZGdlZDogdHJ1ZSB9KSxcbiAgICB9O1xuICAgIGRlbGV0ZWRSZWNvcmRDb2xsZWN0aW9uID0ge1xuICAgICAgZmluZE9uZUFuZFVwZGF0ZTogc2FuZGJveC5zdHViKCkucmVzb2x2ZXMoeyByZWRib3hPaWQ6ICdvaWQtMScsIHJldmlzaW9uOiAxLCBsaWZlY3ljbGVTdGF0ZTogJ2RlbGV0ZWQnIH0pLFxuICAgICAgZmluZE9uZUFuZERlbGV0ZTogc2FuZGJveC5zdHViKCkucmVzb2x2ZXMoeyByZWRib3hPaWQ6ICdvaWQtMScsIHJldmlzaW9uOiAwLCBsaWZlY3ljbGVTdGF0ZTogJ2RlbGV0ZWQnIH0pLFxuICAgICAgZmluZE9uZTogc2FuZGJveC5zdHViKCkucmVzb2x2ZXMobnVsbCksXG4gICAgICBmaW5kOiBzYW5kYm94LnN0dWIoKS5yZXR1cm5zKHtcbiAgICAgICAgbGltaXQ6IHNhbmRib3guc3R1YigpLnJldHVybnNUaGlzKCksXG4gICAgICAgIHRvQXJyYXk6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKFtdKSxcbiAgICAgIH0pLFxuICAgICAgaW5zZXJ0T25lOiBzYW5kYm94LnN0dWIoKS5yZXNvbHZlcyh7IGFja25vd2xlZGdlZDogdHJ1ZSB9KSxcbiAgICB9O1xuICAgIHJlY29yZElkZW50aXR5Q29sbGVjdGlvbiA9IHtcbiAgICAgIGZpbmRPbmU6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKG51bGwpLFxuICAgICAgaW5zZXJ0T25lOiBzYW5kYm94LnN0dWIoKS5yZXNvbHZlcyh7IGFja25vd2xlZGdlZDogdHJ1ZSB9KSxcbiAgICAgIGRlbGV0ZU9uZTogc2FuZGJveC5zdHViKCkucmVzb2x2ZXMoeyBhY2tub3dsZWRnZWQ6IHRydWUsIGRlbGV0ZWRDb3VudDogMSB9KSxcbiAgICAgIGNyZWF0ZUluZGV4ZXM6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKFtdKSxcbiAgICB9O1xuICAgIG1vY2tEYi5jb2xsZWN0aW9uLmNhbGxzRmFrZSgobmFtZTogc3RyaW5nKSA9PiB7XG4gICAgICBpZiAobmFtZSA9PT0gJ3JlY29yZCcpIHJldHVybiByZWNvcmRDb2xsZWN0aW9uO1xuICAgICAgaWYgKG5hbWUgPT09ICdkZWxldGVkcmVjb3JkJykgcmV0dXJuIGRlbGV0ZWRSZWNvcmRDb2xsZWN0aW9uO1xuICAgICAgcmV0dXJuIHJlY29yZElkZW50aXR5Q29sbGVjdGlvbjtcbiAgICB9KTtcblxuICAgIFJlY29yZCA9IHtcbiAgICAgIHRhYmxlTmFtZTogJ3JlY29yZCcsXG4gICAgICBjcmVhdGU6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKHt9KSxcbiAgICAgIGRlc3Ryb3lPbmU6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKHt9KSxcbiAgICAgIHVwZGF0ZU9uZTogc2FuZGJveC5zdHViKCksXG4gICAgICBmaW5kT25lOiBzYW5kYm94LnN0dWIoKS5yZXNvbHZlcyhudWxsKSxcbiAgICAgIGZpbmQ6IHNhbmRib3guc3R1YigpLFxuICAgICAgY291bnQ6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKDApLFxuICAgIH07XG4gICAgRGVsZXRlZFJlY29yZCA9IHtcbiAgICAgIHRhYmxlTmFtZTogJ2RlbGV0ZWRyZWNvcmQnLFxuICAgICAgY3JlYXRlOiBzYW5kYm94LnN0dWIoKS5yZXNvbHZlcyh7fSksXG4gICAgICBmaW5kT25lOiBzYW5kYm94LnN0dWIoKS5yZXNvbHZlcyhudWxsKSxcbiAgICAgIGRlc3Ryb3lPbmU6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKHt9KSxcbiAgICB9O1xuICAgIFJlY29yZEF1ZGl0ID0ge1xuICAgICAgdGFibGVOYW1lOiAncmVjb3JkYXVkaXQnLFxuICAgICAgY3JlYXRlOiBzYW5kYm94LnN0dWIoKS5yZXNvbHZlcyh7fSksXG4gICAgICBmaW5kOiBzYW5kYm94LnN0dWIoKS5yZXNvbHZlcyhbXSksXG4gICAgfTtcbiAgICBJbnRlZ3JhdGlvbkF1ZGl0ID0ge1xuICAgICAgY3JlYXRlOiBzYW5kYm94LnN0dWIoKS5yZXNvbHZlcyh7fSksXG4gICAgICBjb3VudDogc2FuZGJveC5zdHViKCkucmVzb2x2ZXMoMCksXG4gICAgICBmaW5kOiBzYW5kYm94LnN0dWIoKS5yZXR1cm5zKHtcbiAgICAgICAgc29ydDogc2FuZGJveC5zdHViKCkucmV0dXJuc1RoaXMoKSxcbiAgICAgICAgc2tpcDogc2FuZGJveC5zdHViKCkucmV0dXJuc1RoaXMoKSxcbiAgICAgICAgbGltaXQ6IHNhbmRib3guc3R1YigpLnJldHVybnNUaGlzKCksXG4gICAgICAgIHRoZW46IChvbkZ1bGZpbGxlZDogKHZhbHVlOiB1bmtub3duKSA9PiB1bmtub3duKSA9PiBQcm9taXNlLnJlc29sdmUob25GdWxmaWxsZWQoW10pKSxcbiAgICAgIH0pLFxuICAgIH07XG4gICAgUmVjb3JkU2NoZW1hQXJ0aWZhY3QgPSB7XG4gICAgICB0YWJsZU5hbWU6ICdyZWNvcmRzY2hlbWFhcnRpZmFjdCcsXG4gICAgfTtcbiAgICBSZWNvcmRTY2hlbWFSZWZlcmVuY2UgPSB7XG4gICAgICB0YWJsZU5hbWU6ICdyZWNvcmRzY2hlbWFyZWZlcmVuY2UnLFxuICAgIH07XG5cbiAgICBtb2NrQnVja2V0ID0ge1xuICAgICAgZmluZDogc2FuZGJveC5zdHViKCksXG4gICAgICBkZWxldGU6IHNhbmRib3guc3R1YigpLFxuICAgICAgb3BlblVwbG9hZFN0cmVhbTogc2FuZGJveC5zdHViKCksXG4gICAgICBvcGVuRG93bmxvYWRTdHJlYW1CeU5hbWU6IHNhbmRib3guc3R1YigpLnJldHVybnMobmV3IFBhc3NUaHJvdWdoKCkpLFxuICAgIH07XG5cbiAgICBjb2xsYWJvcmF0b3JzID0ge1xuICAgICAgbG9nOiBvd25lci5sb2csXG4gICAgICB0cmFuc2xhdGU6IHNhbmRib3guc3R1YigpLnJldHVybnMoJ21pc3NpbmcgYXR0YWNobWVudCcpLFxuICAgICAgcmVjb3JkVHlwZXM6IHsgZ2V0OiBzYW5kYm94LnN0dWIoKSB9LFxuICAgICAgZm9ybXM6IHsgZ2V0Rm9ybUJ5TmFtZTogc2FuZGJveC5zdHViKCkucmV0dXJucyhvZih7IGF0dGFjaG1lbnRGaWVsZHM6IFtdIH0pKSB9LFxuICAgICAgZGlza3M6IHsgc3RhZ2luZ0Rpc2s6IHNhbmRib3guc3R1YigpLCBkaXNrOiBzYW5kYm94LnN0dWIoKSB9LFxuICAgICAgZXhwb3J0TWF4UmVjb3JkczogKCkgPT4gb3duZXIuY29uZmlnLnJlY29yZC5leHBvcnQubWF4UmVjb3JkcyxcbiAgICB9O1xuXG4gICAgc2FuZGJveC5zdHViKG1vbmdvZGIsICdHcmlkRlNCdWNrZXQnKS5jYWxsc0Zha2UoZnVuY3Rpb24gKCkge1xuICAgICAgcmV0dXJuIG1vY2tCdWNrZXQgYXMgYW55O1xuICAgIH0pO1xuXG4gICAgc2VydmljZSA9IG5ldyAocmVxdWlyZSgnLi4vLi4vc3JjL3BlcnNpc3RlbmNlL1ByaXNtYVN0b3JhZ2UnKS5QcmlzbWFTdG9yYWdlKShvd25lciwgY29sbGFib3JhdG9ycyk7XG4gICAgc2VydmljZS5yZWNvcmRDb2wgPSByZWNvcmRDb2xsZWN0aW9uO1xuICAgIHNlcnZpY2UuZGVsZXRlZFJlY29yZENvbCA9IGRlbGV0ZWRSZWNvcmRDb2xsZWN0aW9uO1xuICAgIHNlcnZpY2UucmVjb3JkSWRlbnRpdHlDb2wgPSByZWNvcmRJZGVudGl0eUNvbGxlY3Rpb247XG4gICAgc2VydmljZS5fcmVxdWlyZWRJbmRpY2VzUmVhZHkgPSB0cnVlO1xuICAgIHJlY29yZENvbGxlY3Rpb24uY291bnQgPSAoLi4uYXJnczogYW55W10pID0+IFJlY29yZC5jb3VudCguLi5hcmdzKTtcbiAgICByZWNvcmRDb2xsZWN0aW9uLmxpc3QgPSBhc3luYyAoY3JpdGVyaWE6IGFueSwgb3B0aW9uczogYW55ID0ge30pID0+IHtcbiAgICAgIGNvbnN0IHF1ZXJ5ID0gUmVjb3JkLmZpbmQoY3JpdGVyaWEsIG9wdGlvbnMpO1xuICAgICAgY29uc3Qgcm93cyA9IFsuLi4oKGF3YWl0IChxdWVyeT8ubWV0YSA/IHF1ZXJ5Lm1ldGEoeyBlbmFibGVFeHBlcmltZW50YWxEZWVwVGFyZ2V0czogdHJ1ZSB9KSA6IHF1ZXJ5KSkgPz8gW10pXTtcbiAgICAgIHJvd3Muc29ydCgoYSwgYikgPT4ge1xuICAgICAgICBmb3IgKGNvbnN0IFtrZXksIGRpcmVjdGlvbl0gb2YgT2JqZWN0LmVudHJpZXMob3B0aW9ucy5zb3J0ID8/IHt9KSkge1xuICAgICAgICAgIGNvbnN0IHJlc3VsdCA9IFN0cmluZyhfLmdldChhLCBrZXkpKS5sb2NhbGVDb21wYXJlKFN0cmluZyhfLmdldChiLCBrZXkpKSk7XG4gICAgICAgICAgaWYgKHJlc3VsdCkgcmV0dXJuIHJlc3VsdCAqIE51bWJlcihkaXJlY3Rpb24pO1xuICAgICAgICB9XG4gICAgICAgIHJldHVybiAwO1xuICAgICAgfSk7XG4gICAgICByZXR1cm4gcm93cy5zbGljZSgwLCBvcHRpb25zLmxpbWl0ID4gMCA/IG9wdGlvbnMubGltaXQgOiBJbmZpbml0eSk7XG4gICAgfTtcbiAgICBkZWxldGVkUmVjb3JkQ29sbGVjdGlvbi5saXN0ID0gYXN5bmMgKGNyaXRlcmlhOiBhbnksIG9wdGlvbnM6IGFueSA9IHt9KSA9PiB7XG4gICAgICBjb25zdCBjdXJzb3IgPSBkZWxldGVkUmVjb3JkQ29sbGVjdGlvbi5maW5kKGNyaXRlcmlhLCBvcHRpb25zKTtcbiAgICAgIGlmIChvcHRpb25zLnNvcnQpIGN1cnNvci5zb3J0KG9wdGlvbnMuc29ydCk7XG4gICAgICBpZiAob3B0aW9ucy5saW1pdCkgY3Vyc29yLmxpbWl0KG9wdGlvbnMubGltaXQpO1xuICAgICAgcmV0dXJuIGN1cnNvci50b0FycmF5KCk7XG4gICAgfTtcbiAgICAvLyBJbmplY3QgcGh5c2ljYWwgcmVhZC9hdWRpdCBwb3J0cyBmb3Igc2hhcmVkLXByb3RvY29sIHVuaXQgdGVzdHMuIFRoZSBsaXZlXG4gICAgLy8gc3VpdGUgZXhlcmNpc2VzIHRoZWlyIGFjdHVhbCBQcmlzbWEgZW5jb2RlcnMsIHBsYW5zIGFuZCBzdG9yZWQgZm9ybWF0LlxuICAgIHNlcnZpY2UucmVxdWlyZUNsaWVudCA9ICgpID0+ICh7IG9ybTogeyByZWNvcmRhdWRpdDogUmVjb3JkQXVkaXQsIGludGVncmF0aW9uYXVkaXQ6IEludGVncmF0aW9uQXVkaXQgfSB9KTtcbiAgICBzZXJ2aWNlLmdldE1ldGEgPSAob2lkOiBzdHJpbmcpID0+IHtcbiAgICAgIGlmICghb2lkKSByZXR1cm4gUHJvbWlzZS5yZWplY3QobmV3IEVycm9yKCdyZWZ1c2luZyB0byBzZWFyY2ggdXNpbmcgYW4gZW1wdHkgT0lEJykpO1xuICAgICAgcmV0dXJuIFJlY29yZC5maW5kT25lKHsgcmVkYm94T2lkOiBvaWQgfSk7XG4gICAgfTtcbiAgICBzZXJ2aWNlLmdldERlbGV0ZWRSZWNvcmRNZXRhID0gYXN5bmMgKG9pZDogc3RyaW5nKSA9PiB7XG4gICAgICBpZiAoIW9pZCkgdGhyb3cgbmV3IEVycm9yKCdyZWZ1c2luZyB0byBzZWFyY2ggdXNpbmcgYW4gZW1wdHkgT0lEJyk7XG4gICAgICBjb25zdCByb3cgPSBhd2FpdCBEZWxldGVkUmVjb3JkLmZpbmRPbmUoeyByZWRib3hPaWQ6IG9pZCB9KTtcbiAgICAgIHJldHVybiByb3c/LmRlbGV0ZWRSZWNvcmRNZXRhZGF0YSA/IHsgLi4ucm93LmRlbGV0ZWRSZWNvcmRNZXRhZGF0YSwgcmV2aXNpb246IHJvdy5yZXZpc2lvbiA/PyAwIH0gOiBudWxsO1xuICAgIH07XG4gICAgc2FuZGJveC5zdHViKHNlcnZpY2UsICdncmlkRnNEYXRhYmFzZScpLnJlc29sdmVzKG1vY2tEYik7XG4gICAgc2VydmljZS5ncmlkRnNCdWNrZXQgPSBtb2NrQnVja2V0O1xuICB9KTtcblxuICBhZnRlckVhY2goZnVuY3Rpb24gKCkge1xuICAgIHNhbmRib3gucmVzdG9yZSgpO1xuICB9KTtcblxuICBpdCgnYWxsb3dzIGluc3RpdHV0aW9uIHNlcnZpY2VzIHRvIG92ZXJyaWRlIGFuIG93bmVkIG9wZXJhdGlvbiB3aXRoIGFuIGFycm93IG1ldGhvZCcsIGFzeW5jICgpID0+IHtcbiAgICBjb25zdCB7IFByaXNtYVN0b3JhZ2UgfTogdHlwZW9mIGltcG9ydCgnLi4vLi4vc3JjL3BlcnNpc3RlbmNlL1ByaXNtYVN0b3JhZ2UuanMnKSA9IHJlcXVpcmUoJy4uLy4uL3NyYy9wZXJzaXN0ZW5jZS9QcmlzbWFTdG9yYWdlJyk7XG4gICAgY2xhc3MgSW5zdGl0dXRpb25TdG9yYWdlU2VydmljZSBleHRlbmRzIFByaXNtYVN0b3JhZ2Uge1xuICAgICAgZ2V0TWV0YSA9IGFzeW5jIChvaWQ6IHN0cmluZykgPT4gaW5zdGl0dXRpb25SZWNvcmQob2lkLCB0cnVlKTtcbiAgICB9XG4gICAgY29uc3QgZXhwb3J0ZWQgPSBuZXcgSW5zdGl0dXRpb25TdG9yYWdlU2VydmljZShvd25lciwgY29sbGFib3JhdG9ycyk7XG4gICAgZXhwZWN0KGF3YWl0IGV4cG9ydGVkLmdldE1ldGEoJ2luc3RpdHV0aW9uLW9pZCcpKS50by5kZWVwLmVxdWFsKGluc3RpdHV0aW9uUmVjb3JkKCdpbnN0aXR1dGlvbi1vaWQnLCB0cnVlKSk7XG4gIH0pO1xuXG4gIGl0KCdhbGxvd3MgaW5zdGl0dXRpb24gc2VydmljZXMgdG8gb3ZlcnJpZGUgYW4gb3duZWQgb3BlcmF0aW9uIHdpdGggYW4gb3JkaW5hcnkgbWV0aG9kJywgYXN5bmMgKCkgPT4ge1xuICAgIGNvbnN0IHsgUHJpc21hU3RvcmFnZSB9OiB0eXBlb2YgaW1wb3J0KCcuLi8uLi9zcmMvcGVyc2lzdGVuY2UvUHJpc21hU3RvcmFnZS5qcycpID0gcmVxdWlyZSgnLi4vLi4vc3JjL3BlcnNpc3RlbmNlL1ByaXNtYVN0b3JhZ2UnKTtcbiAgICBjbGFzcyBJbnN0aXR1dGlvblN0b3JhZ2VTZXJ2aWNlIGV4dGVuZHMgUHJpc21hU3RvcmFnZSB7XG4gICAgICBhc3luYyBnZXRNZXRhKG9pZDogc3RyaW5nKSB7XG4gICAgICAgIHJldHVybiBpbnN0aXR1dGlvblJlY29yZChvaWQsICdtZXRob2QnKTtcbiAgICAgIH1cbiAgICB9XG4gICAgY29uc3QgZXhwb3J0ZWQgPSBuZXcgSW5zdGl0dXRpb25TdG9yYWdlU2VydmljZShvd25lciwgY29sbGFib3JhdG9ycyk7XG4gICAgZXhwZWN0KGF3YWl0IGV4cG9ydGVkLmdldE1ldGEoJ2luc3RpdHV0aW9uLW9pZCcpKS50by5kZWVwLmVxdWFsKGluc3RpdHV0aW9uUmVjb3JkKCdpbnN0aXR1dGlvbi1vaWQnLCAnbWV0aG9kJykpO1xuICB9KTtcblxuICBpdCgna2VlcHMgaGFydmVzdCBlbnJpY2htZW50IHNjb3BlZCBieSB0cmFja2VkIGJyYW5kIGFuZCByZWNvcmQgdHlwZScsIGFzeW5jICgpID0+IHtcbiAgICBjb25zdCByb3dzID0gW3sgcmVkYm94T2lkOiAnb3BhcXVlJywgaGFydmVzdElkOiAnaXRlbScgfV07XG4gICAgcmVjb3JkQ29sbGVjdGlvbi5saXN0ID0gc2FuZGJveC5zdHViKCkucmVzb2x2ZXMocm93cyk7XG4gICAgZXhwZWN0KGF3YWl0IHNlcnZpY2UuZmluZEhhcnZlc3RSZWNvcmRzKFsnaXRlbSddLCAnZGF0YScsICdicmFuZCcpKS50by5kZWVwLmVxdWFsKHJvd3MpO1xuICAgIGV4cGVjdChyZWNvcmRDb2xsZWN0aW9uLmxpc3QuZmlyc3RDYWxsLmFyZ3NbMF0pLnRvLmRlZXAuZXF1YWwoe1xuICAgICAgaGFydmVzdElkOiB7ICRpbjogWydpdGVtJ10gfSxcbiAgICAgICdtZXRhTWV0YWRhdGEudHlwZSc6ICdkYXRhJyxcbiAgICAgICdtZXRhTWV0YWRhdGEuYnJhbmRJZCc6ICdicmFuZCcsXG4gICAgfSk7XG4gICAgZXhwZWN0KGF3YWl0IHNlcnZpY2UuZmluZEhhcnZlc3RSZWNvcmRzKFtdLCAnZGF0YScsICdicmFuZCcpKS50by5kZWVwLmVxdWFsKFtdKTtcbiAgICBleHBlY3QocmVjb3JkQ29sbGVjdGlvbi5saXN0LmNhbGxlZE9uY2UpLnRvLmVxdWFsKHRydWUpO1xuICB9KTtcblxuICBpdCgnc2VsZWN0cyB0aGUgbmV4dCB1cGRhdGUgZ3JhbnQgYWZ0ZXIgYW4gZXhjbHVzaXZlIGF1dGhvcml6YXRpb24gY3Vyc29yIHRocm91Z2ggdGhlIGN1cnJlbnQtZWRpdCBBQ0wgam9pbicsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCBkaWdlc3QgPSAnYScucmVwZWF0KDY0KTtcbiAgICBjb25zdCBhZnRlclJlZmVyZW5jZUtleSA9ICdncmFudDp1cGRhdGU6JyArICdhJy5yZXBlYXQoNjQpO1xuICAgIGNvbnN0IGdyYW50ID0ge1xuICAgICAgcmVmZXJlbmNlS2V5OiAnZ3JhbnQ6dXBkYXRlOicgKyAnYicucmVwZWF0KDY0KSxcbiAgICAgIGRpZ2VzdCxcbiAgICAgIGtpbmQ6ICdncmFudCcsXG4gICAgICBzY2hlbWFLaW5kOiAndXBkYXRlJyxcbiAgICAgIGJyYW5kOiAnZGVmYXVsdCcsXG4gICAgICBwb3J0YWw6ICdwb3J0YWwnLFxuICAgICAgcmVjb3JkVHlwZTogJ2RhdGFzZXQnLFxuICAgICAgb3BlcmF0aW9uOiAnc3RyaWN0LWFsbCcsXG4gICAgICBvaWQ6ICdvaWQtMScsXG4gICAgICBjcmVhdGVkQXQ6IG5ldyBEYXRlKCcyMDI2LTA4LTI3VDAwOjAwOjAwLjAwMFonKSxcbiAgICAgIHVwZGF0ZWRBdDogbmV3IERhdGUoJzIwMjYtMDgtMjdUMDA6MDA6MDAuMDAwWicpLFxuICAgIH07XG4gICAgY29uc3QgbGlzdCA9IHNhbmRib3guc3R1YigpLnJlc29sdmVzKFtncmFudF0pO1xuICAgIHNlcnZpY2Uuc2NoZW1hUmVmZXJlbmNlUmVwb3NpdG9yeSA9ICgpID0+ICh7IGxpc3QgfSk7XG4gICAgcmVjb3JkQ29sbGVjdGlvbi5maW5kT25lLnJlc29sdmVzKHsgcmVkYm94T2lkOiAnb2lkLTEnIH0pO1xuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNlcnZpY2UuZmluZFJlY29yZFNjaGVtYUdyYW50Rm9yQXV0aG9yaXphdGlvbih7XG4gICAgICBkaWdlc3QsXG4gICAgICBicmFuZDogJ2RlZmF1bHQnLFxuICAgICAgcG9ydGFsOiAncG9ydGFsJyxcbiAgICAgIHNjaGVtYUtpbmQ6ICd1cGRhdGUnLFxuICAgICAgcmVjb3JkVHlwZTogJ2RhdGFzZXQnLFxuICAgICAgb3BlcmF0aW9uOiAnc3RyaWN0LWFsbCcsXG4gICAgICByZWNvcmRCcmFuZElkOiAnYnJhbmQtMScsXG4gICAgICB1c2VybmFtZTogJ2FsaWNlJyxcbiAgICAgIHJvbGVOYW1lczogWydSZXNlYXJjaGVyJ10sXG4gICAgICBhZnRlclJlZmVyZW5jZUtleSxcbiAgICB9KTtcblxuICAgIGV4cGVjdChyZXN1bHQpLnRvLmRlZXAuaW5jbHVkZSh7IHJlZmVyZW5jZUtleTogZ3JhbnQucmVmZXJlbmNlS2V5LCBvaWQ6ICdvaWQtMScgfSk7XG4gICAgZXhwZWN0KGxpc3QuZmlyc3RDYWxsLmFyZ3NbMF0ucmVmZXJlbmNlS2V5KS50by5kZWVwLmVxdWFsKHsgJGd0OiBhZnRlclJlZmVyZW5jZUtleSB9KTtcbiAgICBleHBlY3QocmVjb3JkQ29sbGVjdGlvbi5maW5kT25lLmZpcnN0Q2FsbC5hcmdzWzBdKS50by5kZWVwLmVxdWFsKHtcbiAgICAgIHJlZGJveE9pZDogJ29pZC0xJyxcbiAgICAgICdtZXRhTWV0YWRhdGEuYnJhbmRJZCc6ICdicmFuZC0xJyxcbiAgICAgICRvcjogW3sgJ2F1dGhvcml6YXRpb24uZWRpdCc6ICdhbGljZScgfSwgeyAnYXV0aG9yaXphdGlvbi5lZGl0Um9sZXMnOiB7ICRpbjogWydSZXNlYXJjaGVyJ10gfSB9XSxcbiAgICB9KTtcbiAgfSk7XG5cbiAgaXQoJ3NlbGVjdHMgdGhlIG5leHQgY3JlYXRlIGdyYW50IGFmdGVyIGFuIGV4Y2x1c2l2ZSBhdXRob3JpemF0aW9uIGN1cnNvciBieSBleGFjdCBwdWJsaWMgY29udGV4dCcsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCBkaWdlc3QgPSAnYScucmVwZWF0KDY0KTtcbiAgICBjb25zdCBhZnRlclJlZmVyZW5jZUtleSA9ICdncmFudDpjcmVhdGU6JyArICdhJy5yZXBlYXQoNjQpO1xuICAgIGNvbnN0IGdyYW50ID0ge1xuICAgICAgcmVmZXJlbmNlS2V5OiAnZ3JhbnQ6Y3JlYXRlOicgKyAnYicucmVwZWF0KDY0KSxcbiAgICAgIGRpZ2VzdCxcbiAgICAgIGtpbmQ6ICdncmFudCcsXG4gICAgICBzY2hlbWFLaW5kOiAnY3JlYXRlJyxcbiAgICAgIGJyYW5kOiAnZGVmYXVsdCcsXG4gICAgICBwb3J0YWw6ICdwb3J0YWwnLFxuICAgICAgcmVjb3JkVHlwZTogJ2RhdGFzZXQnLFxuICAgICAgb3BlcmF0aW9uOiAnc3RyaWN0LWFsbCcsXG4gICAgICBjcmVhdGVkQXQ6IG5ldyBEYXRlKCcyMDI2LTA4LTI3VDAwOjAwOjAwLjAwMFonKSxcbiAgICAgIHVwZGF0ZWRBdDogbmV3IERhdGUoJzIwMjYtMDgtMjdUMDA6MDA6MDAuMDAwWicpLFxuICAgIH07XG4gICAgY29uc3QgZmluZE9uZSA9IHNhbmRib3guc3R1YigpLnJlc29sdmVzKGdyYW50KTtcbiAgICBzZXJ2aWNlLnNjaGVtYVJlZmVyZW5jZVJlcG9zaXRvcnkgPSAoKSA9PiAoeyBmaW5kT25lIH0pO1xuXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc2VydmljZS5maW5kUmVjb3JkU2NoZW1hR3JhbnRGb3JBdXRob3JpemF0aW9uKHtcbiAgICAgIGRpZ2VzdCxcbiAgICAgIGJyYW5kOiAnZGVmYXVsdCcsXG4gICAgICBwb3J0YWw6ICdwb3J0YWwnLFxuICAgICAgc2NoZW1hS2luZDogJ2NyZWF0ZScsXG4gICAgICByZWNvcmRUeXBlOiAnZGF0YXNldCcsXG4gICAgICBvcGVyYXRpb246ICdzdHJpY3QtYWxsJyxcbiAgICAgIHJlY29yZEJyYW5kSWQ6ICdicmFuZC0xJyxcbiAgICAgIHVzZXJuYW1lOiAnYWxpY2UnLFxuICAgICAgcm9sZU5hbWVzOiBbXSxcbiAgICAgIGFmdGVyUmVmZXJlbmNlS2V5LFxuICAgIH0pO1xuXG4gICAgZXhwZWN0KHJlc3VsdCkudG8uZGVlcC5pbmNsdWRlKHsgcmVmZXJlbmNlS2V5OiBncmFudC5yZWZlcmVuY2VLZXksIHNjaGVtYUtpbmQ6ICdjcmVhdGUnIH0pO1xuICAgIGV4cGVjdChcbiAgICAgIGZpbmRPbmUuY2FsbGVkT25jZVdpdGhFeGFjdGx5KFxuICAgICAgICB7XG4gICAgICAgICAgZGlnZXN0LFxuICAgICAgICAgIGtpbmQ6ICdncmFudCcsXG4gICAgICAgICAgYnJhbmQ6ICdkZWZhdWx0JyxcbiAgICAgICAgICBwb3J0YWw6ICdwb3J0YWwnLFxuICAgICAgICAgIHNjaGVtYUtpbmQ6ICdjcmVhdGUnLFxuICAgICAgICAgIHJlY29yZFR5cGU6ICdkYXRhc2V0JyxcbiAgICAgICAgICBvcGVyYXRpb246ICdzdHJpY3QtYWxsJyxcbiAgICAgICAgICByZWZlcmVuY2VLZXk6IHsgJGd0OiBhZnRlclJlZmVyZW5jZUtleSB9LFxuICAgICAgICB9LFxuICAgICAgICB7XG4gICAgICAgICAgc29ydDogeyByZWZlcmVuY2VLZXk6IDEgfSxcbiAgICAgICAgfVxuICAgICAgKVxuICAgICkudG8uZXF1YWwodHJ1ZSk7XG4gIH0pO1xuXG4gIGl0KCdjcmVhdGVzIGEgcmVjb3JkIGFuZCBhc3NpZ25zIGEgZ2VuZXJhdGVkIG9pZCcsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBzYW5kYm94LnN0dWIoc2VydmljZSBhcyBhbnksICdnZXRVdWlkJykucmV0dXJucygnMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTInKTtcblxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS5jcmVhdGUobnVsbCwgeyBtZXRhZGF0YToge30gfSwgbnVsbCk7XG5cbiAgICBleHBlY3QocmVzcG9uc2Uuc3VjY2VzcykudG8uZXF1YWwodHJ1ZSk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLm9pZCkudG8uZXF1YWwoJzEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyJyk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLmNvbW1pdHRlZFJldmlzaW9uKS50by5lcXVhbCgwKTtcbiAgICBleHBlY3QocmVjb3JkQ29sbGVjdGlvbi5pbnNlcnRPbmUuZmlyc3RDYWxsLmFyZ3NbMF0pLnRvLmluY2x1ZGUoe1xuICAgICAgcmVkYm94T2lkOiAnMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTInLFxuICAgICAgcmV2aXNpb246IDAsXG4gICAgfSk7XG4gICAgZXhwZWN0KHJlY29yZENvbGxlY3Rpb24uaW5zZXJ0T25lLmZpcnN0Q2FsbC5hcmdzWzBdLmluY2FybmF0aW9uSWQpLnRvLm1hdGNoKC9eWzAtOWEtZi1dezM2fSQvKTtcbiAgfSk7XG5cbiAgaXQoJ292ZXJ3cml0ZXMgYSBjbGllbnQtc3VwcGxpZWQgY3JlYXRlIHJldmlzaW9uJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IGNhbmRpZGF0ZSA9IHtcbiAgICAgIHJlZGJveE9pZDogJ29pZC1jbGllbnQnLFxuICAgICAgcmV2aXNpb246IDcyLFxuICAgICAgaW5jYXJuYXRpb25JZDogJzIyMjIyMjIyLTIyMjItNDIyMi04MjIyLTIyMjIyMjIyMjIyMicsXG4gICAgICBtZXRhZGF0YToge30sXG4gICAgfTtcblxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS5jcmVhdGUobnVsbCwgY2FuZGlkYXRlLCBudWxsKTtcblxuICAgIGV4cGVjdChyZXNwb25zZS5jb21taXR0ZWRSZXZpc2lvbikudG8uZXF1YWwoMCk7XG4gICAgZXhwZWN0KHJlY29yZENvbGxlY3Rpb24uaW5zZXJ0T25lLmZpcnN0Q2FsbC5hcmdzWzBdLnJldmlzaW9uKS50by5lcXVhbCgwKTtcbiAgICBleHBlY3QocmVjb3JkQ29sbGVjdGlvbi5pbnNlcnRPbmUuZmlyc3RDYWxsLmFyZ3NbMF0uaW5jYXJuYXRpb25JZCkubm90LnRvLmVxdWFsKGNhbmRpZGF0ZS5pbmNhcm5hdGlvbklkKTtcbiAgICBleHBlY3QoY2FuZGlkYXRlLnJldmlzaW9uKS50by5lcXVhbCg3Mik7XG4gIH0pO1xuXG4gIGl0KCdwcmVzZXJ2ZXMgYSBwcmVhc3NpZ25lZCByZWNvcmQgb2lkIGluc3RlYWQgb2YgZ2VuZXJhdGluZyBhIHJlcGxhY2VtZW50JywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IGdldFV1aWQgPSBzYW5kYm94LnN0dWIoc2VydmljZSBhcyBhbnksICdnZXRVdWlkJykudGhyb3dzKG5ldyBFcnJvcigndW5leHBlY3RlZCBnZW5lcmF0ZWQgb2lkJykpO1xuICAgIGNvbnN0IHJlZGJveE9pZCA9ICdwcmVhc3NpZ25lZC1yZWNvcmQtb2lkJztcblxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS5jcmVhdGUobnVsbCwgeyByZWRib3hPaWQsIG1ldGFkYXRhOiB7fSB9LCBudWxsKTtcblxuICAgIGV4cGVjdChyZXNwb25zZS5zdWNjZXNzKS50by5lcXVhbCh0cnVlKTtcbiAgICBleHBlY3QocmVzcG9uc2Uub2lkKS50by5lcXVhbChyZWRib3hPaWQpO1xuICAgIGV4cGVjdChnZXRVdWlkLm5vdENhbGxlZCkudG8uZXF1YWwodHJ1ZSk7XG4gICAgZXhwZWN0KHJlY29yZENvbGxlY3Rpb24uaW5zZXJ0T25lLmZpcnN0Q2FsbC5hcmdzWzBdKS50by5pbmNsdWRlKHsgcmVkYm94T2lkIH0pO1xuICB9KTtcblxuICBpdCgncmV0dXJucyBhIGZhaWxlZCByZXNwb25zZSB3aGVuIGNyZWF0ZSB0aHJvd3MnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgc2FuZGJveC5zdHViKHNlcnZpY2UgYXMgYW55LCAnZ2V0VXVpZCcpLnJldHVybnMoJzEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDEyJyk7XG4gICAgcmVjb3JkQ29sbGVjdGlvbi5pbnNlcnRPbmUucmVqZWN0cyhuZXcgRXJyb3IoJ2NyZWF0ZSBmYWlsZWQnKSk7XG5cbiAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IHNlcnZpY2UuY3JlYXRlKG51bGwsIHsgbWV0YWRhdGE6IHt9IH0sIG51bGwpO1xuXG4gICAgZXhwZWN0KHJlc3BvbnNlLnN1Y2Nlc3MpLnRvLmVxdWFsKGZhbHNlKTtcbiAgICBleHBlY3QocmVzcG9uc2UubWVzc2FnZSkudG8uZXF1YWwoJ1JlY29yZCBjcmVhdGlvbiBjb3VsZCBub3QgYmUgY29uZmlybWVkJyk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLm1lc3NhZ2UpLm5vdC50by5pbmNsdWRlKCdjcmVhdGUgZmFpbGVkJyk7XG4gIH0pO1xuXG4gIGl0KCdyZWxlYXNlcyBvbmx5IHRoaXMgZmFpbGVkIGNyZWF0ZSByZXNlcnZhdGlvbiBhbmQgcGVybWl0cyBhbiBleHBsaWNpdC1PSUQgcmV0cnknLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgcmVjb3JkQ29sbGVjdGlvbi5pbnNlcnRPbmVcbiAgICAgIC5vbkZpcnN0Q2FsbCgpXG4gICAgICAucmVqZWN0cyhuZXcgbW9uZ29kYi5Nb25nb1NlcnZlckVycm9yKHsgbWVzc2FnZTogJ2RvY3VtZW50IHZhbGlkYXRpb24gcmVqZWN0ZWQnLCBjb2RlOiAxMjEgfSkpO1xuICAgIHJlY29yZENvbGxlY3Rpb24uaW5zZXJ0T25lLm9uU2Vjb25kQ2FsbCgpLnJlc29sdmVzKHsgYWNrbm93bGVkZ2VkOiB0cnVlIH0pO1xuXG4gICAgY29uc3QgZmlyc3QgPSBhd2FpdCBzZXJ2aWNlLmNyZWF0ZShudWxsLCB7IHJlZGJveE9pZDogJ3JldHJ5YWJsZS1vaWQnLCBtZXRhZGF0YToge30gfSwgbnVsbCk7XG4gICAgY29uc3QgZmlyc3RSZXNlcnZhdGlvbiA9IHJlY29yZElkZW50aXR5Q29sbGVjdGlvbi5pbnNlcnRPbmUuZmlyc3RDYWxsLmFyZ3NbMF07XG4gICAgY29uc3Qgc2Vjb25kID0gYXdhaXQgc2VydmljZS5jcmVhdGUobnVsbCwgeyByZWRib3hPaWQ6ICdyZXRyeWFibGUtb2lkJywgbWV0YWRhdGE6IHt9IH0sIG51bGwpO1xuXG4gICAgZXhwZWN0KGZpcnN0KS50by5pbmNsdWRlKHsgYXBwbGljYXRpb25TdGF0ZTogJ3Vua25vd24nLCBzdWNjZXNzOiBmYWxzZSB9KTtcbiAgICBleHBlY3QoZmlyc3QubWVzc2FnZSkubm90LnRvLmluY2x1ZGUoJ2RvY3VtZW50IHZhbGlkYXRpb24gcmVqZWN0ZWQnKTtcbiAgICBleHBlY3QoXG4gICAgICByZWNvcmRJZGVudGl0eUNvbGxlY3Rpb24uZGVsZXRlT25lLmNhbGxlZE9uY2VXaXRoKHtcbiAgICAgICAgcmVkYm94T2lkOiAncmV0cnlhYmxlLW9pZCcsXG4gICAgICAgIGluY2FybmF0aW9uSWQ6IGZpcnN0UmVzZXJ2YXRpb24uaW5jYXJuYXRpb25JZCxcbiAgICAgIH0pXG4gICAgKS50by5lcXVhbCh0cnVlKTtcbiAgICBleHBlY3Qoc2Vjb25kKS50by5pbmNsdWRlKHsgYXBwbGljYXRpb25TdGF0ZTogJ2FwcGxpZWQnLCBzdWNjZXNzOiB0cnVlIH0pO1xuICAgIGV4cGVjdChyZWNvcmRJZGVudGl0eUNvbGxlY3Rpb24uaW5zZXJ0T25lLmNhbGxDb3VudCkudG8uZXF1YWwoMik7XG4gIH0pO1xuXG4gIGl0KCdrZWVwcyBhIGZhaWxlZCBjcmVhdGUgcmVzZXJ2YXRpb24gd2hlbiBjb21wZXRpbmcgYWN0aXZlIHN0YXRlIGlzIG9ic2VydmVkJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIHJlY29yZENvbGxlY3Rpb24uZmluZE9uZS5vbkZpcnN0Q2FsbCgpLnJlc29sdmVzKG51bGwpO1xuICAgIHJlY29yZENvbGxlY3Rpb24uZmluZE9uZS5vblNlY29uZENhbGwoKS5yZXNvbHZlcyh7XG4gICAgICByZWRib3hPaWQ6ICdyYWNlZC1vaWQnLFxuICAgICAgcmV2aXNpb246IDAsXG4gICAgICBpbmNhcm5hdGlvbklkOiAnMjIyMjIyMjItMjIyMi00MjIyLTgyMjItMjIyMjIyMjIyMjIyJyxcbiAgICB9KTtcbiAgICByZWNvcmRDb2xsZWN0aW9uLmluc2VydE9uZS5yZWplY3RzKG5ldyBFcnJvcignYW1iaWd1b3VzIGluc2VydCBmYWlsdXJlJykpO1xuXG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBzZXJ2aWNlLmNyZWF0ZShudWxsLCB7IHJlZGJveE9pZDogJ3JhY2VkLW9pZCcsIG1ldGFkYXRhOiB7fSB9LCBudWxsKTtcblxuICAgIGV4cGVjdChyZXNwb25zZSkudG8uaW5jbHVkZSh7IGFwcGxpY2F0aW9uU3RhdGU6ICd1bmtub3duJywgc3VjY2VzczogZmFsc2UgfSk7XG4gICAgZXhwZWN0KHJlY29yZElkZW50aXR5Q29sbGVjdGlvbi5kZWxldGVPbmUubm90Q2FsbGVkKS50by5lcXVhbCh0cnVlKTtcbiAgfSk7XG5cbiAgaXQoJ3JldGFpbnMgYW4gYW1iaWd1b3VzIHVudXNlZCByZXNlcnZhdGlvbiBzbyBhIHJldHJ5IGNhbm5vdCByYWNlIGEgbGF0ZSBjb21taXQnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgcmVjb3JkQ29sbGVjdGlvbi5pbnNlcnRPbmUucmVqZWN0cyhuZXcgbW9uZ29kYi5Nb25nb05ldHdvcmtFcnJvcignY29ubmVjdGlvbiByZXNldCBhZnRlciBkaXNwYXRjaCcpKTtcbiAgICByZWNvcmRJZGVudGl0eUNvbGxlY3Rpb24uZmluZE9uZVxuICAgICAgLm9uU2Vjb25kQ2FsbCgpXG4gICAgICAuY2FsbHNGYWtlKCgpID0+IFByb21pc2UucmVzb2x2ZShyZWNvcmRJZGVudGl0eUNvbGxlY3Rpb24uaW5zZXJ0T25lLmZpcnN0Q2FsbC5hcmdzWzBdKSk7XG5cbiAgICBjb25zdCBmaXJzdCA9IGF3YWl0IHNlcnZpY2UuY3JlYXRlKG51bGwsIHsgcmVkYm94T2lkOiAnYW1iaWd1b3VzLW9pZCcsIG1ldGFkYXRhOiB7fSB9LCBudWxsKTtcbiAgICBjb25zdCByZXRyeSA9IGF3YWl0IHNlcnZpY2UuY3JlYXRlKG51bGwsIHsgcmVkYm94T2lkOiAnYW1iaWd1b3VzLW9pZCcsIG1ldGFkYXRhOiB7fSB9LCBudWxsKTtcblxuICAgIGV4cGVjdChmaXJzdCkudG8uaW5jbHVkZSh7IGFwcGxpY2F0aW9uU3RhdGU6ICd1bmtub3duJywgc3VjY2VzczogZmFsc2UgfSk7XG4gICAgZXhwZWN0KHJlY29yZElkZW50aXR5Q29sbGVjdGlvbi5kZWxldGVPbmUubm90Q2FsbGVkKS50by5lcXVhbCh0cnVlKTtcbiAgICBleHBlY3QocmV0cnkpLnRvLmluY2x1ZGUoeyBhcHBsaWNhdGlvblN0YXRlOiAnbm90LWFwcGxpZWQnLCBub25BcHBsaWNhdGlvblJlYXNvbjogJ2xpZmVjeWNsZS1jb25mbGljdCcgfSk7XG4gICAgZXhwZWN0KHJlY29yZENvbGxlY3Rpb24uaW5zZXJ0T25lLmNhbGxlZE9uY2UpLnRvLmVxdWFsKHRydWUpO1xuICB9KTtcblxuICBpdCgncmVjb25jaWxlcyBhbiBhbWJpZ3VvdXMgaW5zZXJ0IGFzIGFwcGxpZWQgd2hlbiB0aGUgYWN0aXZlIHJlY29yZCBjYXJyaWVzIHRoaXMgcmVzZXJ2YXRpb24nLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgcmVjb3JkQ29sbGVjdGlvbi5pbnNlcnRPbmUucmVqZWN0cyhuZXcgbW9uZ29kYi5Nb25nb05ldHdvcmtFcnJvcignY29ubmVjdGlvbiByZXNldCBhZnRlciBkaXNwYXRjaCcpKTtcbiAgICByZWNvcmRDb2xsZWN0aW9uLmZpbmRPbmUub25TZWNvbmRDYWxsKCkuY2FsbHNGYWtlKCgpID0+IHtcbiAgICAgIGNvbnN0IHJlc2VydmF0aW9uID0gcmVjb3JkSWRlbnRpdHlDb2xsZWN0aW9uLmluc2VydE9uZS5maXJzdENhbGwuYXJnc1swXTtcbiAgICAgIHJldHVybiBQcm9taXNlLnJlc29sdmUoe1xuICAgICAgICByZWRib3hPaWQ6ICdyZWNvbmNpbGVkLW9pZCcsXG4gICAgICAgIHJldmlzaW9uOiAwLFxuICAgICAgICBpbmNhcm5hdGlvbklkOiByZXNlcnZhdGlvbi5pbmNhcm5hdGlvbklkLFxuICAgICAgICBtZXRhZGF0YToge30sXG4gICAgICB9KTtcbiAgICB9KTtcblxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS5jcmVhdGUobnVsbCwgeyByZWRib3hPaWQ6ICdyZWNvbmNpbGVkLW9pZCcsIG1ldGFkYXRhOiB7fSB9LCBudWxsKTtcblxuICAgIGV4cGVjdChyZXNwb25zZSkudG8uaW5jbHVkZSh7IGFwcGxpY2F0aW9uU3RhdGU6ICdhcHBsaWVkJywgc3VjY2VzczogdHJ1ZSwgY29tbWl0dGVkUmV2aXNpb246IDAgfSk7XG4gICAgZXhwZWN0KHJlY29yZElkZW50aXR5Q29sbGVjdGlvbi5kZWxldGVPbmUubm90Q2FsbGVkKS50by5lcXVhbCh0cnVlKTtcbiAgfSk7XG5cbiAgaXQoJ3JlZnVzZXMgYW4gZXhwbGljaXQgT0lEIHRoYXQgYWxyZWFkeSBoYXMgYSBkdXJhYmxlIG93bmVyIHdpdGhvdXQgaXNzdWluZyBhbiBhY3RpdmUgY3JlYXRlJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIHJlY29yZElkZW50aXR5Q29sbGVjdGlvbi5maW5kT25lLnJlc29sdmVzKHtcbiAgICAgIHJlZGJveE9pZDogJ293bmVkLW9pZCcsXG4gICAgICBpbmNhcm5hdGlvbklkOiAnMTExMTExMTEtMTExMS00MTExLTgxMTEtMTExMTExMTExMTExJyxcbiAgICB9KTtcblxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS5jcmVhdGUobnVsbCwgeyByZWRib3hPaWQ6ICdvd25lZC1vaWQnLCBtZXRhZGF0YToge30gfSwgbnVsbCk7XG5cbiAgICBleHBlY3QocmVzcG9uc2UpLnRvLmluY2x1ZGUoeyBhcHBsaWNhdGlvblN0YXRlOiAnbm90LWFwcGxpZWQnLCBub25BcHBsaWNhdGlvblJlYXNvbjogJ2xpZmVjeWNsZS1jb25mbGljdCcgfSk7XG4gICAgZXhwZWN0KHJlY29yZENvbGxlY3Rpb24uaW5zZXJ0T25lLm5vdENhbGxlZCkudG8uZXF1YWwodHJ1ZSk7XG4gIH0pO1xuXG4gIGl0KCdkdXJhYmx5IHJlc2VydmVzIGEgbGVnYWN5IHRvbWJzdG9uZSBPSUQgYmVmb3JlIHJlamVjdGluZyBleHBsaWNpdCByZWNyZWF0aW9uJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGRlbGV0ZWRSZWNvcmRDb2xsZWN0aW9uLmZpbmRPbmUucmVzb2x2ZXMoe1xuICAgICAgcmVkYm94T2lkOiAnZGVsZXRlZC1vaWQnLFxuICAgICAgcmV2aXNpb246IDcsXG4gICAgICBsaWZlY3ljbGVTdGF0ZTogJ2RlbGV0ZWQnLFxuICAgICAgZGVsZXRlZFJlY29yZE1ldGFkYXRhOiB7IHJlZGJveE9pZDogJ2RlbGV0ZWQtb2lkJyB9LFxuICAgIH0pO1xuXG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBzZXJ2aWNlLmNyZWF0ZShudWxsLCB7IHJlZGJveE9pZDogJ2RlbGV0ZWQtb2lkJywgbWV0YWRhdGE6IHt9IH0sIG51bGwpO1xuXG4gICAgZXhwZWN0KHJlc3BvbnNlKS50by5pbmNsdWRlKHsgYXBwbGljYXRpb25TdGF0ZTogJ25vdC1hcHBsaWVkJywgbm9uQXBwbGljYXRpb25SZWFzb246ICdsaWZlY3ljbGUtY29uZmxpY3QnIH0pO1xuICAgIGV4cGVjdChyZWNvcmRJZGVudGl0eUNvbGxlY3Rpb24uaW5zZXJ0T25lLmNhbGxlZE9uY2UpLnRvLmVxdWFsKHRydWUpO1xuICAgIGV4cGVjdChyZWNvcmRJZGVudGl0eUNvbGxlY3Rpb24uaW5zZXJ0T25lLmZpcnN0Q2FsbC5hcmdzWzBdKS50by5pbmNsdWRlKHsgcmVkYm94T2lkOiAnZGVsZXRlZC1vaWQnIH0pO1xuICAgIGV4cGVjdChyZWNvcmRDb2xsZWN0aW9uLmluc2VydE9uZS5ub3RDYWxsZWQpLnRvLmVxdWFsKHRydWUpO1xuICB9KTtcblxuICBpdCgnc3RyaXBzIGltbXV0YWJsZSBmaWVsZHMgYmVmb3JlIHVwZGF0ZU1ldGEgcGVyc2lzdHMnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgcmVjb3JkID0ge1xuICAgICAgaWQ6ICdhJyxcbiAgICAgIF9pZDogJ2InLFxuICAgICAgcmVkYm94T2lkOiAnY2xpZW50LW9pZCcsXG4gICAgICByZXZpc2lvbjogOTksXG4gICAgICBkYXRlQ3JlYXRlZDogJ2MnLFxuICAgICAgbGFzdFNhdmVEYXRlOiAnZCcsXG4gICAgICBrZWVwOiB0cnVlLFxuICAgICAgcmVjb3JkVmVyc2lvbjogOTk5LFxuICAgICAgZmlnc2hhcmVTeW5jSW50ZW50OiB7IHBlbmRpbmc6IGZhbHNlIH0sXG4gICAgfTtcblxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS51cGRhdGVNZXRhKG51bGwsICdvaWQtMScsIHJlY29yZCk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLnN1Y2Nlc3MpLnRvLmVxdWFsKHRydWUpO1xuICAgIGNvbnN0IHVwZGF0ZSA9IHJlY29yZENvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZS5maXJzdENhbGwuYXJnc1sxXTtcbiAgICBleHBlY3QodXBkYXRlLiRzZXQua2VlcCkudG8uZXF1YWwodHJ1ZSk7XG4gICAgZXhwZWN0KHVwZGF0ZS4kc2V0KS50by5ub3QuaGF2ZS5rZXlzKFxuICAgICAgJ2lkJyxcbiAgICAgICdfaWQnLFxuICAgICAgJ3JlZGJveE9pZCcsXG4gICAgICAncmV2aXNpb24nLFxuICAgICAgJ2RhdGVDcmVhdGVkJyxcbiAgICAgICdyZWNvcmRWZXJzaW9uJyxcbiAgICAgICdmaWdzaGFyZVN5bmNJbnRlbnQnXG4gICAgKTtcbiAgICBleHBlY3QodXBkYXRlLiRzZXQubGFzdFNhdmVEYXRlKS50by5iZS5hKCdzdHJpbmcnKTtcbiAgICBleHBlY3QodXBkYXRlLiRpbmMpLnRvLmRlZXAuZXF1YWwoeyByZXZpc2lvbjogMSwgcmVjb3JkVmVyc2lvbjogMSB9KTtcbiAgICBleHBlY3QocmVjb3JkKS50by5pbmNsdWRlKHsgcmVkYm94T2lkOiAnY2xpZW50LW9pZCcsIHJldmlzaW9uOiA5OSwgbGFzdFNhdmVEYXRlOiAnZCcgfSk7XG4gIH0pO1xuXG4gIGl0KCdjbGFzc2lmaWVzIGFuIGF0b21pYyB1cGRhdGUgbm8tbWF0Y2ggcmVzdWx0IGFzIG5vdC1hcHBsaWVkJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIHJlY29yZENvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZS5yZXNvbHZlcyhudWxsKTtcblxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS51cGRhdGVNZXRhKG51bGwsICdtaXNzaW5nLW9pZCcsIHsga2VlcDogdHJ1ZSB9KTtcblxuICAgIGV4cGVjdChyZXNwb25zZS5zdWNjZXNzKS50by5lcXVhbChmYWxzZSk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLmFwcGxpY2F0aW9uU3RhdGUpLnRvLmVxdWFsKCdub3QtYXBwbGllZCcpO1xuICAgIGV4cGVjdChyZXNwb25zZS5ub25BcHBsaWNhdGlvblJlYXNvbikudG8uZXF1YWwoJ25vdC1mb3VuZCcpO1xuICB9KTtcblxuICBpdCgnc2NvcGVzIGJyYW5kZWQgdXBkYXRlcyB0byB0aGUgc3RvcmVkIHJlY29yZCBicmFuZCcsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IHNlcnZpY2UudXBkYXRlTWV0YSh7IGlkOiAnYnJhbmQtMScgfSwgJ29pZC0xJywge1xuICAgICAgbWV0YWRhdGE6IHsgdGl0bGU6ICdVcGRhdGVkJyB9LFxuICAgICAgbWV0YU1ldGFkYXRhOiB7IGJyYW5kSWQ6ICdicmFuZC0xJyB9LFxuICAgIH0pO1xuXG4gICAgZXhwZWN0KHJlc3BvbnNlLnN1Y2Nlc3MpLnRvLmVxdWFsKHRydWUpO1xuICAgIGV4cGVjdChyZWNvcmRDb2xsZWN0aW9uLmZpbmRPbmVBbmRVcGRhdGUuZmlyc3RDYWxsLmFyZ3NbMF0pLnRvLmRlZXAuaW5jbHVkZSh7XG4gICAgICAkYW5kOiBbXG4gICAgICAgIHsgcmVkYm94T2lkOiAnb2lkLTEnLCAnbWV0YU1ldGFkYXRhLmJyYW5kSWQnOiAnYnJhbmQtMScgfSxcbiAgICAgICAge1xuICAgICAgICAgICRvcjogW3sgcmV2aXNpb246IHsgJGx0OiBOdW1iZXIuTUFYX1NBRkVfSU5URUdFUiB9IH0sIHsgcmV2aXNpb246IHsgJGV4aXN0czogZmFsc2UgfSB9XSxcbiAgICAgICAgfSxcbiAgICAgIF0sXG4gICAgfSk7XG4gIH0pO1xuXG4gIGl0KCdyZWZ1c2VzIGEgY2FuZGlkYXRlIHRoYXQgbmFtZXMgYSBkaWZmZXJlbnQgYWN0aXZlIGJyYW5kIHdpdGhvdXQgaXNzdWluZyBhbiB1cGRhdGUnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBzZXJ2aWNlLnVwZGF0ZU1ldGEoeyBpZDogJ2JyYW5kLTEnIH0sICdvaWQtMScsIHtcbiAgICAgIG1ldGFkYXRhOiB7fSxcbiAgICAgIG1ldGFNZXRhZGF0YTogeyBicmFuZElkOiAnYnJhbmQtMicgfSxcbiAgICB9KTtcblxuICAgIGV4cGVjdChyZXNwb25zZS5zdWNjZXNzKS50by5lcXVhbChmYWxzZSk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLmFwcGxpY2F0aW9uU3RhdGUpLnRvLmVxdWFsKCdub3QtYXBwbGllZCcpO1xuICAgIGV4cGVjdChyZXNwb25zZS5ub25BcHBsaWNhdGlvblJlYXNvbikudG8uZXF1YWwoJ2JyYW5kLW1pc21hdGNoJyk7XG4gICAgZXhwZWN0KHJlY29yZENvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZS5ub3RDYWxsZWQpLnRvLmVxdWFsKHRydWUpO1xuICB9KTtcblxuICBpdCgncmVmdXNlcyBicmFuZGVkIHJlcGxhY2VtZW50IG1ldGFkYXRhIHdpdGhvdXQgYSBjYW5kaWRhdGUgYnJhbmRJZCcsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IHNlcnZpY2UudXBkYXRlTWV0YSh7IGlkOiAnYnJhbmQtMScgfSwgJ29pZC0xJywge1xuICAgICAgbWV0YWRhdGE6IHt9LFxuICAgICAgbWV0YU1ldGFkYXRhOiB7IGZvcm06ICdkYXRhc2V0LTIuNC1kcmFmdCcgfSxcbiAgICB9KTtcblxuICAgIGV4cGVjdChyZXNwb25zZS5zdWNjZXNzKS50by5lcXVhbChmYWxzZSk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLmFwcGxpY2F0aW9uU3RhdGUpLnRvLmVxdWFsKCdub3QtYXBwbGllZCcpO1xuICAgIGV4cGVjdChyZXNwb25zZS5ub25BcHBsaWNhdGlvblJlYXNvbikudG8uZXF1YWwoJ2JyYW5kLW1pc21hdGNoJyk7XG4gICAgZXhwZWN0KHJlY29yZENvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZS5ub3RDYWxsZWQpLnRvLmVxdWFsKHRydWUpO1xuICB9KTtcblxuICBpdCgnYm91bmRzIGZhaWxlZCBtdXRhdGlvbiBkaWFnbm9zdGljcyB3aXRob3V0IHNlcmlhbGl6aW5nIGFjdG9yIGNyZWRlbnRpYWxzJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IHNlY3JldCA9ICdwcml2YXRlLW1vbmdvLW11dGF0aW9uLXByb3ZpZGVyLWNyZWRlbnRpYWwnO1xuICAgIHJlY29yZENvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZS5yZWplY3RzKE9iamVjdC5hc3NpZ24obmV3IEVycm9yKHNlY3JldCksIHsgY3JlZGVudGlhbHM6IHNlY3JldCB9KSk7XG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBzZXJ2aWNlLnVwZGF0ZU1ldGEoeyBpZDogJ2JyYW5kLTEnIH0sICdvaWQtMScsIHsgbWV0YWRhdGE6IHt9IH0sIHsgdXNlcm5hbWU6ICdhbGljZScsIHBhc3N3b3JkOiBzZWNyZXQsIHRva2VuOiBzZWNyZXQgfSk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLnN1Y2Nlc3MpLnRvLmVxdWFsKGZhbHNlKTtcbiAgICBleHBlY3QocmVzcG9uc2UuYXBwbGljYXRpb25TdGF0ZSkudG8uZXF1YWwoJ3Vua25vd24nKTtcbiAgICBleHBlY3Qob3duZXIubG9nLmVycm9yLmNhbGxlZCkudG8uZXF1YWwodHJ1ZSk7XG4gICAgZXhwZWN0KEpTT04uc3RyaW5naWZ5KG93bmVyLmxvZy5lcnJvci5hcmdzKSkubm90LnRvLmluY2x1ZGUoc2VjcmV0KTtcbiAgfSk7XG5cbiAgaXQoJ3JldHVybnMgYW4gdW5zdWNjZXNzZnVsIHJlc3BvbnNlIHdoZW4gdXBkYXRlTWV0YSBmYWlscycsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICByZWNvcmRDb2xsZWN0aW9uLmZpbmRPbmVBbmRVcGRhdGUucmVqZWN0cyhuZXcgRXJyb3IoJ3VwZGF0ZSBmYWlsZWQnKSk7XG5cbiAgICByZWNvcmRDb2xsZWN0aW9uLmZpbmRPbmVBbmRVcGRhdGUucmVqZWN0cyhuZXcgRXJyb3IoJ3VwZGF0ZSBmYWlsZWQnKSk7XG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBzZXJ2aWNlLnVwZGF0ZU1ldGEoJ2JyYW5kJywgJ29pZC0xJywgeyBrZWVwOiB0cnVlIH0sICd1c2VyJyk7XG5cbiAgICBleHBlY3QocmVzcG9uc2Uuc3VjY2VzcykudG8uZXF1YWwoZmFsc2UpO1xuICAgIGV4cGVjdChyZXNwb25zZS5hcHBsaWNhdGlvblN0YXRlKS50by5lcXVhbCgndW5rbm93bicpO1xuICAgIGV4cGVjdChTdHJpbmcocmVzcG9uc2UubWVzc2FnZS5tZXNzYWdlIHx8IHJlc3BvbnNlLm1lc3NhZ2UpKS50by5pbmNsdWRlKCd1cGRhdGUgZmFpbGVkJyk7XG4gICAgZXhwZWN0KG93bmVyLmxvZy5lcnJvci5jYWxsZWRXaXRoTWF0Y2goJ3VwZGF0ZU1ldGEoKSBmYWlsZWQgZm9yIG9pZCBvaWQtMS4nKSkudG8uZXF1YWwodHJ1ZSk7XG4gIH0pO1xuXG4gIGl0KCdkZWNsYXJlcyBjb25jdXJyZW5jeSBjYXBhYmlsaXR5IG9ubHkgYWZ0ZXIgcmVxdWlyZWQgaW5kaWNlcyBhbmQgdHlwZWQgaGFuZGxlcyBhcmUgcmVhZHknLCBmdW5jdGlvbiAoKSB7XG4gICAgc2VydmljZS5fcmVxdWlyZWRJbmRpY2VzUmVhZHkgPSBmYWxzZTtcbiAgICBleHBlY3Qoc2VydmljZS5nZXRDYXBhYmlsaXRpZXMoKSkudG8uZGVlcC5lcXVhbCh7fSk7XG4gICAgc2VydmljZS5fcmVxdWlyZWRJbmRpY2VzUmVhZHkgPSB0cnVlO1xuICAgIGV4cGVjdChzZXJ2aWNlLmdldENhcGFiaWxpdGllcygpLnJlY29yZENvbmN1cnJlbmN5KS50by5lcXVhbCgxKTtcblxuICAgIHNlcnZpY2UucmVjb3JkQ29sID0gdW5kZWZpbmVkO1xuICAgIGV4cGVjdChzZXJ2aWNlLmdldENhcGFiaWxpdGllcygpKS50by5kZWVwLmVxdWFsKHt9KTtcbiAgfSk7XG5cbiAgaXQoJ2FwcGxpZXMgYSBtYXRjaGluZyBDQVMgb25jZSBhbmQgcmV0dXJucyBjb21taXR0ZWQgc3RhdGUgcGx1cyByZXF1ZXN0IGxpbmthZ2UnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgcmVjb3JkQ29sbGVjdGlvbi5maW5kT25lQW5kVXBkYXRlLnJlc29sdmVzKHtcbiAgICAgIHJlZGJveE9pZDogJ29pZC0xJyxcbiAgICAgIHJldmlzaW9uOiA1LFxuICAgICAgbWV0YU1ldGFkYXRhOiB7IGJyYW5kSWQ6ICdicmFuZC0xJyB9LFxuICAgICAgbWV0YWRhdGE6IHsgdGl0bGU6ICdVcGRhdGVkJyB9LFxuICAgIH0pO1xuICAgIGNvbnN0IG9wdGlvbnMgPSB7XG4gICAgICBwcmVjb25kaXRpb246IHsgZXhwZWN0ZWRSZXZpc2lvbjogNCwgcmVxdWlyZVJldmlzaW9uOiB0cnVlIH0sXG4gICAgICByZXF1ZXN0SWQ6ICcxMjNlNDU2Ny1lODliLTQyZDMtYTQ1Ni00MjY2MTQxNzQwMDAnLFxuICAgICAgcmVzb2x1dGlvbjogJ2ludGVybmFsJyxcbiAgICB9O1xuXG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBzZXJ2aWNlLnVwZGF0ZU1ldGEoXG4gICAgICB7IGlkOiAnYnJhbmQtMScgfSxcbiAgICAgICdvaWQtMScsXG4gICAgICB7IG1ldGFNZXRhZGF0YTogeyBicmFuZElkOiAnYnJhbmQtMScgfSwgbWV0YWRhdGE6IHsgdGl0bGU6ICdVcGRhdGVkJyB9LCByZXZpc2lvbjogMTAwIH0sXG4gICAgICBudWxsLFxuICAgICAgb3B0aW9uc1xuICAgICk7XG5cbiAgICBleHBlY3QocmVzcG9uc2UpLnRvLmluY2x1ZGUoe1xuICAgICAgc3VjY2VzczogdHJ1ZSxcbiAgICAgIGFwcGxpY2F0aW9uU3RhdGU6ICdhcHBsaWVkJyxcbiAgICAgIGNvbW1pdHRlZFJldmlzaW9uOiA1LFxuICAgICAgcmVxdWVzdElkOiBvcHRpb25zLnJlcXVlc3RJZCxcbiAgICAgIHJlc29sdXRpb246ICdpbnRlcm5hbCcsXG4gICAgfSk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLmNvbW1pdHRlZFJlY29yZC5tZXRhZGF0YSkudG8uZGVlcC5lcXVhbCh7IHRpdGxlOiAnVXBkYXRlZCcgfSk7XG4gICAgZXhwZWN0KHJlY29yZENvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZS5maXJzdENhbGwuYXJnc1swXSkudG8uZGVlcC5lcXVhbCh7XG4gICAgICAkYW5kOiBbeyByZWRib3hPaWQ6ICdvaWQtMScsICdtZXRhTWV0YWRhdGEuYnJhbmRJZCc6ICdicmFuZC0xJyB9LCB7IHJldmlzaW9uOiA0IH1dLFxuICAgIH0pO1xuICAgIGV4cGVjdChyZWNvcmRDb2xsZWN0aW9uLmZpbmRPbmVBbmRVcGRhdGUuZmlyc3RDYWxsLmFyZ3NbMV0uJGluYykudG8uZGVlcC5lcXVhbCh7IHJldmlzaW9uOiAxLCByZWNvcmRWZXJzaW9uOiAxIH0pO1xuICAgIGV4cGVjdChyZWNvcmRDb2xsZWN0aW9uLmZpbmRPbmVBbmRVcGRhdGUuZmlyc3RDYWxsLmFyZ3NbMV0uJHNldCkudG8ubm90LmhhdmUucHJvcGVydHkoJ3JldmlzaW9uJyk7XG4gIH0pO1xuXG4gIGl0KCdjZXJ0aWZpZXMgc3RhbGUgYW5kIGRlbGV0ZWQgQ0FTIG5vLW1hdGNoIG91dGNvbWVzIHdpdGhvdXQgYSBmYWxsYmFjayB3cml0ZScsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICByZWNvcmRDb2xsZWN0aW9uLmZpbmRPbmVBbmRVcGRhdGUucmVzb2x2ZXMobnVsbCk7XG4gICAgcmVjb3JkQ29sbGVjdGlvbi5maW5kT25lLm9uRmlyc3RDYWxsKCkucmVzb2x2ZXMoe1xuICAgICAgcmVkYm94T2lkOiAnb2lkLTEnLFxuICAgICAgcmV2aXNpb246IDgsXG4gICAgICBtZXRhTWV0YWRhdGE6IHsgYnJhbmRJZDogJ2JyYW5kLTEnIH0sXG4gICAgfSk7XG5cbiAgICBjb25zdCBzdGFsZSA9IGF3YWl0IHNlcnZpY2UudXBkYXRlTWV0YSh7IGlkOiAnYnJhbmQtMScgfSwgJ29pZC0xJywgeyBtZXRhZGF0YToge30gfSwgbnVsbCwge1xuICAgICAgcHJlY29uZGl0aW9uOiB7IGV4cGVjdGVkUmV2aXNpb246IDcsIHJlcXVpcmVSZXZpc2lvbjogdHJ1ZSB9LFxuICAgIH0pO1xuICAgIGV4cGVjdChzdGFsZSkudG8uaW5jbHVkZSh7IGFwcGxpY2F0aW9uU3RhdGU6ICdub3QtYXBwbGllZCcsIG5vbkFwcGxpY2F0aW9uUmVhc29uOiAnc3RhbGUtcmV2aXNpb24nIH0pO1xuICAgIGV4cGVjdChyZWNvcmRDb2xsZWN0aW9uLmZpbmRPbmVBbmRVcGRhdGUuY2FsbENvdW50KS50by5lcXVhbCgxKTtcblxuICAgIHJlY29yZENvbGxlY3Rpb24uZmluZE9uZS5yZXNldEJlaGF2aW9yKCk7XG4gICAgcmVjb3JkQ29sbGVjdGlvbi5maW5kT25lLnJlc29sdmVzKG51bGwpO1xuICAgIGRlbGV0ZWRSZWNvcmRDb2xsZWN0aW9uLmZpbmRPbmUucmVzb2x2ZXMoe1xuICAgICAgcmVkYm94T2lkOiAnb2lkLTEnLFxuICAgICAgcmV2aXNpb246IDksXG4gICAgICBicmFuZElkOiAnYnJhbmQtMScsXG4gICAgICBsaWZlY3ljbGVTdGF0ZTogJ2RlbGV0ZWQnLFxuICAgIH0pO1xuICAgIGNvbnN0IGRlbGV0ZWQgPSBhd2FpdCBzZXJ2aWNlLnVwZGF0ZU1ldGEoeyBpZDogJ2JyYW5kLTEnIH0sICdvaWQtMScsIHsgbWV0YWRhdGE6IHt9IH0sIG51bGwsIHtcbiAgICAgIHByZWNvbmRpdGlvbjogeyBleHBlY3RlZFJldmlzaW9uOiA3LCByZXF1aXJlUmV2aXNpb246IHRydWUgfSxcbiAgICB9KTtcbiAgICBleHBlY3QoZGVsZXRlZCkudG8uaW5jbHVkZSh7IGFwcGxpY2F0aW9uU3RhdGU6ICdub3QtYXBwbGllZCcsIG5vbkFwcGxpY2F0aW9uUmVhc29uOiAnZGVsZXRlZCcgfSk7XG4gICAgZXhwZWN0KHJlY29yZENvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZS5jYWxsQ291bnQpLnRvLmVxdWFsKDIpO1xuICB9KTtcblxuICBpdCgnY2xhc3NpZmllcyBhIG5vLW1hdGNoIGluIGFub3RoZXIgYnJhbmQgd2l0aG91dCBleHBvc2luZyBpdHMgcmVjb3JkIHN0YXRlJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIHJlY29yZENvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZS5yZXNvbHZlcyhudWxsKTtcbiAgICByZWNvcmRDb2xsZWN0aW9uLmZpbmRPbmUucmVzb2x2ZXMoe1xuICAgICAgcmVkYm94T2lkOiAnb2lkLTEnLFxuICAgICAgcmV2aXNpb246IDIyLFxuICAgICAgbWV0YU1ldGFkYXRhOiB7IGJyYW5kSWQ6ICdicmFuZC0yJyB9LFxuICAgICAgbWV0YWRhdGE6IHsgc2VjcmV0OiAnbXVzdCBub3QgYmUgcmV0dXJuZWQnIH0sXG4gICAgfSk7XG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc2VydmljZS51cGRhdGVNZXRhKHsgaWQ6ICdicmFuZC0xJyB9LCAnb2lkLTEnLCB7IG1ldGFkYXRhOiB7fSB9LCBudWxsLCB7XG4gICAgICBwcmVjb25kaXRpb246IHsgZXhwZWN0ZWRSZXZpc2lvbjogMywgcmVxdWlyZVJldmlzaW9uOiB0cnVlIH0sXG4gICAgfSk7XG5cbiAgICBleHBlY3QocmVzdWx0Lm5vbkFwcGxpY2F0aW9uUmVhc29uKS50by5lcXVhbCgnYnJhbmQtbWlzbWF0Y2gnKTtcbiAgICBleHBlY3QocmVzdWx0LmNvbW1pdHRlZFJlY29yZCkudG8uZXF1YWwodW5kZWZpbmVkKTtcbiAgICBleHBlY3QocmVzdWx0Lm1ldGFkYXRhKS50by5lcXVhbChudWxsKTtcbiAgfSk7XG5cbiAgaXQoJ2tlZXBzIHRva2VubGVzcyBjb21wYXRpYmlsaXR5IHdoaWxlIGFkdmFuY2luZyBhIHNlcnZlciByZXZpc2lvbiBhdG9taWNhbGx5JywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIHJlY29yZENvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZS5yZXNvbHZlcyh7IHJlZGJveE9pZDogJ29pZC0xJywgcmV2aXNpb246IDEyLCBtZXRhZGF0YToge30gfSk7XG5cbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzZXJ2aWNlLnVwZGF0ZU1ldGEobnVsbCwgJ29pZC0xJywgeyByZXZpc2lvbjogMSwgbWV0YWRhdGE6IHt9IH0pO1xuXG4gICAgZXhwZWN0KHJlc3VsdCkudG8uaW5jbHVkZSh7IGFwcGxpY2F0aW9uU3RhdGU6ICdhcHBsaWVkJywgY29tbWl0dGVkUmV2aXNpb246IDEyIH0pO1xuICAgIGV4cGVjdChyZWNvcmRDb2xsZWN0aW9uLmZpbmRPbmVBbmRVcGRhdGUuZmlyc3RDYWxsLmFyZ3NbMF0uJGFuZFsxXSkudG8uZGVlcC5lcXVhbCh7XG4gICAgICAkb3I6IFt7IHJldmlzaW9uOiB7ICRsdDogTnVtYmVyLk1BWF9TQUZFX0lOVEVHRVIgfSB9LCB7IHJldmlzaW9uOiB7ICRleGlzdHM6IGZhbHNlIH0gfV0sXG4gICAgfSk7XG4gICAgZXhwZWN0KHJlY29yZENvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZS5maXJzdENhbGwuYXJnc1sxXS4kaW5jKS50by5kZWVwLmVxdWFsKHsgcmV2aXNpb246IDEsIHJlY29yZFZlcnNpb246IDEgfSk7XG4gICAgZXhwZWN0KHJlY29yZENvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZS5maXJzdENhbGwuYXJnc1sxXS4kc2V0KS50by5ub3QuaGF2ZS5wcm9wZXJ0eSgncmV2aXNpb24nKTtcbiAgfSk7XG5cbiAgaXQoJ2RvZXMgbm90IGNlcnRpZnkgYW4gdW5yZWNvZ25pemVkIG9yIHRocm93biBwb3N0LWRpc3BhdGNoIGRyaXZlciBmYWN0JywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIHJlY29yZENvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZS5yZXNvbHZlcyh7IG9rOiAxIH0pO1xuICAgIGNvbnN0IHVucmVjb2duaXplZCA9IGF3YWl0IHNlcnZpY2UudXBkYXRlTWV0YShudWxsLCAnb2lkLTEnLCB7IG1ldGFkYXRhOiB7fSB9LCBudWxsLCB7XG4gICAgICBwcmVjb25kaXRpb246IHsgZXhwZWN0ZWRSZXZpc2lvbjogMCwgcmVxdWlyZVJldmlzaW9uOiB0cnVlIH0sXG4gICAgfSk7XG4gICAgZXhwZWN0KHVucmVjb2duaXplZC5hcHBsaWNhdGlvblN0YXRlKS50by5lcXVhbCgndW5rbm93bicpO1xuICAgIGV4cGVjdCh1bnJlY29nbml6ZWQubm9uQXBwbGljYXRpb25SZWFzb24pLnRvLmVxdWFsKHVuZGVmaW5lZCk7XG5cbiAgICByZWNvcmRDb2xsZWN0aW9uLmZpbmRPbmVBbmRVcGRhdGUucmVzb2x2ZXModW5kZWZpbmVkKTtcbiAgICBjb25zdCBtaXNzaW5nRHJpdmVyRmFjdCA9IGF3YWl0IHNlcnZpY2UudXBkYXRlTWV0YShudWxsLCAnb2lkLTEnLCB7IG1ldGFkYXRhOiB7fSB9LCBudWxsLCB7XG4gICAgICBwcmVjb25kaXRpb246IHsgZXhwZWN0ZWRSZXZpc2lvbjogMCwgcmVxdWlyZVJldmlzaW9uOiB0cnVlIH0sXG4gICAgfSk7XG4gICAgZXhwZWN0KG1pc3NpbmdEcml2ZXJGYWN0LmFwcGxpY2F0aW9uU3RhdGUpLnRvLmVxdWFsKCd1bmtub3duJyk7XG4gICAgZXhwZWN0KG1pc3NpbmdEcml2ZXJGYWN0Lm5vbkFwcGxpY2F0aW9uUmVhc29uKS50by5lcXVhbCh1bmRlZmluZWQpO1xuXG4gICAgcmVjb3JkQ29sbGVjdGlvbi5maW5kT25lQW5kVXBkYXRlLnJlamVjdHMobmV3IEVycm9yKCdjb25uZWN0aW9uIGNsb3NlZCBhZnRlciBkaXNwYXRjaCcpKTtcbiAgICBjb25zdCB0aHJvd24gPSBhd2FpdCBzZXJ2aWNlLnVwZGF0ZU1ldGEobnVsbCwgJ29pZC0xJywgeyBtZXRhZGF0YToge30gfSwgbnVsbCwge1xuICAgICAgcHJlY29uZGl0aW9uOiB7IGV4cGVjdGVkUmV2aXNpb246IDAsIHJlcXVpcmVSZXZpc2lvbjogdHJ1ZSB9LFxuICAgIH0pO1xuICAgIGV4cGVjdCh0aHJvd24uYXBwbGljYXRpb25TdGF0ZSkudG8uZXF1YWwoJ3Vua25vd24nKTtcbiAgICBleHBlY3QodGhyb3duLm5vbkFwcGxpY2F0aW9uUmVhc29uKS50by5lcXVhbCh1bmRlZmluZWQpO1xuICB9KTtcblxuICBpdCgnZG9lcyBub3QgY2VydGlmeSBhIGRyaXZlciBkb2N1bWVudCB3aXRoIGFuIGluY29uc2lzdGVudCBhZHZhbmNlZCByZXZpc2lvbicsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICByZWNvcmRDb2xsZWN0aW9uLmZpbmRPbmVBbmRVcGRhdGUucmVzb2x2ZXMoeyByZWRib3hPaWQ6ICdvaWQtMScsIHJldmlzaW9uOiA5IH0pO1xuXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc2VydmljZS51cGRhdGVNZXRhKG51bGwsICdvaWQtMScsIHsgbWV0YWRhdGE6IHt9IH0sIG51bGwsIHtcbiAgICAgIHByZWNvbmRpdGlvbjogeyBleHBlY3RlZFJldmlzaW9uOiA0LCByZXF1aXJlUmV2aXNpb246IHRydWUgfSxcbiAgICB9KTtcblxuICAgIGV4cGVjdChyZXN1bHQuYXBwbGljYXRpb25TdGF0ZSkudG8uZXF1YWwoJ3Vua25vd24nKTtcbiAgICBleHBlY3QocmVzdWx0Lm5vbkFwcGxpY2F0aW9uUmVhc29uKS50by5lcXVhbCh1bmRlZmluZWQpO1xuICB9KTtcblxuICBpdCgncmVmdXNlcyBtdXRhdGlvbiBiZWZvcmUgdGhlIHR5cGVkIHJlY29yZCBoYW5kbGUgaXMgaW5pdGlhbGl6ZWQnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgc2VydmljZS5yZWNvcmRDb2wgPSB1bmRlZmluZWQ7XG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBzZXJ2aWNlLnVwZGF0ZU1ldGEobnVsbCwgJ29pZC0xJywgeyBtZXRhZGF0YToge30gfSwgbnVsbCwge1xuICAgICAgcHJlY29uZGl0aW9uOiB7IGV4cGVjdGVkUmV2aXNpb246IDAsIHJlcXVpcmVSZXZpc2lvbjogdHJ1ZSB9LFxuICAgIH0pO1xuXG4gICAgZXhwZWN0KHJlc3BvbnNlKS50by5pbmNsdWRlKHtcbiAgICAgIGFwcGxpY2F0aW9uU3RhdGU6ICdub3QtYXBwbGllZCcsXG4gICAgICBub25BcHBsaWNhdGlvblJlYXNvbjogJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnLFxuICAgIH0pO1xuICAgIGV4cGVjdChSZWNvcmQudXBkYXRlT25lLm5vdENhbGxlZCkudG8uZXF1YWwodHJ1ZSk7XG4gIH0pO1xuXG4gIGl0KCdmYWlscyBjbG9zZWQgYmVmb3JlIGRpc3BhdGNoIHdoZW4gYW4gZXhhY3QgcmV2aXNpb24gY2Fubm90IGJlIGFkdmFuY2VkJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS51cGRhdGVNZXRhKG51bGwsICdvaWQtMScsIHsgbWV0YWRhdGE6IHt9IH0sIG51bGwsIHtcbiAgICAgIHByZWNvbmRpdGlvbjogeyBleHBlY3RlZFJldmlzaW9uOiBOdW1iZXIuTUFYX1NBRkVfSU5URUdFUiwgcmVxdWlyZVJldmlzaW9uOiB0cnVlIH0sXG4gICAgfSk7XG5cbiAgICBleHBlY3QocmVzcG9uc2UpLnRvLmluY2x1ZGUoe1xuICAgICAgYXBwbGljYXRpb25TdGF0ZTogJ25vdC1hcHBsaWVkJyxcbiAgICAgIG5vbkFwcGxpY2F0aW9uUmVhc29uOiAnY2FwYWJpbGl0eS11bmF2YWlsYWJsZScsXG4gICAgfSk7XG4gICAgZXhwZWN0KHJlY29yZENvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZS5ub3RDYWxsZWQpLnRvLmVxdWFsKHRydWUpO1xuICB9KTtcblxuICBpdCgncmVqZWN0cyBtYWxmb3JtZWQgcnVudGltZSBwcmVjb25kaXRpb25zIHdpdGhvdXQgZGlzcGF0Y2gnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgbWlzc2luZ1JlcXVpcmVGbGFnID0gYXdhaXQgc2VydmljZS51cGRhdGVNZXRhKG51bGwsICdvaWQtMScsIHsgbWV0YWRhdGE6IHt9IH0sIG51bGwsIHtcbiAgICAgIHByZWNvbmRpdGlvbjogeyBleHBlY3RlZFJldmlzaW9uOiAwIH0gYXMgYW55LFxuICAgIH0pO1xuICAgIGNvbnN0IGludmFsaWRSZXZpc2lvbiA9IGF3YWl0IHNlcnZpY2UudXBkYXRlTWV0YShudWxsLCAnb2lkLTEnLCB7IG1ldGFkYXRhOiB7fSB9LCBudWxsLCB7XG4gICAgICBwcmVjb25kaXRpb246IHsgZXhwZWN0ZWRSZXZpc2lvbjogJzAnLCByZXF1aXJlUmV2aXNpb246IHRydWUgfSBhcyBhbnksXG4gICAgfSk7XG5cbiAgICBleHBlY3QobWlzc2luZ1JlcXVpcmVGbGFnLm5vbkFwcGxpY2F0aW9uUmVhc29uKS50by5lcXVhbCgnY2FwYWJpbGl0eS11bmF2YWlsYWJsZScpO1xuICAgIGV4cGVjdChpbnZhbGlkUmV2aXNpb24ubm9uQXBwbGljYXRpb25SZWFzb24pLnRvLmVxdWFsKCdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJyk7XG4gICAgZXhwZWN0KHJlY29yZENvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZS5ub3RDYWxsZWQpLnRvLmVxdWFsKHRydWUpO1xuICB9KTtcblxuICBpdCgnYWxsb3dzIGV4YWN0bHkgb25lIG9mIHR3byBjbGllbnRzIHRvIGluaXRpYWxpemUgYSBtaXNzaW5nIGxlZ2FjeSByZXZpc2lvbicsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBsZXQgc3RvcmVkOiBhbnkgPSB7XG4gICAgICByZWRib3hPaWQ6ICdvaWQtbGVnYWN5JyxcbiAgICAgIG1ldGFNZXRhZGF0YTogeyBicmFuZElkOiAnYnJhbmQtMScgfSxcbiAgICAgIG1ldGFkYXRhOiB7IHRpdGxlOiAnT3JpZ2luYWwnIH0sXG4gICAgfTtcbiAgICBjb25zdCBhdG9taWNDb2xsZWN0aW9uID0ge1xuICAgICAgZmluZE9uZUFuZFVwZGF0ZTogc2FuZGJveC5zdHViKCkuY2FsbHNGYWtlKGFzeW5jIChfZmlsdGVyOiBhbnksIHVwZGF0ZTogYW55KSA9PiB7XG4gICAgICAgIGlmICghc3RvcmVkIHx8IHN0b3JlZC5yZXZpc2lvbiAhPT0gdW5kZWZpbmVkKSByZXR1cm4gbnVsbDtcbiAgICAgICAgc3RvcmVkID0geyAuLi5zdG9yZWQsIC4uLnVwZGF0ZS4kc2V0LCByZXZpc2lvbjogMSB9O1xuICAgICAgICByZXR1cm4geyAuLi5zdG9yZWQgfTtcbiAgICAgIH0pLFxuICAgICAgZmluZE9uZUFuZERlbGV0ZTogc2FuZGJveC5zdHViKCksXG4gICAgICBmaW5kT25lOiBzYW5kYm94LnN0dWIoKS5jYWxsc0Zha2UoYXN5bmMgKCkgPT4gKHN0b3JlZCA/IHsgLi4uc3RvcmVkIH0gOiBudWxsKSksXG4gICAgfTtcbiAgICBjb25zdCB0b21ic3RvbmVDb2xsZWN0aW9uID0ge1xuICAgICAgZmluZE9uZUFuZFVwZGF0ZTogc2FuZGJveC5zdHViKCksXG4gICAgICBmaW5kT25lQW5kRGVsZXRlOiBzYW5kYm94LnN0dWIoKSxcbiAgICAgIGZpbmRPbmU6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKG51bGwpLFxuICAgIH07XG4gICAgY29uc3QgU2VydmljZUNsYXNzID0gc2VydmljZS5jb25zdHJ1Y3RvcjtcbiAgICBjb25zdCBmaXJzdFNlcnZpY2UgPSBuZXcgU2VydmljZUNsYXNzKG93bmVyLCBjb2xsYWJvcmF0b3JzKTtcbiAgICBjb25zdCBzZWNvbmRTZXJ2aWNlID0gbmV3IFNlcnZpY2VDbGFzcyhvd25lciwgY29sbGFib3JhdG9ycyk7XG4gICAgZmlyc3RTZXJ2aWNlLl9yZXF1aXJlZEluZGljZXNSZWFkeSA9IHRydWU7XG4gICAgc2Vjb25kU2VydmljZS5fcmVxdWlyZWRJbmRpY2VzUmVhZHkgPSB0cnVlO1xuICAgIGZpcnN0U2VydmljZS5yZWNvcmRDb2wgPSBhdG9taWNDb2xsZWN0aW9uO1xuICAgIGZpcnN0U2VydmljZS5kZWxldGVkUmVjb3JkQ29sID0gdG9tYnN0b25lQ29sbGVjdGlvbjtcbiAgICBzZWNvbmRTZXJ2aWNlLnJlY29yZENvbCA9IGF0b21pY0NvbGxlY3Rpb247XG4gICAgc2Vjb25kU2VydmljZS5kZWxldGVkUmVjb3JkQ29sID0gdG9tYnN0b25lQ29sbGVjdGlvbjtcbiAgICBjb25zdCBvcHRpb25zID0geyBwcmVjb25kaXRpb246IHsgZXhwZWN0ZWRSZXZpc2lvbjogMCwgcmVxdWlyZVJldmlzaW9uOiB0cnVlIH0gfTtcblxuICAgIGNvbnN0IHJlc3VsdHMgPSBhd2FpdCBQcm9taXNlLmFsbChbXG4gICAgICBmaXJzdFNlcnZpY2UudXBkYXRlTWV0YSh7IGlkOiAnYnJhbmQtMScgfSwgJ29pZC1sZWdhY3knLCB7IG1ldGFkYXRhOiB7IHRpdGxlOiAnRmlyc3QnIH0gfSwgbnVsbCwgb3B0aW9ucyksXG4gICAgICBzZWNvbmRTZXJ2aWNlLnVwZGF0ZU1ldGEoeyBpZDogJ2JyYW5kLTEnIH0sICdvaWQtbGVnYWN5JywgeyBtZXRhZGF0YTogeyB0aXRsZTogJ1NlY29uZCcgfSB9LCBudWxsLCBvcHRpb25zKSxcbiAgICBdKTtcblxuICAgIGV4cGVjdChyZXN1bHRzLmZpbHRlcigocmVzdWx0OiBhbnkpID0+IHJlc3VsdC5hcHBsaWNhdGlvblN0YXRlID09PSAnYXBwbGllZCcpKS50by5oYXZlLmxlbmd0aCgxKTtcbiAgICBleHBlY3QocmVzdWx0cy5maWx0ZXIoKHJlc3VsdDogYW55KSA9PiByZXN1bHQubm9uQXBwbGljYXRpb25SZWFzb24gPT09ICdzdGFsZS1yZXZpc2lvbicpKS50by5oYXZlLmxlbmd0aCgxKTtcbiAgICBleHBlY3Qoc3RvcmVkLnJldmlzaW9uKS50by5lcXVhbCgxKTtcbiAgICBleHBlY3QoYXRvbWljQ29sbGVjdGlvbi5maW5kT25lQW5kVXBkYXRlLmZpcnN0Q2FsbC5hcmdzWzBdLiRhbmRbMV0pLnRvLmRlZXAuZXF1YWwoe1xuICAgICAgJG9yOiBbeyByZXZpc2lvbjogMCB9LCB7IHJldmlzaW9uOiB7ICRleGlzdHM6IGZhbHNlIH0gfV0sXG4gICAgfSk7XG4gIH0pO1xuXG4gIGl0KCdtYWtlcyB1cGRhdGUvcmVtb3ZlIHJhY2VzIG9uZS13aW5uZXIgYXQgdGhlIHNoYXJlZCBuYXRpdmUgY29sbGVjdGlvbicsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBsZXQgc3RvcmVkOiBhbnkgPSB7XG4gICAgICByZWRib3hPaWQ6ICdvaWQtcmFjZScsXG4gICAgICByZXZpc2lvbjogMyxcbiAgICAgIG1ldGFNZXRhZGF0YTogeyBicmFuZElkOiAnYnJhbmQtMScgfSxcbiAgICAgIG1ldGFkYXRhOiB7IHRpdGxlOiAnT3JpZ2luYWwnIH0sXG4gICAgfTtcbiAgICBjb25zdCBleHBlY3RlZEZyb21GaWx0ZXIgPSAoZmlsdGVyOiBhbnkpID0+IGZpbHRlci4kYW5kWzFdLnJldmlzaW9uO1xuICAgIGNvbnN0IGF0b21pY0NvbGxlY3Rpb24gPSB7XG4gICAgICBmaW5kT25lQW5kVXBkYXRlOiBzYW5kYm94LnN0dWIoKS5jYWxsc0Zha2UoYXN5bmMgKGZpbHRlcjogYW55LCB1cGRhdGU6IGFueSkgPT4ge1xuICAgICAgICBpZiAoIXN0b3JlZCB8fCBzdG9yZWQucmV2aXNpb24gIT09IGV4cGVjdGVkRnJvbUZpbHRlcihmaWx0ZXIpKSByZXR1cm4gbnVsbDtcbiAgICAgICAgc3RvcmVkID0geyAuLi5zdG9yZWQsIC4uLnVwZGF0ZS4kc2V0LCByZXZpc2lvbjogc3RvcmVkLnJldmlzaW9uICsgMSB9O1xuICAgICAgICByZXR1cm4geyAuLi5zdG9yZWQgfTtcbiAgICAgIH0pLFxuICAgICAgZmluZE9uZUFuZERlbGV0ZTogc2FuZGJveC5zdHViKCkuY2FsbHNGYWtlKGFzeW5jIChmaWx0ZXI6IGFueSkgPT4ge1xuICAgICAgICBpZiAoIXN0b3JlZCB8fCBzdG9yZWQucmV2aXNpb24gIT09IGV4cGVjdGVkRnJvbUZpbHRlcihmaWx0ZXIpKSByZXR1cm4gbnVsbDtcbiAgICAgICAgY29uc3QgcmVtb3ZlZCA9IHN0b3JlZDtcbiAgICAgICAgc3RvcmVkID0gbnVsbDtcbiAgICAgICAgcmV0dXJuIHJlbW92ZWQ7XG4gICAgICB9KSxcbiAgICAgIGZpbmRPbmU6IHNhbmRib3guc3R1YigpLmNhbGxzRmFrZShhc3luYyAoKSA9PiAoc3RvcmVkID8geyAuLi5zdG9yZWQgfSA6IG51bGwpKSxcbiAgICB9O1xuICAgIHNlcnZpY2UucmVjb3JkQ29sID0gYXRvbWljQ29sbGVjdGlvbjtcbiAgICBjb25zdCBvcHRpb25zID0geyBwcmVjb25kaXRpb246IHsgZXhwZWN0ZWRSZXZpc2lvbjogMywgcmVxdWlyZVJldmlzaW9uOiB0cnVlIH0gfTtcblxuICAgIGNvbnN0IFt1cGRhdGUsIHJlbW92ZV0gPSBhd2FpdCBQcm9taXNlLmFsbChbXG4gICAgICBzZXJ2aWNlLnVwZGF0ZU1ldGEoXG4gICAgICAgIHsgaWQ6ICdicmFuZC0xJyB9LFxuICAgICAgICAnb2lkLXJhY2UnLFxuICAgICAgICB7IG1ldGFNZXRhZGF0YTogeyBicmFuZElkOiAnYnJhbmQtMScgfSwgbWV0YWRhdGE6IHsgdGl0bGU6ICdXaW5uZXInIH0gfSxcbiAgICAgICAgbnVsbCxcbiAgICAgICAgb3B0aW9uc1xuICAgICAgKSxcbiAgICAgIHNlcnZpY2UucmVtb3ZlQWN0aXZlUmVjb3JkKHsgaWQ6ICdicmFuZC0xJyB9LCAnb2lkLXJhY2UnLCBvcHRpb25zKSxcbiAgICBdKTtcblxuICAgIGV4cGVjdCh1cGRhdGUuYXBwbGljYXRpb25TdGF0ZSkudG8uZXF1YWwoJ2FwcGxpZWQnKTtcbiAgICBleHBlY3QodXBkYXRlLmNvbW1pdHRlZFJldmlzaW9uKS50by5lcXVhbCg0KTtcbiAgICBleHBlY3QocmVtb3ZlLmFwcGxpY2F0aW9uU3RhdGUpLnRvLmVxdWFsKCdub3QtYXBwbGllZCcpO1xuICAgIGV4cGVjdChyZW1vdmUubm9uQXBwbGljYXRpb25SZWFzb24pLnRvLmVxdWFsKCdzdGFsZS1yZXZpc2lvbicpO1xuICAgIGV4cGVjdChzdG9yZWQucmV2aXNpb24pLnRvLmVxdWFsKDQpO1xuICB9KTtcblxuICBpdCgnbWFrZXMgcmVtb3ZhbCB0aGUgc29sZSB3aW5uZXIgd2hlbiBpdCByZWFjaGVzIHRoZSBzaGFyZWQgcmV2aXNpb24gZmlyc3QnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgbGV0IHN0b3JlZDogYW55ID0ge1xuICAgICAgcmVkYm94T2lkOiAnb2lkLXJlbW92ZS13aW5zJyxcbiAgICAgIHJldmlzaW9uOiAzLFxuICAgICAgbWV0YU1ldGFkYXRhOiB7IGJyYW5kSWQ6ICdicmFuZC0xJyB9LFxuICAgICAgbWV0YWRhdGE6IHsgdGl0bGU6ICdPcmlnaW5hbCcgfSxcbiAgICB9O1xuICAgIGNvbnN0IGF0b21pY0NvbGxlY3Rpb24gPSB7XG4gICAgICBmaW5kT25lQW5kRGVsZXRlOiBzYW5kYm94LnN0dWIoKS5jYWxsc0Zha2UoYXN5bmMgKGZpbHRlcjogYW55KSA9PiB7XG4gICAgICAgIGlmICghc3RvcmVkIHx8IHN0b3JlZC5yZXZpc2lvbiAhPT0gZmlsdGVyLiRhbmRbMV0ucmV2aXNpb24pIHJldHVybiBudWxsO1xuICAgICAgICBjb25zdCByZW1vdmVkID0gc3RvcmVkO1xuICAgICAgICBzdG9yZWQgPSBudWxsO1xuICAgICAgICByZXR1cm4gcmVtb3ZlZDtcbiAgICAgIH0pLFxuICAgICAgZmluZE9uZUFuZFVwZGF0ZTogc2FuZGJveC5zdHViKCkuY2FsbHNGYWtlKGFzeW5jICgpID0+IG51bGwpLFxuICAgICAgZmluZE9uZTogc2FuZGJveC5zdHViKCkuY2FsbHNGYWtlKGFzeW5jICgpID0+IChzdG9yZWQgPyB7IC4uLnN0b3JlZCB9IDogbnVsbCkpLFxuICAgIH07XG4gICAgc2VydmljZS5yZWNvcmRDb2wgPSBhdG9taWNDb2xsZWN0aW9uO1xuICAgIGNvbnN0IG9wdGlvbnMgPSB7IHByZWNvbmRpdGlvbjogeyBleHBlY3RlZFJldmlzaW9uOiAzLCByZXF1aXJlUmV2aXNpb246IHRydWUgfSB9O1xuXG4gICAgY29uc3QgcmVtb3ZlZCA9IGF3YWl0IHNlcnZpY2UucmVtb3ZlQWN0aXZlUmVjb3JkKHsgaWQ6ICdicmFuZC0xJyB9LCAnb2lkLXJlbW92ZS13aW5zJywgb3B0aW9ucyk7XG4gICAgY29uc3QgdXBkYXRlID0gYXdhaXQgc2VydmljZS51cGRhdGVNZXRhKFxuICAgICAgeyBpZDogJ2JyYW5kLTEnIH0sXG4gICAgICAnb2lkLXJlbW92ZS13aW5zJyxcbiAgICAgIHsgbWV0YU1ldGFkYXRhOiB7IGJyYW5kSWQ6ICdicmFuZC0xJyB9LCBtZXRhZGF0YTogeyB0aXRsZTogJ1RvbyBsYXRlJyB9IH0sXG4gICAgICBudWxsLFxuICAgICAgb3B0aW9uc1xuICAgICk7XG5cbiAgICBleHBlY3QocmVtb3ZlZCkudG8uaW5jbHVkZSh7IGFwcGxpY2F0aW9uU3RhdGU6ICdhcHBsaWVkJywgY29tbWl0dGVkUmV2aXNpb246IDMgfSk7XG4gICAgZXhwZWN0KHVwZGF0ZSkudG8uaW5jbHVkZSh7IGFwcGxpY2F0aW9uU3RhdGU6ICdub3QtYXBwbGllZCcsIG5vbkFwcGxpY2F0aW9uUmVhc29uOiAnbm90LWZvdW5kJyB9KTtcbiAgICBleHBlY3Qoc3RvcmVkKS50by5lcXVhbChudWxsKTtcbiAgfSk7XG5cbiAgaXQoJ2NvbmRpdGlvbmFsbHkgdXBkYXRlcy9yZW1vdmVzIHRvbWJzdG9uZXMgYW5kIHBlcnNpc3RzIGJvdW5kZWQgcmVxdWVzdCBsaW5rYWdlJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IHJlcXVlc3RJZCA9ICcxMjNlNDU2Ny1lODliLTQyZDMtYTQ1Ni00MjY2MTQxNzQwMDAnO1xuICAgIGRlbGV0ZWRSZWNvcmRDb2xsZWN0aW9uLmZpbmRPbmVBbmRVcGRhdGUuY2FsbHNGYWtlKGFzeW5jIChfZmlsdGVyOiBhbnksIHVwZGF0ZTogYW55KSA9PiAoe1xuICAgICAgcmVkYm94T2lkOiAnb2lkLTEnLFxuICAgICAgcmV2aXNpb246IDYsXG4gICAgICBicmFuZElkOiAnYnJhbmQtMScsXG4gICAgICAuLi51cGRhdGUuJHNldCxcbiAgICB9KSk7XG4gICAgY29uc3Qgb3BlcmF0aW9uID0ge1xuICAgICAgb3BlcmF0aW9uSWQ6ICcxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEnLFxuICAgICAga2luZDogJ3Jlc3RvcmUnLFxuICAgICAgcmVxdWVzdElkOiAnMDAwMDAwMDAtMDAwMC00MDAwLTgwMDAtMDAwMDAwMDAwMDAwJyxcbiAgICAgIHNvdXJjZVJldmlzaW9uOiA1LFxuICAgICAgdGFyZ2V0UmV2aXNpb246IDYsXG4gICAgICBzdGFydGVkQXQ6ICcyMDI2LTA4LTIzVDAwOjAwOjAwLjAwMFonLFxuICAgICAgdXBkYXRlZEF0OiAnMjAyNi0wOC0yM1QwMDowMDowMS4wMDBaJyxcbiAgICAgIGF0dGVtcHRzOiAxLFxuICAgIH07XG4gICAgY29uc3Qgb3B0aW9ucyA9IHtcbiAgICAgIHByZWNvbmRpdGlvbjogeyBleHBlY3RlZFJldmlzaW9uOiA1LCByZXF1aXJlUmV2aXNpb246IHRydWUgfSxcbiAgICAgIHJlcXVlc3RJZCxcbiAgICAgIGxpZmVjeWNsZTogeyBleHBlY3RlZFN0YXRlOiAnZGVsZXRlZCcsIG9wZXJhdGlvbklkOiBvcGVyYXRpb24ub3BlcmF0aW9uSWQgfSxcbiAgICB9O1xuXG4gICAgY29uc3QgdXBkYXRlZCA9IGF3YWl0IHNlcnZpY2UudXBkYXRlVG9tYnN0b25lKFxuICAgICAgeyBpZDogJ2JyYW5kLTEnIH0sXG4gICAgICAnb2lkLTEnLFxuICAgICAge1xuICAgICAgICByZXZpc2lvbjogOTk5LFxuICAgICAgICBsaWZlY3ljbGVTdGF0ZTogJ3Jlc3RvcmUtcGVuZGluZycsXG4gICAgICAgIGxpZmVjeWNsZU9wZXJhdGlvbjogb3BlcmF0aW9uLFxuICAgICAgICBkZWxldGVkUmVjb3JkTWV0YWRhdGE6IHtcbiAgICAgICAgICByZWRib3hPaWQ6ICdvaWQtMScsXG4gICAgICAgICAgcmV2aXNpb246IDUsXG4gICAgICAgICAgbWV0YU1ldGFkYXRhOiB7IGJyYW5kSWQ6ICdicmFuZC0xJyB9LFxuICAgICAgICAgIG1ldGFkYXRhOiB7fSxcbiAgICAgICAgfSxcbiAgICAgIH0sXG4gICAgICBvcHRpb25zXG4gICAgKTtcbiAgICBleHBlY3QodXBkYXRlZCkudG8uaW5jbHVkZSh7IGFwcGxpY2F0aW9uU3RhdGU6ICdhcHBsaWVkJywgY29tbWl0dGVkUmV2aXNpb246IDYsIHJlcXVlc3RJZCB9KTtcbiAgICBjb25zdCBwZXJzaXN0ZWQgPSBkZWxldGVkUmVjb3JkQ29sbGVjdGlvbi5maW5kT25lQW5kVXBkYXRlLmZpcnN0Q2FsbC5hcmdzWzFdLiRzZXQ7XG4gICAgZXhwZWN0KHBlcnNpc3RlZCkudG8ubm90LmhhdmUucHJvcGVydHkoJ3JldmlzaW9uJyk7XG4gICAgZXhwZWN0KHBlcnNpc3RlZC5kZWxldGVkUmVjb3JkTWV0YWRhdGEpLnRvLm5vdC5oYXZlLnByb3BlcnR5KCdyZXZpc2lvbicpO1xuICAgIGV4cGVjdChwZXJzaXN0ZWQubGlmZWN5Y2xlT3BlcmF0aW9uLnJlcXVlc3RJZCkudG8uZXF1YWwob3BlcmF0aW9uLnJlcXVlc3RJZCk7XG4gICAgZXhwZWN0KHVwZGF0ZWQucmVxdWVzdElkKS50by5lcXVhbChyZXF1ZXN0SWQpO1xuICAgIGV4cGVjdChkZWxldGVkUmVjb3JkQ29sbGVjdGlvbi5maW5kT25lQW5kVXBkYXRlLmZpcnN0Q2FsbC5hcmdzWzBdLiRhbmQpLnRvLmRlZXAuaW5jbHVkZS5tZW1iZXJzKFtcbiAgICAgIHsgbGlmZWN5Y2xlU3RhdGU6ICdkZWxldGVkJyB9LFxuICAgICAgeyAnbGlmZWN5Y2xlT3BlcmF0aW9uLm9wZXJhdGlvbklkJzogb3BlcmF0aW9uLm9wZXJhdGlvbklkIH0sXG4gICAgXSk7XG5cbiAgICBkZWxldGVkUmVjb3JkQ29sbGVjdGlvbi5maW5kT25lQW5kRGVsZXRlLnJlc29sdmVzKHtcbiAgICAgIHJlZGJveE9pZDogJ29pZC0xJyxcbiAgICAgIHJldmlzaW9uOiA2LFxuICAgICAgYnJhbmRJZDogJ2JyYW5kLTEnLFxuICAgICAgbGlmZWN5Y2xlU3RhdGU6ICdyZXN0b3JlLXBlbmRpbmcnLFxuICAgIH0pO1xuICAgIGNvbnN0IHJlbW92ZWQgPSBhd2FpdCBzZXJ2aWNlLnJlbW92ZVRvbWJzdG9uZSh7IGlkOiAnYnJhbmQtMScgfSwgJ29pZC0xJywge1xuICAgICAgcHJlY29uZGl0aW9uOiB7IGV4cGVjdGVkUmV2aXNpb246IDYsIHJlcXVpcmVSZXZpc2lvbjogdHJ1ZSB9LFxuICAgICAgcmVxdWVzdElkLFxuICAgICAgbGlmZWN5Y2xlOiB7IGV4cGVjdGVkU3RhdGU6ICdyZXN0b3JlLXBlbmRpbmcnLCBvcGVyYXRpb25JZDogb3BlcmF0aW9uLm9wZXJhdGlvbklkIH0sXG4gICAgfSk7XG4gICAgZXhwZWN0KHJlbW92ZWQpLnRvLmluY2x1ZGUoeyBhcHBsaWNhdGlvblN0YXRlOiAnYXBwbGllZCcsIGNvbW1pdHRlZFJldmlzaW9uOiA2LCByZXF1ZXN0SWQgfSk7XG4gICAgZXhwZWN0KHJlbW92ZWQucmVtb3ZlZFJlY29yZC5saWZlY3ljbGVTdGF0ZSkudG8uZXF1YWwoJ3Jlc3RvcmUtcGVuZGluZycpO1xuICB9KTtcblxuICBpdCgncmVqZWN0cyBtYWxmb3JtZWQgb3IgaW5jb25zaXN0ZW50IGxpZmVjeWNsZSBjYW5kaWRhdGVzIGJlZm9yZSBkaXNwYXRjaCcsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCBvcHRpb25zID0ge1xuICAgICAgcHJlY29uZGl0aW9uOiB7IGV4cGVjdGVkUmV2aXNpb246IDUsIHJlcXVpcmVSZXZpc2lvbjogdHJ1ZSB9LFxuICAgICAgbGlmZWN5Y2xlOiB7IGV4cGVjdGVkU3RhdGU6ICdkZWxldGVkJyBhcyBjb25zdCB9LFxuICAgIH07XG4gICAgY29uc3QgbWFsZm9ybWVkID0gYXdhaXQgc2VydmljZS51cGRhdGVUb21ic3RvbmUoXG4gICAgICB7IGlkOiAnYnJhbmQtMScgfSxcbiAgICAgICdvaWQtMScsXG4gICAgICB7IGxpZmVjeWNsZU9wZXJhdGlvbjogJ2NsaWVudC12YWx1ZScgfSxcbiAgICAgIG9wdGlvbnNcbiAgICApO1xuICAgIGNvbnN0IGluY29uc2lzdGVudCA9IGF3YWl0IHNlcnZpY2UudXBkYXRlVG9tYnN0b25lKFxuICAgICAgeyBpZDogJ2JyYW5kLTEnIH0sXG4gICAgICAnb2lkLTEnLFxuICAgICAge1xuICAgICAgICBsaWZlY3ljbGVPcGVyYXRpb246IHtcbiAgICAgICAgICBvcGVyYXRpb25JZDogJzExMTExMTExLTExMTEtNDExMS04MTExLTExMTExMTExMTExMScsXG4gICAgICAgICAga2luZDogJ3Jlc3RvcmUnLFxuICAgICAgICAgIHJlcXVlc3RJZDogJzEyM2U0NTY3LWU4OWItNDJkMy1hNDU2LTQyNjYxNDE3NDAwMCcsXG4gICAgICAgICAgc291cmNlUmV2aXNpb246IDQsXG4gICAgICAgICAgdGFyZ2V0UmV2aXNpb246IDcsXG4gICAgICAgICAgc3RhcnRlZEF0OiAnMjAyNi0wOC0yM1QwMDowMDowMC4wMDBaJyxcbiAgICAgICAgICB1cGRhdGVkQXQ6ICcyMDI2LTA4LTIzVDAwOjAwOjAxLjAwMFonLFxuICAgICAgICAgIGF0dGVtcHRzOiAxLFxuICAgICAgICB9LFxuICAgICAgfSxcbiAgICAgIG9wdGlvbnNcbiAgICApO1xuXG4gICAgZXhwZWN0KG1hbGZvcm1lZC5ub25BcHBsaWNhdGlvblJlYXNvbikudG8uZXF1YWwoJ2xpZmVjeWNsZS1jb25mbGljdCcpO1xuICAgIGV4cGVjdChpbmNvbnNpc3RlbnQubm9uQXBwbGljYXRpb25SZWFzb24pLnRvLmVxdWFsKCdsaWZlY3ljbGUtY29uZmxpY3QnKTtcbiAgICBleHBlY3QoZGVsZXRlZFJlY29yZENvbGxlY3Rpb24uZmluZE9uZUFuZFVwZGF0ZS5ub3RDYWxsZWQpLnRvLmVxdWFsKHRydWUpO1xuICB9KTtcblxuICBpdCgnYXRvbWljYWxseSBjcmVhdGVzIG9uZSBvd25lZCB0b21ic3RvbmUgaW50ZW50IGFuZCBtYWtlcyBkdXBsaWNhdGUgZGVsaXZlcnkgaWRlbXBvdGVudCcsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCBvcGVyYXRpb25JZCA9ICcxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEnO1xuICAgIGNvbnN0IHRvbWJzdG9uZSA9IHtcbiAgICAgIHJlZGJveE9pZDogJ29pZC0xJyxcbiAgICAgIHJldmlzaW9uOiA2LFxuICAgICAgYnJhbmRJZDogJ2JyYW5kLTEnLFxuICAgICAgbGlmZWN5Y2xlU3RhdGU6ICdkZWxldGUtcGVuZGluZycsXG4gICAgICBsaWZlY3ljbGVPcGVyYXRpb246IHtcbiAgICAgICAgb3BlcmF0aW9uSWQsXG4gICAgICAgIGtpbmQ6ICdkZWxldGUnLFxuICAgICAgICByZXF1ZXN0SWQ6ICcyMjIyMjIyMi0yMjIyLTQyMjItODIyMi0yMjIyMjIyMjIyMjInLFxuICAgICAgICBzb3VyY2VSZXZpc2lvbjogNSxcbiAgICAgICAgdGFyZ2V0UmV2aXNpb246IDYsXG4gICAgICAgIHN0YXJ0ZWRBdDogJzIwMjYtMDgtMjRUMDA6MDA6MDAuMDAwWicsXG4gICAgICAgIHVwZGF0ZWRBdDogJzIwMjYtMDgtMjRUMDA6MDA6MDAuMDAwWicsXG4gICAgICAgIGF0dGVtcHRzOiAxLFxuICAgICAgICByZXNvbHV0aW9uOiAnZGlyZWN0JyxcbiAgICAgIH0sXG4gICAgICBkZWxldGVkUmVjb3JkTWV0YWRhdGE6IHtcbiAgICAgICAgcmVkYm94T2lkOiAnb2lkLTEnLFxuICAgICAgICByZXZpc2lvbjogNSxcbiAgICAgICAgbWV0YU1ldGFkYXRhOiB7IGJyYW5kSWQ6ICdicmFuZC0xJyB9LFxuICAgICAgICBtZXRhZGF0YToge30sXG4gICAgICB9LFxuICAgIH07XG4gICAgY29uc3Qgb3B0aW9ucyA9IHtcbiAgICAgIHByZWNvbmRpdGlvbjogeyBleHBlY3RlZFJldmlzaW9uOiA1LCByZXF1aXJlUmV2aXNpb246IHRydWUgfSxcbiAgICAgIGxpZmVjeWNsZTogeyBleHBlY3RlZFN0YXRlOiAnZGVsZXRlLXBlbmRpbmcnLCBvcGVyYXRpb25JZCB9LFxuICAgIH07XG5cbiAgICBjb25zdCBjcmVhdGVkID0gYXdhaXQgc2VydmljZS5jcmVhdGVUb21ic3RvbmUoeyBpZDogJ2JyYW5kLTEnIH0sICdvaWQtMScsIHRvbWJzdG9uZSwgb3B0aW9ucyk7XG4gICAgZXhwZWN0KGNyZWF0ZWQpLnRvLmluY2x1ZGUoeyBhcHBsaWNhdGlvblN0YXRlOiAnYXBwbGllZCcsIGNvbW1pdHRlZFJldmlzaW9uOiA2IH0pO1xuICAgIGV4cGVjdChkZWxldGVkUmVjb3JkQ29sbGVjdGlvbi5pbnNlcnRPbmUuZmlyc3RDYWxsLmFyZ3NbMF0uZGVsZXRlZFJlY29yZE1ldGFkYXRhKS5ub3QudG8uaGF2ZS5wcm9wZXJ0eSgncmV2aXNpb24nKTtcblxuICAgIGRlbGV0ZWRSZWNvcmRDb2xsZWN0aW9uLmluc2VydE9uZS5yZWplY3RzKE9iamVjdC5hc3NpZ24obmV3IEVycm9yKCdkdXBsaWNhdGUnKSwgeyBjb2RlOiAxMTAwMCB9KSk7XG4gICAgZGVsZXRlZFJlY29yZENvbGxlY3Rpb24uZmluZE9uZS5yZXNvbHZlcyhkZWxldGVkUmVjb3JkQ29sbGVjdGlvbi5pbnNlcnRPbmUuZmlyc3RDYWxsLmFyZ3NbMF0pO1xuICAgIGNvbnN0IHJldHJ5ID0gYXdhaXQgc2VydmljZS5jcmVhdGVUb21ic3RvbmUoeyBpZDogJ2JyYW5kLTEnIH0sICdvaWQtMScsIHRvbWJzdG9uZSwgb3B0aW9ucyk7XG4gICAgZXhwZWN0KHJldHJ5KS50by5pbmNsdWRlKHsgYXBwbGljYXRpb25TdGF0ZTogJ2FwcGxpZWQnLCBjb21taXR0ZWRSZXZpc2lvbjogNiB9KTtcblxuICAgIGNvbnN0IGNvbXBldGluZ09wZXJhdGlvbklkID0gJzMzMzMzMzMzLTMzMzMtNDMzMy04MzMzLTMzMzMzMzMzMzMzMyc7XG4gICAgY29uc3QgY29tcGV0aXRvciA9IGF3YWl0IHNlcnZpY2UuY3JlYXRlVG9tYnN0b25lKFxuICAgICAgeyBpZDogJ2JyYW5kLTEnIH0sXG4gICAgICAnb2lkLTEnLFxuICAgICAge1xuICAgICAgICAuLi50b21ic3RvbmUsXG4gICAgICAgIGxpZmVjeWNsZU9wZXJhdGlvbjogeyAuLi50b21ic3RvbmUubGlmZWN5Y2xlT3BlcmF0aW9uLCBvcGVyYXRpb25JZDogY29tcGV0aW5nT3BlcmF0aW9uSWQgfSxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIC4uLm9wdGlvbnMsXG4gICAgICAgIGxpZmVjeWNsZTogeyAuLi5vcHRpb25zLmxpZmVjeWNsZSwgb3BlcmF0aW9uSWQ6IGNvbXBldGluZ09wZXJhdGlvbklkIH0sXG4gICAgICB9XG4gICAgKTtcbiAgICBleHBlY3QoY29tcGV0aXRvcikudG8uaW5jbHVkZSh7XG4gICAgICBhcHBsaWNhdGlvblN0YXRlOiAnbm90LWFwcGxpZWQnLFxuICAgICAgbm9uQXBwbGljYXRpb25SZWFzb246ICdsaWZlY3ljbGUtY29uZmxpY3QnLFxuICAgIH0pO1xuICB9KTtcblxuICBpdCgna2VlcHMgY3Jvc3MtYnJhbmQgbGlmZWN5Y2xlIGludGVudCBmYWlsdXJlcyBwcml2YXRlIGFuZCBuZXZlciBkaXNwYXRjaGVzIHRoZSBpbnNlcnQnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3Qgb3BlcmF0aW9uSWQgPSAnMTExMTExMTEtMTExMS00MTExLTgxMTEtMTExMTExMTExMTExJztcbiAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IHNlcnZpY2UuY3JlYXRlVG9tYnN0b25lKFxuICAgICAgeyBpZDogJ2JyYW5kLTEnIH0sXG4gICAgICAnb2lkLXByaXZhdGUnLFxuICAgICAge1xuICAgICAgICByZWRib3hPaWQ6ICdvaWQtcHJpdmF0ZScsXG4gICAgICAgIHJldmlzaW9uOiAyLFxuICAgICAgICBicmFuZElkOiAnYnJhbmQtMicsXG4gICAgICAgIGxpZmVjeWNsZVN0YXRlOiAnZGVsZXRlLXBlbmRpbmcnLFxuICAgICAgICBsaWZlY3ljbGVPcGVyYXRpb246IHtcbiAgICAgICAgICBvcGVyYXRpb25JZCxcbiAgICAgICAgICBraW5kOiAnZGVsZXRlJyxcbiAgICAgICAgICByZXF1ZXN0SWQ6ICcyMjIyMjIyMi0yMjIyLTQyMjItODIyMi0yMjIyMjIyMjIyMjInLFxuICAgICAgICAgIHNvdXJjZVJldmlzaW9uOiAxLFxuICAgICAgICAgIHRhcmdldFJldmlzaW9uOiAyLFxuICAgICAgICAgIHN0YXJ0ZWRBdDogJzIwMjYtMDgtMjRUMDA6MDA6MDAuMDAwWicsXG4gICAgICAgICAgdXBkYXRlZEF0OiAnMjAyNi0wOC0yNFQwMDowMDowMC4wMDBaJyxcbiAgICAgICAgICBhdHRlbXB0czogMSxcbiAgICAgICAgICByZXNvbHV0aW9uOiAnZGlyZWN0JyxcbiAgICAgICAgfSxcbiAgICAgICAgZGVsZXRlZFJlY29yZE1ldGFkYXRhOiB7XG4gICAgICAgICAgbWV0YU1ldGFkYXRhOiB7IGJyYW5kSWQ6ICdicmFuZC0yJyB9LFxuICAgICAgICAgIG1ldGFkYXRhOiB7IHNlY3JldDogJ3ByaXZhdGUnIH0sXG4gICAgICAgIH0sXG4gICAgICB9LFxuICAgICAge1xuICAgICAgICBwcmVjb25kaXRpb246IHsgZXhwZWN0ZWRSZXZpc2lvbjogMSwgcmVxdWlyZVJldmlzaW9uOiB0cnVlIH0sXG4gICAgICAgIGxpZmVjeWNsZTogeyBleHBlY3RlZFN0YXRlOiAnZGVsZXRlLXBlbmRpbmcnLCBvcGVyYXRpb25JZCB9LFxuICAgICAgfVxuICAgICk7XG5cbiAgICBleHBlY3QocmVzcG9uc2UpLnRvLmluY2x1ZGUoeyBhcHBsaWNhdGlvblN0YXRlOiAnbm90LWFwcGxpZWQnLCBub25BcHBsaWNhdGlvblJlYXNvbjogJ2JyYW5kLW1pc21hdGNoJyB9KTtcbiAgICBleHBlY3QocmVzcG9uc2UuY29tbWl0dGVkUmVjb3JkKS50by5lcXVhbCh1bmRlZmluZWQpO1xuICAgIGV4cGVjdChyZXNwb25zZS5tZXRhZGF0YSkudG8uZXF1YWwobnVsbCk7XG4gICAgZXhwZWN0KGRlbGV0ZWRSZWNvcmRDb2xsZWN0aW9uLmluc2VydE9uZS5ub3RDYWxsZWQpLnRvLmVxdWFsKHRydWUpO1xuICB9KTtcblxuICBpdCgnY3JlYXRlcyBhIHJlc3RvcmVkIGFjdGl2ZSByZWNvcmQgb25jZSBhbmQgY2VydGlmaWVzIHNhbWUtb3BlcmF0aW9uIHJldHJpZXMnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3Qgb3BlcmF0aW9uSWQgPSAnMTExMTExMTEtMTExMS00MTExLTgxMTEtMTExMTExMTExMTExJztcbiAgICBjb25zdCBvcHRpb25zID0ge1xuICAgICAgcHJlY29uZGl0aW9uOiB7IGV4cGVjdGVkUmV2aXNpb246IDYsIHJlcXVpcmVSZXZpc2lvbjogdHJ1ZSB9LFxuICAgICAgbGlmZWN5Y2xlOiB7IGV4cGVjdGVkU3RhdGU6ICdyZXN0b3JlLXBlbmRpbmcnLCBvcGVyYXRpb25JZCB9LFxuICAgIH07XG4gICAgZGVsZXRlZFJlY29yZENvbGxlY3Rpb24uZmluZE9uZS5yZXNvbHZlcyh7XG4gICAgICByZWRib3hPaWQ6ICdvaWQtMScsXG4gICAgICByZXZpc2lvbjogNixcbiAgICAgIGJyYW5kSWQ6ICdicmFuZC0xJyxcbiAgICAgIGxpZmVjeWNsZVN0YXRlOiAncmVzdG9yZS1wZW5kaW5nJyxcbiAgICAgIGxpZmVjeWNsZU9wZXJhdGlvbjoge1xuICAgICAgICBvcGVyYXRpb25JZCxcbiAgICAgICAga2luZDogJ3Jlc3RvcmUnLFxuICAgICAgICByZXF1ZXN0SWQ6ICcyMjIyMjIyMi0yMjIyLTQyMjItODIyMi0yMjIyMjIyMjIyMjInLFxuICAgICAgICBzb3VyY2VSZXZpc2lvbjogNSxcbiAgICAgICAgdGFyZ2V0UmV2aXNpb246IDYsXG4gICAgICAgIHN0YXJ0ZWRBdDogJzIwMjYtMDgtMjRUMDA6MDA6MDAuMDAwWicsXG4gICAgICAgIHVwZGF0ZWRBdDogJzIwMjYtMDgtMjRUMDA6MDA6MDEuMDAwWicsXG4gICAgICAgIGF0dGVtcHRzOiAxLFxuICAgICAgICByZXNvbHV0aW9uOiAnZGlyZWN0JyxcbiAgICAgIH0sXG4gICAgICBkZWxldGVkUmVjb3JkTWV0YWRhdGE6IHtcbiAgICAgICAgcmVkYm94T2lkOiAnb2lkLTEnLFxuICAgICAgICBkYXRlQ3JlYXRlZDogJzIwMjYtMDgtMDFUMDA6MDA6MDAuMDAwWicsXG4gICAgICAgIG1ldGFNZXRhZGF0YTogeyBicmFuZElkOiAnYnJhbmQtMScgfSxcbiAgICAgICAgbWV0YWRhdGE6IHsgdGl0bGU6ICdBdXRob3JpdGF0aXZlIHNuYXBzaG90JyB9LFxuICAgICAgfSxcbiAgICB9KTtcbiAgICBjb25zdCByZWNvcmQgPSB7XG4gICAgICByZWRib3hPaWQ6ICdvaWQtMScsXG4gICAgICByZXZpc2lvbjogOTk5LFxuICAgICAgbGlmZWN5Y2xlT3BlcmF0aW9uSWQ6ICdjbGllbnQtbWFya2VyJyxcbiAgICAgIG1ldGFNZXRhZGF0YTogeyBicmFuZElkOiAnYnJhbmQtMScgfSxcbiAgICAgIG1ldGFkYXRhOiB7IHRpdGxlOiAnUmVzdG9yZWQnIH0sXG4gICAgfTtcblxuICAgIGNvbnN0IGNyZWF0ZWQgPSBhd2FpdCBzZXJ2aWNlLmNyZWF0ZUFjdGl2ZVJlY29yZEZyb21Ub21ic3RvbmUoeyBpZDogJ2JyYW5kLTEnIH0sICdvaWQtMScsIHJlY29yZCwgb3B0aW9ucyk7XG4gICAgZXhwZWN0KGNyZWF0ZWQpLnRvLmluY2x1ZGUoeyBhcHBsaWNhdGlvblN0YXRlOiAnYXBwbGllZCcsIGNvbW1pdHRlZFJldmlzaW9uOiA3IH0pO1xuICAgIGNvbnN0IGluc2VydGVkID0gcmVjb3JkQ29sbGVjdGlvbi5pbnNlcnRPbmUuZmlyc3RDYWxsLmFyZ3NbMF07XG4gICAgZXhwZWN0KGluc2VydGVkKS50by5pbmNsdWRlKHtcbiAgICAgIHJldmlzaW9uOiA3LFxuICAgICAgbGlmZWN5Y2xlT3BlcmF0aW9uSWQ6IG9wZXJhdGlvbklkLFxuICAgICAgZGF0ZUNyZWF0ZWQ6ICcyMDI2LTA4LTAxVDAwOjAwOjAwLjAwMFonLFxuICAgIH0pO1xuICAgIGV4cGVjdChpbnNlcnRlZC5tZXRhZGF0YSkudG8uZGVlcC5lcXVhbCh7IHRpdGxlOiAnQXV0aG9yaXRhdGl2ZSBzbmFwc2hvdCcgfSk7XG5cbiAgICByZWNvcmRDb2xsZWN0aW9uLmluc2VydE9uZS5yZWplY3RzKE9iamVjdC5hc3NpZ24obmV3IEVycm9yKCdkdXBsaWNhdGUnKSwgeyBjb2RlOiAxMTAwMCB9KSk7XG4gICAgcmVjb3JkQ29sbGVjdGlvbi5maW5kT25lLnJlc29sdmVzKGluc2VydGVkKTtcbiAgICBjb25zdCByZXRyeSA9IGF3YWl0IHNlcnZpY2UuY3JlYXRlQWN0aXZlUmVjb3JkRnJvbVRvbWJzdG9uZSh7IGlkOiAnYnJhbmQtMScgfSwgJ29pZC0xJywgcmVjb3JkLCBvcHRpb25zKTtcbiAgICBleHBlY3QocmV0cnkpLnRvLmluY2x1ZGUoeyBhcHBsaWNhdGlvblN0YXRlOiAnYXBwbGllZCcsIGNvbW1pdHRlZFJldmlzaW9uOiA3IH0pO1xuXG4gICAgcmVjb3JkQ29sbGVjdGlvbi5maW5kT25lLnJlc29sdmVzKHsgLi4uaW5zZXJ0ZWQsIGxpZmVjeWNsZU9wZXJhdGlvbklkOiAnb3RoZXItb3BlcmF0aW9uJyB9KTtcbiAgICBjb25zdCBjb2xsaXNpb24gPSBhd2FpdCBzZXJ2aWNlLmNyZWF0ZUFjdGl2ZVJlY29yZEZyb21Ub21ic3RvbmUoeyBpZDogJ2JyYW5kLTEnIH0sICdvaWQtMScsIHJlY29yZCwgb3B0aW9ucyk7XG4gICAgZXhwZWN0KGNvbGxpc2lvbikudG8uaW5jbHVkZSh7XG4gICAgICBhcHBsaWNhdGlvblN0YXRlOiAnbm90LWFwcGxpZWQnLFxuICAgICAgbm9uQXBwbGljYXRpb25SZWFzb246ICdsaWZlY3ljbGUtY29uZmxpY3QnLFxuICAgIH0pO1xuICB9KTtcblxuICBpdCgncmV0dXJucyB1bmtub3duIGFmdGVyIGFuIHVuY2xhc3NpZmllZCBpbnRlbnQgaW5zZXJ0IGZhaWx1cmUgYW5kIGJvdW5kcyByZWNvdmVyeSBzY2FucycsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCBvcGVyYXRpb25JZCA9ICcxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEnO1xuICAgIGRlbGV0ZWRSZWNvcmRDb2xsZWN0aW9uLmluc2VydE9uZS5yZWplY3RzKG5ldyBFcnJvcignbmV0d29yayB0aW1lb3V0JykpO1xuICAgIGNvbnN0IHVua25vd24gPSBhd2FpdCBzZXJ2aWNlLmNyZWF0ZVRvbWJzdG9uZShcbiAgICAgIHsgaWQ6ICdicmFuZC0xJyB9LFxuICAgICAgJ29pZC0xJyxcbiAgICAgIHtcbiAgICAgICAgcmVkYm94T2lkOiAnb2lkLTEnLFxuICAgICAgICByZXZpc2lvbjogMixcbiAgICAgICAgYnJhbmRJZDogJ2JyYW5kLTEnLFxuICAgICAgICBsaWZlY3ljbGVTdGF0ZTogJ2RlbGV0ZS1wZW5kaW5nJyxcbiAgICAgICAgbGlmZWN5Y2xlT3BlcmF0aW9uOiB7XG4gICAgICAgICAgb3BlcmF0aW9uSWQsXG4gICAgICAgICAga2luZDogJ2RlbGV0ZScsXG4gICAgICAgICAgcmVxdWVzdElkOiAnMjIyMjIyMjItMjIyMi00MjIyLTgyMjItMjIyMjIyMjIyMjIyJyxcbiAgICAgICAgICBzb3VyY2VSZXZpc2lvbjogMSxcbiAgICAgICAgICB0YXJnZXRSZXZpc2lvbjogMixcbiAgICAgICAgICBzdGFydGVkQXQ6ICcyMDI2LTA4LTI0VDAwOjAwOjAwLjAwMFonLFxuICAgICAgICAgIHVwZGF0ZWRBdDogJzIwMjYtMDgtMjRUMDA6MDA6MDAuMDAwWicsXG4gICAgICAgICAgYXR0ZW1wdHM6IDEsXG4gICAgICAgICAgcmVzb2x1dGlvbjogJ2RpcmVjdCcsXG4gICAgICAgIH0sXG4gICAgICAgIGRlbGV0ZWRSZWNvcmRNZXRhZGF0YTogeyByZWRib3hPaWQ6ICdvaWQtMScsIG1ldGFNZXRhZGF0YTogeyBicmFuZElkOiAnYnJhbmQtMScgfSwgbWV0YWRhdGE6IHt9IH0sXG4gICAgICB9LFxuICAgICAge1xuICAgICAgICBwcmVjb25kaXRpb246IHsgZXhwZWN0ZWRSZXZpc2lvbjogMSwgcmVxdWlyZVJldmlzaW9uOiB0cnVlIH0sXG4gICAgICAgIGxpZmVjeWNsZTogeyBleHBlY3RlZFN0YXRlOiAnZGVsZXRlLXBlbmRpbmcnLCBvcGVyYXRpb25JZCB9LFxuICAgICAgfVxuICAgICk7XG4gICAgZXhwZWN0KHVua25vd24uYXBwbGljYXRpb25TdGF0ZSkudG8uZXF1YWwoJ3Vua25vd24nKTtcblxuICAgIGNvbnN0IGN1cnNvciA9IGRlbGV0ZWRSZWNvcmRDb2xsZWN0aW9uLmZpbmQoKTtcbiAgICBkZWxldGVkUmVjb3JkQ29sbGVjdGlvbi5maW5kLnJlc2V0SGlzdG9yeSgpO1xuICAgIGRlbGV0ZWRSZWNvcmRDb2xsZWN0aW9uLmZpbmQucmV0dXJucyhjdXJzb3IpO1xuICAgIGF3YWl0IHNlcnZpY2UuZ2V0TGlmZWN5Y2xlVG9tYnN0b25lcyhbJ2RlbGV0ZS1wZW5kaW5nJywgJ2ludmFsaWQnLCAncmVjb3ZlcnktcmVxdWlyZWQnXSwgNTBfMDAwKTtcbiAgICBleHBlY3QoZGVsZXRlZFJlY29yZENvbGxlY3Rpb24uZmluZC5maXJzdENhbGwuYXJnc1swXSkudG8uZGVlcC5lcXVhbCh7XG4gICAgICBsaWZlY3ljbGVTdGF0ZTogeyAkaW46IFsnZGVsZXRlLXBlbmRpbmcnLCAncmVjb3ZlcnktcmVxdWlyZWQnXSB9LFxuICAgIH0pO1xuICAgIGV4cGVjdChjdXJzb3IubGltaXQuY2FsbGVkV2l0aCgxMDAwKSkudG8uZXF1YWwodHJ1ZSk7XG4gIH0pO1xuXG4gIGl0KCdyZWplY3RzIGdldE1ldGEgZm9yIGFuIGVtcHR5IG9pZCcsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBhd2FpdCBleHBlY3RSZWplY3RzKCgpID0+IHNlcnZpY2UuZ2V0TWV0YSgnJyksICdyZWZ1c2luZyB0byBzZWFyY2ggdXNpbmcgYW4gZW1wdHkgT0lEJyk7XG4gIH0pO1xuXG4gIGl0KCdjaGVja3MgZXhpc3RlbmNlIHZpYSBSZWNvcmQuY291bnQnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgUmVjb3JkLmNvdW50LnJlc29sdmVzKDIpO1xuICAgIGV4cGVjdChhd2FpdCBzZXJ2aWNlLmV4aXN0cygnb2lkLTEnKSkudG8uZXF1YWwodHJ1ZSk7XG4gICAgZXhwZWN0KFJlY29yZC5jb3VudC5jYWxsZWRPbmNlV2l0aCh7IHJlZGJveE9pZDogJ29pZC0xJyB9KSkudG8uYmUudHJ1ZTtcbiAgfSk7XG5cbiAgaXQoJ2ZhaWxzIGNsb3NlZCBpbnN0ZWFkIG9mIHBlcmZvcm1pbmcgYSBkaXJlY3QgcGVybWlzc2lvbiByZXdyaXRlIG91dHNpZGUgUmVjb3Jkc1NlcnZpY2UnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgdXBkYXRlTWV0YVN0dWIgPSBzYW5kYm94LnN0dWIoc2VydmljZSwgJ3VwZGF0ZU1ldGEnKTtcblxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNlcnZpY2UucHJvdmlkZVVzZXJBY2Nlc3NBbmRSZW1vdmVQZW5kaW5nQWNjZXNzKFxuICAgICAgJ29pZC0xJyxcbiAgICAgICd1c2VyQGV4YW1wbGUuY29tJyxcbiAgICAgICd1c2VyQGV4YW1wbGUuY29tJ1xuICAgICk7XG5cbiAgICBleHBlY3QocmVzdWx0LmFwcGxpY2F0aW9uU3RhdGUpLnRvLmVxdWFsKCdub3QtYXBwbGllZCcpO1xuICAgIGV4cGVjdChyZXN1bHQubm9uQXBwbGljYXRpb25SZWFzb24pLnRvLmVxdWFsKCdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJyk7XG4gICAgZXhwZWN0KHVwZGF0ZU1ldGFTdHViLm5vdENhbGxlZCkudG8uYmUudHJ1ZTtcbiAgfSk7XG5cbiAgaXQoJ3JldHVybnMgYSB0eXBlZCBub24tYXBwbGljYXRpb24gZmFjdCBmb3IgbGVnYWN5IGRpcmVjdCBwZXJtaXNzaW9uIGNhbGxlcnMnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc2VydmljZS5wcm92aWRlVXNlckFjY2Vzc0FuZFJlbW92ZVBlbmRpbmdBY2Nlc3MoJ29pZC0xJywgJ3VzZXInLCAncGVuZGluZycpO1xuICAgIGV4cGVjdChyZXN1bHQuc3VjY2VzcykudG8uZXF1YWwoZmFsc2UpO1xuICAgIGV4cGVjdChyZXN1bHQuaXNTdWNjZXNzZnVsKCkpLnRvLmVxdWFsKGZhbHNlKTtcbiAgfSk7XG5cbiAgaXQoJ3ByZXBhcmVzIGJhdGNoIGl0ZW1zIGJlZm9yZSBkaXNwYXRjaGluZyBjcmVhdGUgY2FsbHMnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgY3JlYXRlU3R1YiA9IHNhbmRib3guc3R1YihzZXJ2aWNlLCAnY3JlYXRlJykucmVzb2x2ZXMoeyBzdWNjZXNzOiB0cnVlLCBhcHBsaWNhdGlvblN0YXRlOiAnYXBwbGllZCcgfSk7XG4gICAgY29uc3QgZGF0YSA9IFtcbiAgICAgIHsgZXh0ZXJuYWxJZDogJ2V4dC0xJywgbWV0YU1ldGFkYXRhOiB7fSB9LFxuICAgICAgeyBleHRlcm5hbElkOiAnZXh0LTInLCBtZXRhTWV0YWRhdGE6IHt9IH0sXG4gICAgXTtcblxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS5jcmVhdGVCYXRjaCgncmRtcCcsIGRhdGEsICdleHRlcm5hbElkJyk7XG5cbiAgICBleHBlY3QocmVzcG9uc2Uuc3VjY2VzcykudG8uZXF1YWwodHJ1ZSk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLmFwcGxpY2F0aW9uU3RhdGUpLnRvLmVxdWFsKCdhcHBsaWVkJyk7XG4gICAgZXhwZWN0KGNyZWF0ZVN0dWIuY2FsbENvdW50KS50by5lcXVhbCgyKTtcbiAgICBleHBlY3QoZGF0YVswXSkudG8uaW5jbHVkZSh7IGhhcnZlc3RJZDogJ2V4dC0xJyB9KTtcbiAgICBleHBlY3QoZGF0YVswXS5tZXRhTWV0YWRhdGEpLnRvLmluY2x1ZGUoeyB0eXBlOiAncmRtcCcgfSk7XG4gIH0pO1xuXG4gIGl0KCdyZWNvcmRzIGNyZWF0ZUJhdGNoIGZhaWx1cmVzIGluIHRoZSByZXNwb25zZSBtZXNzYWdlIHdoZW4gY3JlYXRlIHJlamVjdHMgYXN5bmNocm9ub3VzbHknLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgc2FuZGJveC5zdHViKHNlcnZpY2UsICdjcmVhdGUnKS5yZWplY3RzKG5ldyBFcnJvcignYmFkIHJvdycpKTtcbiAgICBjb25zdCBkYXRhID0gW3sgZXh0ZXJuYWxJZDogJ2V4dC0xJywgbWV0YU1ldGFkYXRhOiB7fSB9XTtcblxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS5jcmVhdGVCYXRjaCgncmRtcCcsIGRhdGEsICdleHRlcm5hbElkJyk7XG5cbiAgICBleHBlY3QocmVzcG9uc2Uuc3VjY2VzcykudG8uZXF1YWwoZmFsc2UpO1xuICAgIGV4cGVjdChyZXNwb25zZS5hcHBsaWNhdGlvblN0YXRlKS50by5lcXVhbCgndW5rbm93bicpO1xuICAgIGV4cGVjdChyZXNwb25zZS5tZXNzYWdlKS50by5lcXVhbCgnQmF0Y2ggY3JlYXRlIGluY29tcGxldGUgKDAgbm90IGFwcGxpZWQsIDEgdW5rbm93bikuJyk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLm1lc3NhZ2UpLm5vdC50by5pbmNsdWRlKCdiYWQgcm93Jyk7XG4gIH0pO1xuXG4gIGl0KCdyZXBvcnRzIGEgdHlwZWQgbm9uLWFwcGxpZWQgY3JlYXRlIGFzIGEgZGVmaW5pdGUgYmF0Y2ggZmFpbHVyZSBhbmQgc3RpbGwgYXdhaXRzIGxhdGVyIHJvd3MnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgY3JlYXRlU3R1YiA9IHNhbmRib3guc3R1YihzZXJ2aWNlLCAnY3JlYXRlJyk7XG4gICAgY3JlYXRlU3R1Yi5vbkZpcnN0Q2FsbCgpLnJlc29sdmVzKHtcbiAgICAgIHN1Y2Nlc3M6IGZhbHNlLFxuICAgICAgYXBwbGljYXRpb25TdGF0ZTogJ25vdC1hcHBsaWVkJyxcbiAgICAgIG5vbkFwcGxpY2F0aW9uUmVhc29uOiAnbGlmZWN5Y2xlLWNvbmZsaWN0JyxcbiAgICB9KTtcbiAgICBjcmVhdGVTdHViLm9uU2Vjb25kQ2FsbCgpLnJlc29sdmVzKHsgc3VjY2VzczogdHJ1ZSwgYXBwbGljYXRpb25TdGF0ZTogJ2FwcGxpZWQnIH0pO1xuICAgIGNvbnN0IGRhdGEgPSBbXG4gICAgICB7IGV4dGVybmFsSWQ6ICdleHQtMScsIG1ldGFNZXRhZGF0YToge30gfSxcbiAgICAgIHsgZXh0ZXJuYWxJZDogJ2V4dC0yJywgbWV0YU1ldGFkYXRhOiB7fSB9LFxuICAgIF07XG5cbiAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IHNlcnZpY2UuY3JlYXRlQmF0Y2goJ3JkbXAnLCBkYXRhLCAnZXh0ZXJuYWxJZCcpO1xuXG4gICAgZXhwZWN0KGNyZWF0ZVN0dWIuY2FsbENvdW50KS50by5lcXVhbCgyKTtcbiAgICBleHBlY3QocmVzcG9uc2Uuc3VjY2VzcykudG8uZXF1YWwoZmFsc2UpO1xuICAgIGV4cGVjdChyZXNwb25zZS5hcHBsaWNhdGlvblN0YXRlKS50by5lcXVhbCgnbm90LWFwcGxpZWQnKTtcbiAgICBleHBlY3QocmVzcG9uc2UubWVzc2FnZSkudG8uZXF1YWwoJ0JhdGNoIGNyZWF0ZSBpbmNvbXBsZXRlICgxIG5vdCBhcHBsaWVkLCAwIHVua25vd24pLicpO1xuICB9KTtcblxuICBpdCgnbGV0cyBhIHR5cGVkIHVua25vd24gY3JlYXRlIHRha2UgcHJlY2VkZW5jZSBpbiB0aGUgYWdncmVnYXRlIGJhdGNoIHJlc3VsdCcsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCBjcmVhdGVTdHViID0gc2FuZGJveC5zdHViKHNlcnZpY2UsICdjcmVhdGUnKTtcbiAgICBjcmVhdGVTdHViLm9uRmlyc3RDYWxsKCkucmVzb2x2ZXMoeyBzdWNjZXNzOiBmYWxzZSwgYXBwbGljYXRpb25TdGF0ZTogJ25vdC1hcHBsaWVkJyB9KTtcbiAgICBjcmVhdGVTdHViLm9uU2Vjb25kQ2FsbCgpLnJlc29sdmVzKHsgc3VjY2VzczogZmFsc2UsIGFwcGxpY2F0aW9uU3RhdGU6ICd1bmtub3duJyB9KTtcblxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS5jcmVhdGVCYXRjaChcbiAgICAgICdyZG1wJyxcbiAgICAgIFtcbiAgICAgICAgeyBleHRlcm5hbElkOiAnZXh0LTEnLCBtZXRhTWV0YWRhdGE6IHt9IH0sXG4gICAgICAgIHsgZXh0ZXJuYWxJZDogJ2V4dC0yJywgbWV0YU1ldGFkYXRhOiB7fSB9LFxuICAgICAgXSxcbiAgICAgICdleHRlcm5hbElkJ1xuICAgICk7XG5cbiAgICBleHBlY3QocmVzcG9uc2Uuc3VjY2VzcykudG8uZXF1YWwoZmFsc2UpO1xuICAgIGV4cGVjdChyZXNwb25zZS5hcHBsaWNhdGlvblN0YXRlKS50by5lcXVhbCgndW5rbm93bicpO1xuICAgIGV4cGVjdChyZXNwb25zZS5tZXNzYWdlKS50by5lcXVhbCgnQmF0Y2ggY3JlYXRlIGluY29tcGxldGUgKDEgbm90IGFwcGxpZWQsIDEgdW5rbm93bikuJyk7XG4gIH0pO1xuXG4gIGl0KCd3YWxrcyByZWxhdGVkIHJlY29yZHMgcmVjdXJzaXZlbHkgd2hlbiByZWNvcmQgdHlwZXMgZGVmaW5lIHJlbGF0aW9uc2hpcHMnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgZ2V0TWV0YVN0dWIgPSBzYW5kYm94LnN0dWIoc2VydmljZSwgJ2dldE1ldGEnKTtcbiAgICBnZXRNZXRhU3R1Yi5vbkZpcnN0Q2FsbCgpLnJlc29sdmVzKHsgcmVkYm94T2lkOiAnb2lkLTEnLCBtZXRhTWV0YWRhdGE6IHsgdHlwZTogJ3BhcmVudCcgfSB9KTtcbiAgICBnZXRNZXRhU3R1Yi5vblNlY29uZENhbGwoKS5yZXNvbHZlcyh7IHJlZGJveE9pZDogJ2NoaWxkLTEnLCBtZXRhTWV0YWRhdGE6IHsgdHlwZTogJ2NoaWxkJyB9IH0pO1xuICAgIGNvbGxhYm9yYXRvcnMucmVjb3JkVHlwZXMuZ2V0LmNhbGxzRmFrZSgoX2JyYW5kOiBhbnksIHJlY29yZFR5cGVOYW1lOiBzdHJpbmcpID0+XG4gICAgICBvZihcbiAgICAgICAgcmVjb3JkVHlwZU5hbWUgPT09ICdwYXJlbnQnXG4gICAgICAgICAgPyB7IHJlbGF0ZWRUbzogW3sgcmVjb3JkVHlwZTogJ2NoaWxkJywgZm9yZWlnbkZpZWxkOiAncGFyZW50SWQnIH1dIH1cbiAgICAgICAgICA6IHsgcmVsYXRlZFRvOiBbXSB9XG4gICAgICApXG4gICAgKTtcbiAgICBjb25zdCBtZXRhUXVlcnkgPSB7IG1ldGE6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKFt7IHJlZGJveE9pZDogJ2NoaWxkLTEnLCBwYXJlbnRJZDogJ29pZC0xJyB9XSkgfTtcbiAgICBSZWNvcmQuZmluZC5yZXR1cm5zKG1ldGFRdWVyeSk7XG5cbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzZXJ2aWNlLmdldFJlbGF0ZWRSZWNvcmRzKCdvaWQtMScsIHsgaWQ6ICdicmFuZC0xJyB9KTtcblxuICAgIGV4cGVjdChyZXN1bHQucm9vdE9pZCkudG8uZXF1YWwoJ29pZC0xJyk7XG4gICAgZXhwZWN0KHJlc3VsdC5lZGdlcykudG8uZGVlcC5lcXVhbChbXG4gICAgICB7XG4gICAgICAgIHJlbGF0aW9uSWQ6ICdwYXJlbnRfX2NoaWxkX19wYXJlbnRJZCcsXG4gICAgICAgIGxhYmVsOiB1bmRlZmluZWQsXG4gICAgICAgIHNvdXJjZU9pZDogJ29pZC0xJyxcbiAgICAgICAgdGFyZ2V0T2lkOiAnY2hpbGQtMScsXG4gICAgICAgIHRhcmdldFJlY29yZFR5cGU6ICdjaGlsZCcsXG4gICAgICB9LFxuICAgIF0pO1xuICAgIGV4cGVjdChyZXN1bHQucmVsYXRlZE9iamVjdHMucGFyZW50KS50by5oYXZlLmxlbmd0aCgxKTtcbiAgICBleHBlY3QocmVzdWx0LnJlbGF0ZWRPYmplY3RzLmNoaWxkKS50by5oYXZlLmxlbmd0aCgxKTtcbiAgICBleHBlY3QoUmVjb3JkLmZpbmQuY2FsbGVkT25jZSkudG8uYmUudHJ1ZTtcbiAgICBleHBlY3QobWV0YVF1ZXJ5Lm1ldGEuY2FsbGVkT25jZSkudG8uYmUudHJ1ZTtcbiAgfSk7XG5cbiAgaXQoJ2VtaXRzIGluYm91bmQgcmVsYXRpb25zaGlwIGVkZ2VzIGluIHJldmVyc2Ugd2hpbGUga2VlcGluZyB0aGUgc2FtZSBsb29rdXAgcXVlcnknLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgZ2V0TWV0YVN0dWIgPSBzYW5kYm94LnN0dWIoc2VydmljZSwgJ2dldE1ldGEnKTtcbiAgICBnZXRNZXRhU3R1Yi5vbkZpcnN0Q2FsbCgpLnJlc29sdmVzKHsgcmVkYm94T2lkOiAnb2lkLTEnLCBtZXRhTWV0YWRhdGE6IHsgdHlwZTogJ3BhcmVudCcgfSB9KTtcbiAgICBnZXRNZXRhU3R1Yi5vblNlY29uZENhbGwoKS5yZXNvbHZlcyh7IHJlZGJveE9pZDogJ2NoaWxkLTEnLCBtZXRhTWV0YWRhdGE6IHsgdHlwZTogJ2NoaWxkJyB9IH0pO1xuICAgIGNvbGxhYm9yYXRvcnMucmVjb3JkVHlwZXMuZ2V0LmNhbGxzRmFrZSgoX2JyYW5kOiBhbnksIHJlY29yZFR5cGVOYW1lOiBzdHJpbmcpID0+XG4gICAgICBvZihcbiAgICAgICAgcmVjb3JkVHlwZU5hbWUgPT09ICdwYXJlbnQnXG4gICAgICAgICAgPyB7XG4gICAgICAgICAgICAgIHJlbGF0ZWRUbzogW3sgcmVjb3JkVHlwZTogJ2NoaWxkJywgZm9yZWlnbkZpZWxkOiAncGFyZW50SWQnLCBkaXJlY3Rpb246ICdpbmJvdW5kJywgY2FyZGluYWxpdHk6ICdtYW55JyB9XSxcbiAgICAgICAgICAgIH1cbiAgICAgICAgICA6IHsgcmVsYXRlZFRvOiBbXSB9XG4gICAgICApXG4gICAgKTtcbiAgICBjb25zdCBtZXRhUXVlcnkgPSB7IG1ldGE6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKFt7IHJlZGJveE9pZDogJ2NoaWxkLTEnLCBwYXJlbnRJZDogJ29pZC0xJyB9XSkgfTtcbiAgICBSZWNvcmQuZmluZC5yZXR1cm5zKG1ldGFRdWVyeSk7XG5cbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzZXJ2aWNlLmdldFJlbGF0ZWRSZWNvcmRzKCdvaWQtMScsIHsgaWQ6ICdicmFuZC0xJyB9KTtcblxuICAgIGV4cGVjdChSZWNvcmQuZmluZC5jYWxsZWRPbmNlV2l0aCh7ICdtZXRhTWV0YWRhdGEudHlwZSc6ICdjaGlsZCcsIHBhcmVudElkOiAnb2lkLTEnIH0pKS50by5iZS50cnVlO1xuICAgIGV4cGVjdChyZXN1bHQuZWRnZXMpLnRvLmRlZXAuZXF1YWwoW1xuICAgICAge1xuICAgICAgICByZWxhdGlvbklkOiAncGFyZW50X19jaGlsZF9fcGFyZW50SWQnLFxuICAgICAgICBsYWJlbDogdW5kZWZpbmVkLFxuICAgICAgICBzb3VyY2VPaWQ6ICdjaGlsZC0xJyxcbiAgICAgICAgdGFyZ2V0T2lkOiAnb2lkLTEnLFxuICAgICAgICB0YXJnZXRSZWNvcmRUeXBlOiAncGFyZW50JyxcbiAgICAgIH0sXG4gICAgXSk7XG4gICAgZXhwZWN0KHJlc3VsdC5yZWxhdGVkT2JqZWN0cy5wYXJlbnQpLnRvLmhhdmUubGVuZ3RoKDEpO1xuICAgIGV4cGVjdChyZXN1bHQucmVsYXRlZE9iamVjdHMuY2hpbGQpLnRvLmhhdmUubGVuZ3RoKDEpO1xuICAgIGV4cGVjdChtZXRhUXVlcnkubWV0YS5jYWxsZWRPbmNlKS50by5iZS50cnVlO1xuICB9KTtcblxuICBpdCgna2VlcHMgb25seSB0aGUgZmlyc3QgZGV0ZXJtaW5pc3RpYyBtYXRjaCBmb3Igb25lLWNhcmRpbmFsaXR5IHJlbGF0aW9uc2hpcHMnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgZ2V0TWV0YVN0dWIgPSBzYW5kYm94LnN0dWIoc2VydmljZSwgJ2dldE1ldGEnKTtcbiAgICBnZXRNZXRhU3R1Yi5vbkZpcnN0Q2FsbCgpLnJlc29sdmVzKHsgcmVkYm94T2lkOiAnb2lkLTEnLCBtZXRhTWV0YWRhdGE6IHsgdHlwZTogJ3BhcmVudCcgfSB9KTtcbiAgICBnZXRNZXRhU3R1Yi5vblNlY29uZENhbGwoKS5yZXNvbHZlcyh7IHJlZGJveE9pZDogJ2NoaWxkLTEnLCBtZXRhTWV0YWRhdGE6IHsgdHlwZTogJ2NoaWxkJyB9IH0pO1xuICAgIGNvbGxhYm9yYXRvcnMucmVjb3JkVHlwZXMuZ2V0LmNhbGxzRmFrZSgoX2JyYW5kOiBhbnksIHJlY29yZFR5cGVOYW1lOiBzdHJpbmcpID0+XG4gICAgICBvZihcbiAgICAgICAgcmVjb3JkVHlwZU5hbWUgPT09ICdwYXJlbnQnXG4gICAgICAgICAgPyB7IHJlbGF0ZWRUbzogW3sgcmVjb3JkVHlwZTogJ2NoaWxkJywgZm9yZWlnbkZpZWxkOiAncGFyZW50SWQnLCBjYXJkaW5hbGl0eTogJ29uZScgfV0gfVxuICAgICAgICAgIDogeyByZWxhdGVkVG86IFtdIH1cbiAgICAgIClcbiAgICApO1xuICAgIGNvbnN0IG1ldGFRdWVyeSA9IHtcbiAgICAgIG1ldGE6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKFtcbiAgICAgICAgeyByZWRib3hPaWQ6ICdjaGlsZC0yJywgcGFyZW50SWQ6ICdvaWQtMScgfSxcbiAgICAgICAgeyByZWRib3hPaWQ6ICdjaGlsZC0xJywgcGFyZW50SWQ6ICdvaWQtMScgfSxcbiAgICAgIF0pLFxuICAgIH07XG4gICAgUmVjb3JkLmZpbmQucmV0dXJucyhtZXRhUXVlcnkpO1xuXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc2VydmljZS5nZXRSZWxhdGVkUmVjb3Jkcygnb2lkLTEnLCB7IGlkOiAnYnJhbmQtMScgfSk7XG5cbiAgICBleHBlY3QoUmVjb3JkLmZpbmQuY2FsbGVkT25jZVdpdGgoeyAnbWV0YU1ldGFkYXRhLnR5cGUnOiAnY2hpbGQnLCBwYXJlbnRJZDogJ29pZC0xJyB9KSkudG8uYmUudHJ1ZTtcbiAgICBleHBlY3QocmVzdWx0LmVkZ2VzKS50by5kZWVwLmVxdWFsKFtcbiAgICAgIHtcbiAgICAgICAgcmVsYXRpb25JZDogJ3BhcmVudF9fY2hpbGRfX3BhcmVudElkJyxcbiAgICAgICAgbGFiZWw6IHVuZGVmaW5lZCxcbiAgICAgICAgc291cmNlT2lkOiAnb2lkLTEnLFxuICAgICAgICB0YXJnZXRPaWQ6ICdjaGlsZC0xJyxcbiAgICAgICAgdGFyZ2V0UmVjb3JkVHlwZTogJ2NoaWxkJyxcbiAgICAgIH0sXG4gICAgXSk7XG4gICAgZXhwZWN0KHJlc3VsdC5yZWxhdGVkT2JqZWN0cy5jaGlsZCkudG8uZGVlcC5lcXVhbChbeyByZWRib3hPaWQ6ICdjaGlsZC0xJywgcGFyZW50SWQ6ICdvaWQtMScgfV0pO1xuICAgIGV4cGVjdChtZXRhUXVlcnkubWV0YS5jYWxsZWRPbmNlKS50by5iZS50cnVlO1xuICB9KTtcblxuICBpdCgnZmFpbHMgY2xvc2VkIGZvciB0b2tlbmxlc3MgbGVnYWN5IHNvZnQtZGVsZXRlIGNhbGxzJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIHNhbmRib3guc3R1YihzZXJ2aWNlLCAnZ2V0TWV0YScpLnJlc29sdmVzKHsgcmVkYm94T2lkOiAnb2lkLTEnLCByZXZpc2lvbjogNCwgbWV0YWRhdGE6IHt9IH0pO1xuXG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBzZXJ2aWNlLmRlbGV0ZSgnb2lkLTEnLCBmYWxzZSk7XG5cbiAgICBleHBlY3QocmVzcG9uc2UpLnRvLmluY2x1ZGUoe1xuICAgICAgYXBwbGljYXRpb25TdGF0ZTogJ25vdC1hcHBsaWVkJyxcbiAgICAgIG5vbkFwcGxpY2F0aW9uUmVhc29uOiAnY2FwYWJpbGl0eS11bmF2YWlsYWJsZScsXG4gICAgfSk7XG4gICAgZXhwZWN0KGRlbGV0ZWRSZWNvcmRDb2xsZWN0aW9uLmluc2VydE9uZS5ub3RDYWxsZWQpLnRvLmJlLnRydWU7XG4gICAgZXhwZWN0KFJlY29yZC5kZXN0cm95T25lLm5vdENhbGxlZCkudG8uYmUudHJ1ZTtcbiAgfSk7XG5cbiAgaXQoJ2RvZXMgbm90IGxldCBsZWdhY3kgZGVsZXRlL3Jlc3RvcmUgcGF0aHMgaWdub3JlIGEgc3VwcGxpZWQgZXhhY3QgcmV2aXNpb24nLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3Qgb3B0aW9ucyA9IHsgcHJlY29uZGl0aW9uOiB7IGV4cGVjdGVkUmV2aXNpb246IDMsIHJlcXVpcmVSZXZpc2lvbjogdHJ1ZSB9IH07XG5cbiAgICBjb25zdCBkZWxldGlvbiA9IGF3YWl0IHNlcnZpY2UuZGVsZXRlKCdvaWQtMScsIGZhbHNlLCBvcHRpb25zKTtcbiAgICBjb25zdCByZXN0b3JhdGlvbiA9IGF3YWl0IHNlcnZpY2UucmVzdG9yZVJlY29yZCgnb2lkLTEnLCBvcHRpb25zKTtcblxuICAgIGV4cGVjdChkZWxldGlvbikudG8uaW5jbHVkZSh7XG4gICAgICBhcHBsaWNhdGlvblN0YXRlOiAnbm90LWFwcGxpZWQnLFxuICAgICAgbm9uQXBwbGljYXRpb25SZWFzb246ICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJyxcbiAgICB9KTtcbiAgICBleHBlY3QocmVzdG9yYXRpb24pLnRvLmluY2x1ZGUoe1xuICAgICAgYXBwbGljYXRpb25TdGF0ZTogJ25vdC1hcHBsaWVkJyxcbiAgICAgIG5vbkFwcGxpY2F0aW9uUmVhc29uOiAnY2FwYWJpbGl0eS11bmF2YWlsYWJsZScsXG4gICAgfSk7XG4gICAgZXhwZWN0KERlbGV0ZWRSZWNvcmQuY3JlYXRlLm5vdENhbGxlZCkudG8uZXF1YWwodHJ1ZSk7XG4gICAgZXhwZWN0KGRlbGV0ZWRSZWNvcmRDb2xsZWN0aW9uLmluc2VydE9uZS5ub3RDYWxsZWQpLnRvLmVxdWFsKHRydWUpO1xuICAgIGV4cGVjdChSZWNvcmQuZGVzdHJveU9uZS5ub3RDYWxsZWQpLnRvLmVxdWFsKHRydWUpO1xuICAgIGV4cGVjdChSZWNvcmQuY3JlYXRlLm5vdENhbGxlZCkudG8uZXF1YWwodHJ1ZSk7XG4gIH0pO1xuXG4gIGl0KCdmYWlscyBjbG9zZWQgZm9yIGV2ZXJ5IHRva2VubGVzcyBsZWdhY3kgbGlmZWN5Y2xlIG11dGF0aW9uJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IGRlbGV0ZWQgPSBhd2FpdCBzZXJ2aWNlLmRlbGV0ZSgnb2lkLWxpbmVhZ2UnLCBmYWxzZSk7XG4gICAgY29uc3QgcmVzdG9yZWQgPSBhd2FpdCBzZXJ2aWNlLnJlc3RvcmVSZWNvcmQoJ29pZC1saW5lYWdlJyk7XG4gICAgY29uc3QgcHVyZ2VkID0gYXdhaXQgc2VydmljZS5kZXN0cm95RGVsZXRlZFJlY29yZCgnb2lkLWxpbmVhZ2UnKTtcblxuICAgIGZvciAoY29uc3QgcmVzcG9uc2Ugb2YgW2RlbGV0ZWQsIHJlc3RvcmVkLCBwdXJnZWRdKSB7XG4gICAgICBleHBlY3QocmVzcG9uc2UpLnRvLmluY2x1ZGUoe1xuICAgICAgICBhcHBsaWNhdGlvblN0YXRlOiAnbm90LWFwcGxpZWQnLFxuICAgICAgICBub25BcHBsaWNhdGlvblJlYXNvbjogJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnLFxuICAgICAgfSk7XG4gICAgfVxuICAgIGV4cGVjdChkZWxldGVkUmVjb3JkQ29sbGVjdGlvbi5pbnNlcnRPbmUubm90Q2FsbGVkKS50by5iZS50cnVlO1xuICAgIGV4cGVjdChyZWNvcmRDb2xsZWN0aW9uLmluc2VydE9uZS5ub3RDYWxsZWQpLnRvLmJlLnRydWU7XG4gICAgZXhwZWN0KERlbGV0ZWRSZWNvcmQuZGVzdHJveU9uZS5ub3RDYWxsZWQpLnRvLmJlLnRydWU7XG4gIH0pO1xuXG4gIGl0KCdkb2VzIG5vdCBsZXQgdGhlIGxlZ2FjeSBwZXJtYW5lbnQtZGVsZXRlIGVudHJ5IHBvaW50IHRvdWNoIEdyaWRGUycsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBzYW5kYm94LnN0dWIoc2VydmljZSwgJ2xpc3REYXRhc3RyZWFtcycpLnJlc29sdmVzKFt7IF9pZDogJ2ZpbGUtMScgfV0pO1xuICAgIG1vY2tCdWNrZXQuZGVsZXRlLmNhbGxzRmFrZSgoaWQsIGNiKSA9PiBjYihudWxsLCB7fSkpO1xuXG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBzZXJ2aWNlLmRlbGV0ZSgnb2lkLTEnLCB0cnVlKTtcblxuICAgIGV4cGVjdChyZXNwb25zZSkudG8uaW5jbHVkZSh7XG4gICAgICBhcHBsaWNhdGlvblN0YXRlOiAnbm90LWFwcGxpZWQnLFxuICAgICAgbm9uQXBwbGljYXRpb25SZWFzb246ICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJyxcbiAgICB9KTtcbiAgICBleHBlY3QobW9ja0J1Y2tldC5kZWxldGUubm90Q2FsbGVkKS50by5iZS50cnVlO1xuICB9KTtcblxuICBpdCgnZG9lcyBub3QgZGlzcGF0Y2ggbGVnYWN5IGRlbGV0ZSBldmVuIHdoZW4gb2xkIHBlcnNpc3RlbmNlIGRlcGVuZGVuY2llcyB3b3VsZCBmYWlsJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIHNhbmRib3guc3R1YihzZXJ2aWNlLCAnZ2V0TWV0YScpLnJlc29sdmVzKHsgcmVkYm94T2lkOiAnb2lkLTEnLCBtZXRhZGF0YToge30gfSk7XG4gICAgUmVjb3JkLmRlc3Ryb3lPbmUucmVqZWN0cyhuZXcgRXJyb3IoJ2RlbGV0ZSBmYWlsZWQnKSk7XG5cbiAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IHNlcnZpY2UuZGVsZXRlKCdvaWQtMScsIGZhbHNlKTtcblxuICAgIGV4cGVjdChyZXNwb25zZSkudG8uaW5jbHVkZSh7XG4gICAgICBhcHBsaWNhdGlvblN0YXRlOiAnbm90LWFwcGxpZWQnLFxuICAgICAgbm9uQXBwbGljYXRpb25SZWFzb246ICdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJyxcbiAgICB9KTtcbiAgICBleHBlY3QoUmVjb3JkLmRlc3Ryb3lPbmUubm90Q2FsbGVkKS50by5iZS50cnVlO1xuICB9KTtcblxuICBpdCgnZG9lcyBub3QgaW52b2tlIGxlZ2FjeSBwZXJtYW5lbnQtZGVsZXRlIGNhbGxiYWNrcycsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBzYW5kYm94LnN0dWIoc2VydmljZSwgJ2xpc3REYXRhc3RyZWFtcycpLnJlc29sdmVzKFt7IF9pZDogJ2ZpbGUtMScgfV0pO1xuICAgIG1vY2tCdWNrZXQuZGVsZXRlLmNhbGxzRmFrZSgoaWQsIGNiKSA9PiBjYihuZXcgRXJyb3IoJ2dyaWRmcyBmYWlsZWQnKSkpO1xuXG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBzZXJ2aWNlLmRlbGV0ZSgnb2lkLTEnLCB0cnVlKTtcblxuICAgIGV4cGVjdChyZXNwb25zZS5ub25BcHBsaWNhdGlvblJlYXNvbikudG8uZXF1YWwoJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnKTtcbiAgICBleHBlY3QobW9ja0J1Y2tldC5kZWxldGUubm90Q2FsbGVkKS50by5iZS50cnVlO1xuICB9KTtcblxuICBpdCgncmVmdXNlcyBkaXJlY3Qgbm90aWZpY2F0aW9uIHBlcnNpc3RlbmNlIG91dHNpZGUgdGhlIGF1dGhvcml0YXRpdmUgc2VydmljZSBwaXBlbGluZScsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCB1cGRhdGVNZXRhU3R1YiA9IHNhbmRib3guc3R1YihzZXJ2aWNlLCAndXBkYXRlTWV0YScpO1xuICAgIGNvbnN0IHJlY29yZCA9IHsgc2VjcmV0OiAnbXVzdC1ub3QtYmUtbG9nZ2VkLW9yLW11dGF0ZWQnIH07XG4gICAgb3duZXIubG9nLnZlcmJvc2UucmVzZXRIaXN0b3J5KCk7XG5cbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzZXJ2aWNlLnVwZGF0ZU5vdGlmaWNhdGlvbkxvZygnb2lkLTEnLCByZWNvcmQsIHtcbiAgICAgIG5hbWU6ICdub3RpZnknLFxuICAgICAgbG9nTmFtZTogJ25vdGlmaWNhdGlvbnMnLFxuICAgICAgZmxhZ05hbWU6ICdzdGF0dXMuc2VudCcsXG4gICAgICBmbGFnVmFsOiB0cnVlLFxuICAgICAgZm9yY2VSdW46IHRydWUsXG4gICAgICBzYXZlUmVjb3JkOiB0cnVlLFxuICAgIH0pO1xuXG4gICAgZXhwZWN0KHJlc3VsdC5hcHBsaWNhdGlvblN0YXRlKS50by5lcXVhbCgnbm90LWFwcGxpZWQnKTtcbiAgICBleHBlY3QocmVzdWx0Lm5vbkFwcGxpY2F0aW9uUmVhc29uKS50by5lcXVhbCgnY2FwYWJpbGl0eS11bmF2YWlsYWJsZScpO1xuICAgIGV4cGVjdCh1cGRhdGVNZXRhU3R1Yi5ub3RDYWxsZWQpLnRvLmJlLnRydWU7XG4gICAgZXhwZWN0KHJlY29yZCkudG8uZGVlcC5lcXVhbCh7IHNlY3JldDogJ211c3Qtbm90LWJlLWxvZ2dlZC1vci1tdXRhdGVkJyB9KTtcbiAgICBleHBlY3QoSlNPTi5zdHJpbmdpZnkob3duZXIubG9nLnZlcmJvc2UuYXJncykpLm5vdC50by5pbmNsdWRlKCdtdXN0LW5vdC1iZS1sb2dnZWQtb3ItbXV0YXRlZCcpO1xuICB9KTtcblxuICBpdCgncmV0dXJucyB0aGUgcmVjb3JkIHVuY2hhbmdlZCB3aGVuIGEgbm90aWZpY2F0aW9uIGNvbmRpdGlvbiBpcyBub3QgbWV0JywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIHNhbmRib3guc3R1YihzZXJ2aWNlLCAnbWV0VHJpZ2dlckNvbmRpdGlvbicpLnJldHVybnMoJ2ZhbHNlJyk7XG4gICAgY29uc3QgcmVjb3JkID0geyBrZWVwOiB0cnVlIH07XG5cbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzZXJ2aWNlLnVwZGF0ZU5vdGlmaWNhdGlvbkxvZygnb2lkLTEnLCByZWNvcmQsIHtcbiAgICAgIG5hbWU6ICdub3RpZnknLFxuICAgICAgdHJpZ2dlckNvbmRpdGlvbjogJ25ldmVyJyxcbiAgICB9KTtcblxuICAgIGV4cGVjdChyZXN1bHQpLnRvLmVxdWFsKHJlY29yZCk7XG4gIH0pO1xuXG4gIGl0KCdyZXR1cm5zIGEgdHlwZWQgbm9uLWFwcGxpY2F0aW9uIGZhY3QgcmF0aGVyIHRoYW4gZGlzcGF0Y2hpbmcgYW4gdW5zYWZlIG5vdGlmaWNhdGlvbiB3cml0ZScsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCB1cGRhdGVNZXRhU3R1YiA9IHNhbmRib3guc3R1YihzZXJ2aWNlLCAndXBkYXRlTWV0YScpO1xuXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc2VydmljZS51cGRhdGVOb3RpZmljYXRpb25Mb2coXG4gICAgICAnb2lkLTEnLFxuICAgICAge30sXG4gICAgICB7XG4gICAgICAgIG5hbWU6ICdub3RpZnknLFxuICAgICAgICBmb3JjZVJ1bjogdHJ1ZSxcbiAgICAgICAgc2F2ZVJlY29yZDogdHJ1ZSxcbiAgICAgIH1cbiAgICApO1xuICAgIGV4cGVjdChyZXN1bHQuYXBwbGljYXRpb25TdGF0ZSkudG8uZXF1YWwoJ25vdC1hcHBsaWVkJyk7XG4gICAgZXhwZWN0KHVwZGF0ZU1ldGFTdHViLm5vdENhbGxlZCkudG8uYmUudHJ1ZTtcbiAgfSk7XG5cbiAgaXQoJ2RvZXMgbm90IHJvdXRlIGxlZ2FjeSByZXN0b3JlIHRocm91Z2ggZGlyZWN0IGNvbGxlY3Rpb24gbXV0YXRpb25zJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIERlbGV0ZWRSZWNvcmQuZmluZE9uZS5yZXNvbHZlcyh7XG4gICAgICByZWRib3hPaWQ6ICdvaWQtMScsXG4gICAgICByZXZpc2lvbjogOCxcbiAgICAgIGRlbGV0ZWRSZWNvcmRNZXRhZGF0YTogeyBfaWQ6ICdtb25nby1pZCcsIHJlZGJveE9pZDogJ29pZC0xJywgdGl0bGU6ICdSZXN0b3JlZCcgfSxcbiAgICB9KTtcblxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS5yZXN0b3JlUmVjb3JkKCdvaWQtMScpO1xuXG4gICAgZXhwZWN0KHJlc3BvbnNlKS50by5pbmNsdWRlKHtcbiAgICAgIGFwcGxpY2F0aW9uU3RhdGU6ICdub3QtYXBwbGllZCcsXG4gICAgICBub25BcHBsaWNhdGlvblJlYXNvbjogJ2NhcGFiaWxpdHktdW5hdmFpbGFibGUnLFxuICAgIH0pO1xuICAgIGV4cGVjdChyZWNvcmRDb2xsZWN0aW9uLmluc2VydE9uZS5ub3RDYWxsZWQpLnRvLmJlLnRydWU7XG4gICAgZXhwZWN0KERlbGV0ZWRSZWNvcmQuZGVzdHJveU9uZS5ub3RDYWxsZWQpLnRvLmJlLnRydWU7XG4gIH0pO1xuXG4gIGl0KCdyZXR1cm5zIHRoZSBtZXRhZGF0YSBvZiBhIGRlbGV0ZWQgcmVjb3JkJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIERlbGV0ZWRSZWNvcmQuZmluZE9uZS5yZXNvbHZlcyh7XG4gICAgICByZWRib3hPaWQ6ICdvaWQtMScsXG4gICAgICBkZWxldGVkUmVjb3JkTWV0YWRhdGE6IHsgcmVkYm94T2lkOiAnb2lkLTEnLCBtZXRhTWV0YWRhdGE6IHsgYnJhbmRJZDogJ2JyYW5kLTEnIH0gfSxcbiAgICB9KTtcblxuICAgIGNvbnN0IG1ldGFkYXRhID0gYXdhaXQgc2VydmljZS5nZXREZWxldGVkUmVjb3JkTWV0YSgnb2lkLTEnKTtcblxuICAgIGV4cGVjdChEZWxldGVkUmVjb3JkLmZpbmRPbmUuY2FsbGVkV2l0aCh7IHJlZGJveE9pZDogJ29pZC0xJyB9KSkudG8uYmUudHJ1ZTtcbiAgICBleHBlY3QobWV0YWRhdGEpLnRvLmRlZXAuZXF1YWwoeyByZWRib3hPaWQ6ICdvaWQtMScsIHJldmlzaW9uOiAwLCBtZXRhTWV0YWRhdGE6IHsgYnJhbmRJZDogJ2JyYW5kLTEnIH0gfSk7XG4gIH0pO1xuXG4gIGl0KCdyZXR1cm5zIG51bGwgd2hlbiBubyBkZWxldGVkIHJlY29yZCBleGlzdHMgZm9yIHRoZSBvaWQnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgRGVsZXRlZFJlY29yZC5maW5kT25lLnJlc29sdmVzKG51bGwpO1xuXG4gICAgZXhwZWN0KGF3YWl0IHNlcnZpY2UuZ2V0RGVsZXRlZFJlY29yZE1ldGEoJ29pZC0xJykpLnRvLmVxdWFsKG51bGwpO1xuICB9KTtcblxuICBpdCgncmVqZWN0cyBnZXREZWxldGVkUmVjb3JkTWV0YSBmb3IgYW4gZW1wdHkgb2lkJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGF3YWl0IGV4cGVjdFJlamVjdHMoKCkgPT4gc2VydmljZS5nZXREZWxldGVkUmVjb3JkTWV0YSgnJyksICdyZWZ1c2luZyB0byBzZWFyY2ggdXNpbmcgYW4gZW1wdHkgT0lEJyk7XG4gIH0pO1xuXG4gIGl0KCdxdWVyaWVzIGRlbGV0ZWQgcmVjb3JkcyB0aHJvdWdoIHRoZSBjb2xsZWN0aW9uIGhlbHBlcicsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCBydW5TdHViID0gc2FuZGJveC5zdHViKHNlcnZpY2UsICdydW5EZWxldGVkUmVjb3JkUXVlcnknKS5yZXNvbHZlcyh7IGl0ZW1zOiBbJ3gnXSwgdG90YWxJdGVtczogMSB9KTtcblxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS5nZXREZWxldGVkUmVjb3JkcygnZHJhZnQnLCBbJ3JkbXAnXSwgMCwgMTAsICd1c2VyJywgW10sIHsgaWQ6ICdicmFuZC0xJyB9KTtcblxuICAgIGV4cGVjdChyZXNwb25zZS5pdGVtcykudG8uZGVlcC5lcXVhbChbJ3gnXSk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLnRvdGFsSXRlbXMpLnRvLmVxdWFsKDEpO1xuICAgIGV4cGVjdChydW5TdHViLmNhbGxlZE9uY2UpLnRvLmJlLnRydWU7XG4gIH0pO1xuXG4gIGZvciAoY29uc3QgbWV0aG9kIG9mIFsnZ2V0UmVjb3JkcycsICdnZXREZWxldGVkUmVjb3JkcyddKSB7XG4gICAgZm9yIChjb25zdCB7IHNvcnQsIHNlY29uZGFyeVNvcnQsIGV4cGVjdGVkLCBleHBlY3RlZERlbGV0ZWQgfSBvZiBbXG4gICAgICB7XG4gICAgICAgIHNvcnQ6IHVuZGVmaW5lZCxcbiAgICAgICAgZXhwZWN0ZWQ6IFtcbiAgICAgICAgICBbJ2xhc3RTYXZlRGF0ZScsIC0xXSxcbiAgICAgICAgICBbJ19pZCcsIDFdLFxuICAgICAgICBdLFxuICAgICAgICBleHBlY3RlZERlbGV0ZWQ6IFtcbiAgICAgICAgICBbJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5sYXN0U2F2ZURhdGUnLCAtMV0sXG4gICAgICAgICAgWydfaWQnLCAxXSxcbiAgICAgICAgXSxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIHNvcnQ6ICcnLFxuICAgICAgICBleHBlY3RlZDogW1xuICAgICAgICAgIFsnbGFzdFNhdmVEYXRlJywgLTFdLFxuICAgICAgICAgIFsnX2lkJywgMV0sXG4gICAgICAgIF0sXG4gICAgICAgIGV4cGVjdGVkRGVsZXRlZDogW1xuICAgICAgICAgIFsnZGVsZXRlZFJlY29yZE1ldGFkYXRhLmxhc3RTYXZlRGF0ZScsIC0xXSxcbiAgICAgICAgICBbJ19pZCcsIDFdLFxuICAgICAgICBdLFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgc29ydDogJ21ldGFkYXRhLnRpdGxlJyxcbiAgICAgICAgZXhwZWN0ZWQ6IFtcbiAgICAgICAgICBbJ21ldGFkYXRhLnRpdGxlJywgLTFdLFxuICAgICAgICAgIFsnX2lkJywgMV0sXG4gICAgICAgIF0sXG4gICAgICAgIGV4cGVjdGVkRGVsZXRlZDogW1xuICAgICAgICAgIFsnZGVsZXRlZFJlY29yZE1ldGFkYXRhLm1ldGFkYXRhLnRpdGxlJywgLTFdLFxuICAgICAgICAgIFsnX2lkJywgMV0sXG4gICAgICAgIF0sXG4gICAgICB9LFxuICAgICAge1xuICAgICAgICBzb3J0OiAnbGFzdFNhdmVEYXRlOjEnLFxuICAgICAgICBleHBlY3RlZDogW1xuICAgICAgICAgIFsnbGFzdFNhdmVEYXRlJywgMV0sXG4gICAgICAgICAgWydfaWQnLCAxXSxcbiAgICAgICAgXSxcbiAgICAgICAgZXhwZWN0ZWREZWxldGVkOiBbXG4gICAgICAgICAgWydkZWxldGVkUmVjb3JkTWV0YWRhdGEubGFzdFNhdmVEYXRlJywgMV0sXG4gICAgICAgICAgWydfaWQnLCAxXSxcbiAgICAgICAgXSxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIHNvcnQ6ICd7XCJtZXRhZGF0YS50aXRsZVwiOjEsXCJsYXN0U2F2ZURhdGVcIjotMX0nLFxuICAgICAgICBleHBlY3RlZDogW1xuICAgICAgICAgIFsnbWV0YWRhdGEudGl0bGUnLCAxXSxcbiAgICAgICAgICBbJ2xhc3RTYXZlRGF0ZScsIC0xXSxcbiAgICAgICAgICBbJ19pZCcsIDFdLFxuICAgICAgICBdLFxuICAgICAgICBleHBlY3RlZERlbGV0ZWQ6IFtcbiAgICAgICAgICBbJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5tZXRhZGF0YS50aXRsZScsIDFdLFxuICAgICAgICAgIFsnZGVsZXRlZFJlY29yZE1ldGFkYXRhLmxhc3RTYXZlRGF0ZScsIC0xXSxcbiAgICAgICAgICBbJ19pZCcsIDFdLFxuICAgICAgICBdLFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgc29ydDogJ1tbXCJtZXRhZGF0YS50aXRsZVwiLDFdLFtcImxhc3RTYXZlRGF0ZVwiLC0xXV0nLFxuICAgICAgICBleHBlY3RlZDogW1xuICAgICAgICAgIFsnbWV0YWRhdGEudGl0bGUnLCAxXSxcbiAgICAgICAgICBbJ2xhc3RTYXZlRGF0ZScsIC0xXSxcbiAgICAgICAgICBbJ19pZCcsIDFdLFxuICAgICAgICBdLFxuICAgICAgICBleHBlY3RlZERlbGV0ZWQ6IFtcbiAgICAgICAgICBbJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5tZXRhZGF0YS50aXRsZScsIDFdLFxuICAgICAgICAgIFsnZGVsZXRlZFJlY29yZE1ldGFkYXRhLmxhc3RTYXZlRGF0ZScsIC0xXSxcbiAgICAgICAgICBbJ19pZCcsIDFdLFxuICAgICAgICBdLFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgc29ydDogJ2xhc3RTYXZlRGF0ZToxJyxcbiAgICAgICAgc2Vjb25kYXJ5U29ydDogJ3JlZGJveE9pZDotMScsXG4gICAgICAgIGV4cGVjdGVkOiBbXG4gICAgICAgICAgWydsYXN0U2F2ZURhdGUnLCAxXSxcbiAgICAgICAgICBbJ3JlZGJveE9pZCcsIC0xXSxcbiAgICAgICAgICBbJ19pZCcsIDFdLFxuICAgICAgICBdLFxuICAgICAgICBleHBlY3RlZERlbGV0ZWQ6IFtcbiAgICAgICAgICBbJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5sYXN0U2F2ZURhdGUnLCAxXSxcbiAgICAgICAgICBbJ3JlZGJveE9pZCcsIC0xXSxcbiAgICAgICAgICBbJ19pZCcsIDFdLFxuICAgICAgICBdLFxuICAgICAgfSxcbiAgICAgIHsgc29ydDogJ3tcIl9pZFwiOi0xfScsIGV4cGVjdGVkOiBbWydfaWQnLCAtMV1dIH0sXG4gICAgICB7XG4gICAgICAgIHNvcnQ6ICdsYXN0U2F2ZURhdGU6MScsXG4gICAgICAgIHNlY29uZGFyeVNvcnQ6ICdfaWQ6LTEnLFxuICAgICAgICBleHBlY3RlZDogW1xuICAgICAgICAgIFsnbGFzdFNhdmVEYXRlJywgMV0sXG4gICAgICAgICAgWydfaWQnLCAtMV0sXG4gICAgICAgIF0sXG4gICAgICAgIGV4cGVjdGVkRGVsZXRlZDogW1xuICAgICAgICAgIFsnZGVsZXRlZFJlY29yZE1ldGFkYXRhLmxhc3RTYXZlRGF0ZScsIDFdLFxuICAgICAgICAgIFsnX2lkJywgLTFdLFxuICAgICAgICBdLFxuICAgICAgfSxcbiAgICAgIHsgc29ydDogJ3t9JywgZXhwZWN0ZWQ6IFtbJ19pZCcsIDFdXSB9LFxuICAgICAgeyBzb3J0OiAnW10nLCBleHBlY3RlZDogW1snX2lkJywgMV1dIH0sXG4gICAgICB7XG4gICAgICAgIHNvcnQ6ICd7XCJtZXRhZGF0YS50aXRsZVwiOlwiQVNDXCIsXCJsYXN0U2F2ZURhdGVcIjpcImRlc2NlbmRpbmdcIn0nLFxuICAgICAgICBleHBlY3RlZDogW1xuICAgICAgICAgIFsnbWV0YWRhdGEudGl0bGUnLCAxXSxcbiAgICAgICAgICBbJ2xhc3RTYXZlRGF0ZScsIC0xXSxcbiAgICAgICAgICBbJ19pZCcsIDFdLFxuICAgICAgICBdLFxuICAgICAgICBleHBlY3RlZERlbGV0ZWQ6IFtcbiAgICAgICAgICBbJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5tZXRhZGF0YS50aXRsZScsIDFdLFxuICAgICAgICAgIFsnZGVsZXRlZFJlY29yZE1ldGFkYXRhLmxhc3RTYXZlRGF0ZScsIC0xXSxcbiAgICAgICAgICBbJ19pZCcsIDFdLFxuICAgICAgICBdLFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgc29ydDogJ1tbXCJsYXN0U2F2ZURhdGVcIixcIi0xXCJdLFtcInJlZGJveE9pZFwiLFwiMVwiXV0nLFxuICAgICAgICBleHBlY3RlZDogW1xuICAgICAgICAgIFsnbGFzdFNhdmVEYXRlJywgLTFdLFxuICAgICAgICAgIFsncmVkYm94T2lkJywgMV0sXG4gICAgICAgICAgWydfaWQnLCAxXSxcbiAgICAgICAgXSxcbiAgICAgICAgZXhwZWN0ZWREZWxldGVkOiBbXG4gICAgICAgICAgWydkZWxldGVkUmVjb3JkTWV0YWRhdGEubGFzdFNhdmVEYXRlJywgLTFdLFxuICAgICAgICAgIFsncmVkYm94T2lkJywgMV0sXG4gICAgICAgICAgWydfaWQnLCAxXSxcbiAgICAgICAgXSxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIHNvcnQ6ICdsYXN0U2F2ZURhdGU6YXNjZW5kaW5nJyxcbiAgICAgICAgc2Vjb25kYXJ5U29ydDogJ3JlZGJveE9pZDpkZXNjJyxcbiAgICAgICAgZXhwZWN0ZWQ6IFtcbiAgICAgICAgICBbJ2xhc3RTYXZlRGF0ZScsIDFdLFxuICAgICAgICAgIFsncmVkYm94T2lkJywgLTFdLFxuICAgICAgICAgIFsnX2lkJywgMV0sXG4gICAgICAgIF0sXG4gICAgICAgIGV4cGVjdGVkRGVsZXRlZDogW1xuICAgICAgICAgIFsnZGVsZXRlZFJlY29yZE1ldGFkYXRhLmxhc3RTYXZlRGF0ZScsIDFdLFxuICAgICAgICAgIFsncmVkYm94T2lkJywgLTFdLFxuICAgICAgICAgIFsnX2lkJywgMV0sXG4gICAgICAgIF0sXG4gICAgICB9LFxuICAgICAge1xuICAgICAgICBzb3J0OiAne1wic2NvcmVcIjp7XCIkbWV0YVwiOlwidGV4dFNjb3JlXCJ9fScsXG4gICAgICAgIGV4cGVjdGVkOiBbXG4gICAgICAgICAgWydzY29yZScsIHsgJG1ldGE6ICd0ZXh0U2NvcmUnIH1dLFxuICAgICAgICAgIFsnX2lkJywgMV0sXG4gICAgICAgIF0sXG4gICAgICAgIGV4cGVjdGVkRGVsZXRlZDogW1xuICAgICAgICAgIFsnZGVsZXRlZFJlY29yZE1ldGFkYXRhLnNjb3JlJywgeyAkbWV0YTogJ3RleHRTY29yZScgfV0sXG4gICAgICAgICAgWydfaWQnLCAxXSxcbiAgICAgICAgXSxcbiAgICAgIH0sXG4gICAgXSkge1xuICAgICAgaXQoYCR7bWV0aG9kfSBrZWVwcyByZXF1ZXN0ZWQgc29ydCBwcmVjZWRlbmNlIGFuZCBicmVha3MgdGllcyBmb3IgJHtzb3J0fSwgJHtzZWNvbmRhcnlTb3J0fWAsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICAgICAgY29uc3QgcXVlcnlNZXRob2QgPSBtZXRob2QgPT09ICdnZXRSZWNvcmRzJyA/ICdydW5SZWNvcmRRdWVyeScgOiAncnVuRGVsZXRlZFJlY29yZFF1ZXJ5JztcbiAgICAgICAgY29uc3QgcnVuU3R1YiA9IHNhbmRib3guc3R1YihzZXJ2aWNlLCBxdWVyeU1ldGhvZCkucmVzb2x2ZXMoeyBpdGVtczogW10sIHRvdGFsSXRlbXM6IDAgfSk7XG5cbiAgICAgICAgYXdhaXQgc2VydmljZVttZXRob2RdKFxuICAgICAgICAgICdkcmFmdCcsXG4gICAgICAgICAgWydyZG1wJ10sXG4gICAgICAgICAgMjAsXG4gICAgICAgICAgMjAsXG4gICAgICAgICAgJ3VzZXInLFxuICAgICAgICAgIFtdLFxuICAgICAgICAgIHsgaWQ6ICdicmFuZC0xJyB9LFxuICAgICAgICAgIHVuZGVmaW5lZCxcbiAgICAgICAgICB1bmRlZmluZWQsXG4gICAgICAgICAgc29ydCxcbiAgICAgICAgICB1bmRlZmluZWQsXG4gICAgICAgICAgdW5kZWZpbmVkLFxuICAgICAgICAgIHVuZGVmaW5lZCxcbiAgICAgICAgICBzZWNvbmRhcnlTb3J0XG4gICAgICAgICk7XG5cbiAgICAgICAgY29uc3Qgb3B0aW9ucyA9IHJ1blN0dWIuZmlyc3RDYWxsLmFyZ3NbMl07XG4gICAgICAgIGV4cGVjdChvcHRpb25zKS50by5pbmNsdWRlKHsgc2tpcDogMjAsIGxpbWl0OiAyMCB9KTtcbiAgICAgICAgZXhwZWN0KE9iamVjdC5lbnRyaWVzKG9wdGlvbnMuc29ydCkpLnRvLmRlZXAuZXF1YWwoXG4gICAgICAgICAgbWV0aG9kID09PSAnZ2V0RGVsZXRlZFJlY29yZHMnID8gKGV4cGVjdGVkRGVsZXRlZCA/PyBleHBlY3RlZCkgOiBleHBlY3RlZFxuICAgICAgICApO1xuICAgICAgfSk7XG4gICAgfVxuXG4gICAgZm9yIChjb25zdCBzb3J0IG9mIFtcbiAgICAgICdudWxsJyxcbiAgICAgICd0cnVlJyxcbiAgICAgICdmYWxzZScsXG4gICAgICAnMScsXG4gICAgICAnXCJsYXN0U2F2ZURhdGVcIicsXG4gICAgICAnW251bGxdJyxcbiAgICAgICdbMV0nLFxuICAgICAgJ1t7fV0nLFxuICAgICAgJ1tcImxhc3RTYXZlRGF0ZVwiXScsXG4gICAgICAnW1tudWxsLDFdXScsXG4gICAgICAnW1tcImxhc3RTYXZlRGF0ZVwiXV0nLFxuICAgICAgJ1tbXCJsYXN0U2F2ZURhdGVcIiwxLDJdXScsXG4gICAgICAnW1tcIlwiLDFdXScsXG4gICAgXSkge1xuICAgICAgaXQoYCR7bWV0aG9kfSByZWplY3RzIGludmFsaWQgSlNPTiBzb3J0ICR7c29ydH0gYXMgYSBjbGllbnQgdmFsaWRhdGlvbiBlcnJvcmAsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICAgICAgY29uc3QgcXVlcnlNZXRob2QgPSBtZXRob2QgPT09ICdnZXRSZWNvcmRzJyA/ICdydW5SZWNvcmRRdWVyeScgOiAncnVuRGVsZXRlZFJlY29yZFF1ZXJ5JztcbiAgICAgICAgY29uc3QgcnVuU3R1YiA9IHNhbmRib3guc3R1YihzZXJ2aWNlLCBxdWVyeU1ldGhvZCk7XG4gICAgICAgIGxldCBmYWlsdXJlOiB1bmtub3duO1xuICAgICAgICB0cnkge1xuICAgICAgICAgIGF3YWl0IHNlcnZpY2VbbWV0aG9kXSgnZHJhZnQnLCBbJ3JkbXAnXSwgMCwgMjAsICd1c2VyJywgW10sIHsgaWQ6ICdicmFuZC0xJyB9LCB1bmRlZmluZWQsIHVuZGVmaW5lZCwgc29ydCk7XG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgICAgZmFpbHVyZSA9IGVycm9yO1xuICAgICAgICB9XG4gICAgICAgIGV4cGVjdChmYWlsdXJlKS50by5oYXZlLnByb3BlcnR5KCduYW1lJywgJ1JCVmFsaWRhdGlvbkVycm9yJyk7XG4gICAgICAgIGV4cGVjdChmYWlsdXJlKS50by5oYXZlLm5lc3RlZC5wcm9wZXJ0eSgnZGlzcGxheUVycm9yc1swXS5zdGF0dXMnLCAnNDAwJyk7XG4gICAgICAgIGV4cGVjdChydW5TdHViLm5vdENhbGxlZCkudG8uYmUudHJ1ZTtcbiAgICAgIH0pO1xuICAgIH1cblxuICAgIGNvbnN0IGludmFsaWREaXJlY3Rpb25zID0gW251bGwsIHRydWUsIGZhbHNlLCB7fSwgW10sIFsxXSwgJ3VwJywgJycsIDAsIDIsIHsgJG1ldGE6IDEgfV07XG4gICAgY29uc3QgaW52YWxpZFNvcnRzID0gaW52YWxpZERpcmVjdGlvbnMuZmxhdE1hcChkaXJlY3Rpb24gPT4gW1xuICAgICAgeyBzb3J0OiBKU09OLnN0cmluZ2lmeSh7IGxhc3RTYXZlRGF0ZTogZGlyZWN0aW9uIH0pLCBzZWNvbmRhcnlTb3J0OiB1bmRlZmluZWQgfSxcbiAgICAgIHsgc29ydDogSlNPTi5zdHJpbmdpZnkoW1snbGFzdFNhdmVEYXRlJywgZGlyZWN0aW9uXV0pLCBzZWNvbmRhcnlTb3J0OiB1bmRlZmluZWQgfSxcbiAgICBdKTtcbiAgICBpbnZhbGlkU29ydHMucHVzaChcbiAgICAgIC4uLltcbiAgICAgICAgJ2xhc3RTYXZlRGF0ZTp1cCcsXG4gICAgICAgICdsYXN0U2F2ZURhdGU6MCcsXG4gICAgICAgICdsYXN0U2F2ZURhdGU6JyxcbiAgICAgICAgJ2xhc3RTYXZlRGF0ZTpOYU4nLFxuICAgICAgICAnOmFzYycsXG4gICAgICAgICdmaWVsZDpkZXNjOmV4dHJhJyxcbiAgICAgICAgJ2ZpZWxkOmFzYzpleHRyYScsXG4gICAgICBdLmZsYXRNYXAoc29ydCA9PiBbXG4gICAgICAgIHsgc29ydCwgc2Vjb25kYXJ5U29ydDogdW5kZWZpbmVkIH0sXG4gICAgICAgIHsgc29ydDogJ2xhc3RTYXZlRGF0ZTotMScsIHNlY29uZGFyeVNvcnQ6IHNvcnQgfSxcbiAgICAgIF0pXG4gICAgKTtcbiAgICBpbnZhbGlkU29ydHMucHVzaCh7IHNvcnQ6ICdsYXN0U2F2ZURhdGU6LTEnLCBzZWNvbmRhcnlTb3J0OiAnZmllbGQnIH0pO1xuICAgIGZvciAoY29uc3QgeyBzb3J0LCBzZWNvbmRhcnlTb3J0IH0gb2YgaW52YWxpZFNvcnRzKSB7XG4gICAgICBpdChgJHttZXRob2R9IHJlamVjdHMgaW52YWxpZCBzb3J0IHN5bnRheCBvciBkaXJlY3Rpb25zIGluICR7c29ydH0sICR7c2Vjb25kYXJ5U29ydH1gLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgICAgIGNvbnN0IHF1ZXJ5TWV0aG9kID0gbWV0aG9kID09PSAnZ2V0UmVjb3JkcycgPyAncnVuUmVjb3JkUXVlcnknIDogJ3J1bkRlbGV0ZWRSZWNvcmRRdWVyeSc7XG4gICAgICAgIGNvbnN0IHJ1blN0dWIgPSBzYW5kYm94LnN0dWIoc2VydmljZSwgcXVlcnlNZXRob2QpO1xuICAgICAgICBsZXQgZmFpbHVyZTogdW5rbm93bjtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICBhd2FpdCBzZXJ2aWNlW21ldGhvZF0oXG4gICAgICAgICAgICAnZHJhZnQnLFxuICAgICAgICAgICAgWydyZG1wJ10sXG4gICAgICAgICAgICAwLFxuICAgICAgICAgICAgMjAsXG4gICAgICAgICAgICAndXNlcicsXG4gICAgICAgICAgICBbXSxcbiAgICAgICAgICAgIHsgaWQ6ICdicmFuZC0xJyB9LFxuICAgICAgICAgICAgdW5kZWZpbmVkLFxuICAgICAgICAgICAgdW5kZWZpbmVkLFxuICAgICAgICAgICAgc29ydCxcbiAgICAgICAgICAgIHVuZGVmaW5lZCxcbiAgICAgICAgICAgIHVuZGVmaW5lZCxcbiAgICAgICAgICAgIHVuZGVmaW5lZCxcbiAgICAgICAgICAgIHNlY29uZGFyeVNvcnRcbiAgICAgICAgICApO1xuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICAgIGZhaWx1cmUgPSBlcnJvcjtcbiAgICAgICAgfVxuICAgICAgICBleHBlY3QoZmFpbHVyZSkudG8uaGF2ZS5wcm9wZXJ0eSgnbmFtZScsICdSQlZhbGlkYXRpb25FcnJvcicpO1xuICAgICAgICBleHBlY3QoZmFpbHVyZSkudG8uaGF2ZS5uZXN0ZWQucHJvcGVydHkoJ2Rpc3BsYXlFcnJvcnNbMF0uc3RhdHVzJywgJzQwMCcpO1xuICAgICAgICBleHBlY3QocnVuU3R1Yi5ub3RDYWxsZWQpLnRvLmJlLnRydWU7XG4gICAgICB9KTtcbiAgICB9XG4gIH1cblxuICBmb3IgKGNvbnN0IFtmaWVsZCwgc3RvcmVkRmllbGRdIG9mIFtcbiAgICBbJ3RpdGxlJywgJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5tZXRhZGF0YS50aXRsZSddLFxuICAgIFsnZGF0ZUNyZWF0ZWREaXNwbGF5JywgJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5kYXRlQ3JlYXRlZCddLFxuICAgIFsnZGF0ZU1vZGlmaWVkRGlzcGxheScsICdkZWxldGVkUmVjb3JkTWV0YWRhdGEubGFzdFNhdmVEYXRlJ10sXG4gICAgWydkYXRlRGVsZXRlZERpc3BsYXknLCAnZGF0ZURlbGV0ZWQnXSxcbiAgXSkge1xuICAgIGZvciAoY29uc3QgZGlyZWN0aW9uIG9mIFsxLCAtMV0pIHtcbiAgICAgIGl0KGBzb3J0cyB0aGUgZGVsZXRlZC1yZWNvcmQgJHtmaWVsZH0gY29sdW1uIGluIGRpcmVjdGlvbiAke2RpcmVjdGlvbn1gLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgICAgIGNvbnN0IHJ1blN0dWIgPSBzYW5kYm94LnN0dWIoc2VydmljZSwgJ3J1bkRlbGV0ZWRSZWNvcmRRdWVyeScpLnJlc29sdmVzKHsgaXRlbXM6IFtdLCB0b3RhbEl0ZW1zOiAwIH0pO1xuICAgICAgICBhd2FpdCBzZXJ2aWNlLmdldERlbGV0ZWRSZWNvcmRzKFxuICAgICAgICAgIHVuZGVmaW5lZCxcbiAgICAgICAgICB1bmRlZmluZWQsXG4gICAgICAgICAgMCxcbiAgICAgICAgICAyMCxcbiAgICAgICAgICAndXNlcicsXG4gICAgICAgICAgW10sXG4gICAgICAgICAgeyBpZDogJ2JyYW5kLTEnIH0sXG4gICAgICAgICAgdW5kZWZpbmVkLFxuICAgICAgICAgIHVuZGVmaW5lZCxcbiAgICAgICAgICBgJHtmaWVsZH06JHtkaXJlY3Rpb259YFxuICAgICAgICApO1xuICAgICAgICBleHBlY3QoT2JqZWN0LmVudHJpZXMocnVuU3R1Yi5maXJzdENhbGwuYXJnc1syXS5zb3J0KSkudG8uZGVlcC5lcXVhbChbXG4gICAgICAgICAgW3N0b3JlZEZpZWxkLCBkaXJlY3Rpb25dLFxuICAgICAgICAgIFsnX2lkJywgMV0sXG4gICAgICAgIF0pO1xuICAgICAgfSk7XG4gICAgfVxuICB9XG5cbiAgaXQoJ21hcHMgZGVsZXRlZC1yZWNvcmQgYWxpYXNlcyBpbiBKU09OIGFuZCBzZWNvbmRhcnkgc29ydHMnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgcnVuU3R1YiA9IHNhbmRib3guc3R1YihzZXJ2aWNlLCAncnVuRGVsZXRlZFJlY29yZFF1ZXJ5JykucmVzb2x2ZXMoeyBpdGVtczogW10sIHRvdGFsSXRlbXM6IDAgfSk7XG4gICAgYXdhaXQgc2VydmljZS5nZXREZWxldGVkUmVjb3JkcyhcbiAgICAgIHVuZGVmaW5lZCxcbiAgICAgIHVuZGVmaW5lZCxcbiAgICAgIDAsXG4gICAgICAyMCxcbiAgICAgICd1c2VyJyxcbiAgICAgIFtdLFxuICAgICAgeyBpZDogJ2JyYW5kLTEnIH0sXG4gICAgICB1bmRlZmluZWQsXG4gICAgICB1bmRlZmluZWQsXG4gICAgICAne1widGl0bGVcIjoxfScsXG4gICAgICB1bmRlZmluZWQsXG4gICAgICB1bmRlZmluZWQsXG4gICAgICB1bmRlZmluZWQsXG4gICAgICAnZGF0ZURlbGV0ZWREaXNwbGF5Oi0xJ1xuICAgICk7XG4gICAgZXhwZWN0KE9iamVjdC5lbnRyaWVzKHJ1blN0dWIuZmlyc3RDYWxsLmFyZ3NbMl0uc29ydCkpLnRvLmRlZXAuZXF1YWwoW1xuICAgICAgWydkZWxldGVkUmVjb3JkTWV0YWRhdGEubWV0YWRhdGEudGl0bGUnLCAxXSxcbiAgICAgIFsnZGF0ZURlbGV0ZWQnLCAtMV0sXG4gICAgICBbJ19pZCcsIDFdLFxuICAgIF0pO1xuICB9KTtcblxuICBpdCgna2VlcHMgZGVsZXRlZC1yZWNvcmQgZmllbGRzIGFuZCBhbHJlYWR5IHF1YWxpZmllZCByZWNvcmQgZmllbGRzIGF0IHRoZWlyIHJlcXVlc3RlZCBwYXRocycsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCBydW5TdHViID0gc2FuZGJveC5zdHViKHNlcnZpY2UsICdydW5EZWxldGVkUmVjb3JkUXVlcnknKS5yZXNvbHZlcyh7IGl0ZW1zOiBbXSwgdG90YWxJdGVtczogMCB9KTtcbiAgICBhd2FpdCBzZXJ2aWNlLmdldERlbGV0ZWRSZWNvcmRzKFxuICAgICAgJ2RyYWZ0JyxcbiAgICAgIFsncmRtcCddLFxuICAgICAgMCxcbiAgICAgIDIwLFxuICAgICAgJ3VzZXInLFxuICAgICAgW10sXG4gICAgICB7IGlkOiAnYnJhbmQtMScgfSxcbiAgICAgIHVuZGVmaW5lZCxcbiAgICAgIHVuZGVmaW5lZCxcbiAgICAgICd7XCJkYXRlRGVsZXRlZFwiOi0xLFwicmVkYm94T2lkXCI6MSxcImRlbGV0ZWRSZWNvcmRNZXRhZGF0YS5kYXRlQ3JlYXRlZFwiOjEsXCJfaWRcIjotMX0nLFxuICAgICAgdW5kZWZpbmVkLFxuICAgICAgdW5kZWZpbmVkLFxuICAgICAgdW5kZWZpbmVkLFxuICAgICAgJ21ldGFkYXRhLnRpdGxlOjEnXG4gICAgKTtcbiAgICBleHBlY3QoT2JqZWN0LmVudHJpZXMocnVuU3R1Yi5maXJzdENhbGwuYXJnc1syXS5zb3J0KSkudG8uZGVlcC5lcXVhbChbXG4gICAgICBbJ2RhdGVEZWxldGVkJywgLTFdLFxuICAgICAgWydyZWRib3hPaWQnLCAxXSxcbiAgICAgIFsnZGVsZXRlZFJlY29yZE1ldGFkYXRhLmRhdGVDcmVhdGVkJywgMV0sXG4gICAgICBbJ19pZCcsIC0xXSxcbiAgICAgIFsnZGVsZXRlZFJlY29yZE1ldGFkYXRhLm1ldGFkYXRhLnRpdGxlJywgMV0sXG4gICAgXSk7XG4gIH0pO1xuXG4gIGl0KCdidWlsZHMgZGVsZXRlZC1yZWNvcmQgcXVlcmllcyBmb3IgZXF1YWwgZmlsdGVycyBhbmQgc29ydCBmYWxsYmFja3MnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgcnVuU3R1YiA9IHNhbmRib3guc3R1YihzZXJ2aWNlLCAncnVuRGVsZXRlZFJlY29yZFF1ZXJ5JykucmVzb2x2ZXMoeyBpdGVtczogW10sIHRvdGFsSXRlbXM6IDAgfSk7XG5cbiAgICBhd2FpdCBzZXJ2aWNlLmdldERlbGV0ZWRSZWNvcmRzKFxuICAgICAgJ2RyYWZ0JyxcbiAgICAgIFsncmRtcCddLFxuICAgICAgNSxcbiAgICAgIDEwLFxuICAgICAgJ3VzZXInLFxuICAgICAgW3sgbmFtZTogJ0FkbWluJywgYnJhbmRpbmc6ICdicmFuZC0xJyB9XSxcbiAgICAgIHsgaWQ6ICdicmFuZC0xJyB9LFxuICAgICAgdW5kZWZpbmVkLFxuICAgICAgWydwYWNrYWdlLWEnXSxcbiAgICAgICdsYXN0U2F2ZURhdGU6MScsXG4gICAgICBbJ21ldGFkYXRhLnRpdGxlJ10sXG4gICAgICAnRXhhY3QgdGl0bGUnLFxuICAgICAgJ2VxdWFsJyxcbiAgICAgICdyZWRib3hPaWQ6LTEnXG4gICAgKTtcblxuICAgIGNvbnN0IHF1ZXJ5ID0gcnVuU3R1Yi5maXJzdENhbGwuYXJnc1sxXTtcbiAgICBjb25zdCBvcHRpb25zID0gcnVuU3R1Yi5maXJzdENhbGwuYXJnc1syXTtcbiAgICBleHBlY3QocXVlcnlbJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS53b3JrZmxvdy5zdGFnZSddKS50by5lcXVhbCgnZHJhZnQnKTtcbiAgICBleHBlY3QocXVlcnkuJGFuZC5zb21lKChlbnRyeTogYW55KSA9PiBlbnRyeVsnbWV0YWRhdGEudGl0bGUnXSA9PT0gJ0V4YWN0IHRpdGxlJykpLnRvLmVxdWFsKHRydWUpO1xuICAgIGV4cGVjdChvcHRpb25zLnNvcnRbJ2RlbGV0ZWRSZWNvcmRNZXRhZGF0YS5sYXN0U2F2ZURhdGUnXSkudG8uZXF1YWwoMSk7XG4gICAgZXhwZWN0KG9wdGlvbnMuc29ydC5yZWRib3hPaWQpLnRvLmVxdWFsKC0xKTtcbiAgfSk7XG5cbiAgaXQoJ3F1ZXJpZXMgcmVjb3JkcyB3aXRoIGVzY2FwZWQgcmVnZXggZmlsdGVycycsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCBydW5TdHViID0gc2FuZGJveC5zdHViKHNlcnZpY2UsICdydW5SZWNvcmRRdWVyeScpLnJlc29sdmVzKHsgaXRlbXM6IFsneCddLCB0b3RhbEl0ZW1zOiAxIH0pO1xuXG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBzZXJ2aWNlLmdldFJlY29yZHMoXG4gICAgICAnZHJhZnQnLFxuICAgICAgJ3JkbXAnLFxuICAgICAgMCxcbiAgICAgIDEwLFxuICAgICAgJ3VzZXInLFxuICAgICAgW3sgbmFtZTogJ0FkbWluJywgYnJhbmRpbmc6ICdicmFuZC0xJyB9XSxcbiAgICAgIHsgaWQ6ICdicmFuZC0xJyB9LFxuICAgICAgdW5kZWZpbmVkLFxuICAgICAgdW5kZWZpbmVkLFxuICAgICAgdW5kZWZpbmVkLFxuICAgICAgWydtZXRhZGF0YS50aXRsZSddLFxuICAgICAgJ2ErYicsXG4gICAgICAncmVnZXgnXG4gICAgKTtcblxuICAgIGV4cGVjdChyZXNwb25zZS5pdGVtcykudG8uZGVlcC5lcXVhbChbJ3gnXSk7XG4gICAgY29uc3QgcXVlcnkgPSBydW5TdHViLmZpcnN0Q2FsbC5hcmdzWzFdO1xuICAgIGV4cGVjdChgJHtxdWVyeS4kYW5kWzFdWydtZXRhZGF0YS50aXRsZSddfWApLnRvLmluY2x1ZGUoJ2FcXFxcK2InKTtcbiAgICBleHBlY3QocXVlcnlbJ21ldGFNZXRhZGF0YS5icmFuZElkJ10pLnRvLmVxdWFsKCdicmFuZC0xJyk7XG4gIH0pO1xuXG4gIGl0KCdidWlsZHMgcmVjb3JkIHF1ZXJpZXMgZm9yIGFycmF5IGZpbHRlcnMsIHBhY2thZ2UgdHlwZXMsIHdvcmtmbG93LCBhbmQgZXF1YWwgbWF0Y2hpbmcnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgcnVuU3R1YiA9IHNhbmRib3guc3R1YihzZXJ2aWNlLCAncnVuUmVjb3JkUXVlcnknKS5yZXNvbHZlcyh7IGl0ZW1zOiBbXSwgdG90YWxJdGVtczogMCB9KTtcblxuICAgIGF3YWl0IHNlcnZpY2UuZ2V0UmVjb3JkcyhcbiAgICAgICdyZXZpZXcnLFxuICAgICAgWydyZG1wJywgJ3B1YmxpY2F0aW9uJ10sXG4gICAgICAyLFxuICAgICAgMjAsXG4gICAgICAndXNlcicsXG4gICAgICBbeyBuYW1lOiAnQWRtaW4nLCBicmFuZGluZzogJ2JyYW5kLTEnIH1dLFxuICAgICAgeyBpZDogJ2JyYW5kLTEnIH0sXG4gICAgICB1bmRlZmluZWQsXG4gICAgICBbJ3BhY2thZ2UtYScsICdwYWNrYWdlLWInXSxcbiAgICAgICdsYXN0U2F2ZURhdGU6MScsXG4gICAgICBbJ21ldGFkYXRhLnRpdGxlJ10sXG4gICAgICAnRXhhY3QgdGl0bGUnLFxuICAgICAgJ2VxdWFsJyxcbiAgICAgICdyZWRib3hPaWQ6LTEnXG4gICAgKTtcblxuICAgIGNvbnN0IHF1ZXJ5ID0gcnVuU3R1Yi5maXJzdENhbGwuYXJnc1sxXTtcbiAgICBjb25zdCBvcHRpb25zID0gcnVuU3R1Yi5maXJzdENhbGwuYXJnc1syXTtcbiAgICBleHBlY3QocXVlcnkuJG9yKS50by5oYXZlLmxlbmd0aCgyKTtcbiAgICBleHBlY3QocXVlcnlbJ21ldGFNZXRhZGF0YS5wYWNrYWdlVHlwZSddLiRvcikudG8uaGF2ZS5sZW5ndGgoMik7XG4gICAgZXhwZWN0KHF1ZXJ5Wyd3b3JrZmxvdy5zdGFnZSddKS50by5lcXVhbCgncmV2aWV3Jyk7XG4gICAgZXhwZWN0KHF1ZXJ5LiRhbmRbMV1bJ21ldGFkYXRhLnRpdGxlJ10pLnRvLmVxdWFsKCdFeGFjdCB0aXRsZScpO1xuICAgIGV4cGVjdChxdWVyeVsnbWV0YU1ldGFkYXRhLmJyYW5kSWQnXSkudG8uZXF1YWwoJ2JyYW5kLTEnKTtcbiAgICBleHBlY3Qob3B0aW9ucy5zb3J0Lmxhc3RTYXZlRGF0ZSkudG8uZXF1YWwoMSk7XG4gICAgZXhwZWN0KG9wdGlvbnMuc29ydC5yZWRib3hPaWQpLnRvLmVxdWFsKC0xKTtcbiAgfSk7XG5cbiAgaXQoJ2FwcGxpZXMgc2luZ2xlLWl0ZW0gcmVjb3JkIGFuZCBwYWNrYWdlIHR5cGUgZmlsdGVycycsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCBydW5TdHViID0gc2FuZGJveC5zdHViKHNlcnZpY2UsICdydW5SZWNvcmRRdWVyeScpLnJlc29sdmVzKHsgaXRlbXM6IFtdLCB0b3RhbEl0ZW1zOiAwIH0pO1xuXG4gICAgYXdhaXQgc2VydmljZS5nZXRSZWNvcmRzKCcnLCBbJ3JkbXAnXSwgMCwgNSwgJ3VzZXInLCBbXSwgeyBpZDogJ2JyYW5kLTEnIH0sIHVuZGVmaW5lZCwgWydwYWNrYWdlLWEnXSk7XG5cbiAgICBjb25zdCBxdWVyeSA9IHJ1blN0dWIuZmlyc3RDYWxsLmFyZ3NbMV07XG4gICAgZXhwZWN0KHF1ZXJ5WydtZXRhTWV0YWRhdGEudHlwZSddKS50by5lcXVhbCgncmRtcCcpO1xuICAgIGV4cGVjdChxdWVyeVsnbWV0YU1ldGFkYXRhLnBhY2thZ2VUeXBlJ10pLnRvLmVxdWFsKCdwYWNrYWdlLWEnKTtcbiAgfSk7XG5cbiAgaXQoJ3J1bnMgcmVjb3JkIGFuZCBkZWxldGVkLXJlY29yZCBjb2xsZWN0aW9uIGhlbHBlcnMgZGlyZWN0bHknLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgc2VydmljZS5yZWNvcmRDb2wgPSB7XG4gICAgICBsaXN0OiBzYW5kYm94LnN0dWIoKS5yZXNvbHZlcyhbJ3JlY29yZCddKSxcbiAgICAgIGNvdW50OiBzYW5kYm94LnN0dWIoKS5yZXNvbHZlcygxKSxcbiAgICB9O1xuICAgIHNlcnZpY2UuZGVsZXRlZFJlY29yZENvbCA9IHtcbiAgICAgIGxpc3Q6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKFsnZGVsZXRlZCddKSxcbiAgICAgIGNvdW50OiBzYW5kYm94LnN0dWIoKS5yZXNvbHZlcygyKSxcbiAgICB9O1xuXG4gICAgY29uc3QgcmVjb3JkcyA9IGF3YWl0IHNlcnZpY2UucnVuUmVjb3JkUXVlcnkoJ3JlY29yZCcsIHsgcmVkYm94T2lkOiAnMScgfSwgeyBsaW1pdDogMSB9KTtcbiAgICBjb25zdCBkZWxldGVkID0gYXdhaXQgc2VydmljZS5ydW5EZWxldGVkUmVjb3JkUXVlcnkoJ2RlbGV0ZWRyZWNvcmQnLCB7IHJlZGJveE9pZDogJzInIH0sIHsgbGltaXQ6IDEgfSk7XG5cbiAgICBleHBlY3QocmVjb3JkcykudG8uZGVlcC5lcXVhbCh7IGl0ZW1zOiBbJ3JlY29yZCddLCB0b3RhbEl0ZW1zOiAxIH0pO1xuICAgIGV4cGVjdChkZWxldGVkKS50by5kZWVwLmVxdWFsKHsgaXRlbXM6IFsnZGVsZXRlZCddLCB0b3RhbEl0ZW1zOiAyIH0pO1xuICB9KTtcblxuICAvLyBQYWdlZCBmaW5kIHN0dWIgdGhhdCBzZXJ2ZXMgdGhlIHNhbWUgYmF0Y2ggdG8gZXZlcnkgZXhwb3J0IHBhc3M6IHJldHVybnMgdGhlIGJhdGNoIG9uIHRoZVxuICAvLyBmaXJzdCBwYWdlIChza2lwIDApIGFuZCBhbiBlbXB0eSB0ZXJtaW5hdGluZyBiYXRjaCBhZnRlcndhcmRzLiBmZXRjaEFsbFJlY29yZHMgcmVzZXRzIHNraXAgdG9cbiAgLy8gMCBvbiBlYWNoIHBhc3MsIHNvIGJvdGggdGhlIGZpZWxkLWNvbGxlY3Rpb24gcGFzcyBhbmQgdGhlIENTViBwYXNzIHJlY2VpdmUgaWRlbnRpY2FsIGRhdGEuXG4gIGNvbnN0IHBhZ2VkTGlzdCA9IChiYXRjaDogYW55W10pID0+XG4gICAgc2FuZGJveC5zdHViKCkuY2FsbHNGYWtlKGFzeW5jIChfcXVlcnk6IGFueSwgb3B0czogYW55KSA9PiAoKG9wdHMuc2tpcCA/PyAwKSA9PT0gMCA/IGJhdGNoIDogW10pKTtcblxuICBjb25zdCBwYWdlZExpc3RQYWdlcyA9IChwYWdlc0J5U2tpcDogUmVjb3JkPG51bWJlciwgYW55W10+KSA9PlxuICAgIHNhbmRib3guc3R1YigpLmNhbGxzRmFrZShhc3luYyAoX3F1ZXJ5OiBhbnksIG9wdHM6IGFueSkgPT4gcGFnZXNCeVNraXBbb3B0cy5za2lwID8/IDBdID8/IFtdKTtcblxuICBpdCgnZXhwb3J0cyBwbGFucyBhcyBVVEYtOCBCT00gY3N2IHVzaW5nIHN0cmVhbWVkIHJlY29yZHMnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgc2VydmljZS5yZWNvcmRDb2wgPSB7IGxpc3Q6IHBhZ2VkTGlzdChbeyByZWRib3hPaWQ6ICcxJywgbWV0YWRhdGE6IHsgdGl0bGU6ICdXYWxkZW5zdHLDtm0nIH0gfV0pIH07XG5cbiAgICBjb25zdCBleHBvcnRTdHJlYW0gPSBzZXJ2aWNlLmV4cG9ydEFsbFBsYW5zKCd1c2VyJywgW10sIHsgaWQ6ICdicmFuZC0xJyB9LCAnY3N2JywgbnVsbCwgbnVsbCwgJ3JkbXAnKTtcbiAgICBjb25zdCBjaHVua3M6IEJ1ZmZlcltdID0gW107XG4gICAgZm9yIGF3YWl0IChjb25zdCBjaHVuayBvZiBleHBvcnRTdHJlYW0pIHtcbiAgICAgIGNodW5rcy5wdXNoKEJ1ZmZlci5pc0J1ZmZlcihjaHVuaykgPyBjaHVuayA6IEJ1ZmZlci5mcm9tKGNodW5rKSk7XG4gICAgfVxuXG4gICAgY29uc3Qgb3V0cHV0QnVmZmVyID0gQnVmZmVyLmNvbmNhdChjaHVua3MpO1xuICAgIGV4cGVjdChbLi4ub3V0cHV0QnVmZmVyLnN1YmFycmF5KDAsIDMpXSkudG8uZGVlcC5lcXVhbChbMHhlZiwgMHhiYiwgMHhiZl0pO1xuICAgIGNvbnN0IG91dHB1dCA9IG91dHB1dEJ1ZmZlci50b1N0cmluZygndXRmOCcpO1xuICAgIGV4cGVjdChvdXRwdXQpLnRvLmluY2x1ZGUoJ3JlZGJveE9pZCcpO1xuICAgIGV4cGVjdChvdXRwdXQpLnRvLmluY2x1ZGUoJ1dhbGRlbnN0csO2bScpO1xuICAgIC8vIFR3byBzdHJlYW1lZCBwYXNzZXMgb3ZlciBNb25nbyAoY29sdW1uIGNvbGxlY3Rpb24gKyBDU1YpLCBlYWNoIHBhZ2luZyBvbmNlIGZvciBkYXRhIGFuZCBvbmNlXG4gICAgLy8gZm9yIHRoZSBlbXB0eSB0ZXJtaW5hdGluZyBiYXRjaC5cbiAgICBleHBlY3Qoc2VydmljZS5yZWNvcmRDb2wubGlzdC5jYWxsQ291bnQpLnRvLmVxdWFsKDQpO1xuICAgIGZvciAoY29uc3QgY2FsbCBvZiBzZXJ2aWNlLnJlY29yZENvbC5saXN0LmdldENhbGxzKCkpIHtcbiAgICAgIGV4cGVjdChPYmplY3QuZW50cmllcyhjYWxsLmFyZ3NbMV0uc29ydCkpLnRvLmRlZXAuZXF1YWwoW1xuICAgICAgICBbJ2xhc3RTYXZlRGF0ZScsIC0xXSxcbiAgICAgICAgWydfaWQnLCAxXSxcbiAgICAgIF0pO1xuICAgIH1cbiAgfSk7XG5cbiAgaXQoJ3Nhbml0aXplcyBmb3JtdWxhLXByZWZpeGVkIHZhbHVlcyBhZnRlciBuZXN0ZWQgcmVjb3JkcyBhcmUgZmxhdHRlbmVkJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIHNlcnZpY2UucmVjb3JkQ29sID0ge1xuICAgICAgbGlzdDogcGFnZWRMaXN0KFtcbiAgICAgICAge1xuICAgICAgICAgIHJlZGJveE9pZDogJzEnLFxuICAgICAgICAgIG1ldGFkYXRhOiB7XG4gICAgICAgICAgICB0aXRsZTogJz1IWVBFUkxJTksoXCJodHRwczovL2V4YW1wbGUuaW52YWxpZFwiKScsXG4gICAgICAgICAgICBjb250cmlidXRvcnM6IFt7IG5hbWU6ICcrbWFsaWNpb3VzJyB9XSxcbiAgICAgICAgICB9LFxuICAgICAgICB9LFxuICAgICAgXSksXG4gICAgfTtcblxuICAgIGNvbnN0IGV4cG9ydFN0cmVhbSA9IHNlcnZpY2UuZXhwb3J0QWxsUGxhbnMoJ3VzZXInLCBbXSwgeyBpZDogJ2JyYW5kLTEnIH0sICdjc3YnLCBudWxsLCBudWxsLCAncmRtcCcpO1xuICAgIGNvbnN0IGNodW5rczogQnVmZmVyW10gPSBbXTtcbiAgICBmb3IgYXdhaXQgKGNvbnN0IGNodW5rIG9mIGV4cG9ydFN0cmVhbSkge1xuICAgICAgY2h1bmtzLnB1c2goQnVmZmVyLmlzQnVmZmVyKGNodW5rKSA/IGNodW5rIDogQnVmZmVyLmZyb20oY2h1bmspKTtcbiAgICB9XG4gICAgY29uc3Qgb3V0cHV0ID0gQnVmZmVyLmNvbmNhdChjaHVua3MpLnRvU3RyaW5nKCd1dGY4Jyk7XG5cbiAgICBleHBlY3Qob3V0cHV0KS50by5pbmNsdWRlKGAnPUhZUEVSTElOS2ApO1xuICAgIGV4cGVjdChvdXRwdXQpLnRvLmluY2x1ZGUoYCcrbWFsaWNpb3VzYCk7XG4gICAgZXhwZWN0KG91dHB1dCkudG8ubm90LmluY2x1ZGUoYCxcIj1IWVBFUkxJTktgKTtcbiAgfSk7XG5cbiAgaXQoJ2luY2x1ZGVzIGNzdiBjb2x1bW5zIGZyb20gbGF0ZXIgcmVzdWx0IHBhZ2VzIHRoYXQgdGhlIGZpcnN0IHJlY29yZCBsYWNrcycsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBzZXJ2aWNlLnJlY29yZENvbCA9IHtcbiAgICAgIGxpc3Q6IHBhZ2VkTGlzdFBhZ2VzKHtcbiAgICAgICAgMDogW1xuICAgICAgICAgIHsgcmVkYm94T2lkOiAnMScsIG1ldGFkYXRhOiB7IHRpdGxlOiAnT25lJyB9IH0sXG4gICAgICAgICAgeyByZWRib3hPaWQ6ICcyJywgbWV0YWRhdGE6IHsgdGl0bGU6ICdUd28nIH0gfSxcbiAgICAgICAgXSxcbiAgICAgICAgMjogW3sgcmVkYm94T2lkOiAnMycsIG1ldGFkYXRhOiB7IHRpdGxlOiAnVGhyZWUnLCBleHRyYUZpZWxkOiAncHJlc2VudCcgfSB9XSxcbiAgICAgIH0pLFxuICAgIH07XG5cbiAgICBjb25zdCBleHBvcnRTdHJlYW0gPSBzZXJ2aWNlLmV4cG9ydEFsbFBsYW5zKCd1c2VyJywgW10sIHsgaWQ6ICdicmFuZC0xJyB9LCAnY3N2JywgbnVsbCwgbnVsbCwgJ3JkbXAnKTtcbiAgICBjb25zdCBjaHVua3M6IEJ1ZmZlcltdID0gW107XG4gICAgZm9yIGF3YWl0IChjb25zdCBjaHVuayBvZiBleHBvcnRTdHJlYW0pIHtcbiAgICAgIGNodW5rcy5wdXNoKEJ1ZmZlci5pc0J1ZmZlcihjaHVuaykgPyBjaHVuayA6IEJ1ZmZlci5mcm9tKGNodW5rKSk7XG4gICAgfVxuICAgIGNvbnN0IG91dHB1dEJ1ZmZlciA9IEJ1ZmZlci5jb25jYXQoY2h1bmtzKTtcbiAgICBleHBlY3QoWy4uLm91dHB1dEJ1ZmZlci5zdWJhcnJheSgwLCAzKV0pLnRvLmRlZXAuZXF1YWwoWzB4ZWYsIDB4YmIsIDB4YmZdKTtcbiAgICBjb25zdCBvdXRwdXQgPSBvdXRwdXRCdWZmZXIudG9TdHJpbmcoJ3V0ZjgnKTtcblxuICAgIC8vIEhlYWRlciBpcyB0aGUgdW5pb24gb2YgZXZlcnkgcGFnZWQgcmVjb3JkJ3MgZmxhdHRlbmVkIGtleXMsIHNvIHRoZSBzZWNvbmQtcGFnZSBjb2x1bW4gc3Vydml2ZXMuXG4gICAgZXhwZWN0KG91dHB1dCkudG8uaW5jbHVkZSgnbWV0YWRhdGEuZXh0cmFGaWVsZCcpO1xuICAgIGV4cGVjdChvdXRwdXQpLnRvLmluY2x1ZGUoJ3ByZXNlbnQnKTtcbiAgICBleHBlY3Qob3V0cHV0KS50by5pbmNsdWRlKCdcIjFcIicpO1xuICAgIGV4cGVjdChvdXRwdXQpLnRvLmluY2x1ZGUoJ1wiM1wiJyk7XG4gICAgLy8gVHdvIGV4cG9ydCBwYXNzZXMsIGVhY2ggcmVhZGluZyBza2lwIDAsIHNraXAgMiwgdGhlbiB0aGUgZW1wdHkgdGVybWluYXRpbmcgcGFnZSBhdCBza2lwIDQuXG4gICAgZXhwZWN0KHNlcnZpY2UucmVjb3JkQ29sLmxpc3QuY2FsbENvdW50KS50by5lcXVhbCg2KTtcbiAgfSk7XG5cbiAgaXQoJ3Byb2R1Y2VzIGFuIGVtcHR5IGNzdiBhbmQgc2tpcHMgdGhlIHNlY29uZCBwYXNzIHdoZW4gdGhlcmUgYXJlIG5vIHJlY29yZHMnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgc2VydmljZS5yZWNvcmRDb2wgPSB7IGxpc3Q6IHBhZ2VkTGlzdChbXSkgfTtcblxuICAgIGNvbnN0IGV4cG9ydFN0cmVhbSA9IHNlcnZpY2UuZXhwb3J0QWxsUGxhbnMoJ3VzZXInLCBbXSwgeyBpZDogJ2JyYW5kLTEnIH0sICdjc3YnLCBudWxsLCBudWxsLCAncmRtcCcpO1xuICAgIGNvbnN0IGNodW5rczogQnVmZmVyW10gPSBbXTtcbiAgICBmb3IgYXdhaXQgKGNvbnN0IGNodW5rIG9mIGV4cG9ydFN0cmVhbSkge1xuICAgICAgY2h1bmtzLnB1c2goQnVmZmVyLmlzQnVmZmVyKGNodW5rKSA/IGNodW5rIDogQnVmZmVyLmZyb20oY2h1bmspKTtcbiAgICB9XG5cbiAgICAvLyBObyBtYXRjaGluZyByZWNvcmRzIG1lYW5zIG5vIGNvbHVtbnMgdG8gZGVyaXZlIGEgaGVhZGVyIGZyb20sIHNvIHRoZSBzdHJlYW0gZW5kcyBjbGVhbmx5IGFzIGFcbiAgICAvLyB6ZXJvLWJ5dGUgZmlsZS4gQSBCT00gb24gaXRzIG93biBpcyBkaXNwbGF5ZWQgYXMgdmlzaWJsZSBtb2ppYmFrZSBieSBzb21lIHZlcnNpb25zIG9mIEV4Y2VsLlxuICAgIGNvbnN0IG91dHB1dEJ1ZmZlciA9IEJ1ZmZlci5jb25jYXQoY2h1bmtzKTtcbiAgICBleHBlY3Qob3V0cHV0QnVmZmVyKS50by5oYXZlLmxlbmd0aCgwKTtcbiAgICAvLyBPbmx5IHRoZSBmaWVsZC1jb2xsZWN0aW9uIHBhc3MgcnVucyAoc2luZ2xlIHBhZ2UsIGltbWVkaWF0ZWx5IGVtcHR5KTsgdGhlIENTViBwYXNzIGlzIHNraXBwZWQuXG4gICAgZXhwZWN0KHNlcnZpY2UucmVjb3JkQ29sLmxpc3QuY2FsbENvdW50KS50by5lcXVhbCgxKTtcbiAgfSk7XG5cbiAgaXQoJ3N0b3BzIGNvbGxlY3RpbmcgY3N2IGZpZWxkcyBvbmNlIHRoZSBleHBvcnQgaGFzIGJlZW4gY2FuY2VsbGVkJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIC8vIEVhY2ggcGFnZSBob2xkcyBvbmUgcmVjb3JkOyBjYW5jZWxsYXRpb24gaXMgc2lnbmFsbGVkIGFmdGVyIHRoZSBmaXJzdCByZWNvcmQgaXMgc2Vlbi5cbiAgICBjb25zdCBsaXN0U3R1YiA9IHNhbmRib3guc3R1YigpO1xuICAgIGxpc3RTdHViLm9uRmlyc3RDYWxsKCkucmVzb2x2ZXMoW3sgcmVkYm94T2lkOiAnMScsIG1ldGFkYXRhOiB7IHRpdGxlOiAnT25lJyB9IH1dKTtcbiAgICBsaXN0U3R1Yi5vblNlY29uZENhbGwoKS5yZXNvbHZlcyhbeyByZWRib3hPaWQ6ICcyJywgbWV0YWRhdGE6IHsgZXh0cmFGaWVsZDogJ3ByZXNlbnQnIH0gfV0pO1xuICAgIC8vIEEgdGhpcmQgcGFnZSBpcyBuZXZlciByZXF1ZXN0ZWQ7IGlmIGl0IHdlcmUsIHRoaXMgdW5zdHViYmVkIGNhbGwgd291bGQgdGhyb3cgYW5kIGZhaWwgdGhlIHRlc3QuXG4gICAgc2VydmljZS5yZWNvcmRDb2wgPSB7IGxpc3Q6IGxpc3RTdHViIH07XG5cbiAgICBsZXQgc2Nhbm5lZCA9IDA7XG4gICAgY29uc3QgaXNDYW5jZWxsZWQgPSAoKSA9PiBzY2FubmVkKysgPj0gMTtcbiAgICBjb25zdCBmaWVsZHMgPSBhd2FpdCBzZXJ2aWNlLmNvbGxlY3RDc3ZGaWVsZHMoe30sIHsgbGltaXQ6IDEgfSwgaXNDYW5jZWxsZWQpO1xuXG4gICAgLy8gVGhlIGxvb3AgYmFpbHMgb3V0IGJlZm9yZSB0aGUgc2Vjb25kIHJlY29yZCdzIGNvbHVtbnMgYXJlIGNvbGxlY3RlZCwgc28gdGhlIHNjYW4gc3RvcHMgc2hvcnRcbiAgICAvLyBpbnN0ZWFkIG9mIHJlYWRpbmcgZXZlcnkgbWF0Y2hpbmcgcmVjb3JkLlxuICAgIGV4cGVjdChmaWVsZHMpLnRvLmluY2x1ZGUoJ3JlZGJveE9pZCcpO1xuICAgIGV4cGVjdChmaWVsZHMpLnRvLm5vdC5pbmNsdWRlKCdtZXRhZGF0YS5leHRyYUZpZWxkJyk7XG4gICAgZXhwZWN0KGxpc3RTdHViLmNhbGxDb3VudCkudG8uZXF1YWwoMik7XG4gIH0pO1xuXG4gIGl0KCdlcnJvcnMgdGhlIGV4cG9ydCBzdHJlYW0gd2hlbiB0aGUgY3N2IHF1ZXJ5IGZhaWxzJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIHNlcnZpY2UucmVjb3JkQ29sID0ge1xuICAgICAgbGlzdDogc2FuZGJveC5zdHViKCkucmVqZWN0cyhuZXcgRXJyb3IoJ21vbmdvIHF1ZXJ5IGZhaWxlZCcpKSxcbiAgICB9O1xuXG4gICAgY29uc3QgZXhwb3J0U3RyZWFtID0gc2VydmljZS5leHBvcnRBbGxQbGFucygndXNlcicsIFtdLCB7IGlkOiAnYnJhbmQtMScgfSwgJ2NzdicsIG51bGwsIG51bGwsICdyZG1wJyk7XG4gICAgYXdhaXQgZXhwZWN0UmVqZWN0cyhhc3luYyAoKSA9PiB7XG4gICAgICBmb3IgYXdhaXQgKGNvbnN0IF9jaHVuayBvZiBleHBvcnRTdHJlYW0pIHtcbiAgICAgICAgLy8gZHJhaW5cbiAgICAgIH1cbiAgICB9LCAnbW9uZ28gcXVlcnkgZmFpbGVkJyk7XG4gIH0pO1xuXG4gIGl0KCdleHBvcnRzIHBsYW5zIGFzIGpzb24gYW5kIGl0ZXJhdGVzIG92ZXIgbXVsdGlwbGUgcmVjb3JkIHBhZ2VzJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IGxpc3RTdHViID0gc2FuZGJveC5zdHViKCk7XG4gICAgbGlzdFN0dWIub25GaXJzdENhbGwoKS5yZXNvbHZlcyhbeyByZWRib3hPaWQ6ICcxJyB9XSk7XG4gICAgbGlzdFN0dWIub25TZWNvbmRDYWxsKCkucmVzb2x2ZXMoW3sgcmVkYm94T2lkOiAnMicgfV0pO1xuICAgIGxpc3RTdHViLm9uVGhpcmRDYWxsKCkucmVzb2x2ZXMoW10pO1xuICAgIHNlcnZpY2UucmVjb3JkQ29sID0geyBsaXN0OiBsaXN0U3R1YiB9O1xuXG4gICAgY29uc3QgZXhwb3J0U3RyZWFtID0gc2VydmljZS5leHBvcnRBbGxQbGFucyhcbiAgICAgICd1c2VyJyxcbiAgICAgIFt7IG5hbWU6ICdBZG1pbicsIGJyYW5kaW5nOiAnYnJhbmQtMScgfV0sXG4gICAgICB7IGlkOiAnYnJhbmQtMScgfSxcbiAgICAgICdqc29uJyxcbiAgICAgICcyMDI1LTAxLTEwJyxcbiAgICAgICcyMDI1LTAxLTAxJyxcbiAgICAgICdyZG1wJ1xuICAgICk7XG4gICAgY29uc3QgY2h1bmtzOiBCdWZmZXJbXSA9IFtdO1xuICAgIGZvciBhd2FpdCAoY29uc3QgY2h1bmsgb2YgZXhwb3J0U3RyZWFtKSB7XG4gICAgICBjaHVua3MucHVzaChCdWZmZXIuaXNCdWZmZXIoY2h1bmspID8gY2h1bmsgOiBCdWZmZXIuZnJvbShjaHVuaykpO1xuICAgIH1cblxuICAgIGNvbnN0IG91dHB1dEJ1ZmZlciA9IEJ1ZmZlci5jb25jYXQoY2h1bmtzKTtcbiAgICBleHBlY3QoWy4uLm91dHB1dEJ1ZmZlci5zdWJhcnJheSgwLCAzKV0pLnRvLm5vdC5kZWVwLmVxdWFsKFsweGVmLCAweGJiLCAweGJmXSk7XG4gICAgY29uc3Qgb3V0cHV0ID0gb3V0cHV0QnVmZmVyLnRvU3RyaW5nKCd1dGY4Jyk7XG4gICAgZXhwZWN0KG91dHB1dCkudG8uaW5jbHVkZSgnXCJyZWRib3hPaWRcIjpcIjFcIicpO1xuICAgIGV4cGVjdChvdXRwdXQpLnRvLmluY2x1ZGUoJ1wicmVkYm94T2lkXCI6XCIyXCInKTtcbiAgICBleHBlY3QobGlzdFN0dWIuY2FsbENvdW50KS50by5lcXVhbCgzKTtcbiAgICBmb3IgKGNvbnN0IGNhbGwgb2YgbGlzdFN0dWIuZ2V0Q2FsbHMoKSkge1xuICAgICAgZXhwZWN0KE9iamVjdC5lbnRyaWVzKGNhbGwuYXJnc1sxXS5zb3J0KSkudG8uZGVlcC5lcXVhbChbXG4gICAgICAgIFsnbGFzdFNhdmVEYXRlJywgLTFdLFxuICAgICAgICBbJ19pZCcsIDFdLFxuICAgICAgXSk7XG4gICAgfVxuICB9KTtcblxuICBpdCgnZmlsdGVycyByb2xlIG5hbWVzIGJ5IGJyYW5kJywgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IHJvbGVOYW1lcyA9IHNlcnZpY2UuZ2V0Um9sZU5hbWVzKFxuICAgICAgW1xuICAgICAgICB7IG5hbWU6ICdBZG1pbicsIGJyYW5kaW5nOiAnYnJhbmQtMScgfSxcbiAgICAgICAgeyBuYW1lOiAnR3Vlc3QnLCBicmFuZGluZzogJ2JyYW5kLTInIH0sXG4gICAgICBdLFxuICAgICAgeyBpZDogJ2JyYW5kLTEnIH1cbiAgICApO1xuXG4gICAgZXhwZWN0KHJvbGVOYW1lcykudG8uZGVlcC5lcXVhbChbJ0FkbWluJ10pO1xuICB9KTtcblxuICBpdCgnYWdncmVnYXRlcyBzdWNjZXNzIGFuZCBmYWlsdXJlIG1lc3NhZ2VzIHdoZW4gYWRkaW5nIG11bHRpcGxlIGRhdGFzdHJlYW1zJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIHNhbmRib3guc3R1YihzZXJ2aWNlLCAnYWRkRGF0YXN0cmVhbScpLm9uRmlyc3RDYWxsKCkucmVzb2x2ZXModW5kZWZpbmVkKS5vblNlY29uZENhbGwoKS5yZWplY3RzKG5ldyBFcnJvcignbm9wZScpKTtcblxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS5hZGREYXRhc3RyZWFtcygnb2lkLTEnLCBbeyBmaWxlSWQ6ICcxJyB9LCB7IGZpbGVJZDogJzInIH1dKTtcblxuICAgIGV4cGVjdChyZXNwb25zZS5zdWNjZXNzKS50by5lcXVhbChmYWxzZSk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLm1lc3NhZ2UpLnRvLmluY2x1ZGUoJ1N1Y2Nlc3NmdWxseSB1cGxvYWRlZCcpO1xuICAgIGV4cGVjdChyZXNwb25zZS5tZXNzYWdlKS50by5pbmNsdWRlKCdGYWlsZWQgdG8gdXBsb2FkJyk7XG4gIH0pO1xuXG4gIGl0KCdhZGRzIGEgZGF0YXN0cmVhbSB1c2luZyB0aGUgZGVmYXVsdCBzdGFnaW5nIGRpc2sgd2hlbiBvbmUgaXMgbm90IHN1cHBsaWVkJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IHJlYWRhYmxlID0gUmVhZGFibGUuZnJvbShbJ2hlbGxvJ10pO1xuICAgIGNvbnN0IHN0YWdpbmdEaXNrID0geyBnZXRTdHJlYW06IHNhbmRib3guc3R1YigpLnJlc29sdmVzKHJlYWRhYmxlKSB9O1xuICAgIGNvbGxhYm9yYXRvcnMuZGlza3Muc3RhZ2luZ0Rpc2sucmV0dXJucyhzdGFnaW5nRGlzayk7XG4gICAgY29uc3QgY2h1bmtzOiBCdWZmZXJbXSA9IFtdO1xuICAgIGNvbnN0IGJ1Y2tldFN0cmVhbSA9IG5ldyBXcml0YWJsZSh7XG4gICAgICB3cml0ZShjaHVuazogQnVmZmVyLCBfZW5jb2Rpbmc6IHN0cmluZywgY2FsbGJhY2s6ICgpID0+IHZvaWQpIHtcbiAgICAgICAgY2h1bmtzLnB1c2goQnVmZmVyLmZyb20oY2h1bmspKTtcbiAgICAgICAgY2FsbGJhY2soKTtcbiAgICAgIH0sXG4gICAgfSkgYXMgYW55O1xuICAgIGJ1Y2tldFN0cmVhbS5jaHVua1NpemVCeXRlcyA9IDI1NSAqIDEwMjQ7XG4gICAgYnVja2V0U3RyZWFtLmdyaWRGU0ZpbGUgPSB7IF9pZDogJ2dyaWQtZmlsZScgfTtcbiAgICBtb2NrQnVja2V0Lm9wZW5VcGxvYWRTdHJlYW0ucmV0dXJucyhidWNrZXRTdHJlYW0pO1xuXG4gICAgYXdhaXQgc2VydmljZS5hZGREYXRhc3RyZWFtKCdvaWQtMScsIHsgZmlsZUlkOiAnZmlsZS0xJywgbWV0YWRhdGE6IHsgbmFtZTogJ2RvYycgfSB9KTtcblxuICAgIGV4cGVjdChCdWZmZXIuY29uY2F0KGNodW5rcykudG9TdHJpbmcoKSkudG8uZXF1YWwoJ2hlbGxvJyk7XG4gICAgZXhwZWN0KHN0YWdpbmdEaXNrLmdldFN0cmVhbS5jYWxsZWRPbmNlV2l0aCgnZmlsZS0xJykpLnRvLmJlLnRydWU7XG4gICAgZXhwZWN0KFxuICAgICAgbW9ja0J1Y2tldC5vcGVuVXBsb2FkU3RyZWFtLmNhbGxlZE9uY2VXaXRoKCdvaWQtMS9maWxlLTEnLCB7IG1ldGFkYXRhOiB7IG5hbWU6ICdkb2MnLCByZWRib3hPaWQ6ICdvaWQtMScgfSB9KVxuICAgICkudG8uYmUudHJ1ZTtcbiAgfSk7XG5cbiAgaXQoJ3VzZXMgYSBuYW1lZCBkaXNrIGFuZCBjb21wdXRlcyBhdHRhY2htZW50IGFkZC9yZW1vdmUgcmVxdWVzdHMgaW4gdXBkYXRlRGF0YXN0cmVhbScsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCBkaXNrID0geyBnZXRTdHJlYW06IHNhbmRib3guc3R1YigpIH07XG4gICAgY29sbGFib3JhdG9ycy5kaXNrcy5kaXNrLnJldHVybnMoZGlzayk7XG4gICAgY29uc3QgYWRkQW5kUmVtb3ZlU3R1YiA9IHNhbmRib3guc3R1YihzZXJ2aWNlLCAnYWRkQW5kUmVtb3ZlRGF0YXN0cmVhbXMnKS5yZXNvbHZlcyh7IG9rOiB0cnVlIH0pO1xuICAgIGNvbGxhYm9yYXRvcnMuZm9ybXMuZ2V0Rm9ybUJ5TmFtZS5yZXR1cm5zKG9mKHsgY29uZmlndXJhdGlvbjogeyBhdHRhY2htZW50RmllbGRzOiBbJ2ZpbGVzJ10gfSB9KSk7XG5cbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBmaXJzdFZhbHVlRnJvbShcbiAgICAgIHNlcnZpY2UudXBkYXRlRGF0YXN0cmVhbShcbiAgICAgICAgJ29pZC0xJyxcbiAgICAgICAge1xuICAgICAgICAgIG1ldGFNZXRhZGF0YTogeyBmb3JtOiAncmRtcCcsIGJyYW5kSWQ6ICdicmFuZC0xJyB9LFxuICAgICAgICAgIG1ldGFkYXRhOiB7IGZpbGVzOiBbeyBmaWxlSWQ6ICdvbGQnLCB0eXBlOiAnYXR0YWNobWVudCcgfV0gfSxcbiAgICAgICAgfSxcbiAgICAgICAge1xuICAgICAgICAgIGZpbGVzOiBbeyBmaWxlSWQ6ICduZXcnLCB0eXBlOiAnYXR0YWNobWVudCcgfV0sXG4gICAgICAgIH0sXG4gICAgICAgICdzdGFnaW5nJyxcbiAgICAgICAgW11cbiAgICAgIClcbiAgICApO1xuXG4gICAgZXhwZWN0KGNvbGxhYm9yYXRvcnMuZGlza3MuZGlzay5jYWxsZWRPbmNlV2l0aCgnc3RhZ2luZycpKS50by5iZS50cnVlO1xuICAgIGV4cGVjdChjb2xsYWJvcmF0b3JzLmZvcm1zLmdldEZvcm1CeU5hbWUuY2FsbGVkT25jZVdpdGgoJ3JkbXAnLCB0cnVlLCAnYnJhbmQtMScpKS50by5iZS50cnVlO1xuICAgIGF3YWl0IFByb21pc2UuYWxsKHJlc3VsdCk7XG4gICAgZXhwZWN0KGFkZEFuZFJlbW92ZVN0dWIuY2FsbGVkT25jZSkudG8uYmUudHJ1ZTtcbiAgICBleHBlY3QoYWRkQW5kUmVtb3ZlU3R1Yi5maXJzdENhbGwuYXJnc1sxXVswXS5maWxlSWQpLnRvLmVxdWFsKCduZXcnKTtcbiAgICBleHBlY3QoYWRkQW5kUmVtb3ZlU3R1Yi5maXJzdENhbGwuYXJnc1syXVswXS5maWxlSWQpLnRvLmVxdWFsKCdvbGQnKTtcbiAgfSk7XG5cbiAgaXQoJ3JldHVybnMgYSBkdW1teSByZXF1ZXN0IHdoZW4gdXBkYXRlRGF0YXN0cmVhbSBmaW5kcyBubyBhdHRhY2htZW50IGZpZWxkcycsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb2xsYWJvcmF0b3JzLmZvcm1zLmdldEZvcm1CeU5hbWUucmV0dXJucyhvZih7IGF0dGFjaG1lbnRGaWVsZHM6IFtdIH0pKTtcbiAgICBjb25zdCBkaXNrID0geyBnZXRTdHJlYW06IHNhbmRib3guc3R1YigpIH07XG5cbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBmaXJzdFZhbHVlRnJvbShcbiAgICAgIHNlcnZpY2UudXBkYXRlRGF0YXN0cmVhbSgnb2lkLTEnLCB7IG1ldGFNZXRhZGF0YTogeyBmb3JtOiAncmRtcCcgfSwgbWV0YWRhdGE6IHt9IH0sIHt9LCBkaXNrLCBbXSlcbiAgICApO1xuXG4gICAgZXhwZWN0KHJlc3VsdCkudG8uaGF2ZS5sZW5ndGgoMSk7XG4gICAgZXhwZWN0KGF3YWl0IHJlc3VsdFswXSkudG8uZGVlcC5lcXVhbCh7IHJlcXVlc3Q6ICdkdW1teScgfSk7XG4gIH0pO1xuXG4gIGl0KCdyZXF1aXJlcyBhIHN0YWdpbmcgZGlzayBmb3IgYWRkQW5kUmVtb3ZlRGF0YXN0cmVhbXMnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgYXdhaXQgZXhwZWN0UmVqZWN0cygoKSA9PiBzZXJ2aWNlLmFkZEFuZFJlbW92ZURhdGFzdHJlYW1zKCdvaWQtMScsIFtdLCBbXSwgdW5kZWZpbmVkKSwgJ3JlcXVpcmVzIGEgc3RhZ2luZyBkaXNrJyk7XG4gIH0pO1xuXG4gIGl0KCdhZGRzIGFuZCByZW1vdmVzIGRhdGFzdHJlYW1zIHdoZW4gYSBzdGFnaW5nIGRpc2sgaXMgcHJvdmlkZWQnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgYWRkU3R1YiA9IHNhbmRib3guc3R1YihzZXJ2aWNlLCAnYWRkRGF0YXN0cmVhbUludGVybmFsJykucmVzb2x2ZXModW5kZWZpbmVkKTtcbiAgICBjb25zdCByZW1vdmVTdHViID0gc2FuZGJveC5zdHViKHNlcnZpY2UsICdyZW1vdmVEYXRhc3RyZWFtSW50ZXJuYWwnKS5yZXNvbHZlcyh1bmRlZmluZWQpO1xuXG4gICAgYXdhaXQgc2VydmljZS5hZGRBbmRSZW1vdmVEYXRhc3RyZWFtcygnb2lkLTEnLCBbeyBmaWxlSWQ6ICduZXcnIH1dLCBbeyBmaWxlSWQ6ICdvbGQnIH1dLCB7XG4gICAgICBnZXRTdHJlYW06IHNhbmRib3guc3R1YigpLFxuICAgIH0pO1xuXG4gICAgZXhwZWN0KGFkZFN0dWIuY2FsbGVkT25jZSkudG8uYmUudHJ1ZTtcbiAgICBleHBlY3QocmVtb3ZlU3R1Yi5jYWxsZWRPbmNlKS50by5iZS50cnVlO1xuICB9KTtcblxuICBpdCgncmVtb3ZlcyBhIGRhdGFzdHJlYW0gd2hlbiBHcmlkRlMgZmluZHMgdGhlIGZpbGUnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgc2FuZGJveC5zdHViKHNlcnZpY2UgYXMgYW55LCAnZ2V0RmlsZVdpdGhOYW1lJykucmV0dXJucyh7XG4gICAgICB0b0FycmF5OiBzYW5kYm94LnN0dWIoKS5yZXNvbHZlcyhbeyBfaWQ6ICdncmlkLWZpbGUnIH1dKSxcbiAgICB9KTtcbiAgICBtb2NrQnVja2V0LmRlbGV0ZS5jYWxsc0Zha2UoKGlkLCBjYikgPT4gY2IobnVsbCwge30pKTtcblxuICAgIGF3YWl0IHNlcnZpY2UucmVtb3ZlRGF0YXN0cmVhbSgnb2lkLTEnLCB7IGZpbGVJZDogJ2ZpbGUtMScgfSk7XG5cbiAgICBleHBlY3QobW9ja0J1Y2tldC5kZWxldGUuY2FsbGVkT25jZVdpdGgoJ2dyaWQtZmlsZScpKS50by5iZS50cnVlO1xuICB9KTtcblxuICBpdCgnbG9ncyBhbmQgY29udGludWVzIHdoZW4gcmVtb3ZlRGF0YXN0cmVhbSBjYW5ub3QgZmluZCB0aGUgZmlsZScsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBzYW5kYm94LnN0dWIoc2VydmljZSBhcyBhbnksICdnZXRGaWxlV2l0aE5hbWUnKS5yZXR1cm5zKHtcbiAgICAgIHRvQXJyYXk6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKFtdKSxcbiAgICB9KTtcblxuICAgIGF3YWl0IHNlcnZpY2UucmVtb3ZlRGF0YXN0cmVhbSgnb2lkLTEnLCB7IGZpbGVJZDogJ21pc3NpbmcnIH0pO1xuXG4gICAgZXhwZWN0KG93bmVyLmxvZy52ZXJib3NlLmNhbGxlZCkudG8uYmUudHJ1ZTtcbiAgfSk7XG5cbiAgaXQoJ2xvZ3MgZGVsZXRlIGNhbGxiYWNrIGVycm9ycyB3aGVuIHJlbW92aW5nIGEgZGF0YXN0cmVhbScsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBzYW5kYm94LnN0dWIoc2VydmljZSBhcyBhbnksICdnZXRGaWxlV2l0aE5hbWUnKS5yZXR1cm5zKHtcbiAgICAgIHRvQXJyYXk6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKFt7IF9pZDogJ2dyaWQtZmlsZScgfV0pLFxuICAgIH0pO1xuICAgIG1vY2tCdWNrZXQuZGVsZXRlLmNhbGxzRmFrZSgoaWQsIGNiKSA9PiBjYihuZXcgRXJyb3IoJ2RlbGV0ZSBmYWlsZWQnKSkpO1xuXG4gICAgYXdhaXQgc2VydmljZS5yZW1vdmVEYXRhc3RyZWFtKCdvaWQtMScsIHsgZmlsZUlkOiAnZmlsZS0xJyB9KTtcblxuICAgIGV4cGVjdChvd25lci5sb2cuZXJyb3IuY2FsbGVkKS50by5iZS50cnVlO1xuICB9KTtcblxuICBpdCgncmVmdXNlcyBmb3JlaWduIGNhbmNlbGxlZCBzdGFnaW5nIHJhdGhlciB0aGFuIHRydXN0aW5nIHRoZSBqb3VybmFsIGZpbGUgaWQnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgZGlzayA9IHtcbiAgICAgIGV4aXN0czogc2FuZGJveC5zdHViKCkucmVzb2x2ZXModHJ1ZSksXG4gICAgICBnZXQ6IHNhbmRib3guc3R1YigpLnJlc29sdmVzKEpTT04uc3RyaW5naWZ5KHsgaWQ6ICdmaWxlLTEnLCBzaXplOiA5LCBvZmZzZXQ6IDMsXG4gICAgICAgIG1ldGFkYXRhOiB7IHJlZGJveEFjdG9yOiAnb3RoZXItYWN0b3InLCByZWRib3hCcmFuZDogJ290aGVyLWJyYW5kJywgcmVkYm94UmVjb3JkOiAnb3RoZXItcmVjb3JkJyB9IH0pKSxcbiAgICAgIGRlbGV0ZTogc2FuZGJveC5zdHViKCkucmVzb2x2ZXMoKSwgZGVsZXRlQWxsOiBzYW5kYm94LnN0dWIoKS5yZXNvbHZlcygpLFxuICAgIH07XG4gICAgY29sbGFib3JhdG9ycy5kaXNrcy5zdGFnaW5nRGlzay5yZXR1cm5zKGRpc2spO1xuICAgIGF3YWl0IGV4cGVjdFJlamVjdHMoXG4gICAgICAoKSA9PiBzZXJ2aWNlLnJlbW92ZVN0YWdlZERhdGFzdHJlYW0oJ2ZpbGUtMScsIHsgb2lkOiAncmVjb3JkJywgYWN0b3JJZDogJ2FjdG9yJywgYnJhbmRJZDogJ2JyYW5kJyB9KSxcbiAgICAgICdTdGFnZWQgYXR0YWNobWVudCBvd25lcnNoaXAgZG9lcyBub3QgbWF0Y2ggdGhlIGFjdG9yLCBicmFuZCBhbmQgcmVjb3JkJ1xuICAgICk7XG4gICAgZXhwZWN0KGRpc2suZGVsZXRlLmNhbGxlZCkudG8uZXF1YWwoZmFsc2UpO1xuICAgIGV4cGVjdChkaXNrLmRlbGV0ZUFsbC5jYWxsZWQpLnRvLmVxdWFsKGZhbHNlKTtcbiAgfSk7XG5cbiAgaXQoJ3JlamVjdHMgcGF0aC1zaGFwZWQgc3RhZ2luZyBjbGVhbnVwIGlkZW50aXRpZXMgYmVmb3JlIGFjY2Vzc2luZyBzdG9yYWdlJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGF3YWl0IGV4cGVjdFJlamVjdHMoXG4gICAgICAoKSA9PiBzZXJ2aWNlLnJlbW92ZVN0YWdlZERhdGFzdHJlYW0oJy4uLy4uL291dHNpZGUtc3RhZ2luZycpLFxuICAgICAgJ0ludmFsaWQgc3RhZ2VkIGF0dGFjaG1lbnQgaWRlbnRpdHkuJ1xuICAgICk7XG5cbiAgICBleHBlY3QoY29sbGFib3JhdG9ycy5kaXNrcy5zdGFnaW5nRGlzay5ub3RDYWxsZWQpLnRvLmJlLnRydWU7XG4gIH0pO1xuXG4gIGl0KCd0aHJvd3MgYSB0cmFuc2xhdGVkIGVycm9yIHdoZW4gYSBkYXRhc3RyZWFtIGlzIG1pc3NpbmcnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgc2FuZGJveC5zdHViKHNlcnZpY2UgYXMgYW55LCAnZ2V0RmlsZVdpdGhOYW1lJykucmV0dXJucyh7XG4gICAgICB0b0FycmF5OiBzYW5kYm94LnN0dWIoKS5yZXNvbHZlcyhbXSksXG4gICAgfSk7XG5cbiAgICBhd2FpdCBleHBlY3RSZWplY3RzKCgpID0+IHNlcnZpY2UuZ2V0RGF0YXN0cmVhbSgnb2lkLTEnLCAnZmlsZS0xJyksICdtaXNzaW5nIGF0dGFjaG1lbnQnKTtcbiAgfSk7XG5cbiAgaXQoJ3JldHVybnMgYW4gYXR0YWNobWVudCBzdHJlYW0gd2hlbiBhIGRhdGFzdHJlYW0gZXhpc3RzJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIHNhbmRib3guc3R1YihzZXJ2aWNlIGFzIGFueSwgJ2dldEZpbGVXaXRoTmFtZScpLnJldHVybnMoe1xuICAgICAgdG9BcnJheTogc2FuZGJveC5zdHViKCkucmVzb2x2ZXMoW3sgX2lkOiAnZ3JpZC1maWxlJyB9XSksXG4gICAgfSk7XG5cbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzZXJ2aWNlLmdldERhdGFzdHJlYW0oJ29pZC0xJywgJ2ZpbGUtMScpO1xuXG4gICAgZXhwZWN0KHJlc3VsdC5yZWFkc3RyZWFtKS50by5lcXVhbChtb2NrQnVja2V0Lm9wZW5Eb3dubG9hZFN0cmVhbUJ5TmFtZS5maXJzdENhbGwucmV0dXJuVmFsdWUpO1xuICB9KTtcblxuICBpdCgnbGlzdHMgZGF0YXN0cmVhbXMgYnkgb2lkIGFuZCBvcHRpb25hbCBmaWxlIGlkJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIG1vY2tCdWNrZXQuZmluZC5yZXR1cm5zKHsgdG9BcnJheTogc2FuZGJveC5zdHViKCkucmVzb2x2ZXMoW3sgZmlsZW5hbWU6ICdvaWQtMS9maWxlLTEnIH1dKSB9KTtcblxuICAgIGNvbnN0IGJ5T2lkID0gYXdhaXQgc2VydmljZS5saXN0RGF0YXN0cmVhbXMoJ29pZC0xJywgbnVsbCk7XG4gICAgY29uc3QgYnlGaWxlID0gYXdhaXQgc2VydmljZS5saXN0RGF0YXN0cmVhbXMoJ29pZC0xJywgJ2ZpbGUtMScpO1xuXG4gICAgZXhwZWN0KGJ5T2lkKS50by5oYXZlLmxlbmd0aCgxKTtcbiAgICBleHBlY3QobW9ja0J1Y2tldC5maW5kLmZpcnN0Q2FsbC5hcmdzWzBdKS50by5kZWVwLmVxdWFsKHsgJ21ldGFkYXRhLnJlZGJveE9pZCc6ICdvaWQtMScgfSk7XG4gICAgZXhwZWN0KG1vY2tCdWNrZXQuZmluZC5zZWNvbmRDYWxsLmFyZ3NbMF0pLnRvLmRlZXAuZXF1YWwoeyBmaWxlbmFtZTogJ29pZC0xL2ZpbGUtMScgfSk7XG4gICAgZXhwZWN0KGJ5RmlsZSkudG8uaGF2ZS5sZW5ndGgoMSk7XG4gIH0pO1xuXG4gIGl0KCd2YWxpZGF0ZXMgZmlsZVJvb3QgaW4gdXBkYXRlRGF0YXN0cmVhbScsIGZ1bmN0aW9uICgpIHtcbiAgICBleHBlY3QoKCkgPT4gc2VydmljZS51cGRhdGVEYXRhc3RyZWFtKCdvaWQtMScsIHsgbWV0YU1ldGFkYXRhOiB7fSwgbWV0YWRhdGE6IHt9IH0sIHt9LCBudWxsLCBbXSkpLnRvLnRocm93KFxuICAgICAgJ3JlcXVpcmVzIGZpbGVSb290J1xuICAgICk7XG4gIH0pO1xuXG4gIGl0KCdyZWplY3RzIHdoZW4gc3RyZWFtRmlsZVRvQnVja2V0IGVtaXRzIGFuIGVycm9yJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IHJlYWRhYmxlID0gbmV3IFBhc3NUaHJvdWdoKCk7XG4gICAgY29uc3QgdXBsb2FkU3RyZWFtID0gbmV3IFBhc3NUaHJvdWdoKCkgYXMgYW55O1xuICAgIHVwbG9hZFN0cmVhbS5ncmlkRlNGaWxlID0geyBfaWQ6ICdncmlkLWZpbGUnIH07XG4gICAgbW9ja0J1Y2tldC5vcGVuVXBsb2FkU3RyZWFtLnJldHVybnModXBsb2FkU3RyZWFtKTtcblxuICAgIGNvbnN0IHByb21pc2UgPSBzZXJ2aWNlLnN0cmVhbUZpbGVUb0J1Y2tldChyZWFkYWJsZSwgJ29pZC0xL2ZpbGUtMScsIHsgcmVkYm94T2lkOiAnb2lkLTEnIH0pO1xuICAgIHVwbG9hZFN0cmVhbS5lbWl0KCdlcnJvcicsIG5ldyBFcnJvcigndXBsb2FkIGZhaWxlZCcpKTtcblxuICAgIGF3YWl0IGV4cGVjdFJlamVjdHMoKCkgPT4gcHJvbWlzZSwgJ3VwbG9hZCBmYWlsZWQnKTtcbiAgfSk7XG5cbiAgaXQoJ3Nhbml0aXplcyByZWNvcmQgYXVkaXRzIGJlZm9yZSBzYXZpbmcnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBzZXJ2aWNlLmNyZWF0ZVJlY29yZEF1ZGl0KHtcbiAgICAgIHJlZGJveE9pZDogJ29pZC0xJyxcbiAgICAgIGFjdGlvbjogJ3NhdmUnLFxuICAgICAgdXNlcjogbmV3IERhdGUoKSBhcyBhbnksXG4gICAgICByZWNvcmQ6IHsgc2FmZTogdHJ1ZSB9LFxuICAgIH0pO1xuXG4gICAgZXhwZWN0KHJlc3BvbnNlLnN1Y2Nlc3MpLnRvLmVxdWFsKHRydWUpO1xuICAgIGV4cGVjdChSZWNvcmRBdWRpdC5jcmVhdGUuY2FsbGVkT25jZVdpdGhNYXRjaCh7IHJlZGJveE9pZDogJ29pZC0xJywgYWN0aW9uOiAnc2F2ZScsIHJlY29yZDogeyBzYWZlOiB0cnVlIH0gfSkpLnRvLmJlXG4gICAgICAudHJ1ZTtcbiAgfSk7XG5cbiAgaXQoJ3ByZXNlcnZlcyBldmVudCB0aW1lIHdoZW4gdGhlIHF1ZXVlIHBlcnNpc3RzIGFuIGF1ZGl0IGxhdGVyJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IG9jY3VycmVkQXQgPSAnMjAyNi0wMy0wMVQxMjowMDowMFonO1xuICAgIGF3YWl0IHNlcnZpY2UuY3JlYXRlUmVjb3JkQXVkaXQoeyByZWRib3hPaWQ6ICdvaWQtMScsIGFjdGlvbjogJ3VwZGF0ZWQnLCBvY2N1cnJlZEF0LCByZWNvcmQ6IHt9IH0pO1xuICAgIGV4cGVjdChSZWNvcmRBdWRpdC5jcmVhdGUuZmlyc3RDYWxsLmFyZ3NbMF0ub2NjdXJyZWRBdCkudG8uZXF1YWwob2NjdXJyZWRBdCk7XG4gIH0pO1xuXG4gIGl0KCdkcm9wcyB1bnNlcmlhbGl6YWJsZSBhdWRpdCB2YWx1ZXMgYW5kIGhhbmRsZXMgcmVjb3JkLWF1ZGl0IHBlcnNpc3RlbmNlIGZhaWx1cmVzJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IGNpcmN1bGFyOiBhbnkgPSB7fTtcbiAgICBjaXJjdWxhci5zZWxmID0gY2lyY3VsYXI7XG4gICAgUmVjb3JkQXVkaXQuY3JlYXRlLnJlamVjdHMobmV3IEVycm9yKCdhdWRpdCBmYWlsZWQnKSk7XG5cbiAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IHNlcnZpY2UuY3JlYXRlUmVjb3JkQXVkaXQoe1xuICAgICAgcmVkYm94T2lkOiAnb2lkLTEnLFxuICAgICAgYWN0aW9uOiAnc2F2ZScsXG4gICAgICB1c2VyOiBjaXJjdWxhcixcbiAgICAgIHJlY29yZDogdW5kZWZpbmVkLFxuICAgIH0pO1xuXG4gICAgZXhwZWN0KHJlc3BvbnNlLnN1Y2Nlc3MpLnRvLmVxdWFsKGZhbHNlKTtcbiAgICBleHBlY3QocmVzcG9uc2UubWVzc2FnZSkudG8uZXF1YWwoJ0F1ZGl0IGFwcGVuZCBoYXMgYW4gdW5rbm93biBvdXRjb21lLiBSZWNvbmNpbGUgYmVmb3JlIHJldHJ5aW5nLicpO1xuICAgIGV4cGVjdChSZWNvcmRBdWRpdC5jcmVhdGUuY2FsbGVkT25jZVdpdGhNYXRjaCh7IHJlZGJveE9pZDogJ29pZC0xJywgYWN0aW9uOiAnc2F2ZScgfSkpLnRvLmJlLnRydWU7XG4gIH0pO1xuXG4gIGl0KCdwZXJzaXN0cyBvbmx5IHRoZSBib3VuZGVkIGV4ZWN1dGlvbi1zdW1tYXJ5IGF1ZGl0IHdoaXRlbGlzdCcsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCBhY3Rpb25zID0gQXJyYXkuZnJvbSh7IGxlbmd0aDogMTAxIH0sIChfLCBpbmRleCkgPT4gKHtcbiAgICAgIGFjdGlvbklkOiBgaG9vay0ke2luZGV4fWAsXG4gICAgICBtb2RlOiAnb25DcmVhdGUnLFxuICAgICAgcGhhc2U6ICdwb3N0JyxcbiAgICAgIHN0YXR1czogJ2Rpc3BhdGNoZWQnLFxuICAgICAgYXR0ZW1wdHM6IDAsXG4gICAgICBkdXJhdGlvbk1zOiAwLFxuICAgICAgc2VjcmV0OiAnbXVzdC1ub3QtcGVyc2lzdCcsXG4gICAgfSkpO1xuICAgIGF3YWl0IHNlcnZpY2UuY3JlYXRlUmVjb3JkQXVkaXQoe1xuICAgICAgcmVkYm94T2lkOiAnb2lkLTEnLFxuICAgICAgYWN0aW9uOiAnc2F2ZScsXG4gICAgICB1c2VyOiB1bmRlZmluZWQsXG4gICAgICByZWNvcmQ6IHsgc2FmZTogdHJ1ZSB9LFxuICAgICAgZXhlY3V0aW9uU3VtbWFyeToge1xuICAgICAgICBzY2hlbWFWZXJzaW9uOiAxLFxuICAgICAgICBleGVjdXRpb25JZDogJ2V4ZWN1dGlvbi0xJyxcbiAgICAgICAgdHJpZ2dlcjogJ3JlY29yZC1ob29rJyxcbiAgICAgICAgb3BlcmF0aW9uOiAnY3JlYXRlJyxcbiAgICAgICAgcGFydGlhbDogZmFsc2UsXG4gICAgICAgIGR1cmF0aW9uTXM6IDQsXG4gICAgICAgIHRvdGFsQWN0aW9uczogMTAxLFxuICAgICAgICBjb3VudHM6IHsgZGlzcGF0Y2hlZDogMTAxIH0sXG4gICAgICAgIGFjdGlvbnMsXG4gICAgICAgIHRydW5jYXRlZDogdHJ1ZSxcbiAgICAgICAgZGV0YWNoZWRGaW5hbGl6YXRpb246ICdncmFjZS1leHBpcmVkJyxcbiAgICAgICAgZGV0YWNoZWRQZW5kaW5nOiAxLFxuICAgICAgICB1bnNhZmU6ICdtdXN0LW5vdC1wZXJzaXN0JyxcbiAgICAgIH0gYXMgYW55LFxuICAgIH0pO1xuXG4gICAgY29uc3Qgc2F2ZWQgPSBSZWNvcmRBdWRpdC5jcmVhdGUuZmlyc3RDYWxsLmFyZ3NbMF0uZXhlY3V0aW9uU3VtbWFyeTtcbiAgICBleHBlY3Qoc2F2ZWQuYWN0aW9ucykudG8uaGF2ZS5sZW5ndGgoMTAwKTtcbiAgICBleHBlY3Qoc2F2ZWQudG90YWxBY3Rpb25zKS50by5lcXVhbCgxMDEpO1xuICAgIGV4cGVjdChzYXZlZC50cnVuY2F0ZWQpLnRvLmVxdWFsKHRydWUpO1xuICAgIGV4cGVjdChzYXZlZC5kZXRhY2hlZEZpbmFsaXphdGlvbikudG8uZXF1YWwoJ2dyYWNlLWV4cGlyZWQnKTtcbiAgICBleHBlY3Qoc2F2ZWQuZGV0YWNoZWRQZW5kaW5nKS50by5lcXVhbCgxKTtcbiAgICBleHBlY3Qoc2F2ZWQudW5zYWZlKS50by5lcXVhbCh1bmRlZmluZWQpO1xuICAgIGV4cGVjdChzYXZlZC5hY3Rpb25zWzBdLnNlY3JldCkudG8uZXF1YWwodW5kZWZpbmVkKTtcbiAgfSk7XG5cbiAgaXQoJ3Njb3BlcyByZWNvcmQgYXVkaXQgcmVhZHMgYW5kIHZhbGlkYXRlcyBhbiBlbXB0eSBPSUQnLCBhc3luYyAoKSA9PiB7XG4gICAgY29uc3QgYWxsID0gc2FuZGJveC5zdHViKCkucmV0dXJucyh7IHRvQXJyYXk6IGFzeW5jICgpID0+IFtdIH0pO1xuICAgIGNvbnN0IHdoZXJlID0gc2FuZGJveC5zdHViKCkucmV0dXJucyh7IGFsbCB9KTtcbiAgICBSZWNvcmRBdWRpdC53aGVyZSA9IHdoZXJlO1xuICAgIGNvbnN0IGZyb20gPSBuZXcgRGF0ZSgnMjAyNS0wMS0wMVQwMDowMDowMFonKTtcbiAgICBhd2FpdCBzZXJ2aWNlLmdldFJlY29yZEF1ZGl0KHsgb2lkOiAnb2lkLTEnLCBkYXRlRnJvbTogZnJvbSB9KTtcbiAgICBleHBlY3Qod2hlcmUuZmlyc3RDYWxsLmFyZ3NbMF0pLnRvLmRlZXAuZXF1YWwoXG4gICAgICByZXF1aXJlKCdAcmVzZWFyY2hkYXRhYm94L3JlZGJveC1jb3JlJykucHJpc21hTW9kZWxGaWx0ZXIoe1xuICAgICAgICByZWRib3hPaWQ6ICdvaWQtMScsXG4gICAgICAgIGNyZWF0ZWRBdDogeyAkZ3RlOiBmcm9tLnRvSVNPU3RyaW5nKCkgfSxcbiAgICAgIH0pXG4gICAgKTtcbiAgICBhd2FpdCBleHBlY3RSZWplY3RzKCgpID0+IHNlcnZpY2UuZ2V0UmVjb3JkQXVkaXQoeyBvaWQ6ICcnIH0pLCAncmVxdWlyZSBhbiBPSUQnKTtcbiAgfSk7XG5cbiAgaXQoJ3Nhbml0aXplcyBpbnRlZ3JhdGlvbiBhdWRpdHMgYmVmb3JlIHNhdmluZycsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IHNlcnZpY2UuY3JlYXRlSW50ZWdyYXRpb25BdWRpdCh7XG4gICAgICByZWRib3hPaWQ6ICdvaWQtMScsXG4gICAgICBpbnRlZ3JhdGlvbk5hbWU6ICdmaWdzaGFyZScsXG4gICAgICBpbnRlZ3JhdGlvbkFjdGlvbjogJ3N5bmNSZWNvcmRXaXRoRmlnc2hhcmUnLFxuICAgICAgc3RhdHVzOiAnc3RhcnRlZCcsXG4gICAgICB0cmFjZUlkOiAndHJhY2UtMScsXG4gICAgICBzcGFuSWQ6ICdzcGFuLTEnLFxuICAgICAgc3RhcnRlZEF0OiAnMjAyNS0wMS0wMVQwMDowMDowMC4wMDBaJyxcbiAgICAgIHJlcXVlc3RTdW1tYXJ5OiBuZXcgRGF0ZSgpIGFzIGFueSxcbiAgICAgIHJlc3BvbnNlU3VtbWFyeTogeyBzYWZlOiB0cnVlIH0sXG4gICAgfSk7XG5cbiAgICBleHBlY3QocmVzcG9uc2Uuc3VjY2VzcykudG8uZXF1YWwodHJ1ZSk7XG4gICAgZXhwZWN0KEludGVncmF0aW9uQXVkaXQuY3JlYXRlLmNhbGxlZE9uY2UpLnRvLmJlLnRydWU7XG4gICAgZXhwZWN0KEludGVncmF0aW9uQXVkaXQuY3JlYXRlLmZpcnN0Q2FsbC5hcmdzWzBdLmNvbnN0cnVjdG9yKS50by5lcXVhbChPYmplY3QpO1xuICAgIGV4cGVjdChJbnRlZ3JhdGlvbkF1ZGl0LmNyZWF0ZS5maXJzdENhbGwuYXJnc1swXSkudG8uaW5jbHVkZSh7XG4gICAgICByZWRib3hPaWQ6ICdvaWQtMScsXG4gICAgICBpbnRlZ3JhdGlvbk5hbWU6ICdmaWdzaGFyZScsXG4gICAgICBpbnRlZ3JhdGlvbkFjdGlvbjogJ3N5bmNSZWNvcmRXaXRoRmlnc2hhcmUnLFxuICAgICAgc3RhdHVzOiAnc3RhcnRlZCcsXG4gICAgfSk7XG4gICAgZXhwZWN0KEludGVncmF0aW9uQXVkaXQuY3JlYXRlLmZpcnN0Q2FsbC5hcmdzWzBdLnJlcXVlc3RTdW1tYXJ5KS50by5lcXVhbChudWxsKTtcbiAgfSk7XG5cbiAgaXQoJ3Njb3BlcyBhbmQgcGFnZXMgaW50ZWdyYXRpb24gYXVkaXQgcmVhZHMgd2l0aCBJU08gYm91bmRzJywgYXN5bmMgKCkgPT4ge1xuICAgIGNvbnN0IHF1ZXJ5ID0ge1xuICAgICAgb3JkZXJCeTogc2FuZGJveC5zdHViKCkucmV0dXJuc1RoaXMoKSxcbiAgICAgIG9mZnNldDogc2FuZGJveC5zdHViKCkucmV0dXJuc1RoaXMoKSxcbiAgICAgIGxpbWl0OiBzYW5kYm94LnN0dWIoKS5yZXR1cm5zVGhpcygpLFxuICAgICAgYWxsOiAoKSA9PiAoeyB0b0FycmF5OiBhc3luYyAoKSA9PiBbXSB9KSxcbiAgICB9O1xuICAgIGNvbnN0IHdoZXJlID0gc2FuZGJveC5zdHViKCkucmV0dXJucyhxdWVyeSk7XG4gICAgSW50ZWdyYXRpb25BdWRpdC53aGVyZSA9IHdoZXJlO1xuICAgIGNvbnN0IGZyb20gPSBuZXcgRGF0ZSgnMjAyNS0wMS0wMVQwMDowMDowMFonKTtcbiAgICBhd2FpdCBzZXJ2aWNlLmdldEludGVncmF0aW9uQXVkaXQoeyBvaWQ6ICdvaWQtMScsIHN0YXR1czogJ2ZhaWxlZCcsIGRhdGVGcm9tOiBmcm9tLCBwYWdlOiAyLCBwYWdlU2l6ZTogNSB9KTtcbiAgICBleHBlY3Qod2hlcmUuZmlyc3RDYWxsLmFyZ3NbMF0pLnRvLmRlZXAuZXF1YWwoXG4gICAgICByZXF1aXJlKCdAcmVzZWFyY2hkYXRhYm94L3JlZGJveC1jb3JlJykucHJpc21hTW9kZWxGaWx0ZXIoe1xuICAgICAgICByZWRib3hPaWQ6ICdvaWQtMScsXG4gICAgICAgIHN0YXR1czogJ2ZhaWxlZCcsXG4gICAgICAgIHN0YXJ0ZWRBdDogeyAkZ3RlOiBmcm9tLnRvSVNPU3RyaW5nKCkgfSxcbiAgICAgIH0pXG4gICAgKTtcbiAgICBleHBlY3QocXVlcnkub2Zmc2V0LmNhbGxlZE9uY2VXaXRoKDUpKS50by5lcXVhbCh0cnVlKTtcbiAgICBleHBlY3QocXVlcnkubGltaXQuY2FsbGVkT25jZVdpdGgoNSkpLnRvLmVxdWFsKHRydWUpO1xuICB9KTtcbiAgaXQoJ3VzZXMgdGhlIHNhbWUgc2NvcGVkIGNvdW50IHByZWRpY2F0ZSB3aXRob3V0IGEgcGF5bG9hZCByZWFkJywgYXN5bmMgKCkgPT4ge1xuICAgIGNvbnN0IG1hdGNoID0gc2FuZGJveC5zdHViKCkucmV0dXJucyh7IGNvdW50OiAoKSA9PiAoeyBidWlsZDogKCkgPT4gKHt9KSB9KSB9KTtcbiAgICBjb25zdCBjbGllbnQgPSB7XG4gICAgICBxdWVyeTogeyBmcm9tOiBzYW5kYm94LnN0dWIoKS5yZXR1cm5zKHsgbWF0Y2ggfSkgfSxcbiAgICAgIHJ1bnRpbWU6IGFzeW5jICgpID0+ICh7IHF1ZXJ5OiAoKSA9PiAoeyB0b0FycmF5OiBhc3luYyAoKSA9PiBbeyB0b3RhbDogNCB9XSB9KSB9KSxcbiAgICB9O1xuICAgIHNlcnZpY2UucmVxdWlyZUNsaWVudCA9ICgpID0+IGNsaWVudDtcbiAgICBleHBlY3QoYXdhaXQgc2VydmljZS5jb3VudEludGVncmF0aW9uQXVkaXQoeyBvaWQ6ICdvaWQtMScsIHN0YXR1czogJ2ZhaWxlZCcgfSkpLnRvLmVxdWFsKDQpO1xuICAgIGV4cGVjdChtYXRjaC5maXJzdENhbGwuYXJnc1swXSkudG8uZGVlcC5lcXVhbChcbiAgICAgIHJlcXVpcmUoJ0ByZXNlYXJjaGRhdGFib3gvcmVkYm94LWNvcmUnKS5wcmlzbWFNb2RlbEZpbHRlcih7IHJlZGJveE9pZDogJ29pZC0xJywgc3RhdHVzOiAnZmFpbGVkJyB9KVxuICAgICk7XG4gIH0pO1xuXG4gIGZvciAoY29uc3QgW21ldGhvZCwgbW9kZWxOYW1lXSBvZiBbXG4gICAgWydjcmVhdGVSZWNvcmRBdWRpdCcsICdSZWNvcmRBdWRpdCddLFxuICAgIFsnY3JlYXRlSW50ZWdyYXRpb25BdWRpdCcsICdJbnRlZ3JhdGlvbkF1ZGl0J10sXG4gIF0pIHtcbiAgICBpdChgYm91bmRzICR7bWV0aG9kfSBuYXRpdmUgZmFpbHVyZXMgaW4gcmVzcG9uc2VzIGFuZCBsb2dzYCwgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgICAgY29uc3QgZmFpbHVyZSA9IE9iamVjdC5hc3NpZ24obmV3IEVycm9yKCdwcml2YXRlLW5hdGl2ZS1hdWRpdCcpLCB7XG4gICAgICAgIGNvZGU6IDEyMSxcbiAgICAgICAgZXJySW5mbzogeyBkb2N1bWVudDogJ3ByaXZhdGUtbmF0aXZlLWF1ZGl0LWRvY3VtZW50JyB9LFxuICAgICAgICBjYXVzZTogbmV3IEVycm9yKCdwcml2YXRlLW5hdGl2ZS1hdWRpdC1jcmVkZW50aWFscycpLFxuICAgICAgfSk7XG4gICAgICAoKHsgUmVjb3JkQXVkaXQsIEludGVncmF0aW9uQXVkaXQgfSkgYXMgYW55KVttb2RlbE5hbWVdLmNyZWF0ZS5yZWplY3RzKGZhaWx1cmUpO1xuICAgICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBzZXJ2aWNlW21ldGhvZF0oeyByZWRib3hPaWQ6ICdhdWRpdC1vaWQnLCBhY3Rpb246ICdzYXZlJyB9KTtcbiAgICAgIGV4cGVjdChyZXNwb25zZS5zdWNjZXNzKS50by5lcXVhbChmYWxzZSk7XG4gICAgICBleHBlY3QocmVzcG9uc2UubWVzc2FnZSkudG8uaW5jbHVkZSgndW5rbm93biBvdXRjb21lJyk7XG4gICAgICBleHBlY3QoaW5zcGVjdCh7IHJlc3BvbnNlLCBsb2dzOiBvd25lci5sb2cuZXJyb3IuYXJncyB9LCB7IGRlcHRoOiAxMCB9KSkubm90LnRvLmluY2x1ZGUoJ3ByaXZhdGUtbmF0aXZlLWF1ZGl0Jyk7XG4gICAgICBleHBlY3QoaW5zcGVjdChyZXNwb25zZSkpLm5vdC50by5pbmNsdWRlKCdwcml2YXRlLW5hdGl2ZS1hdWRpdCcpO1xuICAgIH0pO1xuICB9XG5cbiAgZm9yIChjb25zdCBtZXRob2Qgb2YgWydnZXRSZWNvcmRzJywgJ2dldERlbGV0ZWRSZWNvcmRzJ10pIHtcbiAgICBpdChgcHJlc2VydmVzIGludmFsaWQgc29ydCB2YWxpZGF0aW9uIHRocm91Z2ggdGhlIGRlcGxveWVkICR7bWV0aG9kfSBndWFyZGAsIGFzeW5jICgpID0+IHtcbiAgICAgIGNvbnN0IHJ1bnRpbWUgPSByZXF1aXJlKCdAcmVzZWFyY2hkYXRhYm94L3JlZGJveC1jb3JlJyk7XG4gICAgICBjb25zdCB7IGd1YXJkUHJpc21hU3RvcmFnZSB9ID0gcmVxdWlyZSgnLi4vLi4vc3JjL3BlcnNpc3RlbmNlL1ByaXNtYVN0b3JhZ2UnKTtcbiAgICAgIGF3YWl0IHJ1bnRpbWUuaW5pdGlhbGl6ZVBlcnNpc3RlbmNlKG93bmVyKTtcbiAgICAgIGNvbnN0IHF1ZXJ5TWV0aG9kID0gbWV0aG9kID09PSAnZ2V0UmVjb3JkcycgPyAncnVuUmVjb3JkUXVlcnknIDogJ3J1bkRlbGV0ZWRSZWNvcmRRdWVyeSc7XG4gICAgICBjb25zdCBydW4gPSBzYW5kYm94LnN0dWIoc2VydmljZSwgcXVlcnlNZXRob2QpO1xuICAgICAgY29uc3QgZ3VhcmRlZCA9IGd1YXJkUHJpc21hU3RvcmFnZShvd25lciwgc2VydmljZSk7XG4gICAgICB0cnkge1xuICAgICAgICBjb25zdCBmYWlsdXJlID0gYXdhaXQgZ3VhcmRlZFttZXRob2RdKFxuICAgICAgICAgICdkcmFmdCcsIFsncmRtcCddLCAwLCAyMCwgJ3VzZXInLCBbXSwgeyBpZDogJ2JyYW5kLTEnIH0sIHVuZGVmaW5lZCwgdW5kZWZpbmVkLCAndGl0bGU6c2lkZXdheXMnXG4gICAgICAgICkudGhlbigoKSA9PiB1bmRlZmluZWQsIChlcnJvcjogdW5rbm93bikgPT4gZXJyb3IpO1xuICAgICAgICBleHBlY3QoZmFpbHVyZSkudG8uYmUuaW5zdGFuY2VPZihydW50aW1lLlJCVmFsaWRhdGlvbkVycm9yKTtcbiAgICAgICAgZXhwZWN0KGZhaWx1cmUpLnRvLmhhdmUucHJvcGVydHkoJ21lc3NhZ2UnLCAnSW52YWxpZCByZWNvcmQgc29ydCBkaXJlY3Rpb24nKTtcbiAgICAgICAgZXhwZWN0KGZhaWx1cmUpLnRvLmhhdmUubmVzdGVkLnByb3BlcnR5KCdkaXNwbGF5RXJyb3JzWzBdLnN0YXR1cycsICc0MDAnKTtcbiAgICAgICAgZXhwZWN0KHJ1bi5ub3RDYWxsZWQpLnRvLmVxdWFsKHRydWUpO1xuICAgICAgfSBmaW5hbGx5IHtcbiAgICAgICAgYXdhaXQgcnVudGltZS5jbGVhbnVwUGVyc2lzdGVuY2Uob3duZXIpO1xuICAgICAgfVxuICAgIH0pO1xuICB9XG5cbiAgaXQoJ2JvdW5kcyBhdWRpdCByZWFkIGVycm9ycyBhdCB0aGUgZGVwbG95ZWQgc3RvcmFnZSBib3VuZGFyeScsIGFzeW5jICgpID0+IHtcbiAgICBjb25zdCB7IFBlcnNpc3RlbmNlRXJyb3IgfSA9IHJlcXVpcmUoJ0ByZXNlYXJjaGRhdGFib3gvcmVkYm94LWNvcmUnKTtcbiAgICBjb25zdCB7IGd1YXJkUHJpc21hU3RvcmFnZSB9ID0gcmVxdWlyZSgnLi4vLi4vc3JjL3BlcnNpc3RlbmNlL1ByaXNtYVN0b3JhZ2UnKTtcbiAgICBjb25zdCBydW50aW1lID0gcmVxdWlyZSgnQHJlc2VhcmNoZGF0YWJveC9yZWRib3gtY29yZScpO1xuICAgIGF3YWl0IHJ1bnRpbWUuaW5pdGlhbGl6ZVBlcnNpc3RlbmNlKG93bmVyKTtcbiAgICBjb25zdCBndWFyZGVkID0gZ3VhcmRQcmlzbWFTdG9yYWdlKG93bmVyLCBzZXJ2aWNlKTtcbiAgICBSZWNvcmRBdWRpdC53aGVyZSA9ICgpID0+IHtcbiAgICAgIHRocm93IG5ldyBFcnJvcigncHJpdmF0ZS1hdWRpdC1yZWFkJyk7XG4gICAgfTtcbiAgICBJbnRlZ3JhdGlvbkF1ZGl0LndoZXJlID0gUmVjb3JkQXVkaXQud2hlcmU7XG4gICAgc2VydmljZS5jb3VudEludGVncmF0aW9uQXVkaXQgPSBhc3luYyAoKSA9PiB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoJ3ByaXZhdGUtYXVkaXQtcmVhZCcpO1xuICAgIH07XG4gICAgZm9yIChjb25zdCBtZXRob2Qgb2YgWydnZXRSZWNvcmRBdWRpdCcsICdnZXRJbnRlZ3JhdGlvbkF1ZGl0J10pIHtcbiAgICAgIGNvbnN0IHJlamVjdGlvbiA9IGF3YWl0IGd1YXJkZWRbbWV0aG9kXSh7IG9pZDogJ3ByaXZhdGUtcXVlcnktb2lkJyB9KS50aGVuKFxuICAgICAgICAoKSA9PiB1bmRlZmluZWQsXG4gICAgICAgIChlcnJvcjogdW5rbm93bikgPT4gZXJyb3JcbiAgICAgICk7XG4gICAgICBleHBlY3QocmVqZWN0aW9uKS50by5iZS5pbnN0YW5jZU9mKFBlcnNpc3RlbmNlRXJyb3IpLndpdGgucHJvcGVydHkoJ2NvZGUnLCAnc3RvcmFnZS1yZWFkJyk7XG4gICAgICBleHBlY3QoaW5zcGVjdChyZWplY3Rpb24sIHsgZGVwdGg6IDEwIH0pKS5ub3QudG8uaW5jbHVkZSgncHJpdmF0ZS0nKTtcbiAgICB9XG4gICAgYXdhaXQgcnVudGltZS5jbGVhbnVwUGVyc2lzdGVuY2Uob3duZXIpO1xuICB9KTtcblxuICBpdCgnZmFpbHMgY2xvc2VkIGZvciBlbXB0eSBhbmQgcG9wdWxhdGVkIGxlZ2FjeSByZXN0b3JlIHJlcXVlc3RzJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IGVtcHR5ID0gYXdhaXQgc2VydmljZS5yZXN0b3JlUmVjb3JkKCcnKTtcbiAgICBEZWxldGVkUmVjb3JkLmZpbmRPbmUucmVzb2x2ZXMoeyBkZWxldGVkUmVjb3JkTWV0YWRhdGE6IG51bGwgfSk7XG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBzZXJ2aWNlLnJlc3RvcmVSZWNvcmQoJ29pZC0xJyk7XG5cbiAgICBleHBlY3QoZW1wdHkubm9uQXBwbGljYXRpb25SZWFzb24pLnRvLmVxdWFsKCdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJyk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLm5vbkFwcGxpY2F0aW9uUmVhc29uKS50by5lcXVhbCgnY2FwYWJpbGl0eS11bmF2YWlsYWJsZScpO1xuICAgIGV4cGVjdChEZWxldGVkUmVjb3JkLmZpbmRPbmUubm90Q2FsbGVkKS50by5iZS50cnVlO1xuICB9KTtcblxuICBpdCgnbG9hZHMgZGVsZXRlZCByZWNvcmQgbWV0YWRhdGEgYnkgb2lkJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IG1ldGFkYXRhID0geyByZWRib3hPaWQ6ICdvaWQtMScsIG1ldGFNZXRhZGF0YTogeyBicmFuZElkOiAnYnJhbmQtMScgfSB9O1xuXG4gICAgYXdhaXQgZXhwZWN0UmVqZWN0cygoKSA9PiBzZXJ2aWNlLmdldERlbGV0ZWRSZWNvcmRNZXRhKCcnKSwgJ3JlZnVzaW5nIHRvIHNlYXJjaCB1c2luZyBhbiBlbXB0eSBPSUQnKTtcbiAgICBEZWxldGVkUmVjb3JkLmZpbmRPbmUucmVzb2x2ZXMobnVsbCk7XG4gICAgZXhwZWN0KGF3YWl0IHNlcnZpY2UuZ2V0RGVsZXRlZFJlY29yZE1ldGEoJ21pc3NpbmcnKSkudG8uZXF1YWwobnVsbCk7XG5cbiAgICBEZWxldGVkUmVjb3JkLmZpbmRPbmUucmVzb2x2ZXMoeyBkZWxldGVkUmVjb3JkTWV0YWRhdGE6IG1ldGFkYXRhIH0pO1xuICAgIGV4cGVjdChhd2FpdCBzZXJ2aWNlLmdldERlbGV0ZWRSZWNvcmRNZXRhKCdvaWQtMScpKS50by5kZWVwLmVxdWFsKHsgLi4ubWV0YWRhdGEsIHJldmlzaW9uOiAwIH0pO1xuICAgIGV4cGVjdChEZWxldGVkUmVjb3JkLmZpbmRPbmUubGFzdENhbGwuYXJnc1swXSkudG8uZGVlcC5lcXVhbCh7IHJlZGJveE9pZDogJ29pZC0xJyB9KTtcbiAgfSk7XG5cbiAgaXQoJ2ZhaWxzIGNsb3NlZCBmb3IgZW1wdHkgYW5kIHBvcHVsYXRlZCBsZWdhY3kgdG9tYnN0b25lIGRlc3RydWN0aW9uJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IGVtcHR5ID0gYXdhaXQgc2VydmljZS5kZXN0cm95RGVsZXRlZFJlY29yZCgnJyk7XG4gICAgRGVsZXRlZFJlY29yZC5kZXN0cm95T25lLnJlamVjdHMobmV3IEVycm9yKCdkZXN0cm95IGZhaWxlZCcpKTtcbiAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IHNlcnZpY2UuZGVzdHJveURlbGV0ZWRSZWNvcmQoJ29pZC0xJyk7XG5cbiAgICBleHBlY3QoZW1wdHkubm9uQXBwbGljYXRpb25SZWFzb24pLnRvLmVxdWFsKCdjYXBhYmlsaXR5LXVuYXZhaWxhYmxlJyk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLm5vbkFwcGxpY2F0aW9uUmVhc29uKS50by5lcXVhbCgnY2FwYWJpbGl0eS11bmF2YWlsYWJsZScpO1xuICAgIGV4cGVjdChEZWxldGVkUmVjb3JkLmRlc3Ryb3lPbmUubm90Q2FsbGVkKS50by5iZS50cnVlO1xuICB9KTtcblxuICBpdCgnZG9lcyBub3QgYWxsb3cgY29uZGl0aW9uYWwgY2FsbGVycyB0byBieXBhc3Mgc3RhZ2VkIHRvbWJzdG9uZSBwdXJnZScsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBkZWxldGVkUmVjb3JkQ29sbGVjdGlvbi5maW5kT25lQW5kRGVsZXRlLnJlc29sdmVzKHtcbiAgICAgIHJlZGJveE9pZDogJ29pZC0xJyxcbiAgICAgIHJldmlzaW9uOiA0LFxuICAgICAgbGlmZWN5Y2xlU3RhdGU6ICdwdXJnZS1wZW5kaW5nJyxcbiAgICB9KTtcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzZXJ2aWNlLmRlc3Ryb3lEZWxldGVkUmVjb3JkKCdvaWQtMScsIHtcbiAgICAgIHByZWNvbmRpdGlvbjogeyBleHBlY3RlZFJldmlzaW9uOiA0LCByZXF1aXJlUmV2aXNpb246IHRydWUgfSxcbiAgICB9KTtcblxuICAgIGV4cGVjdChyZXN1bHQpLnRvLmluY2x1ZGUoe1xuICAgICAgYXBwbGljYXRpb25TdGF0ZTogJ25vdC1hcHBsaWVkJyxcbiAgICAgIG5vbkFwcGxpY2F0aW9uUmVhc29uOiAnY2FwYWJpbGl0eS11bmF2YWlsYWJsZScsXG4gICAgfSk7XG4gICAgZXhwZWN0KERlbGV0ZWRSZWNvcmQuZGVzdHJveU9uZS5ub3RDYWxsZWQpLnRvLmVxdWFsKHRydWUpO1xuICAgIGV4cGVjdChkZWxldGVkUmVjb3JkQ29sbGVjdGlvbi5maW5kT25lQW5kRGVsZXRlLm5vdENhbGxlZCkudG8uZXF1YWwodHJ1ZSk7XG4gIH0pO1xuXG4gIGl0KCdleHBvc2VzIHRoZSBidWNrZXQgbG9va3VwIGhlbHBlciBkaXJlY3RseScsIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCBleHBlY3RlZEN1cnNvciA9IHt9O1xuICAgIG1vY2tCdWNrZXQuZmluZC5yZXR1cm5zKGV4cGVjdGVkQ3Vyc29yKTtcblxuICAgIGNvbnN0IHJlc3VsdCA9IHNlcnZpY2UuZ2V0RmlsZVdpdGhOYW1lKCdvaWQtMS9maWxlLTEnKTtcblxuICAgIGV4cGVjdChyZXN1bHQpLnRvLmVxdWFsKGV4cGVjdGVkQ3Vyc29yKTtcbiAgICBleHBlY3QobW9ja0J1Y2tldC5maW5kLmNhbGxlZE9uY2VXaXRoKHsgZmlsZW5hbWU6ICdvaWQtMS9maWxlLTEnIH0sIHsgbGltaXQ6IDEgfSkpLnRvLmJlLnRydWU7XG4gIH0pO1xufSk7XG4iXX0=