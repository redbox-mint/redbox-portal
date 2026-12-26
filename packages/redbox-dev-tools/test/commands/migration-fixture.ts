import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as sinon from 'sinon';
import { generateHookArchetype } from '../../src/templates/hook-archetype';
import { json, readJson } from '../../src/hook-migration/files';

export function migrationFixture(prefix: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.cpSync(path.join(__dirname, '../resources/hook-migration/two-step'), root, { recursive: true });
  // The workspace core has a release placeholder. Model an installed release.
  sinon.stub(require('../../src/hook-migration/discovery'), 'registryVersion').value('5.1.2');
  generateHookArchetype({
    cwd: path.join(root, 'new'),
    packageName: '@org/client',
    hookName: 'client',
    coreVersion: '5.1.2',
    recordStarter: true,
  });
  return root;
}

export function installFixture(file: (name: string) => string) {
  const deps = 'new/node_modules/@researchdatabox/';
  const core = require.resolve('@researchdatabox/redbox-core/package.json');
  fs.mkdirSync(file(deps + 'redbox-core'), { recursive: true });
  fs.writeFileSync(file(deps + 'redbox-core/package.json'), json({ ...readJson(core), version: '5.1.2' }));
  fs.symlinkSync(path.join(path.dirname(core), 'dist'), file(deps + 'redbox-core/dist'), 'dir');
  fs.symlinkSync(path.resolve(__dirname, '../..'), file(deps + 'redbox-dev-tools'), 'dir');
  fs.symlinkSync(path.dirname(path.dirname(require.resolve('@types/node/package.json'))), file('new/node_modules/@types'), 'dir');
}
