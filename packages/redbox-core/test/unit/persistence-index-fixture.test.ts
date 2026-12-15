import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('persistence index deployment fixture', () => {
  it('keeps a packable fixture identical to the generated-hook template', () => {
    const root = resolve(__dirname, '../../../..');
    const fixture = resolve(root, 'support/resources/mongodb-persistence-indexes.js');
    const template = resolve(
      root,
      'packages/redbox-dev-tools/templates/hook-archetype/standard/support/mongodb-persistence-indexes.js.hbs'
    );
    assert(lstatSync(fixture).isFile(), 'npm pack omits symbolic links; deployment fixtures must be regular files');
    assert.deepEqual(readFileSync(fixture), readFileSync(template));
  });
  it('keeps the deployment fixture packable and uses the owned core maintenance entrypoint', () => {
    const root = resolve(__dirname, '../../../..');
    const fixture = resolve(root, 'support/resources/mongodb-persistence-indexes.js');
    const packageRoot = resolve(root, 'packages/redbox-core');
    const metadata = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8'));
    const command = resolve(packageRoot, 'bin/persistence-indexes.cjs');
    assert(metadata.files.includes('bin'));
    assert(lstatSync(command).isFile());
    execFileSync(process.execPath, ['--check', command]);
    assert(lstatSync(fixture).isFile(), 'npm pack omits symbolic links; deployment fixtures must be regular files');
    execFileSync(process.execPath, ['--check', fixture]);
  });
});
