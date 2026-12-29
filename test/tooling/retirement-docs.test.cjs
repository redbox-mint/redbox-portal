'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const wiki = name => read(`support/wiki/${name}.md`);
const blocks = text => [...text.matchAll(/^[ \t]*```(\w*)\n([\s\S]*?)^[ \t]*```/gm)].map(m => ({language: m[1], code: m[2]}));
const sample = (text, marker) => {
  const selected = blocks(text).find(b => b.code.includes(marker));
  assert.ok(selected, `Missing executable example: ${marker}`);
  return selected.code;
};
test('README diagnostics use the current executable and readiness boundary', () => {
  const guide = read('README.md');
  assert.doesNotMatch(guide, /STARTUP_TIMING|SHIM_VERBOSE|node app\.js|completion of the Sails/);
  assert.match(guide, /\/readyz/);
  assert.ok(fs.existsSync(path.join(root, 'app.express.cjs')));
});

test('configuration guides select explicit data', () => {
  const names = ['AppConfig-Secrets', 'Configuring-Record-Forms', 'Configuring-Record-Types-in-ReDBox',
    'Configuring-Lookup-(Mint)-Records', 'Configuring-Email-Notifications', 'Configuring-Record-Workflows',
    'Configuring-the-search-page-for-a-record-type', 'Configuring-Related-Records', 'Server-Side-Form-Validation-Operations',
    'Record-Schema-Contract-Operations', 'Using-a-Repeatable-Contributor-Component-to-Define-Record-Permissions'];
  for (const name of names) {
    assert.match(wiki(name), /REDBOX_APPLICATION_CONFIG|explicit v6 configuration/iu, name);
    assert.doesNotMatch(wiki(name), /config\/(?:form|workflow|recordtype|emailnotification|recordValidation|solr|vocab|dashboardtype|local)\.js/u, name);
  }
  assert.match(sample(wiki('AppConfig-Secrets'), 'appConfigSecrets'), /aws-secrets-manager/);
  assert.equal(sample(wiki('Record-Schema-Contract-Contributors'), 'exampleValueContract'),
    read('support/documentation/examples/record-contract-contributor.ts'));
  assert.match(sample(read('README.md'), 'npm run dev:run'), /export REDBOX_SESSION_SECRET=/);
  assert.match(read('support/development/docker-compose.yml'), /REDBOX_SESSION_SECRET:.*\?Set REDBOX_SESSION_SECRET/);
});

test('shipped guidance uses the owned application', () => {
  const directory = path.join(root, 'packages/redbox-dev-tools/skills');
  const files = fs.readdirSync(directory, {recursive: true}).filter(p => p.endsWith('.md'));
  for (const file of files) {
    const guide = fs.readFileSync(path.join(directory, file), 'utf8');
    assert.doesNotMatch(guide, /Controllers\.Core\.Controller|this\.sendResp|Controllers use `init|Sails \+ EJS|Sails lifted|CacheService\.getNgAppFileHash|RenderViewController\.render|`sails` capabilities|via shims|use the global service reference|CSRF globally in Sails config/, file);
  }
});
