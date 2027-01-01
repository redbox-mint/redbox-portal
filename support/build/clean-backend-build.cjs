'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { references } = require('../../tsconfig.build.json');

const root = fs.realpathSync(path.resolve(__dirname, '../..'));
const workspaces = references.map(({ path: project }) =>
  path.resolve(root, project.endsWith('.json') ? path.dirname(project) : project)
);
const cwd = fs.realpathSync(process.cwd());
if (cwd !== root && !workspaces.includes(cwd))
  throw new Error('Run build cleanup from the root or a backend workspace');

// Never follow a workspace path that is redirected (e.g. by a symlink) outside the checkout.
function checkedWorkspace(directory) {
  const resolved = fs.realpathSync(directory);
  if (resolved !== directory || !resolved.startsWith(root + path.sep)) {
    throw new Error(`Refusing to clean ${directory}: it resolves through a symlink or outside ${root}`);
  }
  return resolved;
}

// Build mode can leave output whose sources were removed. Clear the
// directories as well as the caches before building the selected projects.
// dist/ is generated output only (ignored by .gitignore and never tracked).
// Validate every selected workspace before deleting anything.
const selected = (cwd === root ? workspaces : [cwd])
  .filter(directory => fs.existsSync(directory))
  .map(checkedWorkspace);
for (const directory of selected) {
  fs.rmSync(path.join(directory, 'dist'), { recursive: true, force: true });
  fs.rmSync(path.join(directory, 'tsconfig.tsbuildinfo'), { force: true });
}
