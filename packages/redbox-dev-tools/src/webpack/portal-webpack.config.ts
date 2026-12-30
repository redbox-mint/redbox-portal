import { createRequire } from 'node:module';
import * as path from 'path';
import type { Configuration } from 'webpack';

// Plugins (CommonJS require due to compatibility)
const require = createRequire(import.meta.url);

const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const CopyPlugin = require('copy-webpack-plugin');
const CssMinimizerPlugin = require('css-minimizer-webpack-plugin');

// Use process.cwd() as topDir (project root) instead of __dirname relative resolution
// because this config file will run from inside node_modules or compiled dist folder.
const topDir = process.cwd();
const outputDir = path.resolve(topDir, './.tmp/public');
const isDevelopmentAssetMode =
  process.env.REDBOX_ASSET_MODE === 'development' || process.env.NODE_ENV === 'development';
const enableCssMinimizerPlugin = process.env.WEBPACK_ENABLE_CSS_MINI_PLUGIN === 'true';

const redocDir = path.resolve(
  path.dirname(require.resolve('@researchdatabox/redbox-dev-tools/package')),
  'config/webpack'
);

export interface WebpackConfig {
  config: Configuration[];
  watch: boolean;
  watchOptions?: {
    ignored?: string[];
    aggregateTimeout?: number;
    poll?: number | boolean;
  };
}

export const webpack: WebpackConfig = {
  config: [
    {
      name: 'portal-assets',
      stats: {
        loggingDebug: ['sass-loader'],
      },
      mode: isDevelopmentAssetMode ? 'development' : 'production',
      // Angular owns its emitted HTML. Native HTML processing in webpack 5.111
      // re-minifies copied entry pages and passes unsupported embedded-script
      // options to Terser. Keep these bytes intact while minifying shared JS/CSS.
      experiments: { html: false },
      devtool: isDevelopmentAssetMode ? 'inline-cheap-source-map' : undefined,
      entry: './assets/default/default/js/client-script.js',
      output: {
        filename: './default/default/js/index.bundle.js',
        path: outputDir,
        library: 'redboxClientScript',
        publicPath: '/',
        clean: true,
      },
      plugins: [
        new MiniCssExtractPlugin({
          // Relative to 'output.path' above!
          filename: './default/default/styles/style.min.css',
        }),
        new CopyPlugin({
          patterns: [
            {
              // Copy files directly to the output folder, in the same folder structure.
              from: './assets',
              // The 'to' property is relative to 'output.path' above!
              to: './',
              globOptions: {
                // Ignore files that shouldn't be copied.
                ignore: ['*js/**/*', '**/*.gitkeep', '**/*.scss', '**/*.less'],
              },
            },
            // Copy vendor scripts directly to specific output path.
            {
              from: './node_modules/bootstrap/dist/js/bootstrap.bundle.min.js',
              to: './default/default/js/',
            },
            {
              from: './node_modules/jquery/dist/jquery.min.js',
              to: './default/default/js/',
            },
          ],
        }),
      ],
      module: {
        rules: [
          {
            // Compile scss files referenced in entry file to css files.
            test: /\.(sa|sc|c)ss$/,
            exclude: /\.\.\/angular/,
            use: [
              { loader: MiniCssExtractPlugin.loader, options: { publicPath: '../../../' } },
              'css-loader',
              { loader: 'sass-loader', options: { implementation: require('redbox-sass') } },
            ],
            include: [path.resolve(topDir, './assets/styles'), path.resolve(topDir, './assets/default/default/styles')],
          },
          {
            // Compile referenced font files referenced in entry file to a separate file and exports the URL
            test: /\.(woff2?|ttf|otf|eot|svg)$/,
            type: 'asset/resource',
            exclude: /\.\.\/angular/,
          },
          {
            // extract inline svg files to separate resources (needed for bootstrap and the redbox loading svg)
            mimetype: 'image/svg+xml',
            scheme: 'data',
            type: 'asset/resource',
            generator: {
              filename: 'icons/[hash].svg',
            },
          },
        ],
      },
      optimization: {
        minimizer:
          !isDevelopmentAssetMode || enableCssMinimizerPlugin
            ? [
                // For webpack@5 you can use the `...` syntax to extend existing minimizers (i.e. `terser-webpack-plugin`), uncomment the next line
                `...`,
                new CssMinimizerPlugin(),
              ]
            : undefined,
        minimize: !isDevelopmentAssetMode,
      },
      ignoreWarnings: [
        {
          // ignore warnings from sass-loader raised by files in node_modules
          message: /Deprecation Warning on [^\n]*? of file[^\n]*?\/node_modules\/[^\n]*?:/,
          module: /sass-loader/,
        },
      ],
    },
    {
      // Run after the clean portal build. The stable full stylesheet remains
      // available to every page and to installations without this extra bundle.
      name: 'admin-initial',
      experiments: { html: false },
      dependencies: ['portal-assets'],
      entry: './assets/styles/admin-initial.scss',
      mode: isDevelopmentAssetMode ? 'development' : 'production',
      devtool: false,
      output: {
        path: outputDir,
        filename: './default/default/js/admin-initial.js',
        publicPath: '/',
      },
      plugins: [
        new MiniCssExtractPlugin({ filename: './default/default/styles/admin-initial.[contenthash:12].min.css' }),
      ],
      module: {
        rules: [
          {
            test: /\.scss$/,
            use: [
              { loader: MiniCssExtractPlugin.loader, options: { publicPath: '../../../' } },
              'css-loader',
              { loader: 'sass-loader', options: { implementation: require('redbox-sass') } },
            ],
          },
          {
            test: /\.(woff2?|ttf|otf|eot|svg)$/,
            type: 'asset/resource',
          },
          {
            mimetype: 'image/svg+xml',
            scheme: 'data',
            type: 'asset/resource',
            generator: { filename: 'icons/[hash].svg' },
          },
        ],
      },
      optimization: { minimizer: ['...', new CssMinimizerPlugin()], minimize: !isDevelopmentAssetMode },
    },
    {
      name: 'api-docs',
      experiments: { html: false, outputModule: true },
      module: {
        // Preserve runtime module URLs for the badges and avoid embedding local build paths.
        parser: { javascript: { importMeta: false } },
        rules: [
          {
            test: /[\\/]redoc[\\/]bundles[\\/]redoc\.js$/,
            // Resolve attribution images relative to the served ES module.
            parser: { url: false },
            use: path.resolve(redocDir, 'redoc-library-loader.cjs'),
          },
        ],
      },
      dependencies: ['portal-assets'],
      // The published library also embeds its own older DOMPurify.
      // Bundle the library with our pinned dependencies so security fixes
      // also reach the API documentation asset served by the portal.
      mode: isDevelopmentAssetMode ? 'development' : 'production',
      // Keep development builds compatible with the portal's script policy.
      devtool: false,
      entry: path.resolve(redocDir, 'redoc-standalone.cjs'),
      output: {
        filename: './default/default/js/redoc.standalone.js',
        path: outputDir,
        library: { type: 'module' },
      },
    },
  ],
  watch: false,
  watchOptions: {
    ignored: ['support/**/*', 'node_modules/**/*'],
  },
};
