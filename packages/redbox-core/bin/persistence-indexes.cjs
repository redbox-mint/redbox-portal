#!/usr/bin/env node
// Deployment boundary: typed operational config and offline extension declarations.
const path = require('node:path');
const usage =
  'Usage: npm run persistence:indexes -- [--inspect|--ensure] [--app <directory>] [--config <module>] [--environment <name>] [--environment-config <module>] [--local-config <module>]';
const usageError = new Error('usage');

async function main() {
  const args = process.argv.slice(2);
  let mode = 'inspect';
  let appPath = process.cwd();
  const {
    REDBOX_APPLICATION_CONFIG: application,
    REDBOX_ENVIRONMENT_CONFIG: environmentFile,
    REDBOX_LOCAL_CONFIG: local,
    ...env
  } = process.env;
  let environment = env.NODE_ENV || 'development';
  const selected = new Set();
  const files = {};
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--help') {
      console.log(usage);
      return;
    }
    const isMode = argument === '--inspect' || argument === '--ensure';
    const key = isMode ? 'mode' : argument;
    if (selected.has(key)) throw usageError;
    selected.add(key);
    if (isMode) {
      mode = argument.slice(2);
      continue;
    }
    if (
      !['--app', '--config', '--environment', '--environment-config', '--local-config'].includes(argument) ||
      !args[index + 1] ||
      args[index + 1].startsWith('--')
    )
      throw usageError;
    const value = args[++index];
    if (argument === '--app') appPath = path.resolve(value);
    else if (argument === '--environment') environment = value;
    else
      files[argument === '--config' ? 'application' : argument === '--environment-config' ? 'environment' : 'local'] =
        value;
  }
  // Explicit flags override only their own layer. Never pass file selectors as deployment values.
  for (const [key, fallback] of Object.entries({ application, environment: environmentFile, local })) {
    const file = Object.hasOwn(files, key) ? files[key] : fallback;
    if (file === undefined) continue;
    if (!file.trim()) throw new Error('Invalid configuration file selector');
    files[key] = path.resolve(appPath, file);
  }
  const { runIndexMaintenance } = require('../dist/maintenance/indexes');
  const report = await runIndexMaintenance({ appPath, mode, environment, files, env });
  console.log(JSON.stringify(report));
  if (!report.ready) {
    console.error(
      'Indexes are not ready. Review duplicates, definitions and collation; stop writers before explicit --ensure. No data repair or index removal performed; owned connections closed.'
    );
    process.exitCode = 2;
  }
}
main().catch(error => {
  if (error === usageError) {
    console.error(usage);
    process.exitCode = 2;
  } else {
    console.error(
      'Persistence index preparation failed. Check typed operational configuration, selected v6 extensions, MongoDB connectivity and permissions. Legacy application configuration directories are not loaded.'
    );
    process.exitCode = 1;
  }
});
