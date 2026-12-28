import { figshareScope, type createFigsharePageAccess } from './figsharePages';
import { sendFormDisplayError } from './responses';
import { FormGrantStoreError } from '../../forms/FormDelivery';
import { requestGrants, type RouteFormPorts } from './routeFormGrants';
import _ from 'lodash';
import { recordServiceChronicle } from '../../utilities/serviceChronicle';
import type { Router, RequestHandler, Request, Response } from 'express';
import { STATUS_CODES } from 'node:http';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import { PageArtifacts } from '../../pages/Artifacts';
import { browserSession } from './actors';
import { pageLocals } from '../../pages/locals';
import { isAdminApiDocsReferencePath, pageCsp, type CspConfig } from '../../pages/csp';
import { Services as Navigation } from '../../navigation/Navigation';
import type { Forms } from '../../forms/Forms';
import type { RecordTypes } from '../../recordTypes';
import type { Services as Dashboards } from '../../dashboards/DashboardTypes';
import type { Services as Reports } from '../../queries/Reports';
import type { RecordModel } from '../../model/storage/RecordModel';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { hasViewAccess, hasEditAccess } from '../../records/access';
import type { createHttpCsrf } from './csrf';
import type { PoliciesConfig } from '../../config/policies.config';
import { bindHttpPolicies, resolveEffectivePolicies, requestContext } from './policies';
import { httpAction, singleHttpResult } from './middleware';

