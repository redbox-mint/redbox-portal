#!/usr/bin/env node
'use strict';

async function runWebpack(webpack, options, env = process.env, log = console) {
  if (env.WEBPACK_SKIP === 'true') return;
  if (!options || !Array.isArray(options.config) || options.config.length === 0)
    throw new Error('Webpack requires an explicit nonempty config array');
  const configs = options.config.map(config => ({
    ...config,
    ...(env.WEBPACK_CSS_MINI === 'true' ? { optimization: { ...config.optimization, minimize: true } } : {}),
  }));
  const compiler = webpack(configs);
  try {
    const stats = await new Promise((resolve, reject) => compiler.run((error, result) => {
      if (error) reject(error);
      else resolve(result);
    }));
    if (!stats) throw new Error('Webpack returned no compilation statistics');
    log.log(stats.toString({ colors: Boolean(process.stdout.isTTY), chunks: false }));
    if (stats.hasErrors()) throw new Error('Webpack compilation failed');
  } finally {
    await new Promise((resolve, reject) => compiler.close(error => error ? reject(error) : resolve()));
  }
}
module.exports = { runWebpack };

if (require.main === module && process.env.WEBPACK_SKIP !== 'true') {
  // The isolated Docker stage has Core's source config and plugins, but no dist.
  const { createRequire } = require('node:module');
  const fromCore = createRequire(require.resolve('../../redbox-core/package.json'));
  fromCore('ts-node').register({
    project: fromCore.resolve('./tsconfig.json'),
    transpileOnly: true,
  });
  const { webpack: options } = fromCore('./src/config/webpack.config.ts');
  runWebpack(fromCore('webpack'), options)
    .catch(error => { console.error(error); process.exitCode = 1; });
}
