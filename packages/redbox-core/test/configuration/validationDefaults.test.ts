import assert from 'node:assert/strict';
import { firstValueFrom } from 'rxjs';
import * as sinon from 'sinon';
import { SOLR_EXACT_ACL_FIELDS, type SolrCoreSchema } from '../../src/config/solr.config';
import { loadPortalConfiguration } from '../../src/configuration/portal';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { Services as Dashboards } from '../../src/services/DashboardTypesService';
import { convertLegacyDashboardConfiguration } from '../../src/services/DashboardLegacyConversion';
import { getTargetSettings } from '../../src/configmodels/DashboardSettings';
import { Services as Navigation } from '../../src/services/NavigationService';
import { Services as Solr } from '../../src/services/SolrSearchService';
import { Services as WorkspaceTypes } from '../../src/services/WorkspaceTypesService';

const load = (config: Record<string, unknown>) =>
  loadPortalConfiguration({
    env: { REDBOX_SESSION_SECRET: 'validation-defaults-disposable-session-secret' },
    extensions: { providers: [{ name: 'institution', root: '.', declaration: { apiVersion: 1, config } }] },
  });

describe('runtime-supplied startup defaults', () => {
  it('accepts navigation IDs and display settings that the navigation consumer supplies or omits', async () => {
    const link = { labelKey: 'link', href: '/research' };
    const config = await load({
      brandingConfigurationDefaults: {
        menu: { items: [{ ...link, children: [link] }] },
        homePanels: { panels: [{ titleKey: 'panel', iconClass: 'fa fa-book', items: [link] }] },
        adminSidebar: { sections: [{ id: 'research', titleKey: 'section', items: [link] }], footerLinks: [link] },
      },
    });
    const fixtures = {
      sails: {
        config: { brandingAware: () => config.brandingConfigurationDefaults, appmode: config.appmode },
        log: { error: assert.fail, warn: assert.fail },
      },
      BrandingService: {
        getBrandNameFromReq: () => 'default',
        getBrand: () => null,
        getBrandAndPortalPath: () => '/default/rdmp',
      },
      TranslationService: { t: (key: string) => key },
    };
    const previous = Object.keys(fixtures).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    try {
      for (const [key, value] of Object.entries(fixtures))
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
      const navigation = new Navigation.Navigation();
      const req = { isAuthenticated: () => true, user: {}, path: '/' } as Sails.Req;
      const menu = await navigation.resolveMenu(req);
      assert.equal(menu.showSearch, true);
      assert.equal(menu.items[0]?.children?.[0]?.href, '/default/rdmp/research');
      const home = await navigation.resolveHomePanels(req);
      assert.equal(home.panels[0]?.columnClass, 'col-md-3 homepanel');
      assert.equal(home.panels[0]?.items[0]?.href, '/default/rdmp/research');
      const sidebar = await navigation.resolveAdminSidebar(req);
      assert.equal(sidebar.sections[0]?.defaultExpanded, true);
      assert.equal(sidebar.footerLinks[0]?.label, 'link');
    } finally {
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
    for (const settings of [
      { menu: { items: [{ href: '/' }] } },
      { homePanels: { panels: [{ titleKey: 'panel', iconClass: 'book', columnClass: 1, items: [link] }] } },
      { adminSidebar: { sections: [{ titleKey: 'section', items: [link] }] } },
    ])
      await assert.rejects(load({ brandingConfigurationDefaults: settings }), /invalid domain data/);
  });

  it('accepts omitted Solr schema lists and field-type flags in the real reconciliation consumer', async () => {
    const field = { name: 'institution', type: 'string' };
    const options = { host: 'solr.invalid', port: 8983, core: 'institution' };
    const loadSchema = (schema: unknown) => load({ solr: { cores: { institution: { options, schema } } } });
    const service = new Solr.SolrSearchService();
    const empty = { 'add-field': [], 'add-dynamic-field': [], 'add-copy-field': [] };
    const schemas: SolrCoreSchema[] = [{}, empty, { 'add-field': [field] }];
    for (const schema of schemas) {
      const config = await loadSchema(schema);
      const core = config.solr.cores.institution;
      assert.deepEqual(core.schema, schema);
      const fields = [...(schema['add-field'] ?? []), ...SOLR_EXACT_ACL_FIELDS];
      assert.deepEqual(service['getMissingSchemaDefinitions']('institution', core, {}), {
        ...empty,
        'add-field': fields,
      });
      assert.deepEqual(service['getMissingSchemaDefinitions']('institution', core, { fields }), empty);
    }
    const live = { ...field, indexed: true, stored: true };
    assert.equal(service['schemaFieldsMatch'](field, live), true);
    assert.equal(service['schemaFieldsMatch']({ ...field, stored: false }, live), false);
    assert.equal(service['schemaFieldsMatch']({ ...field, indexed: false }, live), false);
    for (const schema of [
      { 'add-field': [{ ...field, indexed: 'false' }] },
      { 'add-dynamic-field': [{ ...field, stored: 1 }] },
      { 'add-copy-field': [{ source: 'title' }] },
      { 'add-field': false },
    ])
      await assert.rejects(loadSchema(schema), /invalid domain data/);
  });

  it('accepts omitted workspace display fields that the service and UI treat as optional', async () => {
    const workspace = { name: 'institution', label: 'Institution workspace' };
    const loadWorkspace = (institution: unknown) => load({ workspacetype: { institution } });
    const createDefinition = sinon.stub().resolves({ id: 'created' });
    const runtime = require('../../src/persistence/reference/runtime');
    const repositories = sinon
      .stub(runtime, 'getReferenceRepositories')
      .returns({ workspaceTypes: { createDefinition } });
    try {
      const service = new WorkspaceTypes.WorkspaceTypes();
      for (const input of [workspace, { ...workspace, externallyProvisioned: false }]) {
        const config = await loadWorkspace(input);
        assert.deepEqual(config.workspacetype.institution, input);
        await firstValueFrom(service.create({ id: 'brand' }, config.workspacetype.institution));
        assert.deepEqual(createDefinition.lastCall.args, [
          {
            branding: 'brand',
            subtitle: undefined,
            description: undefined,
            logo: undefined,
            externallyProvisioned: undefined,
            ...input,
          },
        ]);
      }
      sinon.assert.calledTwice(createDefinition);
    } finally {
      repositories.restore();
    }
    for (const input of [
      { ...workspace, logo: false },
      { ...workspace, description: 1 },
      { ...workspace, subtitle: [] },
      { ...workspace, externallyProvisioned: 'false' },
      { name: workspace.name },
      { label: workspace.label },
    ])
      await assert.rejects(loadWorkspace(input), /invalid domain data/);
  });

  it('accepts empty or omitted dashboard profile formatting before its normalizer supplies defaults', async () => {
    const runtime = require('../../src/persistence/reference/runtime');
    const createDefinition = sinon.stub().returnsArg(0);
    const repositories = sinon.stub(runtime, 'getReferenceRepositories').returns({
      dashboardTypes: { findByName: async () => null, createDefinition },
    });
    try {
      const service = new Dashboards.DashboardTypes();
      const brand = Object.assign(new BrandingModel(), { id: 'brand', name: 'default' });
      const custom = { title: 'Custom', variable: 'metadata.custom', template: '{{metadata.custom}}' };
      for (const declaration of [
        { description: 'Institution profile' },
        { formatRules: {} },
        { tableConfig: {} },
        { tableConfig: { noDataMsg: 'No institution records' } },
        { tableConfig: { rowConfig: [] } },
        { tableConfig: { rowConfig: [custom] } },
      ]) {
        const config = await load({ dashboardtype: { institution: declaration } });
        const profile = config.dashboardtype.institution;
        const before = structuredClone(profile);
        const created = await firstValueFrom(service.create(brand, 'institution', profile));
        const stored = createDefinition.lastCall.firstArg;
        assert.deepEqual(profile, before);
        assert.deepEqual(stored.formatRules, {});
        assert.deepEqual(created.tableConfig, stored.tableConfig);
        assert.notEqual(created.tableConfig.rowConfig, stored.tableConfig.rowConfig);
        const rows = profile.tableConfig?.rowConfig;
        if (rows) {
          assert.deepEqual(stored.tableConfig.rowConfig, rows);
          assert.notEqual(stored.tableConfig.rowConfig, rows);
          if (rows.length) assert.notEqual(stored.tableConfig.rowConfig[0], rows[0]);
        } else assert.equal(stored.tableConfig.rowConfig[0]?.variable, 'metadata.title');
        if (declaration.tableConfig && 'noDataMsg' in declaration.tableConfig)
          assert.equal(stored.tableConfig.noDataMsg, declaration.tableConfig.noDataMsg);
      }
    } finally {
      repositories.restore();
    }
    await assert.rejects(
      load({ dashboardtype: { institution: { formatRules: { filterBy: { filterMode: 'invalid' } } } } }),
      /invalid domain data/
    );
  });

  it('accepts empty dashboard seed tables before the one-time converter supplies columns', async () => {
    const config = await load({
      dashboardtype: { institution: { tableConfig: {} } },
      workflow: {
        institution: {
          draft: {
            config: {
              workflow: { stage: 'draft', stageLabel: 'Draft' },
              form: 'institution',
              authorization: { viewRoles: [], editRoles: [] },
              dashboard: { table: {} },
            },
          },
        },
      },
      dashboardview: {
        institution: {
          name: 'institution',
          titleLabelKey: 'Institution',
          dashboardType: 'institution',
          sourceRecordType: 'institution',
          steps: [
            { name: 'seeded', sourceRecordType: 'institution', fetchMode: 'allForRecordType', dashboardTable: {} },
            { name: 'defaulted', sourceRecordType: 'institution', fetchMode: 'allForRecordType' },
          ],
        },
      },
    });
    const converted = convertLegacyDashboardConfiguration({
      recordTypes: [
        {
          name: 'institution',
          steps: [{ name: 'draft', table: config.workflow.institution.draft.config.dashboard!.table }],
        },
      ],
      dashboardTypes: [{ name: 'institution', ...config.dashboardtype.institution }],
      views: config.dashboardview,
      overrides: null,
    });
    for (const target of [
      { kind: 'workflow', recordType: 'institution', stage: 'draft' },
      { kind: 'view', view: 'institution', step: 'seeded' },
      { kind: 'view', view: 'institution', step: 'defaulted' },
    ] as const) {
      const settings = getTargetSettings(converted.data, target);
      assert(settings);
      assert.equal(settings.tableConfig.rowConfig[0]?.variable, 'metadata.title');
    }
    await assert.rejects(
      load({ dashboardtype: { institution: { tableConfig: { rowConfig: false } } } }),
      /invalid domain data/
    );
  });
});
