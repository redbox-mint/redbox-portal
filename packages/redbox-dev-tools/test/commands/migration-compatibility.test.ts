import { strict as assert } from 'node:assert';
import * as ts from 'typescript';
import { findForbiddenHookDeps, migrateHookDependencyContract } from '../../src/hook-dependencies';
import { hash } from '../../src/hook-migration/files';
import { execFileSync } from 'node:child_process';
import { migrationSource } from '../../src/hook-migration/upgrade';
import { v4Exports } from '../../src/hook-migration/v4-exports';

describe('migration compatibility with b222b6933', () => {
  it('preserves the generated inventory script byte for byte', function () {
    this.timeout(20000);
    // inventoryScript serializes functions with toString(). Compile the current
    // source without NYC instrumentation so coverage counters never enter the bytes.
    const script = execFileSync(process.execPath, [
      '--no-experimental-strip-types', '-r', require.resolve('ts-node/register/transpile-only'),
      '-e', 'process.stdout.write(require(process.argv[1]).inventoryScript())',
      require.resolve('../../src/hook-migration/live-inventory'),
    ], { env: { ...process.env, NYC_CONFIG_OVERRIDE: JSON.stringify({ exclude: ['**/*'] }) }, timeout: 15000 });
    assert.equal(hash(script), 'cce18cc68155f2ffa0d16329e12778aafe097929f0003fe506c5e35cb42a23dd');
  });

  it('preserves migration source for multiple record types', () => {
    const plan = { identity: { name: '@org/client' } } as Parameters<typeof migrationSource>[0];
    const { source } = migrationSource(plan, ['first', 'second'].map(type => ({
      from: [type, 'draft', 'old'], to: [type, 'draft', 'new'], moves: [], known: [],
    })));
    assert.equal(hash(source), 'e36c5a104ed54aa1142a3e3fd18cc4accd19eaab5d7b81a3f2f2da5f589c07df');
  });

  function methods(body: string) {
    const file = ts.createSourceFile('service.ts', 'class Hook {' + body + '}', ts.ScriptTarget.Latest, true);
    return v4Exports(file.statements[0] as ts.ClassDeclaration);
  }

  it('rejects a field overriding the default method list with a function', () => {
    assert.equal(methods("_exportedMethods=['read']; read(){} _defaultExportedMethods=()=>{};"), undefined);
  });

  it('enumerates numeric export names before ordinary names', () => {
    assert.deepEqual(methods("_exportedMethods=['read','42']; read(){} '42'(){}"), ['42', 'read']);
  });

  it('removes null forbidden dependencies without changing the checker findings', () => {
    const pkg = JSON.parse('{"dependencies":{"lodash":null}}');
    assert.deepEqual(findForbiddenHookDeps(pkg), []);
    assert.deepEqual(migrateHookDependencyContract(pkg, '5.1.2').dependencies, {});
  });
});
