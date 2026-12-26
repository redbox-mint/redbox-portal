/**
 * app.js
 *
 * Use `app.js` to run your app without `sails lift`.
 * To start the server, run: `node app.js`.
 *
 * This is handy in situations where the sails CLI is not relevant or useful.
 *
 * For example:
 *   => `node app.js`
 *   => `forever start app.js`
 *   => `node debug app.js`
 *   => `modulus deploy`
 *   => `heroku scale`
 *
 *
 * The same command-line arguments are supported, e.g.:
 * `node app.js --silent --port=80 --prod`
 */

// Ensure we're in the project directory, so cwd-relative paths work as expected
// no matter where we actually lift from.
// > Note: This is not required in order to lift, but it is a convenient default.
process.chdir(__dirname);

// process.uptime() includes the time before this entrypoint began executing.
const startupTimingEnabled = process.env.STARTUP_TIMING === 'true';
/**
 * Log a startup milestone in milliseconds since process start when timing is enabled.
 * @param {string} stage Name of the completed startup stage.
 */
function reportStartupTiming(stage) {
  if (startupTimingEnabled) {
    console.info(`[redbox-startup] ${stage}: ${(process.uptime() * 1000).toFixed(1)}ms since process start`);
  }
}

// Attempt to import `sails`.
var sails;
try {
  sails = require('sails');
} catch (e) {
  console.error(
    'To run an app using `node app.js`, you usually need to have a version of `sails` installed in the same directory as your app.'
  );
  console.error('To do that, run `npm install sails`');
  console.error('');
  console.error(
    'Alternatively, if you have sails installed globally (i.e. you did `npm install -g sails`), you can use `sails lift`.'
  );
  console.error(
    'When you run `sails lift`, your app will still use a local `./node_modules/sails` dependency if it exists,'
  );
  console.error("but if it doesn't, the app will run with the global sails instead!");
  return;
}

reportStartupTiming('Sails module loaded');

// --•
// Try to get `rc` dependency (for loading `.sailsrc` files).
var rc;
try {
  rc = require('rc');
} catch (e0) {
  try {
    rc = require('sails/node_modules/rc');
  } catch (e1) {
    console.error('Could not find dependency: `rc`.');
    console.error('Your `.sailsrc` file(s) will be ignored.');
    console.error('To resolve this, run:');
    console.error('npm install rc --save');
    rc = function () {
      return {};
    };
  }
}

// --•
// ReDBox Loader - Generate shims before Sails lifts
// This ensures models, policies, middleware, and responses exist before
// Sails hooks try to load them, eliminating race conditions.
const { generateAllShims } = require('@researchdatabox/redbox-core');
reportStartupTiming('Core module loaded');

// Generate shims and then lift Sails
generateAllShims(__dirname, {
  forceRegenerate: process.env.REGENERATE_SHIMS === 'true',
  verbose: process.env.SHIM_VERBOSE === 'true',
})
  .then(({ recordContractContributorState }) => {
    reportStartupTiming('Shims ready');
    if (startupTimingEnabled) {
      sails.once('lifted', () => reportStartupTiming('Lift complete'));
    }
    // Start server
    const sailsConfig = rc('sails');
    sailsConfig.recordContractContributorState = recordContractContributorState;
    const directory = process.env.REDBOX_DASHBOARD_PREFLIGHT_DIR;
    if (directory === undefined) return sails.lift(sailsConfig);

    // Load resolved config and Waterline only. Never initialise the server,
    // run bootstrap or fall through to a normal lift on a preflight error.
    sailsConfig.blueprints = false;
    sailsConfig.loadHooks = ['moduleloader', 'userconfig', 'userhooks', 'orm', 'services'];
    sailsConfig.models = { ...sailsConfig.models, migrate: 'safe' };
    sails.load(sailsConfig, async err => {
      try {
        if (err || !directory.trim()) throw Error('Invalid preflight configuration');
        await sails.services.dashboardconfigservice.writeLegacyPreflight(directory);
        console.info('Dashboard preflight complete. Review report.json and resolutions.json.');
        process.exit(0);
      } catch {
        console.error('Dashboard preflight failed. Check database read access, brand configuration and a new output directory.');
        process.exit(1);
      }
    });
  })
  .catch(err => {
    console.error('Fatal: Failed to generate shims before lift');
    console.error(err);
    process.exit(1);
  });