const definitions = [
  ['/admin/parties', 'RecordController', 'renderParties', 'dashboard'],
  ['/admin/integrations/figshare/sync', 'AdminController', 'figshareSyncIndex', 'admin/integrations/figshare/sync', 'admin-nav-figshare-sync'],
  ['/admin/api-docs/reference', 'RenderViewController', 'render', 'admin/api-docs-reference'],
  ['/admin/ai-models', 'GenerationModelAdminController', 'page', 'admin/ai-models', 'ai-models-title'],
  ['/admin/ai-profiles', 'GenerationProfileAdminController', 'page', 'admin/ai-profiles', 'ai-profiles-title'],
  ['/admin/email-templates', 'EmailTemplateAdminController', 'page', 'admin/email-templates'],
  ['/admin/data-grids', 'RenderViewController', 'render', 'admin/data-grids'],
  ['/home', 'RenderViewController', 'render', 'homepage', 'welcome-title', 'public'],
  ['/user/login', 'UserController', 'login', 'user/login', '', 'public'],
  ['/researcher/home', 'RenderViewController', 'render', 'researcher/home', 'welcome-title'],
  ['/record/search', 'RenderViewController', 'render', 'record/search', 'record-search-heading'],
  ['/availableServicesList', 'RenderViewController', 'render', 'availableServicesList', 'List of available services'],
  ['/getAdvice', 'RenderViewController', 'render', 'getAdvice', 'Get advice'],
  ['/user/profile', 'UserController', 'profile', 'user/profile'],
  ['/admin', 'RenderViewController', 'render', 'admin/home'],
  ['/admin/harvest-runs', 'AdminController', 'harvestRunsIndex', 'admin/harvest-runs'],
  ['/admin/roles', 'AdminController', 'rolesIndex', 'admin/roles'],
  ['/admin/siem', 'RenderViewController', 'render', 'admin/siem', 'menu-siemconfiguration'],
  ['/admin/translation', 'RenderViewController', 'render', 'admin/translation'],
  ['/admin/users', 'AdminController', 'usersIndex', 'admin/users'],
  ['/admin/api-docs', 'RenderViewController', 'render', 'admin/api-docs'],
  ['/admin/branding', 'RenderViewController', 'render', 'admin/branding'],
  ['/admin/dashboard-config', 'DashboardConfigController', 'editor', 'admin/dashboard-config'],
  ['/admin/deletedRecords', 'RecordController', 'renderDeletedRecords', 'admin/deletedRecords'],
  ['/admin/export', 'ExportController', 'index', 'export/index'],
  [
    '/admin/integrations/figshare/vocabularies',
    'RenderViewController',
    'render',
    'admin/integrations/figshare/vocabularies',
    'figshare-vocab-title',
  ],
  ['/admin/named-query', 'NamedQueryController', 'editor', 'admin/named-query'],
  ['/admin/report/:name', 'ReportController', 'render', 'admin/report'],
  ['/admin/reports', 'ReportsController', 'render', 'admin/reports'],
  ['/admin/vocabulary/manager', 'VocabularyController', 'manager', 'admin/vocabulary'],
  ['/admin/appconfig/edit/:appConfigId', 'AppConfigController', 'editAppConfig', 'admin/appconfig'],
  ['/export', 'ExportController', 'index', 'export/index'],
  ['/record/:recordType/edit', 'RecordController', 'edit', 'record/edit'],
  ['/record/edit/:oid', 'RecordController', 'edit', 'record/edit'],
  ['/record/finalise/:recordType/edit/:oid', 'RecordController', 'edit', 'record/edit'],
  ['/record/view/:oid', 'RecordController', 'view', 'record/view'],
  ['/record/view-orig/:oid', 'RecordController', 'view', 'record/view-orig'],
  ['/record/viewAudit/:oid', 'RecordAuditController', 'render', 'record/viewAudit'],
  // This literal must precede the parameterized dashboard URL.
  ['/dashboard/consolidated', 'RecordController', 'redirectLegacyConsolidatedDashboard', 'dashboard'],
  ['/dashboard-view/:dashboardView', 'RecordController', 'renderDashboardView', 'dashboard'],
  ['/dashboard/:recordType', 'RecordController', 'render', 'dashboard'],
] as const;
const allPaths = new Set([
  '/home',
  '/researcher/home',
  '/record/search',
  '/availableServicesList',
  '/getAdvice',
  '/user/profile',
  '/admin',
  '/admin/harvest-runs',
  '/admin/roles',
  '/admin/siem',
  '/admin/translation',
  '/admin/users',
  '/record/view/:oid',
  '/record/view-orig/:oid',
]);
export const pageRoutes = definitions.map(([path, controller, action, view, title, access]) => ({
  method: allPaths.has(path) ? ('all' as const) : ('get' as const),
  path: '/:branding/:portal' + path,
  controller,
  action,
  view,
  title,
  access,
}));
export interface PagesHttpInput {
  showMcp?(name: string): boolean;
  emailAdmin?: RequestHandler;
  figshareAccess?: ReturnType<typeof createFigsharePageAccess>;
  routeForms?: RouteFormPorts;
  artifacts: PageArtifacts;
  rootContext: string;
  origin: string;
  environment: string;
  csp: CspConfig;
  log: ILogger;
  csrf: Pick<ReturnType<typeof createHttpCsrf>, 'generateToken' | 'protect'>;
  policies: Readonly<Record<string, RequestHandler>>;
  policyConfiguration: PoliciesConfig;
  forms: Pick<Forms, 'getFormByStartingWorkflowStep' | 'getFormByName'>;
  recordTypes: Pick<RecordTypes, 'get'>;
  pathRules: Pick<import('../../authorization/PathRules').PathRules, 'getRulesFromPath' | 'canRead' | 'canWrite'>;
  dashboardContext(brand: BrandingModel, mode: string): Promise<{ recordTypeFilterBy?: unknown } | undefined>;
  dashboards: Pick<Dashboards.DashboardTypes, 'getDashboardView' | 'getRecordTypeDashboardConfig'>;
  reports: Pick<Reports.Reports, 'findAllReportsForBrand'>;
  loadRecord(oid: string): Promise<RecordModel | null>;
  /** Current create permission, resolved from the selected form/workflow operation. */
  canCreate(context: ReturnType<typeof requestContext>, recordType: string): Promise<boolean>;
  configModel(key: string): Promise<{ title: string } | undefined>;
  settings(brand: {
    id: string;
    name?: string;
  }): Promise<
    import('../../navigation/Navigation').NavigationInput['configuration'] &
      Record<string, unknown> & { webAnalytics?: { enabled?: boolean; provider?: string; trackingId?: string } }
  >;
  languages(brand: { id: string; name?: string }): Promise<{ code: string; displayName: string; enabled?: boolean }[]>;
  translate(brand: string, language: string, key: string, context?: Record<string, unknown>): string;
  typeface(brand: string): { regularUrl: string } | null;
  readonly templateConfig: Record<string, unknown> & {
    appmode?: Record<string, unknown>;
    i18n?: { next?: { init?: { lng?: unknown; fallbackLng?: unknown; supportedLngs?: unknown } } };
  };
  readonly loginView?: string;
}

