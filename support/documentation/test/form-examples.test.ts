import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

describe('published form examples', () => {
  const directory = path.join(process.cwd(), 'support/documentation/examples/forms');
  for (const filename of [
    'authoritative-validation-operation.json',
    'checkbox-input.json',
    'dropdown-input.json',
    'simple-input.json',
  ]) {
    it(`keeps the native FormConfig defaults explicit in ${filename}`, () => {
      const form = JSON.parse(fs.readFileSync(path.join(directory, filename), 'utf8'));
      assert.equal(form.debugValue, false);
      assert.equal(form.serverSyncOnSave, 'preserveLocalEdits');
      if (filename === 'authoritative-validation-operation.json') {
        const button = form.componentDefinitions[0].component.config;
        assert.equal(button.operation, 'submit');
        assert.deepEqual(form.enabledValidationGroups, ['draft']);
        assert.deepEqual(button.enabledValidationGroups, ['submit']);
        const operation = form.validationOperations[button.operation];
        assert.deepEqual(operation.enabledValidationGroups, button.enabledValidationGroups);
        assert.deepEqual(operation.allowedTargetSteps, [button.targetStep]);
      }
    });
  }
});
