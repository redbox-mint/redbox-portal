// Compare the installed logger against the independently compiled refreshed F2 implementation.
const path = require('node:path');
const [revision, shape] = process.argv.slice(2);
let log;
if (revision === 'baseline') {
  require('ts-node').register({ transpileOnly: true, project: path.resolve(__dirname, '../../../../test/tsconfig.json') });
  log = require('./retained-f2.cjs').retainedModules().load('config/log.config').log;
} else log = require('../../../../dist/config/log.config').log;

const lines = [];
const destination =
  shape === 'default'
    ? undefined
    : Object.assign(shape === 'null-prototype' ? Object.create(null) : {}, { write: line => lines.push(line) });
const parent = log.createPinoLogger('trace', destination);
parent.level = 'error';
const namespace = log.createNamespaceLogger('compatibility', parent, 'prefix: ', 'debug');
namespace.debug({ nested: { count: 2 } }, 'debug event');
parent.info('filtered event');
parent.level = 'warn';
parent.warn('message', { detail: 'value' });
namespace.level = 'trace';
namespace.trace('trace event');
namespace.blank('filtered blank');
const knownError = new Error('known comparison error');
knownError.stack = 'Error: known comparison error\n    at stable-comparison-fixture';
parent.error(knownError, 'error event');
parent.flush(() => {
  process.send(
    {
      lines,
      levels: [parent.level, namespace.level],
      enabled: [parent.isLevelEnabled('info'), namespace.isLevelEnabled('trace')],
    },
    () => process.disconnect()
  );
});