export const pageRootRoute = { method: 'all' as const, path: '/' };
export function mountPageRoot(router: Router, rootContext: string, target: string): void {
  if (!/^\/[A-Za-z0-9_/-]+$/.test(target) || target.startsWith('//') || target.includes('..'))
    throw new TypeError('Page root requires a local deployment redirect.');
  router.all(pageRootRoute.path, (_req, res) =>
    res
      .set({ 'Cache-Control': 'no-store, no-cache, must-revalidate', Pragma: 'no-cache', Expires: '0' })
      .redirect(rootContext + target)
  );
}

export async function canShowFigshare(req: Request, input: Pick<PagesHttpInput, 'settings' | 'figshareAccess'>): Promise<boolean> {
  if (input.figshareAccess) return await input.figshareAccess.status(req) === 200;
  const { brand, actor } = requestContext(req);
  if (!actor || req.headers.authorization !== undefined || !req.isAuthenticated?.() ||
      _.get(req.session, 'passport.user') !== actor.id ||
      !actor.roles.some(role => role.brandId === brand.id && role.name === 'Admin')) return false;
  return _.get(await input.settings(brand), 'figsharePublishing.administrationEnabled') === true;
}

export function mountPageRoutes(router: Router, input: PagesHttpInput): void {
  const bindings = pageRoutes.map(route => {
    const access = route.action === 'figshareSyncIndex' ? input.figshareAccess : undefined;
    const email = route.controller === 'EmailTemplateAdminController';
    const mandatory = access ? [
      'nocache', 'brandingandportal', 'figsharevisibility', 'browseractor', 'figshareadminsession', 'brandactor', 'checkauth',
    ] : [
      'nocache',
      'brandingandportal',
      'browseractor',
      ...(route.access === 'public' ? [] : ['browserauthenticated', 'brandactor']),
      'checkauth',
      ...(email ? ['emailtemplateadmin'] : []),
    ];
    return {
      route,
      policies: bindHttpPolicies(
        [...new Set([...mandatory, ...resolveEffectivePolicies(route, input.policyConfiguration)])],
        email ? {
          ...input.policies,
          emailtemplateadmin: input.emailAdmin ?? ((_req, res) => { res.status(403).end(); }),
          browserauthenticated: (req, res, next) => {
            if (!requestContext(req).actor && req.get('content-type')?.split(';', 1)[0].trim().toLowerCase() === 'application/json') return res.status(403).end();
            return input.policies.browserauthenticated(req, res, next);
          },
        } : access ? { ...input.policies, figsharevisibility: access.visibility, figshareadminsession: access.authorize } : input.policies
      ),
    };
  });
  for (const { route, policies } of bindings)
    router[route.method](
      route.path,
      ...policies,
      (req, res, next) =>
        ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? next() : input.csrf.protect(req, res, next),
      httpAction(async (req, res) => {
        const context = requestContext(req),
          { brand, actor } = context;
        if (route.action === 'page' || (route.action === 'figshareSyncIndex' && !input.figshareAccess)) {
          res.set('Cache-Control', 'no-store');
          if (route.action === 'figshareSyncIndex' && !await canShowFigshare(req, input)) {
            res.status(404).end();
            return;
          }
          if (route.controller !== 'EmailTemplateAdminController' && !actor?.roles.some(role => role.brandId === brand.id && role.name === 'Admin')) {
            res.status(403).end();
            return;
          }
        }
        if (actor && !actor.roles.some(role => role.brandId === brand.id)) {
          res.status(403).end();
          return;
        }
        if (Object.values(req.query).some(value => typeof value !== 'string')) {
          res.status(400).end();
          return;
        }
        const selectedOid = req.params.oid ?? (route.action === 'edit' ? req.query.oid : undefined);
        const oid = typeof selectedOid === 'string' ? selectedOid.trim() : undefined;
        if (req.params.oid !== undefined && !oid) {
          res.status(400).end();
          return;
        }
        const { locals, t, render, error } = await preparePage(req, res, input);
        if (route.action === 'edit') locals.oid = oid ?? '';
        try {
          const view: string =
            route.action === 'login'
              ? (input.loginView ?? route.view)
              : route.view === 'record/view-orig' && !input.artifacts.view(route.view, brand.name!, context.portal)
                ? 'record/view'
                : route.view;
          let title = route.title ? t(route.title) : '';
          if (route.controller.startsWith('Generation')) {
            Object.assign(locals, {
              pageTitleKey: route.title,
              adminInitialStyles: true,
              generationEnabled: _.get(input.templateConfig, 'generation.enabled') === true,
            });
          }
          if (route.controller === 'EmailTemplateAdminController') title = 'Email templates';
          if (route.action === 'renderParties') locals.recordType = 'party';
          const modelBrand = Object.assign(new BrandingModel(), brand);
          if (route.action === 'redirectLegacyConsolidatedDashboard') {
            res.redirect(locals.page.base + '/dashboard-view/consolidated');
            return;
          }
          if (oid) {
            const record = await input.loadRecord(oid!);
            if (!record || record.metaMetadata?.brandId !== brand.id) {
              error(404);
              return;
            }
            const roles = actor!.roles.map(r => ({ id: r.id, name: r.name, branding: { id: r.brandId } }));
            const user = { ...actor, roles };
            if (!(route.action === 'edit' ? hasEditAccess : hasViewAccess)(modelBrand, user, roles, record)) {
              error(403);
              return;
            }
            locals.recordType = String(record.metaMetadata.type ?? '');
            title =
              String(record.metadata?.title ?? '').trim() ||
              (locals.recordType ? t(locals.recordType + '-title-label') : oid!);
            if (route.action === 'edit') {
              locals.formName = route.path.includes('/finalise/') ? 'default-1.0-draft' : '';
              const alternate = String(locals.formName || '');
              if (alternate && alternate !== record.metaMetadata.form) {
                const grants = requestGrants(req, input.routeForms);
                if (!actor || !grants || !await grants.allowed(record, alternate)) {
                  sendFormDisplayError(req, res, 409, { code: 'form-definition-changed' }, t);
                  return;
                }
                try {
                  await grants.store({
                    oid,
                    brandId: String(brand.id),
                    username: actor.username,
                    recordType: String(record.metaMetadata.type),
                    storedForm: String(record.metaMetadata.form),
                    stage: String(record.workflow?.stage ?? ''),
                    formName: alternate,
                  });
                } catch {
                  sendFormDisplayError(req, res, 500, { title: new FormGrantStoreError().message }, t);
                  return;
                }
              }
              if (
                !(await singleHttpResult(
                  input.forms.getFormByName(locals.formName || record.metaMetadata.form, true, brand.id)
                ))
              ) {
                error(404);
                return;
              }
            }
          } else if (route.action === 'edit') {
            if (!(await input.canCreate(context, locals.recordType))) {
              error(403);
              return;
            }
            if (
              !(await singleHttpResult(input.forms.getFormByStartingWorkflowStep(modelBrand, locals.recordType, true)))
            ) {
              error(404);
              return;
            }
            title = 'Create ' + t(locals.recordType + '-title-label');
          }
          if (route.action === 'renderDashboardView') {
            const definition = input.dashboards.getDashboardView(String(req.params.dashboardView));
            if (
              !definition?.name ||
              !definition.titleLabelKey ||
              !definition.dashboardType ||
              !definition.sourceRecordType ||
              !definition.steps?.length ||
              definition.steps.some(
                step =>
                  !step.name ||
                  !step.sourceRecordType ||
                  !['allForRecordType', 'workflowStage'].includes(step.fetchMode)
              )
            ) {
              error(404);
              return;
            }
            Object.assign(locals, {
              dashboardView: definition.name,
              recordType: definition.sourceRecordType,
              dashboardType: definition.dashboardType,
              packageType: '',
              titleLabel: t(definition.titleLabelKey || definition.name),
              showAdminSideBar: definition.showAdminSideBar === true,
            });
            title = String(locals.titleLabel);
          } else if (route.view === 'dashboard') {
            const recordType = locals.recordType;
            const dashboardConfig = await input.dashboards.getRecordTypeDashboardConfig(modelBrand, recordType);
            const requestedPackageType = String(req.query.packageType ?? '') || '';
            let dashboardType = String(req.query.dashboardType ?? '') || 'standard';
            const lookupContext = dashboardType === 'standard' && (!requestedPackageType || requestedPackageType === recordType);
            let adminDashboard = false;
            if (dashboardConfig?.adminDashboard && lookupContext && actor) {
              if (actor.roles.some(role => role.brandId === brand.id && role.name === 'Admin')) {
                const context = await input.dashboardContext(modelBrand, dashboardType);
                const effectiveRecordType = context?.recordTypeFilterBy;
                adminDashboard = _.isEmpty(effectiveRecordType) || String(effectiveRecordType) === recordType;
              }
            }
            let packageType = requestedPackageType || (adminDashboard ? recordType : '');
            const titleKey = String(req.query.titleLabel ?? '') || dashboardConfig?.titleKey || `${recordType}-name-plural`;
            let titleLabel = adminDashboard
              ? t(titleKey)
              : String(req.query.titleLabel ?? '')
                ? t(String(req.query.titleLabel ?? ''))
                : `${t('edit-dashboard')} ${t(recordType + '-title-label')}`;
            if (recordType == 'workspace') {
              if (packageType == '') {
                packageType = 'workspace';
              }
              dashboardType = 'workspace';
              if (titleLabel == '') {
                titleLabel = 'workspaces';
              }
            }

            const showAdminSideBar = adminDashboard || dashboardConfig?.showAdminSideBar === true;

            Object.assign(locals, {
              ...(adminDashboard ? {
                adminDashboard: true, adminDashboardOptions: dashboardConfig, adminDashboardTitleKey: titleKey,
              } : {}),
              recordType: recordType,
              packageType: packageType,
              dashboardType: dashboardType,
              dashboardView: '',
              titleLabel: titleLabel,
              showAdminSideBar: showAdminSideBar,
            });
            title = String(locals.titleLabel);
          }
          if (route.action === 'editAppConfig') {
            const model = await input.configModel(String(req.params.appConfigId));
            if (!model) {
              error(404);
              return;
            }
            Object.assign(locals, { configKey: req.params.appConfigId, formTitle: model.title });
          }
          if (route.controller === 'ReportsController')
            locals.reports = await singleHttpResult(input.reports.findAllReportsForBrand(modelBrand));
          title = title.trim();
          const site = t('default-title').trim() || 'Site';
          locals.title = title && title !== site ? title + ' | ' + site : site;
          const body = render(view);
          res.type('html').send(route.view === 'admin/api-docs-reference' ? body : render('layout', { body }));
        } catch (failure) {
          recordServiceChronicle(
            input.log,
            {
              pageController: route.controller,
              pageAction: route.action,
              pageView: route.view,
              pageFailureCategory:
                failure instanceof SyntaxError
                  ? 'syntax'
                  : failure instanceof TypeError
                    ? 'type'
                    : 'backend-or-template',
            },
            [new Error('Page rendering failed')]
          );
          error(500);
        }
      })
    );
}

