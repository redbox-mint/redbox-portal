import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as sinon from 'sinon';
import { checkLanguage } from '../../src/hook-migration/presentation';
import { verify, verifyPackage } from '../../src/hook-migration/verify';
import { apply } from '../../src/hook-migration/apply';
import { json, publish, readJson } from '../../src/hook-migration/files';
import { planMigration } from '../../src/hook-migration/plan';
import { generateHookArchetype } from '../../src/templates/hook-archetype';

describe('migrate-hook presentation', function () {
  this.timeout(60000);
  let root: string;
  const file = (name: string) => path.join(root, name);
  const planFile = () => file('review/plan.json');
  const options = () => ({ from: file('old'), to: file('new'), out: file('review'), v4Base: file('base') });
  function plan() {
    const result = planMigration(options());
    publish(result.plan.out, result.reports);
    return result.plan;
  }
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-'));
    fs.cpSync(path.join(__dirname, '../resources/hook-migration/two-step'), root, { recursive: true });
    // The workspace core has a release placeholder. Model an installed release.
    sinon.stub(require('../../src/hook-migration/discovery'), 'registryVersion').value('5.1.2');
    generateHookArchetype({
      cwd: file('new'),
      packageName: '@org/client',
      hookName: 'client',
      coreVersion: '5.1.2',
      recordStarter: true,
    });
  });
  afterEach(() => {
    sinon.restore();
    fs.rmSync(root, { recursive: true, force: true });
  });
  function write(name: string, data: string | Buffer) {
    fs.mkdirSync(path.dirname(file('old/' + name)), { recursive: true });
    fs.writeFileSync(file('old/' + name), data);
  }

  for (const version of ['v4.6.1', 'v5']) it('accepts full stock translation bundles from ' + version, async () => {
    const legacy = path.resolve(__dirname, '../resources/hook-migration/v4.6.1');
    const defaults = path.resolve(__dirname, '../../../../language-defaults');
    const locales = version === 'v4.6.1' ? fs.readdirSync(legacy).map(f => path.basename(f, '.json'))
      : ['en', ...fs.readdirSync(path.join(defaults, 'demo'), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => 'demo/' + d.name)];
    for (const locale of locales) {
      const source = version === 'v4.6.1' ? path.join(legacy, locale + '.json') : path.join(defaults, locale, 'translation.json');
      write('assets/locales/' + locale + '/translation.json', fs.readFileSync(source));
    }
    plan();
    await apply(planFile(), false, false);
    for (const locale of locales) assert(fs.existsSync(file('new/language-defaults/' + locale + '/translation.json')));
    fs.mkdirSync(file('new/dist'), { recursive: true });
    fs.writeFileSync(file('new/dist/index.js'), 'module.exports = {};');
    verifyPackage(file('new'), file('new'), [], locales.map(l => 'language-defaults/' + l + '/translation.json'));
  });

  it('preserves plain search terms and hardened subjects while escaping HTML through core', async () => {
    const core = require('@researchdatabox/redbox-core');
    const common = require('@researchdatabox/sails-ng-common');
    fs.writeFileSync(file('base/config/dashboard.js'), 'exports.dashboardtype={standard:{formatRules:{filterBy:{}}}};');
    write('config/site.js', `exports.dashboardtype={standard:{formatRules:{filterBy:{},queryFilters:{rdmp:[
      {filterType:'text',filterFields:[{name:'Title',path:'metadata.title',template:'<%= value %>'}]}]}}}};
      exports.emailnotification={templates:{campus:{subject:'Review <%= record.metadata.title %>',template:'campus'}}};`);
    write('views/emailTemplates/campus.ejs', '<p><%= record.metadata.title %></p>');
    plan();
    await apply(planFile(), false, false);
    function read(key: string) {
      const source = fs.readFileSync(file('new/src/config/' + key + '.ts'), 'utf8');
      return JSON.parse(source.slice(source.indexOf('{'), source.lastIndexOf('}') + 1));
    }
    const cwd = process.cwd();
    const saved = ['sails', '_'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    try {
      const emailnotification = core.mergeRedboxConfig('emailnotification', core.Config.emailnotification, read('emailnotification'));
      Object.assign(globalThis, { _: require('lodash'), sails: { config: { ...core.Config, emailnotification,
        appUrl: 'https://example.org' }, services: {}, log: console } });
      const { data } = core.convertLegacyDashboardConfiguration({ recordTypes: [{ name: 'rdmp', steps: [{ name: 'draft' }] }],
        dashboardTypes: [{ name: 'standard', ...read('dashboardtype').standard }], views: {}, overrides: null });
      const filter = data.workflows.rdmp.draft.tableConfig.formatRules.queryFilters.rdmp[0].filterFields[0];
      const compiled = new core.TemplateService.Services.Template().buildClientHandlebars(filter.template);
      const render = common.handlebarsInstance().template(new Function('return ' + compiled)());
      const title = "O'Brien & <Smith>";
      assert.equal(render({ value: title }), title);
      process.chdir(file('new'));
      const service = new core.EmailService.Services.Email();
      service.updateChronicle = () => {};
      const result = await require('rxjs').lastValueFrom(service.buildFromTemplate('campus',
        { record: { metadata: { title: title + '\r\nInjected' } } }, {}));
      assert.equal(result.status, 200);
      assert.equal(result.subject, 'Review ' + title + 'Injected');
      assert.equal(result.body, '<p>O&#x27;Brien &amp; &lt;Smith&gt;\r\nInjected</p>');
    } finally {
      process.chdir(cwd);
      for (const [key, desc] of saved) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  });

  it('publishes nested typeaheads, reports, dashboard rows and strict mail with branded defaults', async () => {
    fs.writeFileSync(file('base/config/dashboard.js'), 'exports.dashboardtype={standard:{formatRules:{filterBy:{}}}};');
    write(
      'bootstrap-data/namedqueries/clientList.json',
      json({
        collectionName: 'record',
        brandIdFieldPath: 'metaMetadata.brandId',
        mongoQuery: {},
        queryParams: {},
        resultObjectMapping: { title: '<%= record.metadata.title %>' },
      })
    );
    write('assets/styles/_variables.scss', '$primary: #123456;');
    write('assets/styles/client.css', '.test { color: var(--rb-primary, #123456); }');
    write('assets/locales/en/translation.json', '{"client-greeting":"Hello","manage-users-password":"Password"}');
    write(
      'config/site.js',
      `
      exports.vocab={queries:{staff:{querySource:'solr',searchQuery:{baseQuery:'q=*:*',searchCore:'people'},
        queryField:{property:'name',type:'text'},resultObjectMapping:{
          'metadata.fullName':'<%= record.name %>','metadata.email':'record.email','metadata.orcid':'record.orcid'}}}};
      exports.reports={campus:{title:'Campus',reportSource:'database',databaseQuery:{queryName:'listRDMPRecords'},
        filter:[],columns:[{label:'Title',property:'title',template:'<%= data.title %>'}]}};
      exports.dashboardtype={standard:{formatRules:{filterBy:{}},tableConfig:{rowConfig:[
        {title:'Title',variable:'title',template:'<%= data.metadata.title %>'}]}}};
      exports.brandingConfigurationDefaults={menu:{showSearch:false}};
      exports.emailnotification={templates:{campus:{subject:'Hello <%= name %>',template:'campus'}}};`
    );
    const workflow = file('old/config/rdmp-workflow.js');
    const original = fs.readFileSync(workflow, 'utf8');
    plan();
    await assert.rejects(apply(planFile(), false, false), /DASHBOARD_PARITY|dashboard targets/);
    fs.writeFileSync(workflow, original.replaceAll('config: {', `config: {
      dashboard:{table:{rowConfig:[{title:'Title',variable:'title',template:'<%= data.metadata.title %>'}]}},`));
    const supported = fs.readFileSync(workflow, 'utf8');
    fs.writeFileSync(workflow, supported.replaceAll('data.metadata.title', 'data.unknown.title'));
    plan();
    await assert.rejects(apply(planFile(), false, false), /dashboard targets/);
    fs.writeFileSync(workflow, supported);
    write('legacy-form-config/title.js', `module.exports={class:'VocabField',definition:{name:'title',
      sourceType:'query',vocabQueryId:'staff',titleFieldName:'metadata.fullName',valueFieldName:'metadata.email'}};`);
    write('views/emailTemplates/campus.ejs', '<p><%= name %> <%= sails.config.appUrl %></p>');
    plan();
    await apply(planFile(), false, false);
    assert.equal(
      readJson(file('new/bootstrap-data/namedqueries/clientList.json')).resultObjectMapping.title,
      '{{record.metadata.title}}'
    );
    assert.equal(readJson(file('new/bootstrap-data/reports/campus.json')).columns[0].template, '{{title}}');
    assert.match(fs.readFileSync(file('new/src/config/dashboardtype.ts'), 'utf8'), /{{metadata.title}}/);
    assert.match(fs.readFileSync(file('new/src/config/emailnotification.ts'), 'utf8'), /Hello {{{name}}}/);
    assert.equal(
      fs.readFileSync(file('new/views/emailTemplates/campus.hbs'), 'utf8'),
      '<p>{{name}} {{sailsConfig.appUrl}}</p>'
    );
    assert.deepEqual(await apply(planFile(), false, false), []);
    const deps = 'new/node_modules/@researchdatabox/';
    const core = require.resolve('@researchdatabox/redbox-core/package.json');
    fs.mkdirSync(file(deps + 'redbox-core'), { recursive: true });
    fs.writeFileSync(file(deps + 'redbox-core/package.json'), json({ ...readJson(core), version: '5.1.2' }));
    fs.symlinkSync(path.join(path.dirname(core), 'dist'), file(deps + 'redbox-core/dist'), 'dir');
    fs.symlinkSync(path.resolve(__dirname, '../..'), file(deps + 'redbox-dev-tools'), 'dir');
    fs.symlinkSync(
      path.dirname(path.dirname(require.resolve('@types/node/package.json'))),
      file('new/node_modules/@types'),
      'dir'
    );
    await verify(planFile(), false, false);
  });

  it('serves rendered stylesheet links and copied images and fonts through portal middleware', async () => {
    const core = require('@researchdatabox/redbox-core');
    const express = require('express');
    const request = require('supertest');
    const css = '.site { color: #123456; }';
    const image = Buffer.from('89504e470d0a1a0aff', 'hex');
    const font = Buffer.from('774f463200', 'hex');
    write('assets/styles/client.css', css);
    write('assets/images/site/client.png', image);
    write('assets/fonts/client.woff2', font);
    plan();
    await apply(planFile(), false, false);
    const appPath = file('portal');
    const publicDir = file('portal/.tmp/public');
    fs.cpSync(file('new/assets'), publicDir, { recursive: true });
    const saved = ['sails', '_'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    try {
      const { middleware } = core.Config.http;
      for (const rootContext of ['', 'redbox']) {
        const config = { ...core.Config, appPath, http: { ...core.Config.http, rootContext } };
        Object.assign(globalThis, { _: require('lodash'), sails: { config, services: {}, log: console } });
        const app = express();
        const prefix = rootContext ? '/' + rootContext : '';
        app.use(prefix || '/', middleware.hookStaticAssets, middleware.brandingAndPortalAwareStaticRouter, express.static(publicDir));
        const html = require('ejs').render(fs.readFileSync(file('new/views/default/default/layout/head-extra.ejs'), 'utf8'),
          { BrandingService: new core.BrandingService.Services.Branding(), req: { params: { branding: 'default', portal: 'default' } } });
        const href = html.match(/href="([^"]+)"/)[1];
        assert.equal(href, prefix + '/styles/client-branding.css');
        await request(app).get(href).expect(200, css);
        await request(app).get(prefix + '/images/site/client.png').expect(200, image);
        await request(app).get(prefix + '/fonts/client.woff2').expect(200, font);
      }
    } finally {
      for (const [key, desc] of saved) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  });

  it('keeps core keys, binary assets, CSS and separate test vocabularies through re-planning', async () => {
    write('locales/en/translation.csv', 'Key,Message\r\nclient,"Hello, client"\r\n');
    write('assets/styles/client.css', '.client { color: var(--rb-primary, #234); }');
    const logo = Buffer.from('89504e470d0a1a0aff', 'hex');
    write('assets/images/client.png', logo);
    const seed = json({ slug: 'campus', name: 'Campus', type: 'flat', entries: [{ label: 'East', value: 'east' }] });
    write('bootstrap-data/vocabularies/campus.json', seed);
    write('support/bootstrap-data/vocabularies/demo.json', seed);
    plan();
    await apply(planFile(), false, false);
    const translation = readJson(file('new/language-defaults/en/translation.json'));
    assert.equal(translation.client, 'Hello, client');
    assert.equal(translation['mcp-server-name'], 'Connection name');
    assert.deepEqual(fs.readFileSync(file('new/assets/images/client.png')), logo);
    assert.match(
      fs.readFileSync(file('new/views/default/default/layout/head-extra.ejs'), 'utf8'),
      /client-branding.css/
    );
    assert(fs.existsSync(file('new/support/bootstrap-data/vocabularies/demo.json')));
    plan();
    assert.deepEqual(await apply(planFile(), false, false), []);
    fs.writeFileSync(file('new/assets/images/client.png'), 'human');
    plan();
    await assert.rejects(apply(planFile(), false, false), /EDITED_OUTPUT/);
  });

  it('maps recognised navigation and disabled, credential-free Figshare settings', async () => {
    write(
      'config/site.js',
      `
      exports.menu={items:[{id:'home',labelKey:'home',href:'/home'}],showSearch:true};
      exports.homePanels={panels:[{id:'site',titleKey:'local',columnClass:'col',iconClass:'icon',items:[]}]};
      exports.figshareAPI={baseURL:'https://example.org',frontEndURL:'https://example.org',mapping:{figshareItemType:'dataset'}};`
    );
    plan();
    await apply(planFile(), false, false);
    const source = fs.readFileSync(file('new/src/config/brandingConfigurationDefaults.ts'), 'utf8');
    const config = JSON.parse(source.slice('export default '.length, -2));
    assert.equal(config.figsharePublishing.enabled, false);
    assert.equal(config.figsharePublishing.connection.token, '');
    assert.equal(config.menu.items[0].id, 'home');
    assert.equal(config.homePanels.panels[0].titleKey, 'local');
  });

  it('resolves only production vocabulary seeds and refuses a flat typeahead result', () => {
    write(
      'legacy-form-config/title.js',
      "module.exports={class:'TreeSelector',definition:{name:'title',vocabRef:'campus'}};"
    );
    const seed = json({ slug: 'campus', name: 'Campus', type: 'flat', entries: [{ label: 'West', value: 'west' }] });
    write('support/bootstrap-data/vocabularies/campus.json', seed);
    assert(plan().findings.some(f => f.code === 'VOCAB_UNKNOWN'));
    write('bootstrap-data/vocabularies/campus.json', seed);
    assert(!plan().findings.some(f => f.code === 'VOCAB_UNKNOWN'));
    write(
      'legacy-form-config/title.js',
      "module.exports={class:'VocabField',definition:{name:'title',sourceType:'query',vocabQueryId:'staff',labelField:'metadata.fullName'}};"
    );
    write(
      'config/site.js',
      "exports.vocab={queries:{staff:{querySource:'solr',queryField:{type:'text',property:'name'},searchQuery:{searchCore:'people',baseQuery:'q=*:*'},resultObjectMapping:{fullName:'record.name'}}}};"
    );
    assert(plan().findings.some(f => f.code === 'VOCAB_MAPPING_REVIEW'));
    // The stock party lookup gives titleFieldName precedence over titleFieldArr.
    for (const [props, blocked] of [
      ["titleFieldName:'title',titleFieldArr:['fullName']", true],
      ["stringLabelToField:'title',titleFieldArr:['fullName']", true],
      ["titleFieldArr:['fullName']", false],
      ["stringLabelToField:'fullName'", false],
    ] as const) {
      write('legacy-form-config/title.js', `module.exports={class:'VocabField',definition:{
        name:'title',sourceType:'query',vocabQueryId:'staff',valueFieldName:'fullName',${props}}};`);
      assert.equal(plan().findings.some(f => f.code === 'VOCAB_MAPPING_REVIEW'), blocked, props);
    }
  });

  it('blocks canonical slug collisions and test reports from both config and package contents', () => {
    for (const slug of ['campus', 'campus-202405'])
      write('bootstrap-data/vocabularies/' + slug + '.json', json({slug, name:'Campus', type:'flat', entries:[{label:'West',value:'west'}]}));
    write('config/site.js', `exports.reports={'test-rdmp':{title:'Test',reportSource:'database',
      databaseQuery:{queryName:'listRDMPRecords'},filter:[],columns:[{label:'Title',property:'title'}]}};`);
    const codes = plan().findings.map(f => f.code);
    for (const code of ['VOCAB_SLUG_REVIEW', 'BOOTSTRAP_SEED_COLLISION', 'TEST_SEED_REVIEW']) assert(codes.includes(code), code);
    fs.mkdirSync(file('new/bootstrap-data/reports'), { recursive:true });
    fs.writeFileSync(file('new/bootstrap-data/reports/test-rdmp.json'), '{}');
    assert.throws(() => verifyPackage(file('new'), file('new')), /PACKAGE_CONTENTS/);
  });

  it('blocks missing core keys, collisions, hidden credentials and deferred presentation files', async () => {
    assert.throws(() => checkLanguage('language-defaults/en/translation.json', {}), /CORE_TRANSLATION_MISSING/);
    write('locales/en/translation.json', '{"hello":"Hello"}');
    write('assets/locales/en/translation.csv', 'Key,Message\nhello,Hi');
    plan();
    await assert.rejects(apply(planFile(), true, false), /DESTINATION_CONFLICT/);
    fs.unlinkSync(file('old/assets/locales/en/translation.csv'));
    write('views/default/default/layout.ejs', '<%= name %>');
    plan();
    await assert.rejects(apply(planFile(), 'presentation', false), /EJS_OVERRIDE_REVIEW/);
    write('views/default/default/layout.ejs', '<!-- APIToken=secret-value -->');
    assert(!json(plan()).includes('secret-value'));
    await assert.rejects(apply(planFile(), true, false), /SECRET_REVIEW/);
  });

  it('requires packed assets and excludes Sass and test fixtures', () => {
    fs.mkdirSync(file('new/dist'));
    fs.writeFileSync(file('new/dist/index.js'), 'module.exports={}');
    assert.throws(() => verifyPackage(file('new'), file('new'), [], ['assets/images/absent.png']), /PACKAGE_CONTENTS/);
    fs.mkdirSync(file('new/assets/fixtures'));
    fs.writeFileSync(file('new/assets/fixtures/row.json'), '{}');
    assert.throws(() => verifyPackage(file('new'), file('new')), /PACKAGE_CONTENTS/);
    fs.unlinkSync(file('new/assets/fixtures/row.json'));
    fs.writeFileSync(file('new/assets/styles/legacy.sass'), 'color: red');
    assert.throws(() => verifyPackage(file('new'), file('new')), /PACKAGE_CONTENTS/);
  });

  it('blocks unsafe templates, CSS, integration secrets and wrong renderers without publishing', async () => {
    for (const [name, text, code] of [
      ['views/emailTemplates/client.ejs', '<%= record.notification.state %>', /strict email|STRICT_EMAIL_REVIEW/],
      ['locales/en/translation.json', '{"manage-users-password":"secret-value"}', /SECRET_REVIEW/],
      ['views/emailTemplates/client.ejs', '<%= sails.config.private %>', /strict email/],
      ['views/emailTemplates/client.ejs', '{{unknown.name}}', /strict email/],
      ['views/emailTemplates/client.ejs', '{{portal.missing}}', /STRICT_EMAIL_REVIEW/],
      ['views/emailTemplates/client.ejs', '<% run() %>', /STRICT_EMAIL_REVIEW/],
      ['assets/styles/client.css', '.x {color: $primary;}', /CSS_REVIEW/],
      ['assets/styles/client.scss', '$primary: #fff;', /BRANDING_THEME_REVIEW/],
      ['config/site.js', "exports.figshareAPI={APIToken:'secret-value'};", /SECRET_REVIEW/],
      ['locales/en/translation.json', '{"title":"<p class=custom>Title</p>"}', /I18N_ALLOWED_CLASSES_REVIEW/],
    ] as const) {
      write(name, text);
      assert(!json(plan()).includes('secret-value'));
      await assert.rejects(apply(planFile(), false, false), code);
      fs.unlinkSync(file('old/' + name));
      assert(!fs.existsSync(file('review/manifest.json')));
    }
  });
});
