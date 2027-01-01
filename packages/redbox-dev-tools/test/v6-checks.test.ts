const require = createRequire(import.meta.url);

const assert = require('node:assert/strict');
import { createRequire } from 'node:module';
import { resolveExtensionExport } from '@researchdatabox/redbox-core/extensions';
import { hasRuntimeExtensionExport } from '../src/utils/v6-checks.js';
const runExportMatrix = require('../../test/support/export-matrix.cjs');

describe('extension export declaration resolution', function () {
  it('agrees with Node and the application host across the export matrix', function () {
    const result = runExportMatrix(hasRuntimeExtensionExport, resolveExtensionExport);
    assert.ok(result.cases > 1000);
    assert.deepEqual(result.mismatches, []);
    // Resolution and execution are separate: a not-yet-built target is valid.
    assert.ok(result.rows.some((row: any) => row.preflight && row.node.import.exists === false));
    // The host imports CJS too; a require-only declaration cannot expose a hook.
    assert.ok(result.rows.some((row: any) => !row.preflight && row.node.require.runtime));
  }).timeout(30000);
});
