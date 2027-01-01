#!/usr/bin/env node
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export async function runWebpack(webpack, options, env = process.env, log = console) {
  if (env.WEBPACK_SKIP === 'true') return;
  if (!options || !Array.isArray(options.config) || options.config.length === 0)
    throw new Error('Webpack requires an explicit nonempty config array');
  const configs = options.config.map(config => ({
    ...config,
    ...(env.WEBPACK_CSS_MINI === 'true' ? { optimization: { ...config.optimization, minimize: true } } : {}),
  }));
  const compiler = webpack(configs);
  try {
    await new Promise((resolve, reject) =>
      compiler.run((error, stats) => {
        if (error) return reject(error);
        log.log(stats.toString({ colors: Boolean(process.stdout.isTTY), chunks: false }));
        if (stats.hasErrors()) reject(new Error('Webpack compilation failed'));
        else resolve();
      })
    );
  } finally {
    await new Promise((resolve, reject) => compiler.close(error => (error ? reject(error) : resolve())));
  }
}
const api = { runWebpack };
export default api;
export { api as 'module.exports' };

if (import.meta.main && process.env.WEBPACK_SKIP !== 'true') {
  runWebpack(require('webpack'), require('../dist/webpack/portal-webpack.config.js').webpack).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