/** Request locals and direct EJS rendering, shared by pages and their error responses. */
export async function preparePage(req: Request, res: Response, input: PagesHttpInput) {
  const { brand, portal, actor } = requestContext(req);
  const mcpScope = !!input.showMcp && !!actor && !!brand.name && req.session.branding === brand.name && req.session.portal === portal &&
    browserSession(req, actor);
  const originalScope = !input.figshareAccess || figshareScope(req);
  req.session.branding = brand.name;
  req.session.portal = portal;
  const settings = await input.settings(brand);
  const languageConfig = input.templateConfig.i18n?.next?.init;
  let languages: { code: string; displayName: string }[];
  try {
    const loaded = await input.languages(brand);
    const configured = Array.isArray(languageConfig?.supportedLngs)
      ? languageConfig.supportedLngs.filter((code): code is string => typeof code === 'string' && code !== 'cimode')
      : ['en'];
    const options = loaded.length
      ? loaded
      : configured.map(code => ({ code, displayName: code === 'en' ? 'English' : code }));
    languages = options
      .filter(language => language.code !== 'cimode' && Reflect.get(language, 'enabled') !== false)
      .map(language => ({ code: language.code, displayName: language.displayName || language.code }));
  } catch {
    input.log.warn('Page language options could not be loaded.');
    languages = [{ code: 'en', displayName: 'English' }];
  }
  const configuredFallbacks =
    typeof languageConfig?.fallbackLng === 'string'
      ? [languageConfig.fallbackLng]
      : Array.isArray(languageConfig?.fallbackLng)
        ? languageConfig.fallbackLng
        : [];
  const language =
    ([
      req.query.lng,
      Reflect.get(req.session, 'langCode'),
      languageConfig?.lng,
      ...configuredFallbacks,
      'en',
      languages[0]?.code,
    ].find(value => typeof value === 'string' && languages.some(l => l.code === value)) as string) || 'en';
  Reflect.set(req.session, 'langCode', language);
  if (!res.headersSent) res.cookie?.('lng', language);
  const t = (key: string, values?: Record<string, unknown>) => input.translate(brand.name!, language, key, values);
  const hasRole = (name: string) => actor?.roles.some(role => role.brandId === brand.id && role.name === name) === true;
  const param = (name: string) => req.params[name] ?? req.body?.[name] ?? req.query[name];
  const publicOrigin = new URL(input.origin);
  const publicUrl = req.originalUrl.startsWith('/') ? req.originalUrl : input.rootContext + req.url;
  const initialLocals = {
    branding: brand.name,
    portal,
    lang: language,
    req: {
      param,
      path: publicUrl.split('?')[0],
      protocol: publicOrigin.protocol.slice(0, -1),
      get: (key: string) => key.toLowerCase() === 'host' ? publicOrigin.host : undefined,
      query: req.query,
      url: req.url,
      originalUrl: publicUrl,
      session: req.session,
      user: actor && { ...actor, roles: actor.roles.filter(role => role.brandId === brand.id) },
      isAuthenticated: () => !!actor,
    },
    data: {},
    ng2_apps: [],
    availableLanguages: languages,
    _csrf: input.csrf.generateToken(req),
    isAdmin: hasRole('Admin'),
    oid: req.params.oid ?? '',
    rdmp: req.query.rdmp ?? '',
    formName: '',
    recordType: String(req.params.recordType ?? ''),
  } as Record<string, unknown> & { formName: string; recordType: string };
  const csp = pageCsp({
    configuration: input.csp,
    pathname: req.path,
    appUrl: input.origin,
    environment: input.environment,
    analytics: settings.webAnalytics,
  });
  if (isAdminApiDocsReferencePath(req.path)) res.set('X-Frame-Options', 'SAMEORIGIN');
  if (csp) {
    res.set(csp.headerName, csp.headerValue);
    initialLocals.contentSecurityPolicyNonce = csp.nonce;
  }
  const locals = Object.assign(
    initialLocals,
    pageLocals(
      {
        root: input.rootContext,
        origin: input.origin,
        brand,
        portal,
        settings,
        config: input.templateConfig,
        t,
        param,
        typeface: input.typeface(brand.name!),
        faviconUrl: input.rootContext + '/' + brand.name + '/' + portal + '/images/favicon',
        pathRules: input.pathRules,
      adminStylesheet: input.artifacts.adminStylesheet(),
      bundleHash: input.artifacts.bundleHash.bind(input.artifacts),
        hasRole,
      },
      initialLocals
    )
  );
  const navigation = new Navigation.Navigation({
    context: {
      isAuthenticated: !!actor,
      user: actor,
      brand: Object.assign(new BrandingModel(), brand),
      brandPortalPath: locals.page.base,
      currentPath: req.originalUrl.split('?')[0],
    },
    appUrl: input.origin,
    showMcp: () => {
      if (!mcpScope || !actor || !brand.name || !input.showMcp) return false;
      try {
        if (!input.showMcp(brand.name)) return false;
        const roles = actor.roles.filter(role => role.brandId === brand.id);
        if (!['Admin', 'Librarians'].some(name => {
          const id = brand.roles?.find(role => role.name === name)?.id;
          return !!id && roles.some(role => role.id === id && role.name === name);
        })) return false;
        return ['', '/status'].every(suffix => {
          const rules = input.pathRules.getRulesFromPath('/' + brand.name + '/' + portal + '/admin/mcp' + suffix, brand);
          return !rules || input.pathRules.canRead(rules, roles, brand.name!);
        });
      } catch { return false; }
    },
    showFigshare: async () => {
      if (!originalScope) return false;
      try {
        if (input.figshareAccess) {
          const route = pageRoutes.find(item => item.action === 'figshareSyncIndex');
          if (!route || !actor || resolveEffectivePolicies(route, input.policyConfiguration).includes(false)) return false;
          const path = '/' + brand.name + '/' + portal + '/' + route.view;
          const rules = input.pathRules.getRulesFromPath(path, brand);
          if (rules && !input.pathRules.canRead(rules, actor.roles, brand.name ?? '')) return false;
        }
        return await canShowFigshare(req, input);
      } catch {
        return false;
      }
    },
    configuration: settings,
    appmode: input.templateConfig.appmode ?? {},
    log: input.log,
    translate: t,
    hasRole: (_user, _brand, name) => hasRole(name),
  });
  [locals.menu, locals.homePanels, locals.adminSidebar] = await Promise.all([
    navigation.resolveMenu(),
    navigation.resolveHomePanels(),
    navigation.resolveAdminSidebar(),
  ]);
  const render = (name: string, extra: Record<string, unknown> = {}): string => {
    const file =
      name === 'layout'
        ? input.artifacts.layout(brand.name!, portal)
        : input.artifacts.view(name.replace(/^\/+/, ''), brand.name!, portal);
    if (!file) throw new Error('Required page artifact missing.');
    return input.artifacts.render(file, { ...locals, ...extra });
  };
  locals.superPartial = (name: string) => render(name);
  locals.partial = (name: string, extra?: Record<string, unknown>) => render(name, extra);
  const error = (status: 403 | 404 | 500, data?: { message: string; detailedMessage: string }): void => {
    if (res.headersSent || res.writableEnded) {
      res.destroy();
      return;
    }
    res.status(status);
    if (req.accepts(['html', 'json']) !== 'html') {
      res.json();
      return;
    }
    try {
      locals.title = t('default-title') || 'Site';
      res.type('html').send(render('layout', { body: render(String(status), { data }) }));
    } catch {
      // An unavailable error template/layout must terminate without recursive rendering.
      input.log.warn('Page error artifact could not be rendered.');
      res.type('text/plain').send(`${status} ${STATUS_CODES[status]}`);
    }
  };
  return { locals, t, render, error };
}

