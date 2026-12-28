import { EmailTemplateEditor } from '../../integrations/EmailTemplateEditor';
import { EmailTemplateError } from '../../integrations/EmailTemplates';
import { getBrandingRepository } from '../../persistence/branding/runtime';
import { getEmailRepository } from '../../persistence/email/runtime';
import { requestContext } from '../../http/context';
import { editorBoundary } from '../../http/fastify/editors';
import type { NativePolicyInput } from '../../http/fastify/policies';
import type { PortalApplicationContext } from './application';
import type { PoliciesConfig } from '../../config/policies.config';
import { portalEmailPreview, portalEmailPreviewFrames, portalEmailSchema } from './emailTemplates';
import { savedGridRepository } from '../../queries/savedGrid';
import { SavedGrids } from '../../queries/SavedGrids';
import { getReferenceRepositories } from '../../persistence/runtime';
import { bindControllerFactory } from '../../http/controllers';
import { savedGridController } from '../../http/controllers/EditorControllers';
import { emailTemplatePageController, type BrowserPageBinding } from '../../http/controllers/BrowserControllers';
import { coreRouteName, type RouteRegistration } from '../../http/fastify/routes';
import { resolveEffectivePolicies } from '../../http/policyConfiguration';

const gridBase = '/:branding/:portal/app/data-grids';
export const savedGridRoutes = ([
  ['get', '', 'list'],
  ['post', '', 'create'],
  ['get', '/schema', 'schema'],
  ['get', '/scopes/:recordType', 'stages'],
  ['get', '/:gridId', 'read'],
  ['put', '/:gridId', 'update'],
  ['delete', '/:gridId', 'remove'],
] as const).map(([method, suffix, action]) => ({ method, path: gridBase + suffix, controller: 'SavedGridController', action }));

const emailBase = '/:branding/:portal/app/email-templates';
export const emailTemplateRoutes = ([
  ['get', '/schema-targets', 'schemaTargets'],
  ['get', '/context-schema', 'contextSchema'],
  ['get', '/preview-frame/:token', 'previewFrame'],
  ['get', '/catalogue', 'catalogue'],
  ['get', '/templates/:templateId', 'editor'],
  ['put', '/templates/:templateId/draft', 'saveDraft'],
  ['delete', '/templates/:templateId/draft', 'discardDraft'],
  ['post', '/templates/:templateId/draft/from-default', 'fromDefault'],
  ['post', '/templates/:templateId/validate', 'validate'],
  ['post', '/templates/:templateId/preview', 'preview'],
  ['get', '/preview-records', 'searchRecords'],
  ['get', '/preview-records/:oid/context', 'recordContext'],
  ['post', '/templates/:templateId/publish', 'publish'],
  ['post', '/templates/:templateId/reset', 'reset'],
  ['get', '/templates/:templateId/history', 'history'],
  ['get', '/templates/:templateId/history/:version', 'historyVersion'],
  ['post', '/templates/:templateId/history/:version/restore', 'restore'],
] as const).map(([method, suffix, action]) => ({ method, path: emailBase + suffix, controller: 'EmailTemplateAdminController', action }));

export function editorRegistrations(configuration: PoliciesConfig): RouteRegistration[] {
  return [...emailTemplateRoutes, ...savedGridRoutes].map(route => {
    const grid = route.controller === savedGridController.name;
    const required: [string, ...string[]] = grid
      ? ['nocache', 'brandingandportal', 'browseractor', 'gridadmin', 'namedquerymutationcsrf', 'checkauth']
      : ['nocache', 'brandingandportal', 'browseractor', 'emailtemplateadmin', 'checkauth'];
    const configured = resolveEffectivePolicies(route, configuration);
    return {
      provider: '@researchdatabox/redbox-core',
      declaration: {
        ...route,
        name: coreRouteName(route.method, route.path),
        access: { kind: 'policies', names: required },
      },
      effectivePolicies: [...required, ...configured.filter(name => !name || !required.includes(name))],
      effectiveCsrf: !grid && route.method !== 'get' ? 'protect' : 'none',
    };
  });
}

