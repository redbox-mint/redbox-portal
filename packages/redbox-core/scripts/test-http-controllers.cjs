const { spawnSync } = require('node:child_process');
const { globSync, realpathSync, statSync } = require('node:fs');
const { constants } = require('node:os');
const path = require('node:path');
const collectFiles = require('mocha/lib/cli/collect-files.cjs');
const { loadOptions } = require('mocha/lib/cli/options.cjs');

const mocha = require.resolve('mocha/bin/mocha.js');
const source = 'test/http/fastify/*.test.ts';
const expected = globSync(source)
  .sort((left, right) => left.localeCompare(right, 'en'))
  .map(file => path.join('dist-test/redbox-core', file.replace(/\.ts$/, '.js')));
if (!expected.length) throw new Error(`No HTTP controller sources match ${source}`);
const missing = expected.filter(file => !statSync(file, { throwIfNoEntry: false })?.isFile());
if (missing.length) throw new Error(`Missing compiled HTTP controller specs:\n${missing.join('\n')}`);

const args = [
  '--no-config',
  '--no-package',
  '--timeout',
  '10000',
  '--require',
  'chai',
  '--require',
  'dist-test/redbox-core/test/setup.js',
  '--exit',
  ...process.argv.slice(2),
];
const { _: spec, file = [], ...options } = loadOptions(args);
const { files, unmatchedFiles } = collectFiles({
  spec: [...expected, ...spec],
  file,
  extension: options.extension,
  ignore: options.ignore ?? [],
  recursive: options.recursive,
  sort: options.sort,
});
if (unmatchedFiles.length) throw new Error(`Mocha preloads missing: ${unmatchedFiles.map(item => item.pattern)}`);
const unique = [...new Set(files.map(file => realpathSync(require.resolve(file))))];
const flags = Object.entries(options).flatMap(([name, value]) => {
  if (typeof value === 'boolean') return [value ? `--${name}` : `--no-${name}`];
  return [value].flat().map(item => `--${name}=${item}`);
});

function run(mochaArgs) {
  const result = spawnSync(process.execPath, [mocha, ...mochaArgs], { stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 128 + constants.signals[result.signal];
}

// Mocha evaluates test filters after loading the suites. Keep focused invocations
// together so --fail-zero tests the entire selection and --file keeps its order.
if (options.grep || options.fgrep || options['dry-run']) {
  process.exitCode = run([...flags, '--fail-zero', ...unique]);
} else {
  // Packed installs and native ESM modules remain cached for the life of a
  // process. Release them between groups and keep real-service fixtures serial.
  const groupSize = 8;
  const total = Math.ceil(unique.length / groupSize);
  // Partition complete batches after resolving --file and removing duplicates.
  // Each CircleCI worker has its own MongoDB and Solr. Local runs use one worker.
  const workers = Number(process.env.CIRCLE_NODE_TOTAL ?? 1);
  const index = Number(process.env.CIRCLE_NODE_INDEX ?? (workers === 1 ? 0 : NaN));
  if (
    !Number.isInteger(workers) ||
    workers < 1 ||
    workers > total ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= workers
  ) {
    throw new Error(`Invalid HTTP controller worker index ${index} of ${workers} for ${total} groups`);
  }
  const junit = process.env.HTTP_CONTROLLER_JUNIT_DIR;
  let executed = 0;
  let failed = 0;
  for (let start = index * groupSize; start < unique.length; start += workers * groupSize) {
    const batch = unique.slice(start, start + groupSize);
    executed += batch.length;
    const group = start / groupSize + 1;
    console.log(`HTTP controllers group ${group}/${total}: ${batch.map(item => path.basename(item)).join(', ')}`);
    // CircleCI truncates long logs. Give every Mocha process a distinct report
    // so failures from the first batch are still visible after the last one.
    const report = junit
      ? ['--reporter', 'xunit', '--reporter-option', `output=${path.join(junit, 'controllers-' + group + '.xml')}`]
      : [];
    const status = run([...flags, ...report, '--fail-zero', ...batch]);
    if (status !== 0) {
      console.error(`HTTP controllers group ${group} exited ${status}`);
      process.exitCode ||= status;
      failed++;
    }
  }
  const groups = Math.ceil(executed / groupSize);
  console.log(
    `HTTP controllers: ${executed} specs in ${groups} group${groups === 1 ? '' : 's'}, ${failed} groups failed.`
  );
}