/** Mount after dynamic and static delivery so only unmatched branded pages reach it. */
export function mountPageNotFound(router: Router, input: PagesHttpInput): void {
  router.all(
    '/:branding/:portal{/*pageNotFound}',
    // Leave OPTIONS to Express's accumulated method response before page policies
    // or rendering can turn an otherwise matched API path into a 404/redirect.
    (req, _res, next) => next(req.method === 'OPTIONS' ? 'route' : undefined),
    ...bindHttpPolicies(['nocache', 'brandingandportal', 'browseractor', 'checkauth'], input.policies),
    (req, res, next) => (['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? next() : input.csrf.protect(req, res, next)),
    httpAction(async (req, res) => {
      const { brand, actor } = requestContext(req);
      if (actor && !actor.roles.some(role => role.brandId === brand.id)) {
        res.status(403).end();
        return;
      }
      if (Object.values(req.query).some(value => typeof value !== 'string')) {
        res.status(400).end();
        return;
      }
      (await preparePage(req, res, input)).error(404);
    })
  );
}

/** Authentication callbacks use the same branded, CSP-protected error artifacts as pages. */
export async function sendPageAuthenticationFailure(
  req: Request,
  res: Response,
  input: PagesHttpInput,
  reason: 'authorized-email-denied' | 'authentication-rejected'
): Promise<void> {
  (await preparePage(req, res, input)).error(403, {
    message: 'error-auth',
    detailedMessage:
      reason === 'authorized-email-denied'
        ? reason
        : 'There was an issue with your user credentials, please try again.',
  });
}
