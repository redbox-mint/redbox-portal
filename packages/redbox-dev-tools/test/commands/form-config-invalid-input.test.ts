import { inspect } from 'node:util';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';

const commands = require('../support/load-ts.cjs')(module, '../../src/commands/form-config');

describe('migrate-form-config invalid input', () => {
  for (const input of [
    { form: { forms: { a: { fields: [] }, b: { fields: [] } } } },
    { form: { forms: { _dontMerge: true } } },
    { form: { forms: { a: { fields: [] } } }, fields: [] },
    { forms: { a: { fields: [] } } },
    { fields: {} },
    { name: 'sample', fields: [{ class: 'TextField', definition: { name: 'title', defaultValue: /abc/i } }] },
    [
      { name: 'first', fields: [] },
      { name: 'second', fields: [] },
    ],
  ]) {
    it('fails without replacing existing output for ' + inspect(input, { depth: null, breakLength: Infinity }), async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-invalid-'));
      const file = path.join(dir, 'input.js');
      const output = path.join(dir, 'existing.ts');
      const original = Buffer.from('export default { name: "existing" };\r\n');
      const exit = process.exit;
      try {
        fs.writeFileSync(file, 'module.exports = ' + inspect(input, { depth: null, breakLength: Infinity }));
        fs.writeFileSync(output, original);
        const program = new Command();
        commands.registerMigrateFormConfigCommand(program);
        process.exit = code => {
          throw Error('CLI exit ' + code);
        };
        await assert.rejects(
          program.parseAsync(['node', 'cli', 'migrate-form-config', '-i', file, '-o', output]),
          /CLI exit 1/
        );
        assert.deepEqual(fs.readFileSync(output), original);
      } finally {
        process.exit = exit;
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
