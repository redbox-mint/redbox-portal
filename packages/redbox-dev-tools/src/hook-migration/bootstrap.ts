import { verifyStaticAssets } from './static-assets';
import { checkDashboardRow, checkMappings, presentationConfig, renderTemplate } from './renderers';
import { seeds } from './seed-inventory';
import { basename } from 'node:path';
import { verifyPathRules } from './path-rules';
import { isEqual } from 'lodash';
import { firstValueFrom, of } from 'rxjs';
import type { Review, Runtime } from './convert';
import { Config, lookup } from './static-config';

export class Blocked extends Error {}

type Row = Record<string, unknown>;
type Callback = (error?: Error, result?: unknown) => void;
type Definition = {
  attributes: Record<string, { required?: boolean }>;
  beforeCreate?: (row: Row, done: Callback) => void;
};

// Core services consume Waterline queries both as promises and through exec().
function query<T>(result: Promise<T>) {
  return Object.assign(result, {
    fetch: () => result,
    exec: (done: Callback) =>
      result.then(
        value => done(undefined, value),
        error => done(error)
      ),
  });
}

function persistence(model: Definition) {
  const created = new Set<string>();
  const rows: Row[] = [];
  return {
    created,
    rows,
    destroy: () => query(Promise.resolve([])),
    find: (criteria: Row = {}) =>
      query(Promise.resolve(rows.filter(row => Object.entries(criteria).every(([key, value]) => row[key] === value)))),
    findOne: (criteria: Row) => {
      const where = (criteria.where ?? criteria) as Row;
      return query(
        Promise.resolve(rows.find(row => Object.entries(where).every(([key, value]) => row[key] === value)))
      );
    },
    create(values: Row) {
      const row = { ...values };
      return query(
        new Promise<Row>((resolve, reject) => {
          // Mock persistence has no Waterline attribute normalization. Honour
          // the installed model's required attributes before lifecycle hooks.
          for (const [key, attribute] of Object.entries(model.attributes)) {
            if (attribute.required && (row[key] == null || row[key] === ''))
              return reject(new Error('Missing required attribute'));
          }
          const accept = (error?: Error) => {
            if (error) return reject(error);
            created.add(String(row.name));
            const saved = { ...row, id: String(created.size) };
            rows.push(saved);
            resolve(saved);
          };
          if (model.beforeCreate) model.beforeCreate(row, accept);
          else accept();
        })
      );
    },
  };
}

// Compare the actual dashboard targets and rendered configuration. A
// successful conversion with no workflow targets can silently lose filters.
function dashboardResult(core: Runtime, review: Review, source: Record<string, any>) {
  const selected = (registry: string) =>
    Object.keys(review.owned[registry] ?? {}).filter(id => Object.hasOwn(source[registry] ?? {}, id));
  const recordTypes = selected('recordtype').map(name => ({
    name,
    steps: Object.entries(source.workflow?.[name] ?? {}).map(([stage, raw]) => {
      const step = raw as Record<string, any>;
      return {
        name: stage,
        hidden: step.hidden,
        displayIndex: step.config?.displayIndex,
        form: step.config?.form,
        table: step.config?.dashboard?.table,
      };
    }),
  }));
  // Include fallback profiles independently of what the emitter selected.
  // Otherwise omitting a profile on both sides would make parity vacuous.
  const profiles = new Set(selected('dashboardtype'));
  if (recordTypes.length && Object.hasOwn(source.dashboardtype ?? {}, 'standard')) profiles.add('standard');
  if (recordTypes.some(type => type.name === source.dashboardtype?.workspace?.formatRules?.recordTypeFilterBy))
    profiles.add('workspace');
  const dashboardTypes = [...profiles].map(name => ({ ...source.dashboardtype[name], name }));
  const views = Object.fromEntries(selected('dashboardview').map(name => [name, source.dashboardview[name]]));
  const defaults = source.brandingConfigurationDefaults?.dashboardTableConfig;
  const selectedOverrides = (group: string, ids: string[]) =>
    Object.fromEntries(
      ids.filter(id => Object.hasOwn(defaults?.[group] ?? {}, id)).map(id => [id, defaults[group][id]])
    );
  const { targets, data, findings } = core.convertLegacyDashboardConfiguration({
    recordTypes,
    dashboardTypes,
    views,
    overrides: defaults
      ? {
          recordTypes: selectedOverrides(
            'recordTypes',
            recordTypes.map(type => type.name)
          ),
          views: selectedOverrides('views', Object.keys(views)),
        }
      : null,
  });
  if (findings.some(f => f.code === 'preserved-empty-template')) throw new Blocked('DASHBOARD_PARITY');
  for (const type of recordTypes) for (const step of type.steps) {
    if (step.hidden) continue;
    const entry = defaults?.recordTypes?.[type.name];
    const override = entry?.steps?.[step.name] ?? entry?.default;
    const profile = source.dashboardtype?.[override?.dashboardType ?? 'standard'];
    const intended = override?.tableConfig?.rowConfig ?? step.table?.rowConfig ?? profile?.tableConfig?.rowConfig;
    if (!Array.isArray(intended) || !intended.length) continue;
    const rows = data.workflows[type.name]?.[step.name]?.tableConfig.rowConfig;
    if (!rows || rows.length !== intended.length) throw new Blocked('DASHBOARD_PARITY');
    for (const [i, row] of rows.entries()) {
      if (row.variable !== intended[i].variable || !row.template?.trim() || row.template !== intended[i].template)
        throw new Blocked('DASHBOARD_PARITY');
      checkDashboardRow(row.template, type.name, step.name,
        review.plan.fields.filter(field => field.form === step.form).map(field => field.path));
    }
  }
  return { targets, data };
}

