import { requireFromCore } from '../utilities/modulePaths.mjs';
/** @deprecated Use the typed portal configuration from redbox-dev-tools. */
export interface WebpackConfig {
  // Legacy callers can pass this array to webpack without making its types a
  // dependency of every core consumer.
  // oxlint-disable-next-line typescript/no-explicit-any
  config: any[];
  watch: boolean;
  watchOptions?: {
    ignored?: string[];
    aggregateTimeout?: number;
    poll?: number | boolean;
  };
}

function loadWebpackConfig(): WebpackConfig {
  let entry: string;
  try {
    entry = requireFromCore.resolve('@researchdatabox/redbox-dev-tools/dist/webpack/portal-webpack.config.js');
  } catch (cause) {
    throw new Error('Config.webpack requires a built @researchdatabox/redbox-dev-tools installation', { cause });
  }
  return requireFromCore(entry).webpack;
}

/** @deprecated Import the portal webpack configuration from redbox-dev-tools. */
export const webpack: WebpackConfig = {
  get config() {
    return loadWebpackConfig().config;
  },
  set config(value) {
    loadWebpackConfig().config = value;
  },
  get watch() {
    return loadWebpackConfig().watch;
  },
  set watch(value) {
    loadWebpackConfig().watch = value;
  },
  get watchOptions() {
    return loadWebpackConfig().watchOptions;
  },
  set watchOptions(value) {
    loadWebpackConfig().watchOptions = value;
  },
};
