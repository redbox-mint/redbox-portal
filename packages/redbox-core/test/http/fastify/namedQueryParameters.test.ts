import { sourcePath } from '../../support/source-paths.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { assertNamedQueryParameterSafe, NamedQueryParameterError } from '../../../src/queries/namedQueryParameters.js';
import { RetainedNamedQueryParameters } from '../../helpers/retainedNamedQueryParameters.js';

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
    for (const value of [undefined, null, '', '0', false, 0, 'NaN', 'invalid', ['a', 'b']])
      it(`does not convert or validate ${type} ${JSON.stringify(value)}`, () => {
        assert.equal(assertNamedQueryParameterSafe('value', { type }, value), undefined);
      });
    if (type !== 'array' && type !== 'object')
      for (const value of [{ literal: 'x' }, [{ literal: 'x' }]])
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

  for (const queryType of [
    '$eq',
    '$ne',
    '$gt',
    '$gte',
    '$lt',
    '$lte',
    '$in',
    '$nin',
    '>',
    '>=',
    '<',
    '<=',
    '!=',
    'in',
    'nin',
  ]) {
    for (const type of ['object', 'array'])
      for (const value of [
        { $schema: 'https://example.org/schema' },
        { 'schema.org': 'Dataset' },
        [{ kind: 'literal', $schema: 'schema', nested: { 'schema.org': 'Dataset' } }],
      ])
        it(`preserves literal ${type} operands under ${queryType}: ${JSON.stringify(value)}`, () => {
          const before = JSON.stringify(value);
          assertNamedQueryParameterSafe('value', { type, queryType }, value);
          assert.equal(JSON.stringify(value), before);
        });
    for (const type of ['string', 'number', 'date', 'boolean', undefined])
      for (const value of [{ ordinary: 'data' }, [{ $schema: 'schema' }]])
        it(`still rejects scalar ${type} objects under ${queryType}: ${JSON.stringify(value)}`, () => {
          assert.throws(
            () => assertNamedQueryParameterSafe('value', { type, queryType }, value),
            NamedQueryParameterError
          );
        });
  }
  for (const queryType of [
    undefined,
    '',
    '$elemMatch',
    '$not',
    '$expr',
    '$where',
    '$all',
    '$regex',
    '$exists',
    'contains',
    'startsWith',
    'endsWith',
    '$unknown',
  ])
    for (const type of ['object', 'array'])
      for (const value of [{ ordinary: 'data' }, { $schema: 'schema' }, [{ 'schema.org': 'Dataset' }]])
        it(`refuses interpreted ${type} data under ${queryType}: ${JSON.stringify(value)}`, () => {
          assert.throws(
            () => assertNamedQueryParameterSafe('value', { type, queryType }, value),
            NamedQueryParameterError
          );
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

  it('pins the retained pipeline to e0a41f5d9 and compares every production change', () => {
    const retained = readFileSync(
      sourcePath(import.meta.dirname, '../../helpers/retainedNamedQueryParameters.ts'),
      'utf8'
    );
    const current = readFileSync(sourcePath(import.meta.dirname, '../../../src/queries/NamedQueries.ts'), 'utf8');

    // SHA-256 of each exact slice of e0a41f5d9:packages/redbox-core/src/queries/NamedQueries.ts.
    function compare(start: string, digest: string, expected = (body: string) => body) {
      const slice = (source: string) => {
        const from = source.indexOf(start);
        const end = start.startsWith('const ')
          ? '\n};'
          : start === '    setParamsInQuery('
            ? '    runTemplate('
            : '\n    }';
        const to = source.indexOf(end, from);
        assert(from >= 0 && to > from, `Missing body for ${start}`);
        return source.slice(from, end === '    runTemplate(' ? to : to + end.length);
      };
      const original = slice(retained);
      assert.equal(createHash('sha256').update(original).digest('hex'), digest, `Retained fixture drift: ${start}`);
      assert.equal(slice(current), expected(original), start);
    }
    compare('const parseSerializedValue =', '2827fc365598c78d4a12c6f329204f3058aed9f0a8a3a22ecd549d5d8b7ffadf');
    compare('const parseObjectParamValue =', 'f1492a0ca5aa664c25968fd25257cdb3a1d82d1d4c1c12db9aed422734c5ebc1');
    compare('    private getMongoQueryValue(', '4965a0e925e7a197658550af18baefd745eff648d8b6f43bce83c717bf514b6e');
    compare('    private setMongoQueryValue(', '4446378d1bed5bcdb2829d10f0bd53bf92940b0a0c883a8c90bc620fe213f7b8');
    compare('    private unsetMongoQueryValue(', '4d975fe93313a0276bc316d163dff14a7e806e39a046ea8c5ef662dffdb70537');

    // Apply only the reviewed guard, shared date-bound, relation and preview changes
    // to the pinned text. Compare the full production bodies without stripping code.
    compare('    setParamsInQuery(', 'fda8ec15b4af8bfb335fe14d0c23eb1f193ae95fc0a448eb7a18188acb69648b', body =>
      body
        .replace(
          'paramMap: Record<string, unknown>',
          '$&,\n      budget?: NamedQueryExecutionBudget,\n      literalParameters = false'
        )
        .replace(
          '      for (const queryParamKey in queryParams)',
          `      // Inspect raw client values without changing the retained conversion pipeline.
      for (const [name, definition] of Object.entries(queryParams))
        assertNamedQueryParameterSafe(name, definition, paramMap[name]);
$&`
        )
        .replaceAll(
          'this.unsetMongoQueryValue(mongoQuery, queryParam.path)',
          'this.unsetIgnoredQueryParameter(mongoQuery, queryParam)'
        )
        .replace('!_.isEmpty(queryParam.template)', 'queryParam.template && $&')
        .replace(
          'value: value, queryParams: queryParams, paramMap: paramMap });',
          `value, queryParams, paramMap }, budget);
          if (budget?.outputTruncated) return mongoQuery;
        }

        // Validate the evaluated template result, including values selected from
        // undeclared request parameters, before coercion can hide its shape.
        const primitive = (item: unknown): boolean =>
          item == null || ['string', 'number', 'boolean', 'undefined'].includes(typeof item);
        if (
          literalParameters &&
          !(primitive(value) || (queryParam.type === DataType.Array && Array.isArray(value) && value.every(primitive)))
        ) {
          throw new Error('Relation parameters must be literal values of the declared type');`
        )
        .replace(
          '        if (queryParam.type != DataType.Date',
          `        if (literalParameters && value != null) {
          const type = queryParam.type || DataType.String;
          const valid =
            type === DataType.String
              ? typeof value === 'string'
              : type === DataType.Number
                ? typeof value === 'number' && Number.isFinite(value)
                : type === DataType.Boolean
                  ? typeof value === 'boolean'
                  : type === DataType.Array
                    ? Array.isArray(value) && value.every(primitive)
                    : type === DataType.Date
                      ? typeof value === 'string' ||
                        (queryParam.format === NamedQueryFormatOptions.days &&
                          typeof value === 'number' &&
                          Number.isFinite(value))
                      : false;
          if (!valid) throw new Error('Relation parameters must be literal values of the declared type');
        }

        // Also inspect decoded/template operands before trusted query operators wrap them.
        if (paramMap[queryParamKey] !== undefined || !_.isEmpty(queryParam.template))
          assertNamedQueryParameterSafe(queryParamKey, queryParam, value);

$&`
        )
        .replaceAll('!_.isEmpty(queryParam.queryType)', 'queryParam.queryType && $&')
    );
    compare('    runTemplate(', 'a573568e2bf79be462193b89992e0dcda4dd0f56f9100acb3ec5467f3638df64', body =>
      body
        .replace(
          'runTemplate(templateOrPath: string, variables: Record<string, unknown>)',
          'runTemplate(\n      templateOrPath: string,\n      variables: Record<string, unknown>,\n      budget?: NamedQueryExecutionBudget\n    )'
        )
        .replace(
          '          const compiledTemplate',
          `          if (budget)
            return renderNamedQueryPreviewTemplate(templateOrPath, templateVars, budget.remainingOutputBytes());
$&`
        )
        .replace(
          '          this.updateChronicle',
          `          if (budget && (err instanceof NamedQueryPreviewOutputLimitError || err instanceof RangeError)) {
            budget.outputTruncated = true;
            return undefined;
          }
$&`
        )
    );
    assert(RetainedNamedQueryParameters.prototype.setParamsInQuery);
  });
});