let running = false;

// Exercise fresh-install service validation and model callbacks on the actual
// merged registrations. Never load bootstrap files, open a datastore, or run
// hook code while the temporary Sails globals are installed.
export async function verifyBootstrap(
  core: Runtime,
  review: Review,
  config: Config,
  merged: Record<string, any>,
  forms: Row
) {
  if (running) throw new Blocked('BOOTSTRAP_BUSY');
  // Derive expected owners from the snapshot independently of the
  // planner's closure. Checking only emitted workflows misses an empty hook.
  const expected = new Set(review.plan.registrations.map(entry => entry.id));
  const definitions = lookup(review.effective, ['form', 'forms']) ?? review.effective.forms;
  for (const id of Object.keys(definitions ?? {})) {
    if (
      lookup(review.effective, ['jsonld', 'addJsonLdContext']) !== false &&
      lookup(review.owned, ['jsonld', 'contexts', id]) !== undefined
    )
      expected.add(id);
    for (const contribution of review.plan.contributions)
      for (const parts of contribution.replacedPaths ?? []) {
        const entry = parts[0] === 'forms' ? ['forms', id] : ['form', 'forms', id];
        if (entry.slice(0, parts.length).every((part, i) => parts[i] === part)) expected.add(id);
      }
  }
  for (const id of expected) if (!Object.hasOwn(forms, id)) throw new Blocked('MISSING_FORM_REGISTRATION ' + id);
  for (const [id, stages] of Object.entries(review.effective.workflow ?? {}))
    for (const name of Object.keys(stages ?? {})) {
      const form = lookup(review.effective, ['workflow', id, name, 'config', 'form']);
      if (typeof form !== 'string' || !expected.has(form)) continue;
      if (
        !lookup(config, ['recordtype', id]) ||
        !lookup(config, ['workflow', id, name]) ||
        !merged.recordtype?.[id] ||
        merged.workflow?.[id]?.[name]?.config?.form !== form
      )
        throw new Blocked('MISSING_WORKFLOW_REGISTRATION ' + id + '.' + name);
    }
  const models = Object.fromEntries(Object.values(core.WaterlineModels).map(model => [model.identity, model]));
  const select = (key: string) =>
    Object.fromEntries(
      Object.keys(config[key] ?? {})
        .filter(name => name !== '_dontMerge')
        .map(name => [name, merged[key][name]])
    );
  const settings = {
    ...merged,
    // CoreBase otherwise installs a namespace logger that writes to stdout
    // after the CLI has printed its JSON result. Use the scoped log below.
    log: {},
    adminDashboard: merged.adminDashboard,
    appmode: { ...merged.appmode, bootstrapAlways: false, refreshConfiguredDefinitions: false },
    recordtype: select('recordtype'),
    workflow: select('workflow'),
    dashboardtype: select('dashboardtype'),
    workspacetype: select('workspacetype'),
    workspacetype_services: [],
    namedQuery: { queries: {} as Row },
  };
  const brand = { id: 'offline', name: 'default', css: '', roles: [] };
  const previous = new Map<string, PropertyDescriptor | undefined>();
  function install(name: string, value: unknown) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  let scope = 'models';
  let failed = false;
  running = true;
  try {
    install('_', require('lodash'));
    install('BrandingService', { getBrandById: () => brand, getAvailable: () => [brand.name], getBrand: () => brand });
    const services: Row = { brandingservice: { getDefault: () => brand, loadAvailableBrands: () => of(brand) } };
    install('sails', {
      config: settings,
      models,
      services,
      log: {
        verbose() {},
        debug() {},
        warn() {},
        error() {
          failed = true;
        },
      },
    });
    scope = 'static assets';
    verifyStaticAssets(core, review.presentation.files, settings);
    if (lookup(config, ['vocab', 'queries'])) {
      scope = 'vocab.queries';
      checkMappings(core, Object.fromEntries(Object.keys(lookup(config, ['vocab','queries']) ?? {})
        .map(id => [id, merged.vocab.queries[id]])), forms);
    }
    const reports = [...review.presentation.files].filter(([name]) => name.startsWith('bootstrap-data/reports/'));
    if (reports.length) {
      scope = 'reports';
      for (const [, raw] of reports) {
        const name = JSON.parse(String(raw)).databaseQuery.queryName;
        if (!Object.hasOwn(seeds.namedQueries, name + '.json') &&
            !Object.hasOwn(review.bootstrapSeeds.namedQueries, name + '.json') &&
            !Object.hasOwn(merged.namedQuery?.queries ?? {}, name)) throw Error();
      }
      const store = persistence(models.report as Definition);
      install('RBReport', store);
      const service = new core.ReportsService.Services.Reports();
      const files = new Map(reports.map(([file, data]) => [basename(file), data]));
      Object.defineProperty(service, 'getBootstrapFileOps', { value: () => ({
        readdir: async () => [...files.keys()].map(name => ({ name, isFile: () => true })),
        readFile: async (file: string) => files.get(basename(file)),
      }) });
      await service.bootstrapData(brand);
      await service.bootstrapData(brand);
      if (store.rows.length !== reports.length || store.rows.some(row =>
          !isEqual(row.columns, JSON.parse(String(files.get(row.name + '.json'))).columns))) throw Error();
    }
    if (config.brandingConfigurationDefaults) {
      scope = 'fresh branding';
      const brands: Row[] = [];
      install('BrandingConfig', {
        findOne: () => query(Promise.resolve(brands[0])),
        create: () => { brands.push(brand); return query(Promise.resolve(brand)); },
        find: () => ({ populate: () => query(Promise.resolve(brands)) }),
      });
      const branding = new core.BrandingService.Services.Branding();
      await firstValueFrom(branding.bootstrap());
      await firstValueFrom(branding.bootstrap());
      if (brands.length !== 1 || branding.getDefault().name !== brand.name) throw Error();
      scope = 'brandingConfigurationDefaults';
      const app = new core.AppConfigService.Services.AppConfigs();
      const resolved = app.getAppConfigurationForBrand(brand.name);
      for (const key of Object.keys(config.brandingConfigurationDefaults)) {
        if (key === '_dontMerge') continue;
        if (!isEqual(Reflect.get(resolved, key), merged.brandingConfigurationDefaults[key]))
          throw new Blocked('APPCONFIG_REVIEW ' + key);
      }
      if (lookup(config, ['brandingConfigurationDefaults', 'raidPublishing']) !== undefined) {
        scope = 'raidPublishing';
        install('AppConfigService', app);
        const raid = new core.RaidService.Services.Raid();
        const result = Reflect.get(raid, 'resolveConfig').call(raid, { metaMetadata: { brandId: brand.id } });
        if (!isEqual(result.config, merged.brandingConfigurationDefaults.raidPublishing))
          throw new Blocked('APPCONFIG_REVIEW raidPublishing');
      }
    }
    const jobs = (config.agendaQueue as Config | undefined)?.jobs;
    if (jobs) {
      scope = 'agendaQueue.jobs';
      const queue = new core.AgendaQueueService.Services.AgendaQueue();
      const defined = new Set<string>();
      // Keep real handler lookup and backend selection, replacing only the
      // final registration against a running queue.
      Object.defineProperty(queue, 'getAgendaForBackend', {
        value: () => ({
          define(name: string, handler: unknown) {
            if (typeof handler === 'function') defined.add(name);
          },
        }),
      });
      const names = Array.isArray(jobs) ? jobs.map(job => String((job as Config).name).trim()) : Object.keys(jobs);
      for (const name of names) {
        const job = merged.agendaQueue.jobs[name];
        const [provider] = job.fnName.split('.');
        const service = Object.keys(core.ServiceExports).find(key => key.toLowerCase() === provider);
        if (!service) throw new Blocked('MISSING_JOB');
        services[provider] = Reflect.get(core.ServiceExports, service);
        queue.defineJobs([{ ...job, name }]);
        if (!defined.has(name)) throw new Blocked('MISSING_JOB');
      }
      // Drive the real startup reader without opening a queue or submitting
      // work. Malformed schedules are logged and skipped by the service.
      scope = 'agendaQueue.schedules';
      const started = new Set<string>();
      for (const method of ['every', 'schedule', 'submitNow'])
        Object.defineProperty(queue, method, {
          value: async (name: string) => {
            started.add(name);
          },
        });
      const definitions = Reflect.get(queue, 'normalizeJobDefinitions').call(queue, merged.agendaQueue.jobs);
      await Reflect.get(queue, 'runConfiguredStartupSchedules').call(queue, definitions);
      for (const [name, job] of Object.entries(merged.agendaQueue.jobs) as [string, Row][])
        if (started.has(name) !== (job.schedule != null)) throw new Blocked('JOB_SCHEDULE_REVIEW');
    }
    const stores = new Map<string, ReturnType<typeof persistence>>();
    for (const name of ['NamedQuery', 'RecordType', 'DashboardType', 'WorkflowStep', 'Form', 'WorkspaceType', 'Role']) {
      const store = persistence(models[name.toLowerCase()] as Definition);
      stores.set(name, store);
      install(name, store);
    }
    if ((config.auth as Config | undefined)?.rules !== undefined) {
      const { baseRules } = review;
      const rules = (review.effective.auth as Config | undefined)?.rules;
      scope = 'auth.rules';
      if (!Array.isArray(rules) || (baseRules !== undefined && !Array.isArray(baseRules))) throw Error('Invalid rules');
      await verifyPathRules(
        core,
        (baseRules ?? []) as unknown as typeof core.Config.auth.rules,
        rules as unknown as typeof core.Config.auth.rules,
        merged.auth.rules,
        merged.auth.roles.map((role: { name: string }) => role.name),
        brand,
        install
      );
    }
    const fileQueries = [...review.presentation.files.keys()].filter(file => file.startsWith('bootstrap-data/namedqueries/'));
    if (config.namedQuery || fileQueries.length) {
      scope = 'namedQuery';
      if (typeof models.namedquery?.beforeCreate !== 'function') throw new Blocked('BOOTSTRAP_REVIEW ' + scope);
      const service = new core.NamedQueryService.Services.NamedQueryService();
      // Run file-first bootstrap for each migrated name, without letting
      // unrelated portal seeds or live filesystem changes affect the check.
      const files = { ...seeds.namedQueries, ...review.bootstrapSeeds.namedQueries };
      let selectedFile: string | undefined;
      Object.defineProperty(service, 'getBootstrapFileOps', {
        value: () => ({
          readdir: async () =>
            Object.keys(files)
              .filter(file => file === selectedFile || Object.hasOwn(settings.namedQuery.queries, file.slice(0, -5)))
              .map(name => ({ name, isFile: () => true })),
          readFile: async (file: string) => JSON.stringify(files[basename(file)]),
        }),
      });
      for (const file of fileQueries) {
        const name = basename(file, '.json');
        scope = 'namedQuery.' + name;
        // No fallback definition. A skipped file must fail the read-back.
        settings.namedQuery.queries = {};
        selectedFile = basename(file);
        await service.bootstrapData(brand);
        selectedFile = undefined;
        const saved = await service.getNamedQueryConfig(brand, name);
        if (!saved || saved.source === 'graphql' || !isEqual(saved.resultObjectMapping, (files[basename(file)] as Config).resultObjectMapping)) throw Error();
      }
      for (const name of Object.keys((config.namedQuery as Config)?.queries ?? {})) {
        scope = 'namedQuery.' + name;
        const definition = merged.namedQuery.queries[name];
        if (definition.source === 'graphql') throw new Blocked('BOOTSTRAP_REVIEW ' + scope);
        settings.namedQuery.queries = { [name]: definition };
        await service.bootstrapData(brand);
        // bootstrapData logs and continues after invalid definitions.
        const expected = lookup(config, ['namedQuery', 'queries', name]) as Config;
        const saved = await service.getNamedQueryConfig(brand, name);
        if (
          failed ||
          !saved ||
          saved.source === 'graphql' ||
          saved.collectionName !== expected.collectionName ||
          saved.brandIdFieldPath !== expected.brandIdFieldPath ||
          !isEqual(saved.mongoQuery, expected.mongoQuery) ||
          !isEqual(saved.queryParams, expected.queryParams) ||
          !isEqual(saved.resultObjectMapping, expected.resultObjectMapping) ||
          !isEqual(saved.sort, expected.sort ?? []) ||
          !isEqual(saved.relatedRecordFilters, expected.relatedRecordFilters ?? []) ||
          saved.expandRelations !== (expected.expandRelations === true) ||
          (saved.description ?? null) !== (expected.description ?? null)
        )
          throw new Blocked('BOOTSTRAP_REVIEW ' + scope);
      }
    }
    if (config.recordtype) {
      scope = 'recordtype';
      await new core.RecordTypesService.Services.RecordTypes().bootstrap(brand);
    }
    if (config.workflow) {
      scope = 'workflow';
      const types = stores.get('RecordType')!.rows.map(row => ({ name: String(row.name), id: String(row.id) }));
      await new core.WorkflowStepsService.Services.WorkflowSteps().bootstrap(types);
      // The package root also exports a type-only RecordsService interface.
      const module = Reflect.get(
        core,
        'RecordsService'
      ) as typeof import('@researchdatabox/redbox-core/dist/services/RecordsService');
      const records = new module.Services.Records();
      for (const [id, stages] of Object.entries(settings.workflow))
        for (const [name, step] of Object.entries(stages as Row)) {
          scope = 'jsonld ' + id + '.' + name;
          const form = lookup(review.effective, ['workflow', id, name, 'config', 'form']);
          if (typeof form !== 'string') throw new Blocked('WORKFLOW_FORM_REVIEW');
          const previous = { previous: 'urn:previous' };
          const expected =
            lookup(review.effective, ['jsonld', 'addJsonLdContext']) === false
              ? previous
              : lookup(review.effective, ['jsonld', 'contexts', form]);
          const record = { metaMetadata: {} as Row, metadata: { '@context': previous } as Row, authorization: {} };
          records.transitionWorkflowStepMetadata(record, step);
          if (record.metaMetadata.form !== form || !isEqual(record.metadata['@context'], expected))
            throw new Blocked('JSONLD_PARITY');
        }
    }
    if (config.adminDashboard || review.owned.adminDashboard) {
      scope = 'adminDashboard';
      install('RecordTypesService', new core.RecordTypesService.Services.RecordTypes());
      const dashboards = new core.DashboardTypesService.Services.DashboardTypes();
      for (const id of Object.keys(settings.recordtype)) {
        const actual = await dashboards.getRecordTypeDashboardConfig(brand, id);
        const saved = settings.adminDashboard;
        try {
          settings.adminDashboard = review.effective.adminDashboard ?? {};
          const expected = await dashboards.getRecordTypeDashboardConfig(brand, id);
          if (!actual || !isEqual(actual, expected)) throw new Blocked('ADMIN_DASHBOARD_PARITY');
        } finally {
          settings.adminDashboard = saved;
        }
      }
    }
    if (config.recordtype || config.workflow || config.dashboardtype || config.dashboardview) {
      scope = 'dashboard targets';
      const legacy = { ...review.effective };
      for (const key of ['workflow', 'dashboardtype', 'dashboardview', 'brandingConfigurationDefaults'])
        if (legacy[key]) legacy[key] = presentationConfig(key, legacy[key] as Config);
      if (!isEqual(dashboardResult(core, review, legacy), dashboardResult(core, review, merged)))
        throw new Blocked('DASHBOARD_PARITY');
    }
    if (config.dashboardtype) {
      scope = 'dashboardtype';
      await new core.DashboardTypesService.Services.DashboardTypes().bootstrap(brand);
    }
    if (config.workspacetype) {
      scope = 'workspacetype';
      const service = new core.WorkspaceTypesService.Services.WorkspaceTypes();
      await firstValueFrom(service.bootstrap(brand));
      const entries = await firstValueFrom(service.get(brand));
      const expected = Object.keys(review.owned.workspacetype ?? {}).map(
        id => (review.effective.workspacetype as Config)[id] as Config
      );
      if (
        entries.length !== expected.length ||
        expected.some(definition => {
          const matches = entries.filter(entry => entry.name === definition.name);
          return (
            matches.length !== 1 ||
            ['label', 'subtitle', 'description', 'logo', 'externallyProvisioned'].some(
              key => matches[0][key] !== definition[key]
            )
          );
        })
      )
        throw new Blocked('WORKSPACE_PARITY');
    }
    if ((config.auth as Config | undefined)?.roles !== undefined) {
      scope = 'auth.roles';
      install('BrandingConfig', {
        addToCollection: () => ({ members: () => ({ exec: (done: () => void) => done() }) }),
      });
      await firstValueFrom(new core.RolesService.Services.Roles().bootstrap(brand));
    }
    if (Object.keys(forms).length) {
      scope = 'form';
      const service = new core.FormsService.Services.Forms();
      Object.defineProperty(service, 'getFormConfigRegistry', { value: () => forms });
      await service.bootstrapConfiguredForms(brand.id, []);
      for (const id of Object.keys(settings.workflow)) {
        scope = 'starting form ' + id;
        const start = Object.values((review.effective.workflow as Config)[id] as Record<string, any>).find(
          step => step.starting
        );
        const form = await firstValueFrom(service.getFormByStartingWorkflowStep(brand, id, true));
        if (!form || form.name !== start?.config.form) throw new Blocked('UNREACHABLE_FORM ' + id);
      }
    }
    const bodies = new Map([...review.presentation.files].filter(([name]) => name.startsWith('views/emailTemplates/'))
      .map(([name, body]) => [basename(name, '.hbs'), String(body)]));
    if (config.emailnotification || bodies.size) {
      scope = 'strict email';
      const { settings, templates, defaults } = merged.emailnotification;
      if (settings.templateDir !== 'views/emailTemplates/') throw Error();
      new core.EmailService.Services.Email().validateExposedConfig();
      for (const key of settings.exposedConfigPaths)
        if (key !== 'appUrl' && lookup(merged, key.split('.')) === undefined) throw Error();
      const ids = new Set([...bodies.keys(), ...Object.keys(lookup(config, ['emailnotification','templates']) ?? {})]);
      const check = (subject: string, body: string, format: 'html' | 'text') => {
        const options = { email: true, exposed: settings.exposedConfigPaths, curate: core.EmailService.curateEmailRecordData };
        renderTemplate(subject, { ...options, plain: true });
        renderTemplate(body, options);
        core.EmailTemplateService.validateEmailTemplate({ subject, body, format });
      };
      if (lookup(config, ['emailnotification','defaults','subject'])) check(defaults.subject, 'sample', defaults.format);
      for (const id of ids) {
        const entry = templates[id];
        const name = entry?.template ?? id;
        const body = bodies.get(name);
        if (!body && !seeds.emails.includes(name + '.hbs')) throw Error();
        check(entry?.subject ?? defaults.subject, body ?? 'sample', entry?.format ?? defaults.format);
      }
      scope = 'emailnotification';
      install('EmailTemplate', { getDatastore: () => undefined });
      await new core.EmailTemplateService.Services.EmailTemplates().bootstrap();
    }
    if (failed) throw new Blocked('BOOTSTRAP_REVIEW ' + scope);
  } catch {
    throw new Blocked('BOOTSTRAP_REVIEW ' + scope);
  } finally {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    running = false;
  }
}
