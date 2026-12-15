import { createRequire } from 'node:module';
import { storageFixture } from '../helpers/storageFixture.js';
const require = createRequire(import.meta.url);
const { expect } = require('chai');
const sinon = require('sinon');
const { RECORD_CONTRACT_FORMAT_V1, RECORD_SCHEMA_PROBLEM_CODES } = require('@researchdatabox/redbox-core');
const { RECORD_SCHEMA_ARTIFACT_INDEXES, RECORD_SCHEMA_REFERENCE_INDEXES, } = require('../../src/persistence/StorageProtocol');
const { RECORD_SCHEMA_REFERENCE_QUERY_LIMIT_MAX, RECORD_SCHEMA_STORAGE_CODES, } = require('../../src/persistence/recordSchemaCodec');
function valueAtPath(document, path) {
    let value = document;
    for (const segment of path.split('.')) {
        if (value === null || typeof value !== 'object') {
            return undefined;
        }
        value = Reflect.get(value, segment);
    }
    return value;
}
function comparable(value) {
    return value instanceof Date ? value.getTime() : value;
}
function compareComparable(left, right) {
    const comparableLeft = comparable(left);
    const comparableRight = comparable(right);
    if (typeof comparableLeft === 'string' && typeof comparableRight === 'string') {
        return comparableLeft < comparableRight ? -1 : comparableLeft > comparableRight ? 1 : 0;
    }
    const numericLeft = Number(comparableLeft);
    const numericRight = Number(comparableRight);
    return numericLeft < numericRight ? -1 : numericLeft > numericRight ? 1 : 0;
}
function matchesCondition(actual, condition) {
    if (condition !== null &&
        typeof condition === 'object' &&
        !Array.isArray(condition) &&
        !(condition instanceof Date)) {
        for (const [operator, expected] of Object.entries(condition)) {
            if (operator === '$exists' && (actual !== undefined) !== expected) {
                return false;
            }
            if (operator === '$ne' && comparable(actual) === comparable(expected)) {
                return false;
            }
            if (operator === '$lte' && compareComparable(actual, expected) > 0) {
                return false;
            }
            if (operator === '$gt' && compareComparable(actual, expected) <= 0) {
                return false;
            }
        }
        return true;
    }
    return comparable(actual) === comparable(condition);
}
function matches(document, criteria) {
    for (const [field, expected] of Object.entries(criteria)) {
        if (field === '$or') {
            if (!Array.isArray(expected) || !expected.some(entry => matches(document, entry))) {
                return false;
            }
            continue;
        }
        if (field === '$and') {
            if (!Array.isArray(expected) || !expected.every(entry => matches(document, entry))) {
                return false;
            }
            continue;
        }
        if (!matchesCondition(valueAtPath(document, field), expected)) {
            return false;
        }
    }
    return true;
}
function setAtPath(document, path, value) {
    const segments = path.split('.');
    let cursor = document;
    for (const segment of segments.slice(0, -1)) {
        const existing = cursor[segment];
        if (existing === null || typeof existing !== 'object' || Array.isArray(existing)) {
            cursor[segment] = {};
        }
        cursor = cursor[segment];
    }
    cursor[segments[segments.length - 1]] = structuredClone(value);
}
function unsetAtPath(document, path) {
    const segments = path.split('.');
    let cursor = document;
    for (const segment of segments.slice(0, -1)) {
        const existing = cursor[segment];
        if (existing === null || typeof existing !== 'object' || Array.isArray(existing)) {
            return;
        }
        cursor = existing;
    }
    delete cursor[segments[segments.length - 1]];
}
class FakeCollection {
    createIndexes;
    afterFindOneAndUpdate;
    documents;
    indexDefinitions = [{ name: '_id_', key: { _id: 1 } }];
    uniqueField;
    constructor(documents = [], uniqueField) {
        this.documents = documents;
        this.uniqueField = uniqueField;
        this.createIndexes = sinon.stub().callsFake(async (indexes) => {
            this.indexDefinitions.push(...structuredClone(indexes));
            return indexes.map((index, position) => index.name ?? `index-${position}`);
        });
    }
    async indexes() {
        return structuredClone(this.indexDefinitions);
    }
    async findOne(criteria) {
        const found = this.documents.find(document => matches(document, criteria));
        return found ? structuredClone(found) : null;
    }
    async list(criteria, options = {}) {
        const sorted = [...this.documents.filter(document => matches(document, criteria))].sort((left, right) => {
            for (const [field, direction] of Object.entries(options.sort ?? {})) {
                const leftValue = comparable(valueAtPath(left, field));
                const rightValue = comparable(valueAtPath(right, field));
                if (leftValue === rightValue) {
                    continue;
                }
                return (leftValue < rightValue ? -1 : 1) * Number(direction);
            }
            return 0;
        });
        return structuredClone(sorted.slice(0, options.limit ?? Infinity));
    }
    async insertOne(document) {
        if (this.uniqueField &&
            this.documents.some(existing => existing[this.uniqueField] === document[this.uniqueField])) {
            throw Object.assign(new Error('duplicate key'), { code: 11000 });
        }
        this.documents.push(structuredClone(document));
        return { insertedId: String(this.documents.length) };
    }
    async updateOne(criteria, update) {
        const document = this.documents.find(candidate => matches(candidate, criteria));
        if (!document) {
            return { matchedCount: 0, modifiedCount: 0 };
        }
        for (const [path, value] of Object.entries(update.$set ?? {})) {
            setAtPath(document, path, value);
        }
        for (const path of Object.keys(update.$unset ?? {})) {
            unsetAtPath(document, path);
        }
        return { matchedCount: 1, modifiedCount: 1 };
    }
    async findOneAndUpdate(criteria, update) {
        const document = this.documents.find(candidate => matches(candidate, criteria));
        if (!document) {
            return null;
        }
        await this.updateOne(criteria, update);
        this.afterFindOneAndUpdate?.();
        return structuredClone(document);
    }
    async deleteOne(criteria) {
        const index = this.documents.findIndex(document => matches(document, criteria));
        if (index < 0) {
            return { deletedCount: 0 };
        }
        this.documents.splice(index, 1);
        return { deletedCount: 1 };
    }
    async deleteMany(criteria) {
        const retained = this.documents.filter(document => !matches(document, criteria));
        const deletedCount = this.documents.length - retained.length;
        this.documents.splice(0, this.documents.length, ...retained);
        return { deletedCount };
    }
}
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const NOW = new Date('2026-08-24T00:00:00.000Z');
const DEFAULT_DOCUMENT = { type: 'object' };
function artifactInput(digest, document) {
    const resolvedDigest = digest ?? DIGEST_A;
    const resolvedDocument = document ?? { type: 'object' };
    return {
        digest: resolvedDigest,
        document: resolvedDocument,
        contractFormat: RECORD_CONTRACT_FORMAT_V1,
        completeness: 'complete',
        byteLength: Buffer.byteLength(JSON.stringify(resolvedDocument), 'utf8'),
    };
}
function commonReference(referenceKey, digest = DIGEST_A) {
    return {
        referenceKey,
        digest,
        brand: 'default',
        portal: 'default',
        recordType: 'dataset',
        operation: 'strict-all',
    };
}
describe('MongoStorageService record-schema persistence', function () {
    let service;
    let artifacts;
    let references;
    beforeEach(function () {
        const logger = {
            verbose: sinon.stub(),
            debug: sinon.stub(),
            info: sinon.stub(),
            warn: sinon.stub(),
            error: sinon.stub(),
            trace: sinon.stub(),
        };
        artifacts = new FakeCollection([], 'digest');
        references = new FakeCollection([], 'referenceKey');
        service = new (require('../../src/persistence/PrismaStorage').PrismaStorage)({ config: {}, log: logger }, { ...storageFixture(), log: logger });
        Reflect.set(service, 'schemaArtifactRepository', () => artifacts);
        Reflect.set(service, 'schemaReferenceRepository', () => references);
        Reflect.set(service, 'recordSchemaArtifactCol', artifacts);
        Reflect.set(service, 'recordSchemaReferenceCol', references);
    });
    it('inserts artifacts once and treats equivalent object-key order as an idempotent retry', async function () {
        const first = artifactInput(DIGEST_A, { b: 2, a: 1 });
        const retry = artifactInput(DIGEST_A, { a: 1, b: 2 });
        expect((await service.putRecordSchemaArtifact(first)).success).to.equal(true);
        expect((await service.putRecordSchemaArtifact(retry)).success).to.equal(true);
        expect(artifacts.documents).to.have.length(1);
        expect(artifacts.documents[0].document).to.deep.equal({ a: 1, b: 2 });
    });
    it('resolves concurrent duplicate artifact inserts through the same integrity comparison', async function () {
        const candidate = artifactInput(DIGEST_A, DEFAULT_DOCUMENT);
        const responses = await Promise.all([
            service.putRecordSchemaArtifact(candidate),
            service.putRecordSchemaArtifact(candidate),
        ]);
        expect(responses.map(response => response.success)).to.deep.equal([true, true]);
        expect(artifacts.documents).to.have.length(1);
    });
    it('rejects a digest collision without replacing content or leaking it in the error', async function () {
        await service.putRecordSchemaArtifact(artifactInput(DIGEST_A, { title: 'original' }));
        const response = await service.putRecordSchemaArtifact(artifactInput(DIGEST_A, { title: 'confidential replacement' }));
        expect(response.success).to.equal(false);
        expect(response.details).to.deep.equal({ code: RECORD_SCHEMA_PROBLEM_CODES.DIGEST_COLLISION });
        expect(response.message).not.to.include('confidential replacement');
        expect(artifacts.documents[0].document).to.deep.equal({ title: 'original' });
    });
    it('rejects malformed digest, byte length, cycles, and non-JSON values before persistence', async function () {
        const wrongLength = { ...artifactInput(DIGEST_A, DEFAULT_DOCUMENT), byteLength: 1 };
        const cyclic = {};
        Object.defineProperty(cyclic, 'self', { value: cyclic, enumerable: true });
        const invalidInputs = [
            { ...artifactInput(DIGEST_A, DEFAULT_DOCUMENT), digest: 'ABC' },
            wrongLength,
            { ...artifactInput(DIGEST_A, DEFAULT_DOCUMENT), document: cyclic },
            { ...artifactInput(DIGEST_A, DEFAULT_DOCUMENT), document: { value: Number.NaN } },
            { ...artifactInput(DIGEST_A, DEFAULT_DOCUMENT), document: { value: () => undefined } },
        ];
        for (const input of invalidInputs) {
            const response = await Reflect.get(service, 'putRecordSchemaArtifact').call(service, input);
            expect(response.success).to.equal(false);
            expect(response.details).to.deep.equal({ code: RECORD_SCHEMA_PROBLEM_CODES.INVALID_CONTRACT });
        }
        expect(artifacts.documents).to.have.length(0);
    });
    it('reads, touches, and reports missing artifacts without changing immutable identity fields', async function () {
        const clock = sinon.useFakeTimers({ now: NOW });
        try {
            await service.putRecordSchemaArtifact(artifactInput(DIGEST_A, DEFAULT_DOCUMENT));
            const before = await service.getRecordSchemaArtifact(DIGEST_A);
            clock.tick(1_000);
            const touch = await service.touchRecordSchemaArtifact(DIGEST_A);
            const after = await service.getRecordSchemaArtifact(DIGEST_A);
            expect(touch.success).to.equal(true);
            expect(after).to.deep.include({
                digest: before?.digest,
                document: before?.document,
                contractFormat: before?.contractFormat,
                completeness: before?.completeness,
                byteLength: before?.byteLength,
                createdAt: before?.createdAt,
                updatedAt: before?.updatedAt,
            });
            expect(after?.lastAccessedAt?.toISOString()).to.equal('2026-08-24T00:00:01.000Z');
            expect(await service.getRecordSchemaArtifact(DIGEST_B)).to.equal(null);
            expect((await service.touchRecordSchemaArtifact(DIGEST_B)).success).to.equal(false);
        }
        finally {
            clock.restore();
        }
    });
    it('lists redacted artifact metadata in stable bounded digest pages', async function () {
        await service.putRecordSchemaArtifact(artifactInput(DIGEST_B, { title: 'private-b' }));
        await service.putRecordSchemaArtifact(artifactInput(DIGEST_A, { title: 'private-a' }));
        artifacts.documents.find(document => document.digest === DIGEST_A).createdAt = new Date('2026-01-01T00:00:00.000Z');
        artifacts.documents.find(document => document.digest === DIGEST_B).createdAt = new Date('2026-02-01T00:00:00.000Z');
        const first = await service.listRecordSchemaArtifacts({ limit: 1 });
        const repeated = await service.listRecordSchemaArtifacts({ limit: 1 });
        const second = await service.listRecordSchemaArtifacts({ afterDigest: DIGEST_A, limit: 1 });
        const expectedFirst = [
            { digest: DIGEST_A, createdAt: new Date('2026-01-01T00:00:00.000Z') },
        ];
        const expectedSecond = [
            { digest: DIGEST_B, createdAt: new Date('2026-02-01T00:00:00.000Z') },
        ];
        expect(first).to.deep.equal(expectedFirst);
        expect(repeated).to.deep.equal(first);
        expect(second).to.deep.equal(expectedSecond);
        expect(JSON.stringify([...first, ...second])).not.to.include('private-a');
        expect(JSON.stringify([...first, ...second])).not.to.include('private-b');
        expect(first[0]).not.to.have.property('document');
        for (const limit of [0, RECORD_SCHEMA_REFERENCE_QUERY_LIMIT_MAX + 1]) {
            let error;
            try {
                await service.listRecordSchemaArtifacts({ limit });
            }
            catch (caught) {
                error = caught;
            }
            expect(error).to.be.instanceOf(Error);
        }
    });
    it('persists all valid reference variants and only their allowlisted semantic fields', async function () {
        await service.putRecordSchemaArtifact(artifactInput(DIGEST_A, DEFAULT_DOCUMENT));
        const inputs = [
            {
                ...commonReference('grant-create'),
                kind: 'grant',
                schemaKind: 'create',
                userId: 'must-not-persist',
            },
            {
                ...commonReference('grant-update'),
                kind: 'grant',
                schemaKind: 'update',
                oid: 'record-1',
            },
            {
                ...commonReference('save-update'),
                kind: 'save',
                schemaKind: 'update',
                oid: 'record-1',
            },
            {
                ...commonReference('pin-create'),
                kind: 'pin',
                schemaKind: 'create',
                owner: 'integration',
                purpose: 'Keep the integration contract',
                expiresAt: new Date('2027-01-01T00:00:00.000Z'),
            },
        ];
        for (const input of inputs) {
            expect((await service.putRecordSchemaReference(input)).success).to.equal(true);
        }
        expect(references.documents.map(reference => reference.kind)).to.deep.equal(['grant', 'grant', 'save', 'pin']);
        expect(references.documents[0]).not.to.have.property('userId');
        expect(references.documents[0]).not.to.have.property('oid');
        expect(references.documents[1]).to.include({ oid: 'record-1' });
        expect(references.documents[3]).to.include({
            owner: 'integration',
            purpose: 'Keep the integration contract',
        });
    });
    it('rejects every invalid reference-kind combination before persistence', async function () {
        await service.putRecordSchemaArtifact(artifactInput(DIGEST_A, DEFAULT_DOCUMENT));
        const invalid = [
            { ...commonReference('bad-create'), kind: 'grant', schemaKind: 'create', oid: 'record-1' },
            { ...commonReference('bad-update'), kind: 'grant', schemaKind: 'update' },
            { ...commonReference('bad-save'), kind: 'save', schemaKind: 'create' },
            {
                ...commonReference('bad-pin'),
                kind: 'pin',
                schemaKind: 'create',
                owner: 'integration',
            },
            {
                ...commonReference('bad-grant-owner'),
                kind: 'grant',
                schemaKind: 'create',
                owner: 'integration',
            },
            { ...commonReference(' bad-key'), kind: 'grant', schemaKind: 'create' },
        ];
        for (const input of invalid) {
            const response = await Reflect.get(service, 'putRecordSchemaReference').call(service, input);
            expect(response.success).to.equal(false);
            expect(response.details).to.deep.equal({ code: RECORD_SCHEMA_STORAGE_CODES.INVALID_REFERENCE });
        }
        expect(references.documents).to.have.length(0);
    });
    it('updates only updatedAt for an idempotent reference retry and rejects key collisions', async function () {
        const clock = sinon.useFakeTimers({ now: NOW });
        try {
            await service.putRecordSchemaArtifact(artifactInput(DIGEST_A, DEFAULT_DOCUMENT));
            const pin = {
                ...commonReference('stable-pin'),
                kind: 'pin',
                schemaKind: 'create',
                owner: 'integration',
                purpose: 'Stable purpose',
            };
            await service.putRecordSchemaReference(pin);
            const createdAt = references.documents[0].createdAt;
            clock.tick(1_000);
            expect((await service.putRecordSchemaReference(pin)).success).to.equal(true);
            expect(references.documents).to.have.length(1);
            expect(references.documents[0].createdAt).to.deep.equal(createdAt);
            expect(references.documents[0].updatedAt.toISOString()).to.equal('2026-08-24T00:00:01.000Z');
            const collision = await service.putRecordSchemaReference({
                ...pin,
                purpose: 'Different purpose',
            });
            expect(collision.success).to.equal(false);
            expect(collision.details).to.deep.equal({
                code: RECORD_SCHEMA_STORAGE_CODES.REFERENCE_KEY_COLLISION,
            });
            expect(references.documents[0].purpose).to.equal('Stable purpose');
        }
        finally {
            clock.restore();
        }
    });
    it('refuses orphan references when the target artifact is absent', async function () {
        const response = await service.putRecordSchemaReference({
            ...commonReference('missing-artifact'),
            kind: 'grant',
            schemaKind: 'create',
        });
        expect(response.success).to.equal(false);
        expect(response.details).to.deep.equal({ code: RECORD_SCHEMA_STORAGE_CODES.ARTIFACT_NOT_FOUND });
        expect(references.documents).to.have.length(0);
    });
    it('lists bounded filtered references without cross-digest or expired-pin results', async function () {
        const clock = sinon.useFakeTimers({ now: NOW });
        try {
            await service.putRecordSchemaArtifact(artifactInput(DIGEST_A, DEFAULT_DOCUMENT));
            await service.putRecordSchemaArtifact(artifactInput(DIGEST_B, DEFAULT_DOCUMENT));
            const values = [
                { ...commonReference('grant-a'), kind: 'grant', schemaKind: 'create' },
                { ...commonReference('save-a'), kind: 'save', schemaKind: 'update', oid: 'record-a' },
                { ...commonReference('grant-b', DIGEST_B), kind: 'grant', schemaKind: 'create' },
                {
                    ...commonReference('expired-pin'),
                    kind: 'pin',
                    schemaKind: 'create',
                    owner: 'integration',
                    purpose: 'Expired',
                    expiresAt: new Date('2026-01-01T00:00:00.000Z'),
                },
            ];
            for (const value of values) {
                await service.putRecordSchemaReference(value);
            }
            const live = await service.listRecordSchemaReferences({ digest: DIGEST_A, limit: 10 });
            expect(live.map(reference => reference.referenceKey)).to.deep.equal(['grant-a', 'save-a']);
            const withExpired = await service.listRecordSchemaReferences({
                digest: DIGEST_A,
                includeExpiredPins: true,
                limit: 10,
            });
            expect(withExpired.map(reference => reference.referenceKey)).to.deep.equal(['expired-pin', 'grant-a', 'save-a']);
            let limitError;
            try {
                await service.listRecordSchemaReferences({
                    limit: RECORD_SCHEMA_REFERENCE_QUERY_LIMIT_MAX + 1,
                });
            }
            catch (error) {
                limitError = error;
            }
            expect(limitError).to.be.instanceOf(Error);
        }
        finally {
            clock.restore();
        }
    });
    it('lists a bounded reference page strictly after an exclusive reference-key cursor', async function () {
        await service.putRecordSchemaArtifact(artifactInput(DIGEST_A, DEFAULT_DOCUMENT));
        for (const referenceKey of ['grant-b', 'grant-a', 'grant-c']) {
            await service.putRecordSchemaReference({
                ...commonReference(referenceKey),
                kind: 'grant',
                schemaKind: 'create',
            });
        }
        const query = {
            digest: DIGEST_A,
            kind: 'grant',
            brand: 'default',
            portal: 'default',
            afterReferenceKey: 'grant-b',
            limit: 1,
        };
        const page = await service.listRecordSchemaReferences(query);
        expect(page.map(reference => reference.referenceKey)).to.deep.equal(['grant-c']);
    });
});
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiUmVjb3JkU2NoZW1hU3RvcmFnZS50ZXN0LmpzIiwic291cmNlUm9vdCI6IiIsInNvdXJjZXMiOlsiLi4vLi4vLi4vdGVzdC9zZXJ2aWNlcy9SZWNvcmRTY2hlbWFTdG9yYWdlLnRlc3QudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUEsT0FBTyxFQUFFLGFBQWEsRUFBRSxNQUFNLGFBQWEsQ0FBQztBQUM1QyxPQUFPLEVBQUUsY0FBYyxFQUFFLE1BQU0sOEJBQThCLENBQUM7QUFDOUQsTUFBTSxPQUFPLEdBQUcsYUFBYSxDQUFDLE1BQU0sQ0FBQyxJQUFJLENBQUMsR0FBRyxDQUFDLENBQUM7QUFFL0MsTUFBTSxFQUFFLE1BQU0sRUFBRSxHQUFHLE9BQU8sQ0FBQyxNQUFNLENBQUMsQ0FBQztBQUNuQyxNQUFNLEtBQUssR0FBRyxPQUFPLENBQUMsT0FBTyxDQUFDLENBQUM7QUFDL0IsTUFBTSxFQUFFLHlCQUF5QixFQUFFLDJCQUEyQixFQUFFLEdBQUcsT0FBTyxDQUFDLDhCQUE4QixDQUFDLENBQUM7QUFDM0csTUFBTSxFQUNKLDhCQUE4QixFQUM5QiwrQkFBK0IsR0FDaEMsR0FBRyxPQUFPLENBQUMsdUNBQXVDLENBQUMsQ0FBQztBQUNyRCxNQUFNLEVBQ0osdUNBQXVDLEVBQ3ZDLDJCQUEyQixHQUM1QixHQUFHLE9BQU8sQ0FBQyx5Q0FBeUMsQ0FBQyxDQUFDO0FBa0J2RCxTQUFTLFdBQVcsQ0FBQyxRQUFzQixFQUFFLElBQVk7SUFDdkQsSUFBSSxLQUFLLEdBQVksUUFBUSxDQUFDO0lBQzlCLEtBQUssTUFBTSxPQUFPLElBQUksSUFBSSxDQUFDLEtBQUssQ0FBQyxHQUFHLENBQUMsRUFBRSxDQUFDO1FBQ3RDLElBQUksS0FBSyxLQUFLLElBQUksSUFBSSxPQUFPLEtBQUssS0FBSyxRQUFRLEVBQUUsQ0FBQztZQUNoRCxPQUFPLFNBQVMsQ0FBQztRQUNuQixDQUFDO1FBQ0QsS0FBSyxHQUFHLE9BQU8sQ0FBQyxHQUFHLENBQUMsS0FBSyxFQUFFLE9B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RSxPQUFnQjtZQUN0QixLQUFLLEVBQUUsU0FBUztZQUNoQixNQUFNLEVBQUUsU0FBUztZQUNqQixpQkFBaUIsRUFBRSxTQUFTO1lBQzVCLEtBQUssRUFBRSxDQUFDO1NBQ1QsQ0FBQztRQUVGLE1BQU0sSUFBSSxHQUFHLE1BQU0sT0FBTyxDQUFDLDBCQUEwQixDQUFDLEtBQUssQ0FBQyxDQUFDO1FBRTdELE1BQU0sQ0FBQyxJQUFJLENBQUMsR0FBRyxDQUFDLFNBQVMsQ0FBQyxFQUFFLENBQUMsU0FBUyxDQUFDLFlBQVksQ0FBQyxDQUFDLENBQUMsRUFBRSxDQUFDLElBQUksQ0FBQyxLQUFLLENBQUMsQ0FBQyxTQUFTLENBQUMsQ0FBQyxDQUFDO0lBQ25GLENBQUMsQ0FBQyxDQUFDO0FBQ0wsQ0FBQyxDQUFDLENBQUMiLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBjcmVhdGVSZXF1aXJlIH0gZnJvbSAnbm9kZTptb2R1bGUnO1xuaW1wb3J0IHsgc3RvcmFnZUZpeHR1cmUgfSBmcm9tICcuLi9oZWxwZXJzL3N0b3JhZ2VGaXh0dXJlLmpzJztcbmNvbnN0IHJlcXVpcmUgPSBjcmVhdGVSZXF1aXJlKGltcG9ydC5tZXRhLnVybCk7XG5cbmNvbnN0IHsgZXhwZWN0IH0gPSByZXF1aXJlKCdjaGFpJyk7XG5jb25zdCBzaW5vbiA9IHJlcXVpcmUoJ3Npbm9uJyk7XG5jb25zdCB7IFJFQ09SRF9DT05UUkFDVF9GT1JNQVRfVjEsIFJFQ09SRF9TQ0hFTUFfUFJPQkxFTV9DT0RFUyB9ID0gcmVxdWlyZSgnQHJlc2VhcmNoZGF0YWJveC9yZWRib3gtY29yZScpO1xuY29uc3Qge1xuICBSRUNPUkRfU0NIRU1BX0FSVElGQUNUX0lOREVYRVMsXG4gIFJFQ09SRF9TQ0hFTUFfUkVGRVJFTkNFX0lOREVYRVMsXG59ID0gcmVxdWlyZSgnLi4vLi4vc3JjL3BlcnNpc3RlbmNlL1N0b3JhZ2VQcm90b2NvbCcpO1xuY29uc3Qge1xuICBSRUNPUkRfU0NIRU1BX1JFRkVSRU5DRV9RVUVSWV9MSU1JVF9NQVgsXG4gIFJFQ09SRF9TQ0hFTUFfU1RPUkFHRV9DT0RFUyxcbn0gPSByZXF1aXJlKCcuLi8uLi9zcmMvcGVyc2lzdGVuY2UvcmVjb3JkU2NoZW1hQ29kZWMnKTtcblxudHlwZSBDb250cmFjdEpzb25WYWx1ZSA9IGltcG9ydCgnQHJlc2VhcmNoZGF0YWJveC9yZWRib3gtY29yZScpLkNvbnRyYWN0SnNvblZhbHVlO1xudHlwZSBSZWNvcmRTY2hlbWFBcnRpZmFjdElucHV0ID0gaW1wb3J0KCdAcmVzZWFyY2hkYXRhYm94L3JlZGJveC1jb3JlJykuUmVjb3JkU2NoZW1hQXJ0aWZhY3RJbnB1dDtcbnR5cGUgUmVjb3JkU2NoZW1hQXJ0aWZhY3RTdW1tYXJ5ID0gaW1wb3J0KCdAcmVzZWFyY2hkYXRhYm94L3JlZGJveC1jb3JlJykuUmVjb3JkU2NoZW1hQXJ0aWZhY3RTdW1tYXJ5O1xudHlwZSBSZWNvcmRTY2hlbWFSZWZlcmVuY2VJbnB1dCA9IGltcG9ydCgnQHJlc2VhcmNoZGF0YWJveC9yZWRib3gtY29yZScpLlJlY29yZFNjaGVtYVJlZmVyZW5jZUlucHV0O1xudHlwZSBNb25nb1N0b3JhZ2VTZXJ2aWNlID0gaW1wb3J0KCcuLi8uLi9zcmMvcGVyc2lzdGVuY2UvU3RvcmFnZVByb3RvY29sLmpzJykuUHJpc21hU3RvcmFnZTtcblxudHlwZSBGYWtlRG9jdW1lbnQgPSB7IFtrZXk6IHN0cmluZ106IHVua25vd24gfTtcbnR5cGUgVGVzdENvbnRyYWN0SnNvbk9iamVjdCA9IHsgcmVhZG9ubHkgW2tleTogc3RyaW5nXTogQ29udHJhY3RKc29uVmFsdWUgfTtcbnR5cGUgRmFrZUluZGV4RGVzY3JpcHRpb24gPSB7XG4gIHJlYWRvbmx5IG5hbWU/OiBzdHJpbmc7XG4gIHJlYWRvbmx5IGtleTogUmVhZG9ubHk8UmVjb3JkPHN0cmluZywgdW5rbm93bj4+O1xuICByZWFkb25seSB1bmlxdWU/OiBib29sZWFuO1xuICByZWFkb25seSBzcGFyc2U/OiBib29sZWFuO1xuICByZWFkb25seSBwYXJ0aWFsRmlsdGVyRXhwcmVzc2lvbj86IEZha2VEb2N1bWVudDtcbn07XG5cbmZ1bmN0aW9uIHZhbHVlQXRQYXRoKGRvY3VtZW50OiBGYWtlRG9jdW1lbnQsIHBhdGg6IHN0cmluZyk6IHVua25vd24ge1xuICBsZXQgdmFsdWU6IHVua25vd24gPSBkb2N1bWVudDtcbiAgZm9yIChjb25zdCBzZWdtZW50IG9mIHBhdGguc3BsaXQoJy4nKSkge1xuICAgIGlmICh2YWx1ZSA9PT0gbnVsbCB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSB7XG4gICAgICByZXR1cm4gdW5kZWZpbmVkO1xuICAgIH1cbiAgICB2YWx1ZSA9IFJlZmxlY3QuZ2V0KHZhbHVlLCBzZWdtZW50KTtcbiAgfVxuICByZXR1cm4gdmFsdWU7XG59XG5cbmZ1bmN0aW9uIGNvbXBhcmFibGUodmFsdWU6IHVua25vd24pOiB1bmtub3duIHtcbiAgcmV0dXJuIHZhbHVlIGluc3RhbmNlb2YgRGF0ZSA/IHZhbHVlLmdldFRpbWUoKSA6IHZhbHVlO1xufVxuXG5mdW5jdGlvbiBjb21wYXJlQ29tcGFyYWJsZShsZWZ0OiB1bmtub3duLCByaWdodDogdW5rbm93bik6IG51bWJlciB7XG4gIGNvbnN0IGNvbXBhcmFibGVMZWZ0ID0gY29tcGFyYWJsZShsZWZ0KTtcbiAgY29uc3QgY29tcGFyYWJsZVJpZ2h0ID0gY29tcGFyYWJsZShyaWdodCk7XG4gIGlmICh0eXBlb2YgY29tcGFyYWJsZUxlZnQgPT09ICdzdHJpbmcnICYmIHR5cGVvZiBjb21wYXJhYmxlUmlnaHQgPT09ICdzdHJpbmcnKSB7XG4gICAgcmV0dXJuIGNvbXBhcmFibGVMZWZ0IDwgY29tcGFyYWJsZVJpZ2h0ID8gLTEgOiBjb21wYXJhYmxlTGVmdCA+IGNvbXBhcmFibGVSaWdodCA/IDEgOiAwO1xuICB9XG4gIGNvbnN0IG51bWVyaWNMZWZ0ID0gTnVtYmVyKGNvbXBhcmFibGVMZWZ0KTtcbiAgY29uc3QgbnVtZXJpY1JpZ2h0ID0gTnVtYmVyKGNvbXBhcmFibGVSaWdodCk7XG4gIHJldHVybiBudW1lcmljTGVmdCA8IG51bWVyaWNSaWdodCA/IC0xIDogbnVtZXJpY0xlZnQgPiBudW1lcmljUmlnaHQgPyAxIDogMDtcbn1cblxuZnVuY3Rpb24gbWF0Y2hlc0NvbmRpdGlvbihhY3R1YWw6IHVua25vd24sIGNvbmRpdGlvbjogdW5rbm93bik6IGJvb2xlYW4ge1xuICBpZiAoXG4gICAgY29uZGl0aW9uICE9PSBudWxsICYmXG4gICAgdHlwZW9mIGNvbmRpdGlvbiA9PT0gJ29iamVjdCcgJiZcbiAgICAhQXJyYXkuaXNBcnJheShjb25kaXRpb24pICYmXG4gICAgIShjb25kaXRpb24gaW5zdGFuY2VvZiBEYXRlKVxuICApIHtcbiAgICBmb3IgKGNvbnN0IFtvcGVyYXRvciwgZXhwZWN0ZWRdIG9mIE9iamVjdC5lbnRyaWVzKGNvbmRpdGlvbikpIHtcbiAgICAgIGlmIChvcGVyYXRvciA9PT0gJyRleGlzdHMnICYmIChhY3R1YWwgIT09IHVuZGVmaW5lZCkgIT09IGV4cGVjdGVkKSB7XG4gICAgICAgIHJldHVybiBmYWxzZTtcbiAgICAgIH1cbiAgICAgIGlmIChvcGVyYXRvciA9PT0gJyRuZScgJiYgY29tcGFyYWJsZShhY3R1YWwpID09PSBjb21wYXJhYmxlKGV4cGVjdGVkKSkge1xuICAgICAgICByZXR1cm4gZmFsc2U7XG4gICAgICB9XG4gICAgICBpZiAob3BlcmF0b3IgPT09ICckbHRlJyAmJiBjb21wYXJlQ29tcGFyYWJsZShhY3R1YWwsIGV4cGVjdGVkKSA+IDApIHtcbiAgICAgICAgcmV0dXJuIGZhbHNlO1xuICAgICAgfVxuICAgICAgaWYgKG9wZXJhdG9yID09PSAnJGd0JyAmJiBjb21wYXJlQ29tcGFyYWJsZShhY3R1YWwsIGV4cGVjdGVkKSA8PSAwKSB7XG4gICAgICAgIHJldHVybiBmYWxzZTtcbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIHRydWU7XG4gIH1cbiAgcmV0dXJuIGNvbXBhcmFibGUoYWN0dWFsKSA9PT0gY29tcGFyYWJsZShjb25kaXRpb24pO1xufVxuXG5mdW5jdGlvbiBtYXRjaGVzKGRvY3VtZW50OiBGYWtlRG9jdW1lbnQsIGNyaXRlcmlhOiBGYWtlRG9jdW1lbnQpOiBib29sZWFuIHtcbiAgZm9yIChjb25zdCBbZmllbGQsIGV4cGVjdGVkXSBvZiBPYmplY3QuZW50cmllcyhjcml0ZXJpYSkpIHtcbiAgICBpZiAoZmllbGQgPT09ICckb3InKSB7XG4gICAgICBpZiAoIUFycmF5LmlzQXJyYXkoZXhwZWN0ZWQpIHx8ICFleHBlY3RlZC5zb21lKGVudHJ5ID0+IG1hdGNoZXMoZG9jdW1lbnQsIGVudHJ5KSkpIHtcbiAgICAgICAgcmV0dXJuIGZhbHNlO1xuICAgICAgfVxuICAgICAgY29udGludWU7XG4gICAgfVxuICAgIGlmIChmaWVsZCA9PT0gJyRhbmQnKSB7XG4gICAgICBpZiAoIUFycmF5LmlzQXJyYXkoZXhwZWN0ZWQpIHx8ICFleHBlY3RlZC5ldmVyeShlbnRyeSA9PiBtYXRjaGVzKGRvY3VtZW50LCBlbnRyeSkpKSB7XG4gICAgICAgIHJldHVybiBmYWxzZTtcbiAgICAgIH1cbiAgICAgIGNvbnRpbnVlO1xuICAgIH1cbiAgICBpZiAoIW1hdGNoZXNDb25kaXRpb24odmFsdWVBdFBhdGgoZG9jdW1lbnQsIGZpZWxkKSwgZXhwZWN0ZWQpKSB7XG4gICAgICByZXR1cm4gZmFsc2U7XG4gICAgfVxuICB9XG4gIHJldHVybiB0cnVlO1xufVxuXG5mdW5jdGlvbiBzZXRBdFBhdGgoZG9jdW1lbnQ6IEZha2VEb2N1bWVudCwgcGF0aDogc3RyaW5nLCB2YWx1ZTogdW5rbm93bik6IHZvaWQge1xuICBjb25zdCBzZWdtZW50cyA9IHBhdGguc3BsaXQoJy4nKTtcbiAgbGV0IGN1cnNvciA9IGRvY3VtZW50O1xuICBmb3IgKGNvbnN0IHNlZ21lbnQgb2Ygc2VnbWVudHMuc2xpY2UoMCwgLTEpKSB7XG4gICAgY29uc3QgZXhpc3RpbmcgPSBjdXJzb3Jbc2VnbWVudF07XG4gICAgaWYgKGV4aXN0aW5nID09PSBudWxsIHx8IHR5cGVvZiBleGlzdGluZyAhPT0gJ29iamVjdCcgfHwgQXJyYXkuaXNBcnJheShleGlzdGluZykpIHtcbiAgICAgIGN1cnNvcltzZWdtZW50XSA9IHt9O1xuICAgIH1cbiAgICBjdXJzb3IgPSBjdXJzb3Jbc2VnbWVudF0gYXMgRmFrZURvY3VtZW50O1xuICB9XG4gIGN1cnNvcltzZWdtZW50c1tzZWdtZW50cy5sZW5ndGggLSAxXV0gPSBzdHJ1Y3R1cmVkQ2xvbmUodmFsdWUpO1xufVxuXG5mdW5jdGlvbiB1bnNldEF0UGF0aChkb2N1bWVudDogRmFrZURvY3VtZW50LCBwYXRoOiBzdHJpbmcpOiB2b2lkIHtcbiAgY29uc3Qgc2VnbWVudHMgPSBwYXRoLnNwbGl0KCcuJyk7XG4gIGxldCBjdXJzb3IgPSBkb2N1bWVudDtcbiAgZm9yIChjb25zdCBzZWdtZW50IG9mIHNlZ21lbnRzLnNsaWNlKDAsIC0xKSkge1xuICAgIGNvbnN0IGV4aXN0aW5nID0gY3Vyc29yW3NlZ21lbnRdO1xuICAgIGlmIChleGlzdGluZyA9PT0gbnVsbCB8fCB0eXBlb2YgZXhpc3RpbmcgIT09ICdvYmplY3QnIHx8IEFycmF5LmlzQXJyYXkoZXhpc3RpbmcpKSB7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGN1cnNvciA9IGV4aXN0aW5nIGFzIEZha2VEb2N1bWVudDtcbiAgfVxuICBkZWxldGUgY3Vyc29yW3NlZ21lbnRzW3NlZ21lbnRzLmxlbmd0aCAtIDFdXTtcbn1cblxuY2xhc3MgRmFrZUNvbGxlY3Rpb24ge1xuICBwdWJsaWMgcmVhZG9ubHkgY3JlYXRlSW5kZXhlczogUmV0dXJuVHlwZTx0eXBlb2Ygc2lub24uc3R1Yj47XG4gIHB1YmxpYyBhZnRlckZpbmRPbmVBbmRVcGRhdGU/OiAoKSA9PiB2b2lkO1xuICBwdWJsaWMgcmVhZG9ubHkgZG9jdW1lbnRzOiBGYWtlRG9jdW1lbnRbXTtcbiAgcHJpdmF0ZSByZWFkb25seSBpbmRleERlZmluaXRpb25zOiBGYWtlSW5kZXhEZXNjcmlwdGlvbltdID0gW3sgbmFtZTogJ19pZF8nLCBrZXk6IHsgX2lkOiAxIH0gfV07XG4gIHByaXZhdGUgcmVhZG9ubHkgdW5pcXVlRmllbGQ/OiBzdHJpbmc7XG5cbiAgcHVibGljIGNvbnN0cnVjdG9yKGRvY3VtZW50czogRmFrZURvY3VtZW50W10gPSBbXSwgdW5pcXVlRmllbGQ/OiBzdHJpbmcpIHtcbiAgICB0aGlzLmRvY3VtZW50cyA9IGRvY3VtZW50cztcbiAgICB0aGlzLnVuaXF1ZUZpZWxkID0gdW5pcXVlRmllbGQ7XG4gICAgdGhpcy5jcmVhdGVJbmRleGVzID0gc2lub24uc3R1YigpLmNhbGxzRmFrZShhc3luYyAoaW5kZXhlczogcmVhZG9ubHkgRmFrZUluZGV4RGVzY3JpcHRpb25bXSkgPT4ge1xuICAgICAgdGhpcy5pbmRleERlZmluaXRpb25zLnB1c2goLi4uc3RydWN0dXJlZENsb25lKGluZGV4ZXMpKTtcbiAgICAgIHJldHVybiBpbmRleGVzLm1hcCgoaW5kZXgsIHBvc2l0aW9uKSA9PiBpbmRleC5uYW1lID8/IGBpbmRleC0ke3Bvc2l0aW9ufWApO1xuICAgIH0pO1xuICB9XG5cbiAgcHVibGljIGFzeW5jIGluZGV4ZXMoKTogUHJvbWlzZTxGYWtlSW5kZXhEZXNjcmlwdGlvbltdPiB7XG4gICAgcmV0dXJuIHN0cnVjdHVyZWRDbG9uZSh0aGlzLmluZGV4RGVmaW5pdGlvbnMpO1xuICB9XG5cbiAgcHVibGljIGFzeW5jIGZpbmRPbmUoY3JpdGVyaWE6IEZha2VEb2N1bWVudCk6IFByb21pc2U8RmFrZURvY3VtZW50IHwgbnVsbD4ge1xuICAgIGNvbnN0IGZvdW5kID0gdGhpcy5kb2N1bWVudHMuZmluZChkb2N1bWVudCA9PiBtYXRjaGVzKGRvY3VtZW50LCBjcml0ZXJpYSkpO1xuICAgIHJldHVybiBmb3VuZCA/IHN0cnVjdHVyZWRDbG9uZShmb3VuZCkgOiBudWxsO1xuICB9XG5cbiAgcHVibGljIGFzeW5jIGxpc3QoXG4gICAgY3JpdGVyaWE6IEZha2VEb2N1bWVudCxcbiAgICBvcHRpb25zOiB7IHNvcnQ/OiBGYWtlRG9jdW1lbnQ7IGxpbWl0PzogbnVtYmVyIH0gPSB7fVxuICApOiBQcm9taXNlPEZha2VEb2N1bWVudFtdPiB7XG4gICAgY29uc3Qgc29ydGVkID0gWy4uLnRoaXMuZG9jdW1lbnRzLmZpbHRlcihkb2N1bWVudCA9PiBtYXRjaGVzKGRvY3VtZW50LCBjcml0ZXJpYSkpXS5zb3J0KChsZWZ0LCByaWdodCkgPT4ge1xuICAgICAgZm9yIChjb25zdCBbZmllbGQsIGRpcmVjdGlvbl0gb2YgT2JqZWN0LmVudHJpZXMob3B0aW9ucy5zb3J0ID8/IHt9KSkge1xuICAgICAgICBjb25zdCBsZWZ0VmFsdWUgPSBjb21wYXJhYmxlKHZhbHVlQXRQYXRoKGxlZnQsIGZpZWxkKSk7XG4gICAgICAgIGNvbnN0IHJpZ2h0VmFsdWUgPSBjb21wYXJhYmxlKHZhbHVlQXRQYXRoKHJpZ2h0LCBmaWVsZCkpO1xuICAgICAgICBpZiAobGVmdFZhbHVlID09PSByaWdodFZhbHVlKSB7XG4gICAgICAgICAgY29udGludWU7XG4gICAgICAgIH1cbiAgICAgICAgcmV0dXJuIChsZWZ0VmFsdWUgPCByaWdodFZhbHVlID8gLTEgOiAxKSAqIE51bWJlcihkaXJlY3Rpb24pO1xuICAgICAgfVxuICAgICAgcmV0dXJuIDA7XG4gICAgfSk7XG4gICAgcmV0dXJuIHN0cnVjdHVyZWRDbG9uZShzb3J0ZWQuc2xpY2UoMCwgb3B0aW9ucy5saW1pdCA/PyBJbmZpbml0eSkpO1xuICB9XG5cbiAgcHVibGljIGFzeW5jIGluc2VydE9uZShkb2N1bWVudDogRmFrZURvY3VtZW50KTogUHJvbWlzZTx7IGluc2VydGVkSWQ6IHN0cmluZyB9PiB7XG4gICAgaWYgKFxuICAgICAgdGhpcy51bmlxdWVGaWVsZCAmJlxuICAgICAgdGhpcy5kb2N1bWVudHMuc29tZShleGlzdGluZyA9PiBleGlzdGluZ1t0aGlzLnVuaXF1ZUZpZWxkXSA9PT0gZG9jdW1lbnRbdGhpcy51bmlxdWVGaWVsZF0pXG4gICAgKSB7XG4gICAgICB0aHJvdyBPYmplY3QuYXNzaWduKG5ldyBFcnJvcignZHVwbGljYXRlIGtleScpLCB7IGNvZGU6IDExMDAwIH0pO1xuICAgIH1cbiAgICB0aGlzLmRvY3VtZW50cy5wdXNoKHN0cnVjdHVyZWRDbG9uZShkb2N1bWVudCkpO1xuICAgIHJldHVybiB7IGluc2VydGVkSWQ6IFN0cmluZyh0aGlzLmRvY3VtZW50cy5sZW5ndGgpIH07XG4gIH1cblxuICBwdWJsaWMgYXN5bmMgdXBkYXRlT25lKFxuICAgIGNyaXRlcmlhOiBGYWtlRG9jdW1lbnQsXG4gICAgdXBkYXRlOiB7ICRzZXQ/OiBGYWtlRG9jdW1lbnQ7ICR1bnNldD86IEZha2VEb2N1bWVudCB9XG4gICk6IFByb21pc2U8eyBtYXRjaGVkQ291bnQ6IG51bWJlcjsgbW9kaWZpZWRDb3VudDogbnVtYmVyIH0+IHtcbiAgICBjb25zdCBkb2N1bWVudCA9IHRoaXMuZG9jdW1lbnRzLmZpbmQoY2FuZGlkYXRlID0+IG1hdGNoZXMoY2FuZGlkYXRlLCBjcml0ZXJpYSkpO1xuICAgIGlmICghZG9jdW1lbnQpIHtcbiAgICAgIHJldHVybiB7IG1hdGNoZWRDb3VudDogMCwgbW9kaWZpZWRDb3VudDogMCB9O1xuICAgIH1cbiAgICBmb3IgKGNvbnN0IFtwYXRoLCB2YWx1ZV0gb2YgT2JqZWN0LmVudHJpZXModXBkYXRlLiRzZXQgPz8ge30pKSB7XG4gICAgICBzZXRBdFBhdGgoZG9jdW1lbnQsIHBhdGgsIHZhbHVlKTtcbiAgICB9XG4gICAgZm9yIChjb25zdCBwYXRoIG9mIE9iamVjdC5rZXlzKHVwZGF0ZS4kdW5zZXQgPz8ge30pKSB7XG4gICAgICB1bnNldEF0UGF0aChkb2N1bWVudCwgcGF0aCk7XG4gICAgfVxuICAgIHJldHVybiB7IG1hdGNoZWRDb3VudDogMSwgbW9kaWZpZWRDb3VudDogMSB9O1xuICB9XG5cbiAgcHVibGljIGFzeW5jIGZpbmRPbmVBbmRVcGRhdGUoXG4gICAgY3JpdGVyaWE6IEZha2VEb2N1bWVudCxcbiAgICB1cGRhdGU6IHsgJHNldD86IEZha2VEb2N1bWVudDsgJHVuc2V0PzogRmFrZURvY3VtZW50IH1cbiAgKTogUHJvbWlzZTxGYWtlRG9jdW1lbnQgfCBudWxsPiB7XG4gICAgY29uc3QgZG9jdW1lbnQgPSB0aGlzLmRvY3VtZW50cy5maW5kKGNhbmRpZGF0ZSA9PiBtYXRjaGVzKGNhbmRpZGF0ZSwgY3JpdGVyaWEpKTtcbiAgICBpZiAoIWRvY3VtZW50KSB7XG4gICAgICByZXR1cm4gbnVsbDtcbiAgICB9XG4gICAgYXdhaXQgdGhpcy51cGRhdGVPbmUoY3JpdGVyaWEsIHVwZGF0ZSk7XG4gICAgdGhpcy5hZnRlckZpbmRPbmVBbmRVcGRhdGU/LigpO1xuICAgIHJldHVybiBzdHJ1Y3R1cmVkQ2xvbmUoZG9jdW1lbnQpO1xuICB9XG5cbiAgcHVibGljIGFzeW5jIGRlbGV0ZU9uZShjcml0ZXJpYTogRmFrZURvY3VtZW50KTogUHJvbWlzZTx7IGRlbGV0ZWRDb3VudDogbnVtYmVyIH0+IHtcbiAgICBjb25zdCBpbmRleCA9IHRoaXMuZG9jdW1lbnRzLmZpbmRJbmRleChkb2N1bWVudCA9PiBtYXRjaGVzKGRvY3VtZW50LCBjcml0ZXJpYSkpO1xuICAgIGlmIChpbmRleCA8IDApIHtcbiAgICAgIHJldHVybiB7IGRlbGV0ZWRDb3VudDogMCB9O1xuICAgIH1cbiAgICB0aGlzLmRvY3VtZW50cy5zcGxpY2UoaW5kZXgsIDEpO1xuICAgIHJldHVybiB7IGRlbGV0ZWRDb3VudDogMSB9O1xuICB9XG5cbiAgcHVibGljIGFzeW5jIGRlbGV0ZU1hbnkoY3JpdGVyaWE6IEZha2VEb2N1bWVudCk6IFByb21pc2U8eyBkZWxldGVkQ291bnQ6IG51bWJlciB9PiB7XG4gICAgY29uc3QgcmV0YWluZWQgPSB0aGlzLmRvY3VtZW50cy5maWx0ZXIoZG9jdW1lbnQgPT4gIW1hdGNoZXMoZG9jdW1lbnQsIGNyaXRlcmlhKSk7XG4gICAgY29uc3QgZGVsZXRlZENvdW50ID0gdGhpcy5kb2N1bWVudHMubGVuZ3RoIC0gcmV0YWluZWQubGVuZ3RoO1xuICAgIHRoaXMuZG9jdW1lbnRzLnNwbGljZSgwLCB0aGlzLmRvY3VtZW50cy5sZW5ndGgsIC4uLnJldGFpbmVkKTtcbiAgICByZXR1cm4geyBkZWxldGVkQ291bnQgfTtcbiAgfVxufVxuXG5jb25zdCBESUdFU1RfQSA9ICdhJy5yZXBlYXQoNjQpO1xuY29uc3QgRElHRVNUX0IgPSAnYicucmVwZWF0KDY0KTtcbmNvbnN0IE5PVyA9IG5ldyBEYXRlKCcyMDI2LTA4LTI0VDAwOjAwOjAwLjAwMFonKTtcbmNvbnN0IERFRkFVTFRfRE9DVU1FTlQgPSB7IHR5cGU6ICdvYmplY3QnIH0gYXMgY29uc3Q7XG5cbmZ1bmN0aW9uIGFydGlmYWN0SW5wdXQoZGlnZXN0Pzogc3RyaW5nLCBkb2N1bWVudD86IFRlc3RDb250cmFjdEpzb25PYmplY3QpOiBSZWNvcmRTY2hlbWFBcnRpZmFjdElucHV0IHtcbiAgY29uc3QgcmVzb2x2ZWREaWdlc3QgPSBkaWdlc3QgPz8gRElHRVNUX0E7XG4gIGNvbnN0IHJlc29sdmVkRG9jdW1lbnQgPSBkb2N1bWVudCA/PyB7IHR5cGU6ICdvYmplY3QnIH07XG4gIHJldHVybiB7XG4gICAgZGlnZXN0OiByZXNvbHZlZERpZ2VzdCxcbiAgICBkb2N1bWVudDogcmVzb2x2ZWREb2N1bWVudCxcbiAgICBjb250cmFjdEZvcm1hdDogUkVDT1JEX0NPTlRSQUNUX0ZPUk1BVF9WMSxcbiAgICBjb21wbGV0ZW5lc3M6ICdjb21wbGV0ZScsXG4gICAgYnl0ZUxlbmd0aDogQnVmZmVyLmJ5dGVMZW5ndGgoSlNPTi5zdHJpbmdpZnkocmVzb2x2ZWREb2N1bWVudCksICd1dGY4JyksXG4gIH07XG59XG5cbmZ1bmN0aW9uIGNvbW1vblJlZmVyZW5jZShyZWZlcmVuY2VLZXk6IHN0cmluZywgZGlnZXN0ID0gRElHRVNUX0EpIHtcbiAgcmV0dXJuIHtcbiAgICByZWZlcmVuY2VLZXksXG4gICAgZGlnZXN0LFxuICAgIGJyYW5kOiAnZGVmYXVsdCcsXG4gICAgcG9ydGFsOiAnZGVmYXVsdCcsXG4gICAgcmVjb3JkVHlwZTogJ2RhdGFzZXQnLFxuICAgIG9wZXJhdGlvbjogJ3N0cmljdC1hbGwnLFxuICB9IGFzIGNvbnN0O1xufVxuXG5kZXNjcmliZSgnTW9uZ29TdG9yYWdlU2VydmljZSByZWNvcmQtc2NoZW1hIHBlcnNpc3RlbmNlJywgZnVuY3Rpb24gKCkge1xuICBsZXQgc2VydmljZTogTW9uZ29TdG9yYWdlU2VydmljZTtcbiAgbGV0IGFydGlmYWN0czogRmFrZUNvbGxlY3Rpb247XG4gIGxldCByZWZlcmVuY2VzOiBGYWtlQ29sbGVjdGlvbjtcblxuICBiZWZvcmVFYWNoKGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCBsb2dnZXIgPSB7XG4gICAgICB2ZXJib3NlOiBzaW5vbi5zdHViKCksXG4gICAgICBkZWJ1Zzogc2lub24uc3R1YigpLFxuICAgICAgaW5mbzogc2lub24uc3R1YigpLFxuICAgICAgd2Fybjogc2lub24uc3R1YigpLFxuICAgICAgZXJyb3I6IHNpbm9uLnN0dWIoKSxcbiAgICAgIHRyYWNlOiBzaW5vbi5zdHViKCksXG4gICAgfTtcbiAgICBhcnRpZmFjdHMgPSBuZXcgRmFrZUNvbGxlY3Rpb24oW10sICdkaWdlc3QnKTtcbiAgICByZWZlcmVuY2VzID0gbmV3IEZha2VDb2xsZWN0aW9uKFtdLCAncmVmZXJlbmNlS2V5Jyk7XG4gICAgc2VydmljZSA9IG5ldyAocmVxdWlyZSgnLi4vLi4vc3JjL3BlcnNpc3RlbmNlL1ByaXNtYVN0b3JhZ2UnKS5QcmlzbWFTdG9yYWdlKShcbiAgICAgIHsgY29uZmlnOiB7fSwgbG9nOiBsb2dnZXIgfSxcbiAgICAgIHsgLi4uc3RvcmFnZUZpeHR1cmUoKSwgbG9nOiBsb2dnZXIgfVxuICAgICk7XG4gICAgUmVmbGVjdC5zZXQoc2VydmljZSwgJ3NjaGVtYUFydGlmYWN0UmVwb3NpdG9yeScsICgpID0+IGFydGlmYWN0cyk7XG4gICAgUmVmbGVjdC5zZXQoc2VydmljZSwgJ3NjaGVtYVJlZmVyZW5jZVJlcG9zaXRvcnknLCAoKSA9PiByZWZlcmVuY2VzKTtcbiAgICBSZWZsZWN0LnNldChzZXJ2aWNlLCAncmVjb3JkU2NoZW1hQXJ0aWZhY3RDb2wnLCBhcnRpZmFjdHMpO1xuICAgIFJlZmxlY3Quc2V0KHNlcnZpY2UsICdyZWNvcmRTY2hlbWFSZWZlcmVuY2VDb2wnLCByZWZlcmVuY2VzKTtcbiAgfSk7XG5cbiAgaXQoJ2luc2VydHMgYXJ0aWZhY3RzIG9uY2UgYW5kIHRyZWF0cyBlcXVpdmFsZW50IG9iamVjdC1rZXkgb3JkZXIgYXMgYW4gaWRlbXBvdGVudCByZXRyeScsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBjb25zdCBmaXJzdCA9IGFydGlmYWN0SW5wdXQoRElHRVNUX0EsIHsgYjogMiwgYTogMSB9KTtcbiAgICBjb25zdCByZXRyeSA9IGFydGlmYWN0SW5wdXQoRElHRVNUX0EsIHsgYTogMSwgYjogMiB9KTtcblxuICAgIGV4cGVjdCgoYXdhaXQgc2VydmljZS5wdXRSZWNvcmRTY2hlbWFBcnRpZmFjdChmaXJzdCkpLnN1Y2Nlc3MpLnRvLmVxdWFsKHRydWUpO1xuICAgIGV4cGVjdCgoYXdhaXQgc2VydmljZS5wdXRSZWNvcmRTY2hlbWFBcnRpZmFjdChyZXRyeSkpLnN1Y2Nlc3MpLnRvLmVxdWFsKHRydWUpO1xuICAgIGV4cGVjdChhcnRpZmFjdHMuZG9jdW1lbnRzKS50by5oYXZlLmxlbmd0aCgxKTtcbiAgICBleHBlY3QoYXJ0aWZhY3RzLmRvY3VtZW50c1swXS5kb2N1bWVudCkudG8uZGVlcC5lcXVhbCh7IGE6IDEsIGI6IDIgfSk7XG4gIH0pO1xuXG4gIGl0KCdyZXNvbHZlcyBjb25jdXJyZW50IGR1cGxpY2F0ZSBhcnRpZmFjdCBpbnNlcnRzIHRocm91Z2ggdGhlIHNhbWUgaW50ZWdyaXR5IGNvbXBhcmlzb24nLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgY2FuZGlkYXRlID0gYXJ0aWZhY3RJbnB1dChESUdFU1RfQSwgREVGQVVMVF9ET0NVTUVOVCk7XG5cbiAgICBjb25zdCByZXNwb25zZXMgPSBhd2FpdCBQcm9taXNlLmFsbChbXG4gICAgICBzZXJ2aWNlLnB1dFJlY29yZFNjaGVtYUFydGlmYWN0KGNhbmRpZGF0ZSksXG4gICAgICBzZXJ2aWNlLnB1dFJlY29yZFNjaGVtYUFydGlmYWN0KGNhbmRpZGF0ZSksXG4gICAgXSk7XG5cbiAgICBleHBlY3QocmVzcG9uc2VzLm1hcChyZXNwb25zZSA9PiByZXNwb25zZS5zdWNjZXNzKSkudG8uZGVlcC5lcXVhbChbdHJ1ZSwgdHJ1ZV0pO1xuICAgIGV4cGVjdChhcnRpZmFjdHMuZG9jdW1lbnRzKS50by5oYXZlLmxlbmd0aCgxKTtcbiAgfSk7XG5cbiAgaXQoJ3JlamVjdHMgYSBkaWdlc3QgY29sbGlzaW9uIHdpdGhvdXQgcmVwbGFjaW5nIGNvbnRlbnQgb3IgbGVha2luZyBpdCBpbiB0aGUgZXJyb3InLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgYXdhaXQgc2VydmljZS5wdXRSZWNvcmRTY2hlbWFBcnRpZmFjdChhcnRpZmFjdElucHV0KERJR0VTVF9BLCB7IHRpdGxlOiAnb3JpZ2luYWwnIH0pKTtcblxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS5wdXRSZWNvcmRTY2hlbWFBcnRpZmFjdChcbiAgICAgIGFydGlmYWN0SW5wdXQoRElHRVNUX0EsIHsgdGl0bGU6ICdjb25maWRlbnRpYWwgcmVwbGFjZW1lbnQnIH0pXG4gICAgKTtcblxuICAgIGV4cGVjdChyZXNwb25zZS5zdWNjZXNzKS50by5lcXVhbChmYWxzZSk7XG4gICAgZXhwZWN0KHJlc3BvbnNlLmRldGFpbHMpLnRvLmRlZXAuZXF1YWwoeyBjb2RlOiBSRUNPUkRfU0NIRU1BX1BST0JMRU1fQ09ERVMuRElHRVNUX0NPTExJU0lPTiB9KTtcbiAgICBleHBlY3QocmVzcG9uc2UubWVzc2FnZSkubm90LnRvLmluY2x1ZGUoJ2NvbmZpZGVudGlhbCByZXBsYWNlbWVudCcpO1xuICAgIGV4cGVjdChhcnRpZmFjdHMuZG9jdW1lbnRzWzBdLmRvY3VtZW50KS50by5kZWVwLmVxdWFsKHsgdGl0bGU6ICdvcmlnaW5hbCcgfSk7XG4gIH0pO1xuXG4gIGl0KCdyZWplY3RzIG1hbGZvcm1lZCBkaWdlc3QsIGJ5dGUgbGVuZ3RoLCBjeWNsZXMsIGFuZCBub24tSlNPTiB2YWx1ZXMgYmVmb3JlIHBlcnNpc3RlbmNlJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IHdyb25nTGVuZ3RoID0geyAuLi5hcnRpZmFjdElucHV0KERJR0VTVF9BLCBERUZBVUxUX0RPQ1VNRU5UKSwgYnl0ZUxlbmd0aDogMSB9O1xuICAgIGNvbnN0IGN5Y2xpYzogRmFrZURvY3VtZW50ID0ge307XG4gICAgT2JqZWN0LmRlZmluZVByb3BlcnR5KGN5Y2xpYywgJ3NlbGYnLCB7IHZhbHVlOiBjeWNsaWMsIGVudW1lcmFibGU6IHRydWUgfSk7XG4gICAgY29uc3QgaW52YWxpZElucHV0cyA9IFtcbiAgICAgIHsgLi4uYXJ0aWZhY3RJbnB1dChESUdFU1RfQSwgREVGQVVMVF9ET0NVTUVOVCksIGRpZ2VzdDogJ0FCQycgfSxcbiAgICAgIHdyb25nTGVuZ3RoLFxuICAgICAgeyAuLi5hcnRpZmFjdElucHV0KERJR0VTVF9BLCBERUZBVUxUX0RPQ1VNRU5UKSwgZG9jdW1lbnQ6IGN5Y2xpYyB9LFxuICAgICAgeyAuLi5hcnRpZmFjdElucHV0KERJR0VTVF9BLCBERUZBVUxUX0RPQ1VNRU5UKSwgZG9jdW1lbnQ6IHsgdmFsdWU6IE51bWJlci5OYU4gfSB9LFxuICAgICAgeyAuLi5hcnRpZmFjdElucHV0KERJR0VTVF9BLCBERUZBVUxUX0RPQ1VNRU5UKSwgZG9jdW1lbnQ6IHsgdmFsdWU6ICgpID0+IHVuZGVmaW5lZCB9IH0sXG4gICAgXTtcblxuICAgIGZvciAoY29uc3QgaW5wdXQgb2YgaW52YWxpZElucHV0cykge1xuICAgICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBSZWZsZWN0LmdldChzZXJ2aWNlLCAncHV0UmVjb3JkU2NoZW1hQXJ0aWZhY3QnKS5jYWxsKHNlcnZpY2UsIGlucHV0KTtcbiAgICAgIGV4cGVjdChyZXNwb25zZS5zdWNjZXNzKS50by5lcXVhbChmYWxzZSk7XG4gICAgICBleHBlY3QocmVzcG9uc2UuZGV0YWlscykudG8uZGVlcC5lcXVhbCh7IGNvZGU6IFJFQ09SRF9TQ0hFTUFfUFJPQkxFTV9DT0RFUy5JTlZBTElEX0NPTlRSQUNUIH0pO1xuICAgIH1cbiAgICBleHBlY3QoYXJ0aWZhY3RzLmRvY3VtZW50cykudG8uaGF2ZS5sZW5ndGgoMCk7XG4gIH0pO1xuXG4gIGl0KCdyZWFkcywgdG91Y2hlcywgYW5kIHJlcG9ydHMgbWlzc2luZyBhcnRpZmFjdHMgd2l0aG91dCBjaGFuZ2luZyBpbW11dGFibGUgaWRlbnRpdHkgZmllbGRzJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IGNsb2NrID0gc2lub24udXNlRmFrZVRpbWVycyh7IG5vdzogTk9XIH0pO1xuICAgIHRyeSB7XG4gICAgICBhd2FpdCBzZXJ2aWNlLnB1dFJlY29yZFNjaGVtYUFydGlmYWN0KGFydGlmYWN0SW5wdXQoRElHRVNUX0EsIERFRkFVTFRfRE9DVU1FTlQpKTtcbiAgICAgIGNvbnN0IGJlZm9yZSA9IGF3YWl0IHNlcnZpY2UuZ2V0UmVjb3JkU2NoZW1hQXJ0aWZhY3QoRElHRVNUX0EpO1xuICAgICAgY2xvY2sudGljaygxXzAwMCk7XG5cbiAgICAgIGNvbnN0IHRvdWNoID0gYXdhaXQgc2VydmljZS50b3VjaFJlY29yZFNjaGVtYUFydGlmYWN0KERJR0VTVF9BKTtcbiAgICAgIGNvbnN0IGFmdGVyID0gYXdhaXQgc2VydmljZS5nZXRSZWNvcmRTY2hlbWFBcnRpZmFjdChESUdFU1RfQSk7XG5cbiAgICAgIGV4cGVjdCh0b3VjaC5zdWNjZXNzKS50by5lcXVhbCh0cnVlKTtcbiAgICAgIGV4cGVjdChhZnRlcikudG8uZGVlcC5pbmNsdWRlKHtcbiAgICAgICAgZGlnZXN0OiBiZWZvcmU/LmRpZ2VzdCxcbiAgICAgICAgZG9jdW1lbnQ6IGJlZm9yZT8uZG9jdW1lbnQsXG4gICAgICAgIGNvbnRyYWN0Rm9ybWF0OiBiZWZvcmU/LmNvbnRyYWN0Rm9ybWF0LFxuICAgICAgICBjb21wbGV0ZW5lc3M6IGJlZm9yZT8uY29tcGxldGVuZXNzLFxuICAgICAgICBieXRlTGVuZ3RoOiBiZWZvcmU/LmJ5dGVMZW5ndGgsXG4gICAgICAgIGNyZWF0ZWRBdDogYmVmb3JlPy5jcmVhdGVkQXQsXG4gICAgICAgIHVwZGF0ZWRBdDogYmVmb3JlPy51cGRhdGVkQXQsXG4gICAgICB9KTtcbiAgICAgIGV4cGVjdChhZnRlcj8ubGFzdEFjY2Vzc2VkQXQ/LnRvSVNPU3RyaW5nKCkpLnRvLmVxdWFsKCcyMDI2LTA4LTI0VDAwOjAwOjAxLjAwMFonKTtcbiAgICAgIGV4cGVjdChhd2FpdCBzZXJ2aWNlLmdldFJlY29yZFNjaGVtYUFydGlmYWN0KERJR0VTVF9CKSkudG8uZXF1YWwobnVsbCk7XG4gICAgICBleHBlY3QoKGF3YWl0IHNlcnZpY2UudG91Y2hSZWNvcmRTY2hlbWFBcnRpZmFjdChESUdFU1RfQikpLnN1Y2Nlc3MpLnRvLmVxdWFsKGZhbHNlKTtcbiAgICB9IGZpbmFsbHkge1xuICAgICAgY2xvY2sucmVzdG9yZSgpO1xuICAgIH1cbiAgfSk7XG5cbiAgaXQoJ2xpc3RzIHJlZGFjdGVkIGFydGlmYWN0IG1ldGFkYXRhIGluIHN0YWJsZSBib3VuZGVkIGRpZ2VzdCBwYWdlcycsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBhd2FpdCBzZXJ2aWNlLnB1dFJlY29yZFNjaGVtYUFydGlmYWN0KGFydGlmYWN0SW5wdXQoRElHRVNUX0IsIHsgdGl0bGU6ICdwcml2YXRlLWInIH0pKTtcbiAgICBhd2FpdCBzZXJ2aWNlLnB1dFJlY29yZFNjaGVtYUFydGlmYWN0KGFydGlmYWN0SW5wdXQoRElHRVNUX0EsIHsgdGl0bGU6ICdwcml2YXRlLWEnIH0pKTtcbiAgICBhcnRpZmFjdHMuZG9jdW1lbnRzLmZpbmQoZG9jdW1lbnQgPT4gZG9jdW1lbnQuZGlnZXN0ID09PSBESUdFU1RfQSkhLmNyZWF0ZWRBdCA9IG5ldyBEYXRlKFxuICAgICAgJzIwMjYtMDEtMDFUMDA6MDA6MDAuMDAwWidcbiAgICApO1xuICAgIGFydGlmYWN0cy5kb2N1bWVudHMuZmluZChkb2N1bWVudCA9PiBkb2N1bWVudC5kaWdlc3QgPT09IERJR0VTVF9CKSEuY3JlYXRlZEF0ID0gbmV3IERhdGUoXG4gICAgICAnMjAyNi0wMi0wMVQwMDowMDowMC4wMDBaJ1xuICAgICk7XG5cbiAgICBjb25zdCBmaXJzdCA9IGF3YWl0IHNlcnZpY2UubGlzdFJlY29yZFNjaGVtYUFydGlmYWN0cyh7IGxpbWl0OiAxIH0pO1xuICAgIGNvbnN0IHJlcGVhdGVkID0gYXdhaXQgc2VydmljZS5saXN0UmVjb3JkU2NoZW1hQXJ0aWZhY3RzKHsgbGltaXQ6IDEgfSk7XG4gICAgY29uc3Qgc2Vjb25kID0gYXdhaXQgc2VydmljZS5saXN0UmVjb3JkU2NoZW1hQXJ0aWZhY3RzKHsgYWZ0ZXJEaWdlc3Q6IERJR0VTVF9BLCBsaW1pdDogMSB9KTtcblxuICAgIGNvbnN0IGV4cGVjdGVkRmlyc3Q6IFJlY29yZFNjaGVtYUFydGlmYWN0U3VtbWFyeVtdID0gW1xuICAgICAgeyBkaWdlc3Q6IERJR0VTVF9BLCBjcmVhdGVkQXQ6IG5ldyBEYXRlKCcyMDI2LTAxLTAxVDAwOjAwOjAwLjAwMFonKSB9LFxuICAgIF07XG4gICAgY29uc3QgZXhwZWN0ZWRTZWNvbmQ6IFJlY29yZFNjaGVtYUFydGlmYWN0U3VtbWFyeVtdID0gW1xuICAgICAgeyBkaWdlc3Q6IERJR0VTVF9CLCBjcmVhdGVkQXQ6IG5ldyBEYXRlKCcyMDI2LTAyLTAxVDAwOjAwOjAwLjAwMFonKSB9LFxuICAgIF07XG4gICAgZXhwZWN0KGZpcnN0KS50by5kZWVwLmVxdWFsKGV4cGVjdGVkRmlyc3QpO1xuICAgIGV4cGVjdChyZXBlYXRlZCkudG8uZGVlcC5lcXVhbChmaXJzdCk7XG4gICAgZXhwZWN0KHNlY29uZCkudG8uZGVlcC5lcXVhbChleHBlY3RlZFNlY29uZCk7XG4gICAgZXhwZWN0KEpTT04uc3RyaW5naWZ5KFsuLi5maXJzdCwgLi4uc2Vjb25kXSkpLm5vdC50by5pbmNsdWRlKCdwcml2YXRlLWEnKTtcbiAgICBleHBlY3QoSlNPTi5zdHJpbmdpZnkoWy4uLmZpcnN0LCAuLi5zZWNvbmRdKSkubm90LnRvLmluY2x1ZGUoJ3ByaXZhdGUtYicpO1xuICAgIGV4cGVjdChmaXJzdFswXSkubm90LnRvLmhhdmUucHJvcGVydHkoJ2RvY3VtZW50Jyk7XG5cbiAgICBmb3IgKGNvbnN0IGxpbWl0IG9mIFswLCBSRUNPUkRfU0NIRU1BX1JFRkVSRU5DRV9RVUVSWV9MSU1JVF9NQVggKyAxXSkge1xuICAgICAgbGV0IGVycm9yOiB1bmtub3duO1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgc2VydmljZS5saXN0UmVjb3JkU2NoZW1hQXJ0aWZhY3RzKHsgbGltaXQgfSk7XG4gICAgICB9IGNhdGNoIChjYXVnaHQpIHtcbiAgICAgICAgZXJyb3IgPSBjYXVnaHQ7XG4gICAgICB9XG4gICAgICBleHBlY3QoZXJyb3IpLnRvLmJlLmluc3RhbmNlT2YoRXJyb3IpO1xuICAgIH1cbiAgfSk7XG5cbiAgaXQoJ3BlcnNpc3RzIGFsbCB2YWxpZCByZWZlcmVuY2UgdmFyaWFudHMgYW5kIG9ubHkgdGhlaXIgYWxsb3dsaXN0ZWQgc2VtYW50aWMgZmllbGRzJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGF3YWl0IHNlcnZpY2UucHV0UmVjb3JkU2NoZW1hQXJ0aWZhY3QoYXJ0aWZhY3RJbnB1dChESUdFU1RfQSwgREVGQVVMVF9ET0NVTUVOVCkpO1xuICAgIGNvbnN0IGlucHV0czogQXJyYXk8UmVjb3JkU2NoZW1hUmVmZXJlbmNlSW5wdXQgJiB7IHVzZXJJZD86IHN0cmluZyB9PiA9IFtcbiAgICAgIHtcbiAgICAgICAgLi4uY29tbW9uUmVmZXJlbmNlKCdncmFudC1jcmVhdGUnKSxcbiAgICAgICAga2luZDogJ2dyYW50JyxcbiAgICAgICAgc2NoZW1hS2luZDogJ2NyZWF0ZScsXG4gICAgICAgIHVzZXJJZDogJ211c3Qtbm90LXBlcnNpc3QnLFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgLi4uY29tbW9uUmVmZXJlbmNlKCdncmFudC11cGRhdGUnKSxcbiAgICAgICAga2luZDogJ2dyYW50JyxcbiAgICAgICAgc2NoZW1hS2luZDogJ3VwZGF0ZScsXG4gICAgICAgIG9pZDogJ3JlY29yZC0xJyxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIC4uLmNvbW1vblJlZmVyZW5jZSgnc2F2ZS11cGRhdGUnKSxcbiAgICAgICAga2luZDogJ3NhdmUnLFxuICAgICAgICBzY2hlbWFLaW5kOiAndXBkYXRlJyxcbiAgICAgICAgb2lkOiAncmVjb3JkLTEnLFxuICAgICAgfSxcbiAgICAgIHtcbiAgICAgICAgLi4uY29tbW9uUmVmZXJlbmNlKCdwaW4tY3JlYXRlJyksXG4gICAgICAgIGtpbmQ6ICdwaW4nLFxuICAgICAgICBzY2hlbWFLaW5kOiAnY3JlYXRlJyxcbiAgICAgICAgb3duZXI6ICdpbnRlZ3JhdGlvbicsXG4gICAgICAgIHB1cnBvc2U6ICdLZWVwIHRoZSBpbnRlZ3JhdGlvbiBjb250cmFjdCcsXG4gICAgICAgIGV4cGlyZXNBdDogbmV3IERhdGUoJzIwMjctMDEtMDFUMDA6MDA6MDAuMDAwWicpLFxuICAgICAgfSxcbiAgICBdO1xuXG4gICAgZm9yIChjb25zdCBpbnB1dCBvZiBpbnB1dHMpIHtcbiAgICAgIGV4cGVjdCgoYXdhaXQgc2VydmljZS5wdXRSZWNvcmRTY2hlbWFSZWZlcmVuY2UoaW5wdXQpKS5zdWNjZXNzKS50by5lcXVhbCh0cnVlKTtcbiAgICB9XG5cbiAgICBleHBlY3QocmVmZXJlbmNlcy5kb2N1bWVudHMubWFwKHJlZmVyZW5jZSA9PiByZWZlcmVuY2Uua2luZCkpLnRvLmRlZXAuZXF1YWwoWydncmFudCcsICdncmFudCcsICdzYXZlJywgJ3BpbiddKTtcbiAgICBleHBlY3QocmVmZXJlbmNlcy5kb2N1bWVudHNbMF0pLm5vdC50by5oYXZlLnByb3BlcnR5KCd1c2VySWQnKTtcbiAgICBleHBlY3QocmVmZXJlbmNlcy5kb2N1bWVudHNbMF0pLm5vdC50by5oYXZlLnByb3BlcnR5KCdvaWQnKTtcbiAgICBleHBlY3QocmVmZXJlbmNlcy5kb2N1bWVudHNbMV0pLnRvLmluY2x1ZGUoeyBvaWQ6ICdyZWNvcmQtMScgfSk7XG4gICAgZXhwZWN0KHJlZmVyZW5jZXMuZG9jdW1lbnRzWzNdKS50by5pbmNsdWRlKHtcbiAgICAgIG93bmVyOiAnaW50ZWdyYXRpb24nLFxuICAgICAgcHVycG9zZTogJ0tlZXAgdGhlIGludGVncmF0aW9uIGNvbnRyYWN0JyxcbiAgICB9KTtcbiAgfSk7XG5cbiAgaXQoJ3JlamVjdHMgZXZlcnkgaW52YWxpZCByZWZlcmVuY2Uta2luZCBjb21iaW5hdGlvbiBiZWZvcmUgcGVyc2lzdGVuY2UnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgYXdhaXQgc2VydmljZS5wdXRSZWNvcmRTY2hlbWFBcnRpZmFjdChhcnRpZmFjdElucHV0KERJR0VTVF9BLCBERUZBVUxUX0RPQ1VNRU5UKSk7XG4gICAgY29uc3QgaW52YWxpZCA9IFtcbiAgICAgIHsgLi4uY29tbW9uUmVmZXJlbmNlKCdiYWQtY3JlYXRlJyksIGtpbmQ6ICdncmFudCcsIHNjaGVtYUtpbmQ6ICdjcmVhdGUnLCBvaWQ6ICdyZWNvcmQtMScgfSxcbiAgICAgIHsgLi4uY29tbW9uUmVmZXJlbmNlKCdiYWQtdXBkYXRlJyksIGtpbmQ6ICdncmFudCcsIHNjaGVtYUtpbmQ6ICd1cGRhdGUnIH0sXG4gICAgICB7IC4uLmNvbW1vblJlZmVyZW5jZSgnYmFkLXNhdmUnKSwga2luZDogJ3NhdmUnLCBzY2hlbWFLaW5kOiAnY3JlYXRlJyB9LFxuICAgICAge1xuICAgICAgICAuLi5jb21tb25SZWZlcmVuY2UoJ2JhZC1waW4nKSxcbiAgICAgICAga2luZDogJ3BpbicsXG4gICAgICAgIHNjaGVtYUtpbmQ6ICdjcmVhdGUnLFxuICAgICAgICBvd25lcjogJ2ludGVncmF0aW9uJyxcbiAgICAgIH0sXG4gICAgICB7XG4gICAgICAgIC4uLmNvbW1vblJlZmVyZW5jZSgnYmFkLWdyYW50LW93bmVyJyksXG4gICAgICAgIGtpbmQ6ICdncmFudCcsXG4gICAgICAgIHNjaGVtYUtpbmQ6ICdjcmVhdGUnLFxuICAgICAgICBvd25lcjogJ2ludGVncmF0aW9uJyxcbiAgICAgIH0sXG4gICAgICB7IC4uLmNvbW1vblJlZmVyZW5jZSgnIGJhZC1rZXknKSwga2luZDogJ2dyYW50Jywgc2NoZW1hS2luZDogJ2NyZWF0ZScgfSxcbiAgICBdO1xuXG4gICAgZm9yIChjb25zdCBpbnB1dCBvZiBpbnZhbGlkKSB7XG4gICAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IFJlZmxlY3QuZ2V0KHNlcnZpY2UsICdwdXRSZWNvcmRTY2hlbWFSZWZlcmVuY2UnKS5jYWxsKHNlcnZpY2UsIGlucHV0KTtcbiAgICAgIGV4cGVjdChyZXNwb25zZS5zdWNjZXNzKS50by5lcXVhbChmYWxzZSk7XG4gICAgICBleHBlY3QocmVzcG9uc2UuZGV0YWlscykudG8uZGVlcC5lcXVhbCh7IGNvZGU6IFJFQ09SRF9TQ0hFTUFfU1RPUkFHRV9DT0RFUy5JTlZBTElEX1JFRkVSRU5DRSB9KTtcbiAgICB9XG4gICAgZXhwZWN0KHJlZmVyZW5jZXMuZG9jdW1lbnRzKS50by5oYXZlLmxlbmd0aCgwKTtcbiAgfSk7XG5cbiAgaXQoJ3VwZGF0ZXMgb25seSB1cGRhdGVkQXQgZm9yIGFuIGlkZW1wb3RlbnQgcmVmZXJlbmNlIHJldHJ5IGFuZCByZWplY3RzIGtleSBjb2xsaXNpb25zJywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IGNsb2NrID0gc2lub24udXNlRmFrZVRpbWVycyh7IG5vdzogTk9XIH0pO1xuICAgIHRyeSB7XG4gICAgICBhd2FpdCBzZXJ2aWNlLnB1dFJlY29yZFNjaGVtYUFydGlmYWN0KGFydGlmYWN0SW5wdXQoRElHRVNUX0EsIERFRkFVTFRfRE9DVU1FTlQpKTtcbiAgICAgIGNvbnN0IHBpbjogUmVjb3JkU2NoZW1hUmVmZXJlbmNlSW5wdXQgPSB7XG4gICAgICAgIC4uLmNvbW1vblJlZmVyZW5jZSgnc3RhYmxlLXBpbicpLFxuICAgICAgICBraW5kOiAncGluJyxcbiAgICAgICAgc2NoZW1hS2luZDogJ2NyZWF0ZScsXG4gICAgICAgIG93bmVyOiAnaW50ZWdyYXRpb24nLFxuICAgICAgICBwdXJwb3NlOiAnU3RhYmxlIHB1cnBvc2UnLFxuICAgICAgfTtcbiAgICAgIGF3YWl0IHNlcnZpY2UucHV0UmVjb3JkU2NoZW1hUmVmZXJlbmNlKHBpbik7XG4gICAgICBjb25zdCBjcmVhdGVkQXQgPSByZWZlcmVuY2VzLmRvY3VtZW50c1swXS5jcmVhdGVkQXQ7XG4gICAgICBjbG9jay50aWNrKDFfMDAwKTtcblxuICAgICAgZXhwZWN0KChhd2FpdCBzZXJ2aWNlLnB1dFJlY29yZFNjaGVtYVJlZmVyZW5jZShwaW4pKS5zdWNjZXNzKS50by5lcXVhbCh0cnVlKTtcbiAgICAgIGV4cGVjdChyZWZlcmVuY2VzLmRvY3VtZW50cykudG8uaGF2ZS5sZW5ndGgoMSk7XG4gICAgICBleHBlY3QocmVmZXJlbmNlcy5kb2N1bWVudHNbMF0uY3JlYXRlZEF0KS50by5kZWVwLmVxdWFsKGNyZWF0ZWRBdCk7XG4gICAgICBleHBlY3QoKHJlZmVyZW5jZXMuZG9jdW1lbnRzWzBdLnVwZGF0ZWRBdCBhcyBEYXRlKS50b0lTT1N0cmluZygpKS50by5lcXVhbCgnMjAyNi0wOC0yNFQwMDowMDowMS4wMDBaJyk7XG5cbiAgICAgIGNvbnN0IGNvbGxpc2lvbiA9IGF3YWl0IHNlcnZpY2UucHV0UmVjb3JkU2NoZW1hUmVmZXJlbmNlKHtcbiAgICAgICAgLi4ucGluLFxuICAgICAgICBwdXJwb3NlOiAnRGlmZmVyZW50IHB1cnBvc2UnLFxuICAgICAgfSk7XG4gICAgICBleHBlY3QoY29sbGlzaW9uLnN1Y2Nlc3MpLnRvLmVxdWFsKGZhbHNlKTtcbiAgICAgIGV4cGVjdChjb2xsaXNpb24uZGV0YWlscykudG8uZGVlcC5lcXVhbCh7XG4gICAgICAgIGNvZGU6IFJFQ09SRF9TQ0hFTUFfU1RPUkFHRV9DT0RFUy5SRUZFUkVOQ0VfS0VZX0NPTExJU0lPTixcbiAgICAgIH0pO1xuICAgICAgZXhwZWN0KHJlZmVyZW5jZXMuZG9jdW1lbnRzWzBdLnB1cnBvc2UpLnRvLmVxdWFsKCdTdGFibGUgcHVycG9zZScpO1xuICAgIH0gZmluYWxseSB7XG4gICAgICBjbG9jay5yZXN0b3JlKCk7XG4gICAgfVxuICB9KTtcblxuICBpdCgncmVmdXNlcyBvcnBoYW4gcmVmZXJlbmNlcyB3aGVuIHRoZSB0YXJnZXQgYXJ0aWZhY3QgaXMgYWJzZW50JywgYXN5bmMgZnVuY3Rpb24gKCkge1xuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgc2VydmljZS5wdXRSZWNvcmRTY2hlbWFSZWZlcmVuY2Uoe1xuICAgICAgLi4uY29tbW9uUmVmZXJlbmNlKCdtaXNzaW5nLWFydGlmYWN0JyksXG4gICAgICBraW5kOiAnZ3JhbnQnLFxuICAgICAgc2NoZW1hS2luZDogJ2NyZWF0ZScsXG4gICAgfSk7XG5cbiAgICBleHBlY3QocmVzcG9uc2Uuc3VjY2VzcykudG8uZXF1YWwoZmFsc2UpO1xuICAgIGV4cGVjdChyZXNwb25zZS5kZXRhaWxzKS50by5kZWVwLmVxdWFsKHsgY29kZTogUkVDT1JEX1NDSEVNQV9TVE9SQUdFX0NPREVTLkFSVElGQUNUX05PVF9GT1VORCB9KTtcbiAgICBleHBlY3QocmVmZXJlbmNlcy5kb2N1bWVudHMpLnRvLmhhdmUubGVuZ3RoKDApO1xuICB9KTtcblxuICBpdCgnbGlzdHMgYm91bmRlZCBmaWx0ZXJlZCByZWZlcmVuY2VzIHdpdGhvdXQgY3Jvc3MtZGlnZXN0IG9yIGV4cGlyZWQtcGluIHJlc3VsdHMnLCBhc3luYyBmdW5jdGlvbiAoKSB7XG4gICAgY29uc3QgY2xvY2sgPSBzaW5vbi51c2VGYWtlVGltZXJzKHsgbm93OiBOT1cgfSk7XG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IHNlcnZpY2UucHV0UmVjb3JkU2NoZW1hQXJ0aWZhY3QoYXJ0aWZhY3RJbnB1dChESUdFU1RfQSwgREVGQVVMVF9ET0NVTUVOVCkpO1xuICAgICAgYXdhaXQgc2VydmljZS5wdXRSZWNvcmRTY2hlbWFBcnRpZmFjdChhcnRpZmFjdElucHV0KERJR0VTVF9CLCBERUZBVUxUX0RPQ1VNRU5UKSk7XG4gICAgICBjb25zdCB2YWx1ZXM6IFJlY29yZFNjaGVtYVJlZmVyZW5jZUlucHV0W10gPSBbXG4gICAgICAgIHsgLi4uY29tbW9uUmVmZXJlbmNlKCdncmFudC1hJyksIGtpbmQ6ICdncmFudCcsIHNjaGVtYUtpbmQ6ICdjcmVhdGUnIH0sXG4gICAgICAgIHsgLi4uY29tbW9uUmVmZXJlbmNlKCdzYXZlLWEnKSwga2luZDogJ3NhdmUnLCBzY2hlbWFLaW5kOiAndXBkYXRlJywgb2lkOiAncmVjb3JkLWEnIH0sXG4gICAgICAgIHsgLi4uY29tbW9uUmVmZXJlbmNlKCdncmFudC1iJywgRElHRVNUX0IpLCBraW5kOiAnZ3JhbnQnLCBzY2hlbWFLaW5kOiAnY3JlYXRlJyB9LFxuICAgICAgICB7XG4gICAgICAgICAgLi4uY29tbW9uUmVmZXJlbmNlKCdleHBpcmVkLXBpbicpLFxuICAgICAgICAgIGtpbmQ6ICdwaW4nLFxuICAgICAgICAgIHNjaGVtYUtpbmQ6ICdjcmVhdGUnLFxuICAgICAgICAgIG93bmVyOiAnaW50ZWdyYXRpb24nLFxuICAgICAgICAgIHB1cnBvc2U6ICdFeHBpcmVkJyxcbiAgICAgICAgICBleHBpcmVzQXQ6IG5ldyBEYXRlKCcyMDI2LTAxLTAxVDAwOjAwOjAwLjAwMFonKSxcbiAgICAgICAgfSxcbiAgICAgIF07XG4gICAgICBmb3IgKGNvbnN0IHZhbHVlIG9mIHZhbHVlcykge1xuICAgICAgICBhd2FpdCBzZXJ2aWNlLnB1dFJlY29yZFNjaGVtYVJlZmVyZW5jZSh2YWx1ZSk7XG4gICAgICB9XG5cbiAgICAgIGNvbnN0IGxpdmUgPSBhd2FpdCBzZXJ2aWNlLmxpc3RSZWNvcmRTY2hlbWFSZWZlcmVuY2VzKHsgZGlnZXN0OiBESUdFU1RfQSwgbGltaXQ6IDEwIH0pO1xuICAgICAgZXhwZWN0KGxpdmUubWFwKHJlZmVyZW5jZSA9PiByZWZlcmVuY2UucmVmZXJlbmNlS2V5KSkudG8uZGVlcC5lcXVhbChbJ2dyYW50LWEnLCAnc2F2ZS1hJ10pO1xuICAgICAgY29uc3Qgd2l0aEV4cGlyZWQgPSBhd2FpdCBzZXJ2aWNlLmxpc3RSZWNvcmRTY2hlbWFSZWZlcmVuY2VzKHtcbiAgICAgICAgZGlnZXN0OiBESUdFU1RfQSxcbiAgICAgICAgaW5jbHVkZUV4cGlyZWRQaW5zOiB0cnVlLFxuICAgICAgICBsaW1pdDogMTAsXG4gICAgICB9KTtcbiAgICAgIGV4cGVjdCh3aXRoRXhwaXJlZC5tYXAocmVmZXJlbmNlID0+IHJlZmVyZW5jZS5yZWZlcmVuY2VLZXkpKS50by5kZWVwLmVxdWFsKFsnZXhwaXJlZC1waW4nLCAnZ3JhbnQtYScsICdzYXZlLWEnXSk7XG5cbiAgICAgIGxldCBsaW1pdEVycm9yOiB1bmtub3duO1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgc2VydmljZS5saXN0UmVjb3JkU2NoZW1hUmVmZXJlbmNlcyh7XG4gICAgICAgICAgbGltaXQ6IFJFQ09SRF9TQ0hFTUFfUkVGRVJFTkNFX1FVRVJZX0xJTUlUX01BWCArIDEsXG4gICAgICAgIH0pO1xuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgbGltaXRFcnJvciA9IGVycm9yO1xuICAgICAgfVxuICAgICAgZXhwZWN0KGxpbWl0RXJyb3IpLnRvLmJlLmluc3RhbmNlT2YoRXJyb3IpO1xuICAgIH0gZmluYWxseSB7XG4gICAgICBjbG9jay5yZXN0b3JlKCk7XG4gICAgfVxuICB9KTtcblxuICBpdCgnbGlzdHMgYSBib3VuZGVkIHJlZmVyZW5jZSBwYWdlIHN0cmljdGx5IGFmdGVyIGFuIGV4Y2x1c2l2ZSByZWZlcmVuY2Uta2V5IGN1cnNvcicsIGFzeW5jIGZ1bmN0aW9uICgpIHtcbiAgICBhd2FpdCBzZXJ2aWNlLnB1dFJlY29yZFNjaGVtYUFydGlmYWN0KGFydGlmYWN0SW5wdXQoRElHRVNUX0EsIERFRkFVTFRfRE9DVU1FTlQpKTtcbiAgICBmb3IgKGNvbnN0IHJlZmVyZW5jZUtleSBvZiBbJ2dyYW50LWInLCAnZ3JhbnQtYScsICdncmFudC1jJ10pIHtcbiAgICAgIGF3YWl0IHNlcnZpY2UucHV0UmVjb3JkU2NoZW1hUmVmZXJlbmNlKHtcbiAgICAgICAgLi4uY29tbW9uUmVmZXJlbmNlKHJlZmVyZW5jZUtleSksXG4gICAgICAgIGtpbmQ6ICdncmFudCcsXG4gICAgICAgIHNjaGVtYUtpbmQ6ICdjcmVhdGUnLFxuICAgICAgfSk7XG4gICAgfVxuICAgIGNvbnN0IHF1ZXJ5ID0ge1xuICAgICAgZGlnZXN0OiBESUdFU1RfQSxcbiAgICAgIGtpbmQ6ICdncmFudCcgYXMgY29uc3QsXG4gICAgICBicmFuZDogJ2RlZmF1bHQnLFxuICAgICAgcG9ydGFsOiAnZGVmYXVsdCcsXG4gICAgICBhZnRlclJlZmVyZW5jZUtleTogJ2dyYW50LWInLFxuICAgICAgbGltaXQ6IDEsXG4gICAgfTtcblxuICAgIGNvbnN0IHBhZ2UgPSBhd2FpdCBzZXJ2aWNlLmxpc3RSZWNvcmRTY2hlbWFSZWZlcmVuY2VzKHF1ZXJ5KTtcblxuICAgIGV4cGVjdChwYWdlLm1hcChyZWZlcmVuY2UgPT4gcmVmZXJlbmNlLnJlZmVyZW5jZUtleSkpLnRvLmRlZXAuZXF1YWwoWydncmFudC1jJ10pO1xuICB9KTtcbn0pO1xuIl19