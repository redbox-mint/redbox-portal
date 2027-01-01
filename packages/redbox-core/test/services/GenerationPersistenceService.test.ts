import assert from 'node:assert/strict';
import { canonicalHash, canonicalJson, decodeJsonPointer, GenerationError } from '../../src/model/generation/index.js';
import { generationValues } from '../../src/persistence/generation/validation.js';
import { generationRepository } from '../../src/persistence/generation/repository.js';
import { GenerationPersistenceService } from '../../src/services/GenerationPersistenceService.js';

describe('Generation persistence contracts', () => {
  it('normalizes object keys, preserves array order and rejects reserved pointer paths', () => {
    assert.equal(canonicalJson({ z: 1, a: { c: 2, b: 3 } }), '{"a":{"b":3,"c":2},"z":1}');
    assert.equal(canonicalHash({ a: 1, b: 2 }), canonicalHash({ b: 2, a: 1 }));
    assert.notEqual(canonicalHash([1, 2]), canonicalHash([2, 1]));
    assert.throws(() => decodeJsonPointer('/constructor/prototype'), GenerationError);
    assert.deepEqual(decodeJsonPointer('/a~1b/~0'), ['a/b', '~']);
  });

  it('limits provider timeout and prevents inline secrets or endpoint credentials', () => {
    const patch = (values: object) => generationValues('generationmodelconnection', values, true);
    for (const timeoutMs of [0, 1.5, 2147483648, NaN, '1000']) assert.throws(() => patch({ timeoutMs }));
    assert.equal(patch({ timeoutMs: 2147483647 }).timeoutMs, 2147483647);
    assert.throws(() => patch({ nonSecretHeaders: { Authorization: 'inline' } }));
    assert.throws(() => patch({ dataPolicy: [{ apiKey: 'inline' }] }));
    assert.throws(() => patch({ endpoint: 'https://user:secret@example.org' }));
    assert.throws(() => patch({ endpoint: 'http://example.org' }));
    assert.equal(patch({ endpoint: 'https://example.org/' }).endpoint, 'https://example.org');
  });

  it('validates binding mappings and provenance before writing either provider', () => {
    const mapping = { sourceMetadataPointer: '/source', targetMetadataPointer: '/target' };
    for (const invalid of [
      { sourceValueMappings: [mapping, mapping] },
      { sourceModes: ['delete'] },
      { targetMode: 'edit' },
      { maxSuccessfulRunsPerIntent: 2 },
    ])
      assert.throws(() => generationValues('generationbinding', invalid, true));
    for (const invalid of [
      { metadataPointer: 'invalid' },
      { evidenceRefs: Array(51).fill({}) },
      { groundingState: 'unknown' },
      { rationale: 'x'.repeat(501) },
    ])
      assert.throws(() => generationValues('generationfieldprovenance', invalid, true));
  });

  it('keeps diagnostic data out of run audits and derives expiry only from the public ISO timestamp', () => {
    for (const invalid of [
      { prompt: 'text' },
      { rawResponse: 'text' },
      { status: 'invalid' },
      { phase: 'invalid' },
      { attemptCount: -1 },
      { diagnosticRetentionDays: 31 },
      { errorSummary: 'x'.repeat(301) },
    ])
      assert.throws(() => generationValues('generationrun', invalid, true));
    for (const invalid of [{ payload: {} }, { candidate: {} }, { expiresAtDate: new Date() }, { expiresAt: 'invalid' }])
      assert.throws(() => generationValues('generationrunartifact', invalid, true));
    const expiresAt = '2099-01-01T00:00:00.123Z';
    assert.deepEqual(generationValues('generationrunartifact', { expiresAt }, true).expiresAtDate, new Date(expiresAt));
    assert(!Object.hasOwn(generationValues('generationrunartifact', { ciphertext: 'changed' }, true), 'expiresAtDate'));
    assert.throws(
      () => generationValues('generationrunartifact', { expiresAt: '2000-01-01T00:00:00.000Z' }, false),
      /future/
    );
  });

  it('rejects blank scopes, undeclared predicates and invalid transitions before touching the store', async () => {
    let calls = 0;
    const unexpected = async (): Promise<never> => {
      calls++;
      throw new Error('Unexpected write');
    };
    const repo = generationRepository({
      create: unexpected,
      find: unexpected,
      list: unexpected,
      update: unexpected,
      count: unexpected,
      delete: unexpected,
    });
    const service = new GenerationPersistenceService(repo);
    await assert.rejects(service.findOneScoped(repo.GenerationRun, ' ', {}), GenerationError);
    await assert.rejects(repo.GenerationRun.findOne({ brandId: ' ' }), { code: 'invalid-generation' });
    await assert.rejects(repo.GenerationRun.find({ brandId: 'brand', status: { $ne: 'queued' } }), {
      code: 'invalid-generation',
    });
    await assert.rejects(repo.GenerationRun.destroy({ brandId: 'brand', unrecognized: 1 }), {
      code: 'invalid-generation',
    });
    await assert.rejects(service.transitionRun('brand', 'run', 'completed', 'running'), GenerationError);
    assert.equal(calls, 0);
  });
});
