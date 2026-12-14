import { FigsharePublishing } from '../../src/configmodels/FigsharePublishing';
import { resolveFigsharePublishingConfig } from '../../src/services/figshare-v2/config';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { Services as Storage } from '../../src/services/StorageManagerService';
import assert from 'node:assert/strict';
import { firstValueFrom } from 'rxjs';
import { ConstructFormConfigVisitor } from '../../src/visitor/construct.visitor';
import { createQuestionTreeDiagram } from '../../src/visitor/visitor-helpers';
import { createSinonStubLogger } from '../logger.test';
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

// Load the hook source under ts-node without extending the core test project's rootDir.
const { pdfgen } = require('../../../sails-hook-redbox-pdfgen/src/config/pdfgen');

const load = (config: Record<string, unknown>) =>
  loadPortalConfiguration({
    env: { REDBOX_SESSION_SECRET: 'validation-defaults-disposable-session-secret' },
    extensions: { providers: [{ name: 'institution', root: '.', declaration: { apiVersion: 1, config } }] },
  });

describe('runtime-supplied startup defaults', () => {
  const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
  const resolvePublishing = (config: Awaited<ReturnType<typeof load>>, requireToken = true) => {
    const previous = ['sails', 'AppConfigService'].map(
      key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const
    );
    try {
      Object.defineProperty(globalThis, 'sails', {
        configurable: true,
        value: { config: { environment: 'production', figshareDev: config.figshareDev } },
      });
      Object.defineProperty(globalThis, 'AppConfigService', {
        configurable: true,
        value: {
          getAppConfigurationForBrand(name: string) {
            assert.equal(name, 'default');
            return config.brandingConfigurationDefaults;
          },
        },
      });
      return resolveFigsharePublishingConfig(undefined, { requireToken });
    } finally {
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  };
  it('accepts Figshare model defaults without filling or mutating the supplied startup object', async () => {
    const disabled = await load({ brandingConfigurationDefaults: { figsharePublishing: { enabled: false } } });
    assert.deepEqual(disabled.brandingConfigurationDefaults.figsharePublishing, { enabled: false });
    assert.equal(resolvePublishing(disabled), null);
  });

  const defaults = json(new FigsharePublishing());
  const paths: string[][] = [];
  const collect = (value: object, prefix: string[] = []) => {
    for (const [key, child] of Object.entries(value)) {
      paths.push([...prefix, key]);
      if (child && typeof child === 'object' && !Array.isArray(child)) collect(child, [...prefix, key]);
    }
  };
  collect(defaults);
  for (const path of paths) {
    it(`accepts omitted Figshare ${path.join('.')} without mutating startup data`, async () => {
      const supplied = json(defaults);
      supplied.enabled = true;
      const parent = path.slice(0, -1).reduce((value, key) => Reflect.get(value, key), supplied);
      const key = path.at(-1);
      assert(key !== undefined);
      Reflect.deleteProperty(parent, key);
      const before = structuredClone(supplied);
      const config = await load({ brandingConfigurationDefaults: { figsharePublishing: supplied } });
      assert.deepEqual(config.brandingConfigurationDefaults.figsharePublishing, supplied);
      assert(Object.isFrozen(config.brandingConfigurationDefaults.figsharePublishing));
      const resolved = resolvePublishing(config, false);
      assert.deepEqual(supplied, before);
      assert(!Object.isFrozen(supplied));
      if (path.join('.') === 'enabled') assert.equal(resolved, null);
      else {
        assert(resolved);
        const { runtime, ...actual } = resolved;
        assert.equal(runtime.mode, 'live');
        assert.deepEqual(json(actual), { ...defaults, enabled: true }, path.join('.'));
      }
    });
  }

  it('rejects invalid Figshare model configuration', async () => {
    for (const publishing of [
      { enabled: true, connection: { timeoutMs: 'invalid' } },
      { enabled: true, metadata: { title: { kind: 'invalid' } } },
      { enabled: true, metadata: { title: { kind: 'crosswalk' } } },
      { enabled: true, metadata: { customFields: [{ figshareField: 'custom' }] } },
      { enabled: true, authors: { lookup: [{ matchBy: 'email' }] } },
    ])
      await assert.rejects(
        load({ brandingConfigurationDefaults: { figsharePublishing: publishing } }),
        /invalid domain data/
      );
  });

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

  it('accepts the S3 region provider chain through the actual disk driver', async () => {
    const previous = process.env.AWS_REGION;
    const previousSails = Object.getOwnPropertyDescriptor(globalThis, 'sails');
    process.env.AWS_REGION = 'ap-southeast-2';
    try {
      for (const region of [undefined, 'us-west-2']) {
        const config = await load({
          storage: {
            primaryDisk: 'objects',
            stagingDisk: 'objects',
            disks: {
              objects: {
                driver: 's3',
                config: { bucket: 'fixture-bucket', ...(region === undefined ? {} : { region }) },
              },
            },
          },
        });
        assert(config.storage.disks?.objects);
        const storage = { ...config.storage, disks: { objects: config.storage.disks.objects } };
        Object.defineProperty(globalThis, 'sails', { configurable: true, value: { config: { storage } } });
        const service = new Storage.StorageManager(nothingLogger);
        await Reflect.get(service, 'processDynamicImports').call(service);
        await service.bootstrap();
        const disk = service.disk('objects');
        const driver = Reflect.get(disk, 'driver');
        const stop = new Error('stop before network');
        let selected: { config: { region(): Promise<string> }; destroy(): void } | undefined;
        driver.createHeadObjectCommand = (client: NonNullable<typeof selected>) => {
          selected = client;
          throw stop;
        };
        try {
          await assert.rejects(driver.exists('probe'), error => error === stop);
          assert(selected);
          assert.equal(await selected.config.region(), region || process.env.AWS_REGION);
        } finally {
          selected?.destroy();
        }
      }
      await assert.rejects(
        load({ storage: { disks: { objects: { driver: 's3', config: { bucket: 'fixture', region: '' } } } } }),
        /region/
      );
    } finally {
      if (previous === undefined) delete process.env.AWS_REGION;
      else process.env.AWS_REGION = previous;
      if (previousSails) Object.defineProperty(globalThis, 'sails', previousSails);
      else Reflect.deleteProperty(globalThis, 'sails');
    }
  });

  it('accepts the same job names in arrays as in named maps', async () => {
    for (const name of ['institution.sync', 'institution:sync', 'institution sync']) {
      const job = { fnName: 'institution.sync' };
      const mapped = await load({ agendaQueue: { jobs: { [name]: job } } });
      const listed = await load({ agendaQueue: { jobs: [{ name, ...job }] } });
      assert.deepEqual(listed.agendaQueue.jobs[name], mapped.agendaQueue.jobs[name]);
    }
    for (const name of ['', '__proto__', 'constructor', 'prototype'])
      await assert.rejects(
        load({ agendaQueue: { jobs: [{ name, fnName: 'institution.sync' }] } }),
        /job name|unsafe configuration key/
      );
  });

  it('accepts reusable form configuration supplied by component constructors', async () => {
    const components = [
      ['TextAreaComponent', { rows: 2, cols: 20 }],
      ['GroupComponent', { componentDefinitions: [] }],
      ['TabComponent', { tabs: [] }],
      ['TabContentComponent', { componentDefinitions: [] }],
      ['AccordionComponent', { panels: [] }],
      ['AccordionPanelComponent', { componentDefinitions: [] }],
      ['QuestionTreeComponent', { questions: [], availableOutcomes: [] }],
    ] as const;
    for (const [className, expected] of components) {
      const definition = { name: 'institution', component: { class: className, config: {} } };
      const config = await load({ reusableFormDefinitions: { institution: [definition] } });
      const constructed = await new ConstructFormConfigVisitor(createSinonStubLogger(sinon)).start({
        data: { name: 'institution', componentDefinitions: config.reusableFormDefinitions.institution },
        formMode: 'edit',
      });
      const actual = constructed.componentDefinitions[0]?.component.config;
      assert(actual);
      for (const [key, value] of Object.entries(expected))
        assert.deepEqual(Reflect.get(actual, key), value, className + '.' + key);
    }
    assert.match(await createQuestionTreeDiagram({}, createSinonStubLogger(sinon)), /flowchart/);
    const config = await load({
      reusableFormDefinitions: {
        source: [{ name: 'title', component: { class: 'SimpleInputComponent' } }],
        institution: [
          {
            name: 'reuse',
            component: { class: 'ReusableComponent', config: {} },
            overrides: { reusableFormName: 'source' },
          },
        ],
      },
    });
    const expanded = await new ConstructFormConfigVisitor(createSinonStubLogger(sinon)).start({
      data: { name: 'institution', componentDefinitions: config.reusableFormDefinitions.institution },
      reusableFormDefs: config.reusableFormDefinitions,
      formMode: 'edit',
    });
    assert.equal(expanded.componentDefinitions[0].component.class, 'SimpleInputComponent');
    await assert.rejects(
      load({
        reusableFormDefinitions: {
          institution: [{ name: 'notes', component: { class: 'TextAreaComponent', config: { rows: 'bad' } } }],
        },
      }),
      /invalid domain data/
    );
  });

  it('preserves explicit question arrays and rejects malformed reusable form lists', async () => {
    const loadTree = (questions: unknown) =>
      load({
        reusableFormDefinitions: {
          institution: [{ name: 'tree', component: { class: 'QuestionTreeComponent', config: { questions } } }],
        },
      });
    const config = await loadTree([]);
    assert.deepEqual(config.reusableFormDefinitions.institution[0].component.config, { questions: [] });
    for (const questions of [null, {}, [false]]) await assert.rejects(loadTree(questions), /invalid domain data/);
  });

  it('accepts an empty PDF filename prefix without coercion', async () => {
    const config = await load({ pdfgen: { ...pdfgen, pdfPrefix: '' } });
    assert(config.pdfgen);
    assert.equal(config.pdfgen.pdfPrefix, '');
    await assert.rejects(load({ pdfgen: { ...pdfgen, pdfPrefix: false } }), /pdfPrefix/);
  });

  it('accepts native Puppeteer paper names and numeric pixel dimensions without coercion', async () => {
    for (const options of [
      { format: 'a4' },
      { format: 'LETTER' },
      { format: 'legal' },
      { width: 960, height: 480, margin: { top: 96, right: 0, bottom: '1cm', left: '1in' } },
    ]) {
      const config = await load({ pdfgen: { ...pdfgen, PDFOptions: options } });
      assert(config.pdfgen);
      assert.deepEqual(config.pdfgen.PDFOptions, options);
    }
    const zeroTimeout = await load({ pdfgen: { ...pdfgen, readinessTimeout: 0 } });
    assert(zeroTimeout.pdfgen);
    assert.equal(zeroTimeout.pdfgen.readinessTimeout, 0);
    await assert.rejects(load({ pdfgen: { ...pdfgen, readinessTimeout: -1 } }), /readinessTimeout/);
    for (const PDFOptions of [{ format: 'not-paper' }, { width: {} }, { margin: { top: false } }])
      await assert.rejects(load({ pdfgen: { ...pdfgen, PDFOptions } }), /PDFOptions/);
  });

  it('preserves omitted, disabled and enabled PDF related-data waits', async () => {
    const { waitForRelatedData, ...legacy } = pdfgen;
    assert.equal(waitForRelatedData, false);
    for (const settings of [legacy, pdfgen, { ...pdfgen, waitForRelatedData: true }]) {
      const expected = structuredClone(settings);
      const config = await load({ pdfgen: settings });
      assert.deepEqual(config.pdfgen, expected);
      assert.deepEqual(settings, expected);
    }
  });

  it('rejects malformed and unknown PDF related-data settings', async () => {
    for (const waitForRelatedData of ['true', 0, null])
      await assert.rejects(load({ pdfgen: { ...pdfgen, waitForRelatedData } }), /waitForRelatedData/);
    await assert.rejects(load({ pdfgen: { ...pdfgen, waitForRelatedDataX: false } }), /waitForRelatedDataX/);
  });
});
