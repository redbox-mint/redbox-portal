const fs = require('node:fs');
const path = require('node:path');
const { inventoryScript } = require('../../dist/hook-migration/live-inventory');

module.exports = function inventoryCapture(docker, id, dir, database) {
  const script = path.join(dir, 'inventory.js');
  fs.writeFileSync(script, inventoryScript());
  docker('cp', script, id + ':/inventory.js');
  return queue => docker(
    'exec', '-e', 'REDBOX_SOURCE_VERSION=4.6.1',
    ...(queue ? ['-e', queue + '=portalJobs'] : []),
    id, 'mongosh', database, '--quiet', '--norc', '--file', '/inventory.js'
  );
};
