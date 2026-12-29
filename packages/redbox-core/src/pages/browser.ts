import _ from 'lodash';
import { FormGrantStoreError } from '../forms/FormDelivery';
import { APIErrorResponse } from '../model/APIErrorResponse';
import { apiNoCacheHeaders } from '../http/apiResponses';
import { preparePageRendering, renderPageShell, type PageRenderingInput, type PageRequest, type PageResponse } from './rendering';
import type { Forms } from '../forms/Forms';
import type { Services as Dashboards } from '../dashboards/DashboardTypes';
import type { Services as Reports } from '../queries/Reports';
import type { RecordModel } from '../model/storage/RecordModel';
import { BrandingModel } from '../model/storage/BrandingModel';
import { hasViewAccess, hasEditAccess } from '../records/access';
import { referenceValue as singleHttpResult } from '../http/actions/reference';
import { recordServiceChronicle } from '../utilities/serviceChronicle';
import { HttpFailure } from '../http/fastify/errorBoundary';
import type { pageRoutes } from '../http/pageRoutes';

export interface BrowserPageInput extends PageRenderingInput {
  dashboardContext(brand: BrandingModel, mode: string): Promise<{ recordTypeFilterBy?: unknown } | undefined>;
  forms: Pick<Forms, 'getFormByStartingWorkflowStep' | 'getFormByName'>;
  dashboards: Pick<Dashboards.DashboardTypes, 'getDashboardView' | 'getRecordTypeDashboardConfig'>;
  reports: Pick<Reports.Reports, 'findAllReportsForBrand'>;
  loadRecord(oid: string): Promise<RecordModel | null>;
  canCreate(context: PageRequest['context'], recordType: string): Promise<boolean>;
  configModel(key: string): Promise<{ title: string } | undefined>;
}
type Page = Awaited<ReturnType<typeof preparePageRendering>>;
type Route = (typeof pageRoutes)[number];
type State = {
  request: PageRequest;
  input: BrowserPageInput;
  page: Page;
  route: Route;
  title: string;
  oid?: string;
  record?: RecordModel;
};
export type BrowserPageOperation = (state: State) => Promise<ReturnType<Page['error']> | void>;
export const shellPage: BrowserPageOperation = async () => {};
export const editPage: BrowserPageOperation = async state => {
  const { input, request, page, route, oid, record } = state;
  const { brand } = request.context;
  if (oid) {
    if (!record) return page.error(404);
    const alternate = route.path.includes('/finalise/') ? 'default-1.0-draft' : '';
    page.locals.formName = alternate;
    if (alternate && alternate !== record.metaMetadata.form) {
      const { grants, context: { actor } } = request;
      const refusal = (status: 409 | 500, key: string) => ({
        status,
        headers: { ...page.headers, ...apiNoCacheHeaders, 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(request.version === '2.0'
          ? { errors: [{ ...(status === 409 ? { code: key } : {}), title: page.t(key) }], meta: {} }
          : new APIErrorResponse(key)),
      });
      if (!actor || !grants || !await grants.allowed(record, alternate)) return refusal(409, 'form-definition-changed');
      try {
        await grants.store({
          oid, brandId: String(brand.id), username: actor.username, recordType: String(record.metaMetadata.type),
          storedForm: String(record.metaMetadata.form), stage: String(record.workflow?.stage ?? ''), formName: alternate,
        });
      } catch {
        return refusal(500, new FormGrantStoreError().message);
      }
    }
    if (
      !(await singleHttpResult(
        input.forms.getFormByName(page.locals.formName || record.metaMetadata.form, true, brand.id)
      ))
    )
      return page.error(404);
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
export const dashboardViewPage: BrowserPageOperation = async ({ input, request, page }) => {
  const definition = input.dashboards.getDashboardView(String(request.params.dashboardView));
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
export const dashboardPage: BrowserPageOperation = async ({ input, request, page }) => {
  const { brand, actor } = request.context;
  const modelBrand = Object.assign(new BrandingModel(), brand);
  const { locals, t } = page;
  const recordType = locals.recordType;
  const dashboardConfig = await input.dashboards.getRecordTypeDashboardConfig(modelBrand, recordType);
  const requestedPackageType = String(request.query.packageType ?? '') || '';
  let dashboardType = String(request.query.dashboardType ?? '') || 'standard';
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
  const titleKey = String(request.query.titleLabel ?? '') || dashboardConfig?.titleKey || `${recordType}-name-plural`;
  let titleLabel = adminDashboard
    ? t(titleKey)
    : String(request.query.titleLabel ?? '')
      ? t(String(request.query.titleLabel ?? ''))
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
};
export const appConfigPage: BrowserPageOperation = async ({ input, request, page }) => {
  const model = await input.configModel(String(request.params.appConfigId));
  if (!model) return page.error(404);
  Object.assign(page.locals, { configKey: request.params.appConfigId, formTitle: model.title });
};
export const reportsPage: BrowserPageOperation = async ({ input, request, page }) => {
  page.locals.reports = await singleHttpResult(
    input.reports.findAllReportsForBrand(Object.assign(new BrandingModel(), request.context.brand))
  );
};

/** The same guarded action runs on both transports. Request facts are supplied
 * after hooks; domain guards precede the legacy rendering failure mapping. */
export async function browserPage(
  request: PageRequest,
  input: BrowserPageInput,
  route: Route,
  operation: BrowserPageOperation,
  applyHeaders: (headers: Readonly<Record<string, string>>) => void,
  mode: 'shell' | 'edit' | 'dashboard' | 'legacy' = 'shell'
): Promise<PageResponse> {
  const { brand, actor } = request.context;
  if (route.action === 'figshareSyncIndex' && !actor) return { status: 401, headers: {} };
  if (route.action === 'page') {
    applyHeaders({ 'Cache-Control': 'no-store' });
    if (!actor || (route.controller !== 'EmailTemplateAdminController' &&
        !actor.roles.some(role => role.brandId === brand.id && role.name === 'Admin'))) return { status: 403, headers: {} };
  }
  if (actor && !actor.roles.some(role => role.brandId === brand.id)) return { status: 403, headers: {} };
  if (Object.values(request.query).some(value => typeof value !== 'string')) return { status: 400, headers: {} };
  const selected = request.params.oid ?? (mode === 'edit' ? request.query.oid : undefined);
  const oid = typeof selected === 'string' ? selected.trim() : undefined;
  if (request.params.oid !== undefined && !oid) return { status: 400, headers: {} };
  // Reduced policies must never turn a missing actor into a caught TypeError/500.
  if (oid && !actor) return { status: 403, headers: {} };
  const page = await preparePageRendering(request, input, applyHeaders);
  if (mode === 'edit') page.locals.oid = oid ?? '';
  try {
    if (mode === 'legacy')
      return { status: 302, headers: { Location: page.locals.page.base + '/dashboard-view/consolidated' } };
    const state: State = { request, input, page, route, oid, title: route.title ? page.t(route.title) : '' };
    if (route.controller.startsWith('Generation')) {
      Object.assign(page.locals, {
        pageTitleKey: route.title, adminInitialStyles: true,
        generationEnabled: _.get(input.templateConfig, 'generation.enabled') === true,
      });
    }
    if (route.controller === 'EmailTemplateAdminController') state.title = 'Email templates';
    if (route.action === 'renderParties') page.locals.recordType = 'party';
    if (oid && actor) {
      const record = await input.loadRecord(oid);
      if (!record || record.metaMetadata?.brandId !== brand.id) return page.error(404);
      state.record = record;
      const roles = actor.roles.map(r => ({ id: r.id, name: r.name, branding: { id: r.brandId } }));
      if (
        !(mode === 'edit' ? hasEditAccess : hasViewAccess)(
          Object.assign(new BrandingModel(), brand),
          { ...actor, roles },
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
    return renderPageShell(
      page,
      view,
      mode === 'dashboard' ? String(page.locals.titleLabel) : state.title,
      route.view === 'admin/api-docs-reference'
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
