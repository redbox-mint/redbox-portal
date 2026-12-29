#!/usr/bin/env node
'use strict';
const path = require('node:path');
const { parseArgs } = require('node:util');
const root = path.resolve(__dirname, '../..');

async function run(args, environment, output, createPortal) {
  environment.REDBOX_FIGSHARE_ADMIN = 'true';
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    'confirmed-return': { type: 'string' }, 'settled-metadata': { type: 'string' },
    oid: { type: 'string' }, username: { type: 'string' }, 'article-id': { type: 'string' }, 'owner-id': { type: 'string' }, receipt: { type: 'string' }, 'file-id': { type: 'string' }, apply: { type: 'boolean', default: false }, help: { type: 'boolean' }
  } });
  const action = positionals[0];
  if (values.help || positionals.length !== 1 || !['inspect', 'reconcile', 'abandon-create', 'link', 'relink', 'resume', 'reset-publish', 'migrate', 'bind-file', 'resume-upload'].includes(action) || !values.username) {
    output.log('node support/figshare/admin.js <inspect|reconcile|link|relink|resume|reset-publish|migrate|bind-file|resume-upload> --username ADMIN [--oid OID] [--article-id ID --owner-id ACCOUNT_ID] [--receipt KEY --file-id ID] [--confirmed-return SUBMITTED_AT | --settled-metadata ATTEMPT] [--apply]');
    output.log('Changes default to dry-run. Pause Figshare workers before applying migration or repairs. No command publishes or transfers ownership.');
    output.log('Migration scans all records. --oid and --article-id do not limit its scope. --owner-id ACCOUNT_ID applies to every legacy article verification.');
    output.log('Only confirm a specific attempt after the provider confirms permanent return or settlement. A private read is insufficient.');
    output.log('For unresolved creates use reconcile, then resume a unique match or contact institutional support. abandon-create is disabled.');
    return values.help ? 0 : 1;
  }
  const { REDBOX_APPLICATION_CONFIG, REDBOX_ENVIRONMENT_CONFIG, REDBOX_LOCAL_CONFIG, ...env } = environment;
  const portal = await createPortal({
    appPath: root,
    environment: env.NODE_ENV || 'production',
    env,
    argv: [],
    files: {
      application: REDBOX_APPLICATION_CONFIG,
      environment: REDBOX_ENVIRONMENT_CONFIG,
      local: REDBOX_LOCAL_CONFIG,
    },
    log: require('@researchdatabox/sails-ng-common').nothingLogger,
  });
  let result;
  let failed = false;
  try {
    // Initialization owns the repositories and providers. Activation starts queue consumers.
    await portal.application.initialize();
    result = await portal.providers.figshare.get().administration.figshareAdmin({ action, oid: values.oid, username: values.username, articleId: values['article-id'], ownerId: values['owner-id'], apply: values.apply, confirmedReturn: values['confirmed-return'], settledMetadata: values['settled-metadata'], receipt: values.receipt, fileId: values['file-id'] });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await portal.application.stop();
    } catch {
      if (!failed) throw new Error('Figshare administration shutdown failed. Check state before retrying.');
      output.error('Figshare administration shutdown also failed.');
    }
  }
  output.log(JSON.stringify(result, null, 2));
  return 0;
}

module.exports = { run };
if (require.main === module) {
  process.chdir(root);
  run(process.argv.slice(2), process.env, console, options =>
    require('@researchdatabox/redbox-core/portal').createPortalApplication(options)
  ).then(code => { process.exitCode = code; }, error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
