import assert from 'node:assert/strict';
import { handlebarsInstance } from '@researchdatabox/sails-ng-common';
import { scanEmailTemplateComplexity } from '../../src/utilities/EmailTemplateComplexity.js';
import { emailSyntaxDiagnostic, emailSyntaxSourcePosition } from '../../src/utilities/EmailTemplateSyntax.js';
import { compileEmailTemplatePreview } from '../../src/utilities/EmailTemplatePreview.js';

describe('Email template pre-parse complexity policy', () => {
  const blocks = (count: number) => '{{#if oid}}'.repeat(count) + '{{oid}}' + '{{/if}}'.repeat(count);

  it('checks combined block, inverse and subexpression depth after normalising the source', () => {
    const inverse = (n: number) => '{{#if oid}}' + '{{else if oid}}'.repeat(n) + '{{/if}}';
    const sub = (n: number) => '{{#if ' + '（if '.repeat(n) + 'oid' + '）'.repeat(n) + '}}x{{/if}}';
    for (const [accepted, rejected] of [
      [blocks(64), blocks(65)],
      [inverse(63), inverse(64)],
      [sub(63), sub(64)],
    ]) {
      assert.equal(scanEmailTemplateComplexity(accepted).exceeded, false);
      assert.equal(scanEmailTemplateComplexity(rejected).exceeded, true);
    }
  });
  it('counts only expressions and stops when the configured budget is exceeded', () => {
    assert.equal(scanEmailTemplateComplexity('｛｛oid｝｝'.repeat(1024)).exceeded, false);
    assert.equal(scanEmailTemplateComplexity('{{if (if oid)}}'.repeat(513)).exceeded, true);
    const source = '{{!-- {{oid}} --}}{{#if oid}}{{else}}{{/if}}{{oid}}{{oid}}';
    assert.deepEqual(scanEmailTemplateComplexity(source, { maxNesting: 2, maxExpressions: 1 }), {
      nesting: 1,
      expressions: 2,
      exceeded: true,
    });
  });
  it('matches actual raw-block AST counts, including invalid-looking closing tokens', () => {
    const parserCounts = (source: string) => {
      let expressions = 0;
      let nesting = 0;
      const walk = (node: any, depth = 0) => {
        if (!node || typeof node !== 'object') return;
        if (['BlockStatement', 'SubExpression'].includes(node.type)) depth++;
        if (['BlockStatement', 'SubExpression', 'MustacheStatement'].includes(node.type)) {
          expressions++;
          nesting = Math.max(nesting, depth);
        }
        for (const [key, value] of Object.entries(node)) {
          if (key === 'loc') continue;
          if (Array.isArray(value)) value.forEach(child => walk(child, depth));
          else if (value && typeof value === 'object') walk(value, depth);
        }
      };
      walk(handlebarsInstance().parse(source));
      return { expressions, nesting, exceeded: expressions > 1024 || nesting > 64 };
    };
    for (const fake of [
      '{{{{/if }}}}',
      '{{{{/not.a.close}}}}',
      '{{{{/if~}}}}',
      '{{{{/ if}}}}',
      '{{{{/if/}}}}',
      '{{{{/if',
      '{{{{/}}}}',
    ]) {
      // All 66 apparent blocks are raw text. This is one actual parser block.
      const literal = '{{{{if oid}}}}' + fake + blocks(65) + '{{{{/if}}}}';
      assert.deepEqual(parserCounts(literal), { expressions: 1, nesting: 1, exceeded: false });
      assert.deepEqual(scanEmailTemplateComplexity(literal), parserCounts(literal));
      for (const tail of [blocks(65), '{{oid}}'.repeat(1025)]) {
        const source = '{{{{if oid}}}}' + fake + '{{get "{{{{/if}}}}' + tail;
        const actual = parserCounts(source);
        const scan = scanEmailTemplateComplexity(source, { maxExpressions: 10000, maxNesting: 10000 });
        assert.equal(scanEmailTemplateComplexity(source).exceeded, actual.exceeded);
        assert.equal(scan.nesting, actual.nesting);
        assert.equal(scan.expressions, actual.expressions);
      }
    }
    // The raw lexer pushes on the opener alone, even without an opening tag end.
    const nested = '{{{{if oid}}}}{{{{nested ' + blocks(65) + '{{{{/nested}}}}{{{{/if}}}}';
    assert.deepEqual(scanEmailTemplateComplexity(nested), parserCounts(nested));
  });
});