// The typed writer accepts only a numeric revision. The legacy JSON endpoint
// also receives null, which fails the draft comparison and returns current
// state. Keep that branch read-only and use the lifecycle's conflict DTO.
class BrowserEmailEditor extends EmailTemplateEditor {
  async checkScope(id: string, template: string) {
    await this.scope(id, template);
  }

  async invalidPublish(id: string, template: string, revision: unknown): Promise<never> {
    await this.scope(id, template);
    if (revision === null || (typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0)) {
      const draft = await this.persist(() => this.lifecycle.repository().draft({ brandId: id, templateId: template }));
      if (!draft || revision === null || draft.draftRevision !== revision) return this.conflict(id, template);
      await this.getDefault(id, template);
    }
    throw new EmailTemplateError('INVALID_TEMPLATE', 'Invalid publication parameters.');
  }
}

export function portalEditorHttpPlan(portal: PortalApplicationContext, configuration: PoliciesConfig,
  browser: BrowserPageBinding) {
  const { owner, config, data, providers } = portal;
  const ref = data.reference;
  const rootContext = config.server.rootContext;
  const translate = (code: string) => ref.translation.get().t(code);
  const boundary = editorBoundary(rootContext, translate, config.custom?.bodyParser);
  const frames = portalEmailPreviewFrames();
  const editor = new BrowserEmailEditor({
    config: config.emailnotification,
    repository: () => getEmailRepository(owner),
    brand: async id => Boolean(await getBrandingRepository(owner).getBrand({ id })),
    warn: outcome => owner.log.warn(outcome === 'storage'
      ? 'Email template storage operation failed.' : 'Email template history pruning failed.'),
  }, {
    integrationConfig: id => ref.appConfigs.get().getAppConfigByBrandAndKey(id, 'integrationNotification'),
    cleanupFailed: () => owner.log.warn('Published email draft cleanup failed.'),
  });
  const grids = new SavedGrids({
    repository: () => savedGridRepository(owner),
    graph: () => ref.graphql,
    get types() { return ref.types.get(); },
    get workflows() { return ref.workflows.get(); },
    get forms() { return ref.forms.get(); },
  });
  return {
    routes: editorRegistrations(configuration),
    controllers: [emailTemplatePageController, savedGridController],
    bindings: [
      bindControllerFactory(emailTemplatePageController, {
        browser, rootContext, frames, editor,
        preview: portalEmailPreview(owner, config, data, providers),
        schema: portalEmailSchema(owner, config.emailnotification, data, providers),
      }),
      bindControllerFactory(savedGridController, {
        grids, rootContext, translate, pathRules: ref.pathRules,
        listForBrand: id => getReferenceRepositories(owner).namedQueries.listForBrand(id),
      }),
    ],
    boundary,
    withReporting(other: NativePolicyInput['emitRequestFailure']): NativePolicyInput['emitRequestFailure'] {
      return async (request, eventType, source) => {
        const path = boundary.reportingPath(request);
        if (!path) return other(request, eventType, source);
        const { brand, portal } = requestContext(request);
        await providers.security.get().emitSecurityEvent({
          brandId: brand.id, portalId: portal, eventType, source, category: 'authorization',
          requestContext: { method: request.method, path },
        });
      };
    },
    close: frames.close,
  };
}

/** Private validation belongs only to the exact selected core actions. */
export function ownsEditorValidation(
  route: import('../../http/fastify/routes').ResolvedHttpRoute,
  controllers: import('../../http/fastify/registration').ControllerComposition['controllers']
) {
  const target = route.declaration;
  if (route.provider !== '@researchdatabox/redbox-core' || route.replaced || route.aliasOf ||
      target.replaces || target.api || target.validation || route.effectivePolicies.includes(false)) return false;
  const factory = target.controller === savedGridController.name ? savedGridController : emailTemplatePageController;
  const sources = factory === savedGridController ? savedGridRoutes : emailTemplateRoutes;
  return controllers.some(entry => entry.provider === 'core' && entry.declaration === factory) &&
    sources.some(source => source.controller === target.controller && source.action === target.action &&
      source.method === target.method && source.path === target.path &&
      target.name === coreRouteName(source.method, source.path));
}
