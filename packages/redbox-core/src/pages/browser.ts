import {
  preparePageRendering,
  renderPageShell,
  type PageRenderingInput,
  type PageRenderingFacts,
} from './rendering.js';
import type { Forms } from '../forms/Forms.js';
import type { Services as Dashboards } from '../dashboards/DashboardTypes.js';
import type { Services as Reports } from '../queries/Reports.js';
import type { RecordModel } from '../model/storage/RecordModel.js';
import { BrandingModel } from '../model/storage/BrandingModel.js';
import { routeFormAllowed, storeRouteForm, type RouteFormInputs } from '../RecordRouteForm.js';
import type { RouteFormSession } from '../forms/FormDelivery.js';
import { hasViewAccess, hasEditAccess, hasTransitionRoleAuthorization } from '../records/access.js';
import { referenceValue as singleHttpResult } from '../http/actions/reference.js';
import { recordServiceChronicle } from '../utilities/serviceChronicle.js';
import { HttpFailure } from '../http/fastify/errorBoundary.js';
import type { pageRoutes } from '../http/pageRoutes.js';

export interface BrowserPageInput extends PageRenderingInput {
  readonly generationEnabled?: boolean;
  readonly routeForms?: RouteFormInputs;
  forms: Pick<Forms, 'getFormByStartingWorkflowStep' | 'getFormByName'>;
  dashboards: Pick<Dashboards.DashboardTypes, 'getDashboardView' | 'getRecordTypeDashboardConfig'>;
  reports: Pick<Reports.Reports, 'findAllReportsForBrand'>;
  loadRecord(oid: string): Promise<RecordModel | null>;
  canCreate(context: PageRenderingFacts['context'], recordType: string): Promise<boolean>;
  canWrite?(context: PageRenderingFacts['context'], path: string): boolean;
  canRead?(context: PageRenderingFacts['context'], path: string): boolean;
  dashboardRecordType?(brand: BrandingModel, mode: string): Promise<string | undefined>;
  configModel(key: string): Promise<{ title: string } | undefined>;
}
type Page = Awaited<ReturnType<typeof preparePageRendering>>;
type Route = (typeof pageRoutes)[number];
type BrowserPageFacts = PageRenderingFacts & {
  readonly routeSession?: RouteFormSession;
  readonly apiVersion?: '1.0' | '2.0';
};
type State = {
  request: BrowserPageFacts;
  input: BrowserPageInput;
  page: Page;
  route: Route;
  title: string;
  oid?: string;
  record?: RecordModel;
};
export type BrowserPageOperation = (state: State) => Promise<ReturnType<Page['error']> | void>;
export const shellPage: BrowserPageOperation = async () => {};
export const editPage: BrowserPageOperation = async (state): ReturnType<BrowserPageOperation> => {
  const { input, request, page, route, oid, record } = state;
  const { brand } = request.context;
  if (oid) {
    if (!record) return page.error(404);
    // The bound route declaration, never a formName query parameter, selects this form.
    const formName =
      route.path === '/:branding/:portal/record/finalise/:recordType/edit/:oid' ? 'default-1.0-draft' : '';
    page.locals.formName = formName;
    if (formName && formName !== record.metaMetadata.form) {
      const session = request.routeSession;
      const actor = request.context.actor;
      const policy = input.routeForms;
      if (
        !session ||
        !actor?.username ||
        !policy ||
        !(await routeFormAllowed(policy, record, formName, step =>
          hasTransitionRoleAuthorization(step, { ...actor }, Object.assign(new BrandingModel(), brand))
        ))
      ) {
        const code = 'form-definition-changed';
        return {
          status: 409,
          headers: { ...page.headers, 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify(
            request.apiVersion === '2.0' ? { errors: [{ code }], meta: {} } : { message: page.t(code) }
          ),
        };
      }
      await storeRouteForm(
        session.sessionId,
        {
          oid,
          brandId: String(brand.id),
          username: actor.username,
          recordType: String(record.metaMetadata.type),
          storedForm: String(record.metaMetadata.form),
          stage: String(record.workflow.stage),
          formName,
        },
        session.store
      );
    } else if (!(await singleHttpResult(input.forms.getFormByName(record.metaMetadata.form, true, brand.id)))) {
      return page.error(404);
    }
  } else {
    if (!(await input.canCreate(request.context, page.locals.recordType))) return page.error(403);
    if (
      !(await singleHttpResult(
        input.forms.getFormByStartingWorkflowStep(
          Object.assign(new BrandingModel(), brand),
          page.locals.recordType,
          true
        )
      ))
    )
      return page.error(404);
    state.title = 'Create ' + page.t(page.locals.recordType + '-title-label');
  }
};
export const dashboardViewPage: BrowserPageOperation = async ({
  input,
  request,
  page,
}): ReturnType<BrowserPageOperation> => {
  const definition = input.dashboards.getDashboardView(String(request.routeParameters.dashboardView));
  if (
    !definition?.name ||
    !definition.titleLabelKey ||
    !definition.dashboardType ||
    !definition.sourceRecordType ||
    !definition.steps?.length ||
    definition.steps.some(
      step => !step.name || !step.sourceRecordType || !['allForRecordType', 'workflowStage'].includes(step.fetchMode)
    )
  )
    return page.error(404);
  Object.assign(page.locals, {
    dashboardView: definition.name,
    recordType: definition.sourceRecordType,
    dashboardType: definition.dashboardType,
    packageType: '',
    titleLabel: page.t(definition.titleLabelKey || definition.name),
    showAdminSideBar: definition.showAdminSideBar === true,
  });
};
export const dashboardPage: BrowserPageOperation = async ({ input, request, page, route }) => {
  const brand = Object.assign(new BrandingModel(), request.context.brand);
  const recordType = route.path === '/:branding/:portal/admin/parties' ? 'party' : page.locals.recordType;
  const config = await input.dashboards.getRecordTypeDashboardConfig(brand, recordType);
  const dashboardType =
    recordType === 'workspace' ? 'workspace' : String(request.queryValues.dashboardType || 'standard');
  const requestedPackage = request.queryValues.packageType;
  let adminDashboard = false;
  if (
    config?.adminDashboard &&
    page.locals.isAdmin &&
    dashboardType === 'standard' &&
    (!requestedPackage || requestedPackage === recordType)
  ) {
    const filter = await input.dashboardRecordType?.(brand, dashboardType);
    adminDashboard = !filter || filter === recordType;
  }
  const titleKey = String(request.queryValues.titleLabel || config?.titleKey || recordType + '-name-plural');
  Object.assign(page.locals, {
    recordType,
    adminDashboard,
    adminDashboardOptions: config ?? {},
    adminDashboardTitleKey: titleKey,
    packageType: requestedPackage || (adminDashboard || recordType === 'workspace' ? recordType : ''),
    dashboardType,
    dashboardView: '',
    showAdminSideBar: adminDashboard || config?.showAdminSideBar === true,
    titleLabel:
      adminDashboard || request.queryValues.titleLabel
        ? page.t(titleKey)
        : page.t('edit-dashboard') + ' ' + page.t(recordType + '-title-label'),
  });
};
export const appConfigPage: BrowserPageOperation = async ({
  input,
  request,
  page,
}): ReturnType<BrowserPageOperation> => {
  const model = await input.configModel(String(request.routeParameters.appConfigId));
  if (!model) return page.error(404);
  Object.assign(page.locals, { configKey: request.routeParameters.appConfigId, formTitle: model.title });
};
export const reportsPage: BrowserPageOperation = async ({ input, request, page }) => {
  page.locals.canManageReports = input.canRead?.(request.context, '/api/report-config') ?? false;
  page.locals.canManageNamedQueries = input.canRead?.(request.context, '/admin/named-query') ?? false;
  page.locals.reports = await singleHttpResult(
    input.reports.findAllReportsForBrand(Object.assign(new BrandingModel(), request.context.brand))
  );
};

/** The guarded browser action uses rendering facts. Request facts are supplied
 * after hooks; domain guards precede the legacy rendering failure mapping. */
export async function browserPage(
  request: BrowserPageFacts,
  input: BrowserPageInput,
  route: Route,
  operation: BrowserPageOperation,
  applyHeaders: (headers: Readonly<Record<string, string>>) => void,
  mode: 'shell' | 'edit' | 'dashboard' | 'legacy' = 'shell'
) {
  const { brand, actor } = request.context;
  if (actor && !actor.roles.some(role => role.brandId === brand.id)) return { status: 403, headers: {} };
  if (Object.values(request.queryValues).some(value => typeof value !== 'string')) return { status: 400, headers: {} };
  const selected = request.routeParameters.oid ?? (mode === 'edit' ? request.queryValues.oid : undefined);
  const oid = typeof selected === 'string' ? selected.trim() : undefined;
  if (request.routeParameters.oid !== undefined && !oid) return { status: 400, headers: {} };
  // Reduced policies must never turn a missing actor into a caught TypeError/500.
  if (oid && !actor) return { status: 403, headers: {} };
  const page = await preparePageRendering(request, input, applyHeaders);
  if (route.view === 'admin/ai-models' || route.view === 'admin/ai-profiles') {
    if (!page.locals.isAdmin) return page.error(403);
    page.locals.generationEnabled = input.generationEnabled === true;
    page.locals.adminInitialStylesheet = input.artifacts.adminInitialStylesheet();
  }
  if (route.view === 'admin/mcp-connect') {
    if (!page.locals.mcpEnabled) return page.error(404);
    if (!page.locals.isAdmin && !page.locals.page.hasRole('Librarians')) return page.error(403);
  }
  if (
    (route.view === 'admin/email-templates' ||
      route.view === 'admin/data-grids' ||
      route.view === 'admin/integrations/figshare/sync' ||
      route.path === '/:branding/:portal/admin/parties') &&
    !page.locals.isAdmin
  )
    return page.error(403);
  if (mode === 'edit') page.locals.oid = oid ?? '';
  try {
    if (route.view === 'admin/data-grids')
      page.locals.canCreateNamedQuery = input.canWrite?.(request.context, '/api/named-query') ?? false;
    if (mode === 'legacy')
      return { status: 302, headers: { Location: page.locals.page.base + '/dashboard-view/consolidated' } };
    const state: State = { request, input, page, route, oid, title: route.title ? page.t(route.title) : '' };
    if (oid) {
      const record = await input.loadRecord(oid);
      if (!record || record.metaMetadata?.brandId !== brand.id) return page.error(404);
      state.record = record;
      const roles = actor!.roles.map(r => ({ id: r.id, name: r.name, branding: { id: r.brandId } }));
      if (
        !(mode === 'edit' ? hasEditAccess : hasViewAccess)(
          Object.assign(new BrandingModel(), brand),
          { ...actor!, roles },
          roles,
          record
        )
      )
        return page.error(403);
      page.locals.recordType = String(record.metaMetadata.type ?? '');
      state.title =
        String(record.metadata?.title ?? '').trim() ||
        (page.locals.recordType ? page.t(page.locals.recordType + '-title-label') : oid);
    }
    const refusal = await operation(state);
    if (refusal) return refusal;
    const view =
      route.action === 'login'
        ? (input.loginView ?? route.view)
        : route.view === 'record/view-orig' && !input.artifacts.view(route.view, brand.name!, request.context.portal)
          ? 'record/view'
          : route.view;
    const isFormPreview = route.view === 'admin/form-config-preview';
    if (isFormPreview) page.headers['Referrer-Policy'] = 'same-origin';
    return renderPageShell(
      page,
      view,
      mode === 'dashboard' ? String(page.locals.titleLabel) : state.title,
      route.view === 'admin/api-docs-reference' || isFormPreview
    );
  } catch (failure) {
    if (failure instanceof HttpFailure) throw failure;
    recordServiceChronicle(
      input.log,
      {
        pageController: route.controller,
        pageAction: route.action,
        pageView: route.view,
        pageFailureCategory:
          failure instanceof SyntaxError ? 'syntax' : failure instanceof TypeError ? 'type' : 'backend-or-template',
      },
      [new Error('Page rendering failed')]
    );
    return page.error(500);
  }
}
/** Retained adapter selects its operation once from the executable declaration. */
export function pageOperation(route: Route): {
  operation: BrowserPageOperation;
  mode: 'shell' | 'edit' | 'dashboard' | 'legacy';
} {
  if (route.action === 'edit') return { operation: editPage, mode: 'edit' };
  if (route.action === 'renderDashboardView') return { operation: dashboardViewPage, mode: 'dashboard' };
  if (route.action === 'redirectLegacyConsolidatedDashboard') return { operation: shellPage, mode: 'legacy' };
  if (route.view === 'dashboard') return { operation: dashboardPage, mode: 'dashboard' };
  if (route.action === 'editAppConfig') return { operation: appConfigPage, mode: 'shell' };
  if (route.controller === 'ReportsController') return { operation: reportsPage, mode: 'shell' };
  return { operation: shellPage, mode: 'shell' };
}
