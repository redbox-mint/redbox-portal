'use strict';

const { createRequire } = require('node:module');
const path = require('node:path');
const { lookupFiles } = require('mocha/lib/cli/lookup-files.js');
const { loadOptions } = require('mocha/lib/cli/options.cjs');
const { ONE_AND_DONE_ARGS } = require('mocha/lib/cli/one-and-dones.js');
const { minimatch } = createRequire(require.resolve('mocha/package.json'))('minimatch');
const typeScriptExtension = /\.(?:[cm]?ts|tsx)$/i;

function matchingFiles(selector, extensions, recursive, ignore = []) {
  const matches = []
    .concat(lookupFiles(selector, extensions, recursive) ?? [])
    .filter(file => !ignore.some(pattern => minimatch(file, pattern, { windowsPathsNoEscape: true })));
  if (!matches.length) throw new Error(`Cannot find any runnable test files matching "${selector}"`);
  return matches;
}

function rejectTypeScript(file, project) {
  if (!typeScriptExtension.test(file)) return;

  const ts = require('typescript');
  const config = ts.getParsedCommandLineOfConfigFile(
    path.resolve(project),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic() {},
    }
  );
  const source = path.resolve(file);
  const output = config?.fileNames.includes(source)
    ? ts
        .getOutputFileNames(config, source, !ts.sys.useCaseSensitiveFileNames)
        .find(name => /\.(?:[cm]?js|jsx)$/.test(name))
    : undefined;
  const hint = output ? ` "${path.relative(process.cwd(), output)}"` : '';
  throw new Error(`TypeScript test selector resolved to "${file}". Select the compiled JavaScript${hint}.`);
}

function checkMochaSelectors(args, project) {
  const options = loadOptions(args);
  if ([...ONE_AND_DONE_ARGS].some(option => option in options)) return;
  for (const selector of options._) {
    for (const file of matchingFiles(selector, options.extension, options.recursive, options.ignore)) {
      rejectTypeScript(file, project);
    }
  }
  for (const file of options.file ?? []) {
    rejectTypeScript(file, project);
  }
  if (!options._.length && options.extension.some(extension => typeScriptExtension.test(`.${extension}`))) {
    throw new Error('Select the compiled JavaScript tests explicitly when setting a TypeScript extension.');
  }
}

module.exports = { matchingFiles, checkMochaSelectors };
