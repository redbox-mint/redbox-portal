import assert from 'node:assert/strict';
import { encodeAttachment } from '../../src/persistence/storage/attachmentPhysical';
let expect: Chai.ExpectStatic;
import { AttachmentMetadataWLDef } from '../../src/waterline-models/AttachmentMetadata';

type WaterlineDef = {
  attributes?: Record<string, { allowNull?: boolean }>;
  beforeCreate?: (record: Record<string, unknown>, cb: (err?: Error) => void) => void;
  beforeUpdate?: (record: Record<string, unknown>, cb: (err?: Error) => void) => void;
};

function runHook(
  def: WaterlineDef,
  hook: 'beforeCreate' | 'beforeUpdate',
  record: Record<string, unknown>
): { record: Record<string, unknown>; error?: Error } {
  let error: Error | undefined;
  def[hook]!(record, caught => {
    error = caught;
  });
  return { record, error };
}

describe('AttachmentMetadata waterline model', function () {
  before(async function () {
    const chai = await import('chai');
    expect = chai.expect;
  });

  function valid() {
    return {
      oid: ' oid-1 ',
      fileId: ' file-1 ',
      storageKey: ' oid-1/file-1 ',
    };
  }

  it('allows null for optional attachment coordination metadata', function () {
    const nullableFields = [
      'attachmentId',
      'generation',
      'mutationFileId',
      'coordinationToken',
      'lastAttemptAt',
      'coordinationLeaseExpiresAt',
      'lastSafeErrorCode',
    ];

    for (const field of nullableFields) {
      expect(AttachmentMetadataWLDef.attributes?.[field]?.allowNull, field).to.equal(true);
    }
  });

  it('normalizes journal metadata and access counters on create', function () {
    const result = runHook(AttachmentMetadataWLDef, 'beforeCreate', {
      ...valid(),
      accessCount: 'not-a-number',
      isJournal: 1,
      attachmentId: ' attachment-1 ',
      operation: ' add ',
      mutationState: ' pending ',
      generation: ` ${'g'.repeat(140)} `,
      mutationFileId: ' file-new ',
    });

    expect(result.error).to.be.undefined;
    expect(result.record).to.include({
      oid: 'oid-1',
      fileId: 'file-1',
      storageKey: 'oid-1/file-1',
      isJournal: false,
      attachmentId: 'attachment-1',
      operation: 'add',
      mutationState: 'pending',
      mutationFileId: 'file-new',
    });
    expect(String(result.record.generation)).to.have.length(128);
  });

  it('normalizes valid partial updates and clears invalid optional values', function () {
    const result = runHook(AttachmentMetadataWLDef, 'beforeUpdate', {
      accessCount: Infinity,
      isJournal: true,
      attachmentId: '   ',
      operation: '',
      mutationState: '',
      generation: '   ',
      mutationFileId: '   ',
    });

    expect(result.error).to.be.undefined;
    expect(result.record).to.include({
      accessCount: 0,
      isJournal: true,
      attachmentId: undefined,
      operation: undefined,
      mutationState: undefined,
      generation: undefined,
      mutationFileId: undefined,
    });
  });

  it('rejects invalid journal identifiers and states', function () {
    expect(
      runHook(AttachmentMetadataWLDef, 'beforeCreate', {
        ...valid(),
        attachmentId: 'bad id',
      }).error?.message
    ).to.match(/attachmentId must be a bounded identifier/);
    expect(
      runHook(AttachmentMetadataWLDef, 'beforeUpdate', {
        operation: 'replace',
      }).error?.message
    ).to.match(/operation is invalid/);
    expect(
      runHook(AttachmentMetadataWLDef, 'beforeCreate', {
        ...valid(),
        mutationState: 'running',
      }).error?.message
    ).to.match(/mutationState is invalid/);
  });

  it('enforces required physical identity on create and update', function () {
    expect(
      runHook(AttachmentMetadataWLDef, 'beforeCreate', {
        fileId: 'file-1',
        storageKey: 'key-1',
      }).error?.message
    ).to.match(/oid is required/);
    expect(
      runHook(AttachmentMetadataWLDef, 'beforeUpdate', {
        storageKey: '   ',
      }).error?.message
    ).to.match(/storageKey is required/);
  });
});

