/**
 * Webpack Config
 * (sails.config.webpack)
 */

import * as path from 'path';
import type { Configuration } from 'webpack';

// Plugins (CommonJS require due to compatibility)
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const CopyPlugin = require('copy-webpack-plugin');
const CssMinimizerPlugin = require('css-minimizer-webpack-plugin');

// Use process.cwd() as topDir (project root) instead of __dirname relative resolution
// because this config file will run from inside node_modules or compiled dist folder.
const topDir = process.cwd();
const outputDir = path.resolve(topDir, './.tmp/public');
const isDevelopmentAssetMode = process.env.REDBOX_ASSET_MODE === 'development' || process.env.NODE_ENV === 'development';
const enableCssMinimizerPlugin = process.env.WEBPACK_ENABLE_CSS_MINI_PLUGIN === 'true';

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
                loggingDebug: ["sass-loader"],
            },
            mode: isDevelopmentAssetMode ? 'development' : 'production',
            // Preserve Angular-generated HTML while minifying shared JavaScript and CSS.
            experiments: { html: false },
            devtool: isDevelopmentAssetMode ? 'inline-cheap-source-map' : undefined,
            entry: {
                main: ['./assets/default/default/styles/default-fonts.css', './assets/default/default/js/client-script.js'],
                'admin-initial': ['./assets/default/default/styles/default-fonts.css', './assets/styles/admin-initial.scss'],
            },
            output: {
                filename: ({ chunk }) => chunk?.name === 'main'
                    ? './default/default/js/index.bundle.js' : './default/default/js/[name].js',
                path: outputDir,
                library: 'redboxClientScript',
                publicPath: '/',
                clean: true,
            },
            plugins: [
                new MiniCssExtractPlugin({
                    // Relative to 'output.path' above!
                    filename: ({ chunk }: { chunk: { name: string } }) => chunk.name === 'main'
                        ? './default/default/styles/style.min.css'
                        : chunk.name === 'admin-initial'
                            ? './default/default/styles/[name].[contenthash:12].min.css'
                            : './default/default/styles/[name].min.css',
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
                                ignore: [
                                    '*js/**/*',
                                    '**/*.gitkeep',
                                    '**/*.scss',
                                    '**/*.less',
                                ]
                            }
                        },
                        // Copy vendor scripts directly to specific output path.
                        {
                            from: './node_modules/bootstrap/dist/js/bootstrap.bundle.min.js',
                            to: './default/default/js/'
                        },
                        {
                            from: './node_modules/jquery/dist/jquery.min.js',
                            to: './default/default/js/'
                        }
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
                            { loader: MiniCssExtractPlugin.loader, options: { publicPath: 'auto' } },
                            "css-loader",
                            { loader: "sass-loader", options: { implementation: require('redbox-sass') } },
                        ],
                        include: [path.resolve(topDir, './assets/styles'), path.resolve(topDir, './assets/default/default/styles')]
                    },
                    {
                        // Keep content-versioned default font URLs predictable for EJS preloads.
                        test: /fonts[\\/]google[\\/].*\.woff2$/,
                        type: 'asset/resource',
                        generator: { filename: 'fonts/google/[name][ext]' },
                    },
                    {
                        // Compile referenced font files referenced in entry file to a separate file and exports the URL
                        test: /\.(woff2?|ttf|otf|eot|svg)$/,
                        type: 'asset/resource',
                        exclude: [/\.\.\/angular/, /fonts[\\/]google[\\/]/]
                    },
                    {
                        // extract inline svg files to separate resources (needed for bootstrap and the redbox loading svg)
                        mimetype: 'image/svg+xml',
                        scheme: 'data',
                        type: 'asset/resource',
                        generator: {
                            filename: 'icons/[hash].svg'
                        }
                    },
                ]
            },
            optimization: {
                minimizer: !isDevelopmentAssetMode || enableCssMinimizerPlugin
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
                }
            ],
        },
        {
            name: 'api-docs',
            experiments: { outputModule: true },
            module: {
                rules: [{
                    test: /[\\/]redoc[\\/]bundles[\\/]redoc\.js$/,
                    use: path.resolve(__dirname, '../../browser/redoc-library-loader.cjs'),
                }],
            },
            dependencies: ['portal-assets'],
            // The published library also embeds its own older DOMPurify.
            // Bundle the library with our pinned dependencies so security fixes
            // also reach the API documentation asset served by the portal.
            mode: isDevelopmentAssetMode ? 'development' : 'production',
            entry: path.resolve(__dirname, '../../browser/redoc-standalone.js'),
            output: {
                filename: './default/default/js/redoc.standalone.js',
                path: outputDir,
                library: { type: 'module' },
            },
        }
    ],
    watch: false,
    watchOptions: {
        ignored: [
            "support/**/*",
            "node_modules/**/*"
        ]
    }
};