describe('Email syntax diagnostics', () => {
  it('finds the innermost unclosed block and ignores inverse chains, comments, escapes and raw text', () => {
    assert.deepEqual(
      emailSyntaxDiagnostic('Text\n{{#if oid}}{{else if title}}\n  {{#each record.metadata.creators}}'),
      { reason: 'UNCLOSED_BLOCK', helper: 'each', line: 3, column: 3 }
    );
    for (const ignored of [
      '{{!-- {{#if oid}} --}}',
      '{{! {{#if oid}}',
      '\\{{#if oid}}',
      '{{{{raw}}}}{{#if oid}}{{{{/raw}}}}',
    ]) {
      assert.deepEqual(emailSyntaxDiagnostic(ignored + '\n {{#with record}}'), {
        reason: 'UNCLOSED_BLOCK',
        helper: 'with',
        line: 2,
        column: 2,
      });
    }
  });
  it('locates mismatched and orphan closing tags without returning arbitrary names', () => {
    assert.deepEqual(emailSyntaxDiagnostic('Text\n{{#if oid}}\n  {{/each}}'), {
      reason: 'MISMATCHED_CLOSE',
      helper: 'if',
      line: 3,
      column: 3,
    });
    const value = emailSyntaxDiagnostic('Text\n {{#PRIVATE_HELPER oid}}\n{{/PRIVATE_CLOSE}}');
    assert.deepEqual(value, { reason: 'MISMATCHED_CLOSE', line: 3, column: 1 });
    assert.deepEqual(emailSyntaxDiagnostic('Text\n {{/each}}'), { reason: 'MISMATCHED_CLOSE', line: 2, column: 2 });
    assert.ok(!JSON.stringify(value).includes('PRIVATE'));
  });

  it('maps normalized syntax positions back to the original editor buffer', () => {
    const body = 'ﬁ ﬁ {{#each oid}}';
    const diagnostic = emailSyntaxDiagnostic(body.normalize('NFKC'));
    assert.equal(diagnostic.reason, 'UNCLOSED_BLOCK');
    assert.equal(emailSyntaxSourcePosition(body, diagnostic).column, body.indexOf('{{') + 1);
  });
  it('uses the actual unexpected token position and leaves the shared parser intact', () => {
    const parser = (handlebarsInstance() as any).Parser;
    const original = parser.parseError;
    const result = emailSyntaxDiagnostic('Text\n  {{#if oid}}\n  {{get (}}\n{{/if}}');
    assert.deepEqual(result, { reason: 'UNEXPECTED_TOKEN', line: 3, column: 10 });
    assert.equal(parser.parseError, original);

    assert.doesNotThrow(() => handlebarsInstance().parse('{{oid}}'));
  });
});
describe('Isolated email preview', () => {
  it('keeps send helpers intact and handles literal dotted keys and array indexes', () => {
    const original = handlebarsInstance().helpers.get;
    const render = compileEmailTemplatePreview('{{get record "label.title"}} {{get record.names 0}}');
    assert.equal(render({ record: { 'label.title': 'A & B', label: { title: 'C' }, names: ['Jo'] } }), 'A &amp; B Jo');
    assert.equal(handlebarsInstance().helpers.get, original);
  });
  it('reads only own data properties throughout get and pluck paths', () => {
    const record = Object.create({ inherited: 'skip' });
    let reads = 0;
    Object.defineProperty(record, 'metadata', {
      get() {
        reads++;
        return { title: 'skip' };
      },
    });
    const render = compileEmailTemplatePreview(
      '{{get record "metadata.title" "none"}} {{get record "inherited" "absent"}} {{#each (pluck rows "metadata.title")}}{{this}}{{/each}}'
    );
    assert.equal(render({ record, rows: [record, { metadata: { title: 'present' } }] }), 'none absent present');
    assert.equal(reads, 0);
  });
  it('provides source coordinates without including record values on a missing strict lookup', () => {
    const render = compileEmailTemplatePreview('Text\n{{record.title}}');
    const record = Object.assign(Object.create(null), { label: 'private' });
    assert.throws(() => render({ record }), { message: 'Email preview lookup failed.', lineNumber: 2, column: 2 });
  });
});
