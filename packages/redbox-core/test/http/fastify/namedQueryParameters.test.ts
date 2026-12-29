import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { assertNamedQueryParameterSafe, NamedQueryParameterError } from '../../../src/queries/namedQueryParameters';
import { RetainedNamedQueryParameters } from '../../helpers/retainedNamedQueryParameters';

describe('FM-024 narrow named-query injection guard', () => {
  const types = ['string', 'number', 'date', 'boolean', 'array', 'object', undefined];
  for (const type of types) {
    for (const value of [
      { $ne: 'x' },
      { $regex: '.*' },
      { 'a.b': 1 },
      { safe: { $ne: 1 } },
      [{ $ne: 1 }],
      [['x', { 'a.b': 1 }]],
    ])
      it(`rejects executable ${type} input ${JSON.stringify(value)} with safe 400`, () => {
        assert.throws(
          () => assertNamedQueryParameterSafe('value', { type }, value),
          (error: unknown) =>
            error instanceof NamedQueryParameterError && error.status === 400 && !error.message.includes('$')
        );
      });
    for (const value of [undefined, null, '', '0', false, 0, 'NaN', 'invalid'])
      it(`does not convert or validate ${type} ${JSON.stringify(value)}`, () => {
        assert.equal(assertNamedQueryParameterSafe('value', { type }, value), undefined);
      });
    if (type !== 'array' && type !== 'object')
      for (const value of [['a', 'b'], { literal: 'x' }, [{ literal: 'x' }]])
        it(`rejects object-shaped scalar ${type} ${JSON.stringify(value)}`, () => {
          assert.throws(() => assertNamedQueryParameterSafe('value', { type }, value), NamedQueryParameterError);
        });
  }
  for (const type of ['array', 'object'])
    it(`permits configured ${type} data without changing it`, () => {
      const value = { label: 'literal', nested: [null, { value: 'x' }] },
        before = JSON.stringify(value);
      assertNamedQueryParameterSafe('value', { type, queryType: '$eq' }, value);
      assert.equal(JSON.stringify(value), before);
    });

  for (const queryType of ['$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$in', '$nin', '>', '>=', '<', '<=', '!=', 'in', 'nin']) {
    for (const type of ['object', 'array'])
      for (const value of [{ $schema: 'https://example.org/schema' }, { 'schema.org': 'Dataset' }, [{ kind: 'literal', $schema: 'schema', nested: { 'schema.org': 'Dataset' } }]])
        it(`preserves literal ${type} operands under ${queryType}: ${JSON.stringify(value)}`, () => {
          const before = JSON.stringify(value);
          assertNamedQueryParameterSafe('value', { type, queryType }, value);
          assert.equal(JSON.stringify(value), before);
        });
    for (const type of ['string', 'number', 'date', 'boolean', undefined])
      for (const value of [{ ordinary: 'data' }, [{ $schema: 'schema' }]])
        it(`still rejects scalar ${type} objects under ${queryType}: ${JSON.stringify(value)}`, () => {
          assert.throws(() => assertNamedQueryParameterSafe('value', { type, queryType }, value), NamedQueryParameterError);
        });
  }
  for (const queryType of [undefined, '', '$elemMatch', '$not', '$expr', '$where', '$all', '$regex', '$exists', 'contains', 'startsWith', 'endsWith', '$unknown'])
    for (const type of ['object', 'array'])
      for (const value of [{ $schema: 'schema' }, [{ 'schema.org': 'Dataset' }]])
        it(`refuses interpreted ${type} data under ${queryType}: ${JSON.stringify(value)}`, () => {
          assert.throws(() => assertNamedQueryParameterSafe('value', { type, queryType }, value), NamedQueryParameterError);
        });

  for (const type of ['array', 'object'])
    it(`rejects deeply nested ${type} operators without a recursion failure`, () => {
      let value: unknown = { $ne: 'x' };
      for (let depth = 0; depth < 5000; depth++) value = [value];
      assert.throws(
        () => assertNamedQueryParameterSafe('value', { type }, value),
        (error: unknown) => error instanceof NamedQueryParameterError && error.status === 400
      );
    });

  for (const type of ['object', 'array']) {
    it(`allows plain structured ${type} values and checks nested modifiers`, () => {
      const value = { label: 'literal', nested: [{ ordinary: 'data' }] };
      assertNamedQueryParameterSafe('value', { type }, value);
      assertNamedQueryParameterSafe('value', { type }, [value]);
      for (const key of ['contains', 'like', 'in', '>=', 'lessThan', 'not', '!==']) {
        assert.throws(() => assertNamedQueryParameterSafe('value', { type }, { nested: [{ [key]: 1 }] }),
          NamedQueryParameterError);
      }
    });
  }

  it('pins the offline 9e4571eda reference and checks the retained parameter methods', () => {
    const root = path.resolve(__dirname, '../../..');
    const source = (file: string) => readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
    const retained = source('test/helpers/retainedNamedQueryParameters.ts');
    assert.equal(createHash('sha256').update(retained).digest('hex'), '541971f7f525b90b3a8f361e31a1a6e8b3528594e0e3712c76843ee5ee87d80f');
    const current = source('src/queries/NamedQueries.ts');
    assert(retained.includes(source('src/queries/namedQueryParameters.ts').replace(/^export /gm, '')));
    for (const start of ['const parseSerializedValue =', 'const parseObjectParamValue =',
      'const containsOperatorKey =', '    private getMongoQueryValue(', '    private setMongoQueryValue(',
      '    private unsetMongoQueryValue(', '    private unsetIgnoredQueryParameter(',
      '    setParamsInQuery(', '    runTemplate(']) {
      const from = retained.indexOf(start);
      assert(from >= 0, start);
      const end = start.startsWith('const contains') ? ';' : start.startsWith('const') ? '\n};' : '\n    }';
      const to = retained.indexOf(end, from);
      assert(to > from, start);
      assert(current.includes(retained.slice(from, to + end.length)), start);
    }
    assert(RetainedNamedQueryParameters.prototype.setParamsInQuery);
  });
});