describe('Managed attachment metadata encoding', () => {
  const identity = { oid: ' oid-1 ', fileId: ' file-1 ', storageKey: ' oid-1/file-1 ' };

  for (const field of Object.keys(identity)) {
    it(`requires ${field} on create and rejects clearing it in a patch`, () => {
      for (const value of [undefined, null, '  ']) {
        assert.throws(() => encodeAttachment({ ...identity, [field]: value }, false), { code: 'storage-validation' });
      }
      for (const value of [null, '  ']) {
        assert.throws(() => encodeAttachment({ [field]: value }, true), { code: 'storage-validation' });
      }
      assert.equal(encodeAttachment({ [field]: ' changed ' }, true)[field], 'changed');
    });
  }

  it('matches the create hook for journal, coordination and retry metadata without mutating input', () => {
    const input = {
      ...identity,
      accessCount: '7',
      isJournal: true,
      attachmentId: ' doc_1 ',
      operation: ' finalize ',
      mutationState: ' cleanup-checking ',
      generation: ` ${'g'.repeat(140)} `,
      mutationFileId: ' staged-1 ',
      coordinationToken: ' claim_1 ',
      attemptCount: '3.9',
      lastAttemptAt: '2026-03-01T11:00:00+10:00',
      coordinationLeaseExpiresAt: new Date('2026-03-01T01:05:00Z'),
      lastSafeErrorCode: ` ${'e'.repeat(140)} `,
    };
    const original = structuredClone(input);
    const legacy = runHook(AttachmentMetadataWLDef, 'beforeCreate', structuredClone(input));
    assert.ifError(legacy.error);
    const encoded = encodeAttachment(input, false);
    assert.deepEqual(input, original);
    const normalized = Object.fromEntries(Object.keys(input).map(key => [key, encoded[key]]));
    assert.deepEqual(normalized, legacy.record);
    assert.deepEqual(normalized, {
      oid: 'oid-1', fileId: 'file-1', storageKey: 'oid-1/file-1', accessCount: 7, isJournal: true,
      attachmentId: 'doc_1', operation: 'finalize', mutationState: 'cleanup-checking',
      generation: 'g'.repeat(128), mutationFileId: 'staged-1', coordinationToken: 'claim_1', attemptCount: 3,
      lastAttemptAt: '2026-03-01T01:00:00.000Z', coordinationLeaseExpiresAt: '2026-03-01T01:05:00.000Z',
      lastSafeErrorCode: 'e'.repeat(128),
    });
  });

  it('omits blank journal fields and invalid dates on partial writes and preserves explicit nullable clears', () => {
    const patch = encodeAttachment({
      accessCount: Infinity, isJournal: 1, attemptCount: -1,
      attachmentId: ' ', operation: '', mutationState: ' ', generation: '', mutationFileId: ' ',
      coordinationToken: ' ', lastAttemptAt: 'invalid', coordinationLeaseExpiresAt: 'invalid', lastSafeErrorCode: '',
    }, true);
    assert.equal(typeof patch.updatedAt, 'string');
    assert.deepEqual(patch, { updatedAt: patch.updatedAt, accessCount: 0, isJournal: false, attemptCount: 0 });
    const clears = { coordinationToken: null, coordinationLeaseExpiresAt: null, lastAttemptAt: null, attachmentId: null };
    const cleared = encodeAttachment(clears, true);
    assert.deepEqual(cleared, { ...clears, updatedAt: cleared.updatedAt });
    assert.equal(encodeAttachment({ attemptCount: Infinity }, true).attemptCount, 0);
  });

  for (const patch of [false, true]) {
    it(`rejects invalid identifiers, operations and states on ${patch ? 'update' : 'create'}`, () => {
      for (const invalid of [
        { attachmentId: 'bad id' }, { attachmentId: 'a'.repeat(129) },
        { coordinationToken: '-invalid' }, { coordinationToken: 't'.repeat(129) },
        { operation: 'replace' }, { mutationState: 'running' },
      ]) {
        const values = { ...(patch ? {} : identity), ...invalid };
        const legacy = runHook(AttachmentMetadataWLDef, patch ? 'beforeUpdate' : 'beforeCreate', { ...values });
        assert.ok(legacy.error);
        assert.throws(() => encodeAttachment(values, patch), { code: 'storage-validation' });
      }
    });
  }
});
