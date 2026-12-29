import { evaluateAuthorizedEmail } from '../../utilities/AuthorizedEmailAccess';
import {
  testAuthorizedEmailRoute, authorizedEmailTestBody, resetAppConfigRoute, testIntegrationConnectionRoute,
  integrationKeySchema, integrationConnectionBody,
} from '../../api-routes/groups/appconfig';
import { requireAdministrator } from './actors';
import type { Router, RequestHandler } from 'express';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { AppConfigs } from '../../configuration/AppConfigs';
import { ConfigModelRegistry } from '../../configuration/ConfigModelRegistry';
import { RESERVED_DASHBOARD_APP_CONFIG_KEYS } from '../../configuration/dashboardKeys';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { adminApiRoutes } from '../../api-routes/groups/admin';
import { validateApiRouteRequest } from '../../api-routes/validation';
import type { PoliciesConfig } from '../../config/policies.config';
import type { createHttpCsrf } from './csrf';
import { bindHttpPolicies, resolveEffectivePolicies, requestContext } from './policies';
import { httpAction } from './middleware';
import { sendApiData, sendApiErrors, sendApiValidationErrors } from './responses';
const browserConfigRoutes = [testAuthorizedEmailRoute, resetAppConfigRoute, testIntegrationConnectionRoute];
export const adminOperationRoutes = [...adminApiRoutes, ...browserConfigRoutes];
export interface AdminOperationsHttpInput {
  readonly settings: Pick<AppConfigs, 'getAppConfigurationForBrand' | 'resetConfig' | 'testConnection' | 'createOrUpdateConfig' | 'getMaskedAppConfigurationForBrand'>
    & Partial<Pick<AppConfigs, 'hasConfigModel'>>;
  reloadTranslations(): Promise<unknown>;
  invalidateAssets(): void;
  audit(
    actor: { id: string; username: string },
    action: string,
    context: { brandId: string; configKey?: string }
  ): Promise<unknown>;
  readonly csrf: Pick<ReturnType<typeof createHttpCsrf>, 'apiProtect' | 'protect'>;
  readonly policies: Readonly<Record<string, RequestHandler>>;
  readonly policyConfiguration: PoliciesConfig;
  readonly log: ILogger;
}
export function mountAdminOperationRoutes(router: Router, input: AdminOperationsHttpInput): void {
  // Older settings adapters expose only the original operations.
  const defaults = input.settings.hasConfigModel ? undefined : new ConfigModelRegistry();
  const bindings = adminOperationRoutes.map(route => ({
    route,
    policies: bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
  }));
  for (const { route, policies } of bindings) {
    const browser = browserConfigRoutes.some(candidate => candidate === route);
    router[route.method](
      route.path,
      ...policies,
      ...(route.action === 'getAppConfig' ? [] : [browser ? input.csrf.protect : input.csrf.apiProtect]),
      httpAction(async (req, res) => {
        if (req.method === 'HEAD') {
          res.set('Allow', 'GET').status(405).end();
          return;
        }
        const { actor, brand } = requestContext(req);
        if (!requireAdministrator(req, res, actor, brand.id)) return;
        const validated = validateApiRouteRequest(req, route);
        if (!validated.valid) {
          if (browser) res.status(400).json({ message: 'Invalid settings request' });
          else sendApiValidationErrors(req, res, validated.issues);
          return;
        }
        try {
          if (browser) {
            res.set('Cache-Control', 'no-store');
            if (route === testAuthorizedEmailRoute) {
              const { email, provider, draft } = authorizedEmailTestBody.parse(validated.body);
              const config = draft ?? input.settings.getAppConfigurationForBrand(brand.name!).authorizedDomainsEmails;
              res.json(evaluateAuthorizedEmail(email.toLowerCase(), config as Parameters<typeof evaluateAuthorizedEmail>[1], provider));
            } else if (route === testIntegrationConnectionRoute) {
              const key = integrationKeySchema.parse(validated.params.integration);
              const { draft } = integrationConnectionBody.parse(validated.body);
              const { result, retryAfter } = await input.settings.testConnection(brand.name!, actor.id, key, draft);
              if (retryAfter) res.set('Retry-After', String(retryAfter)).status(429);
              res.json(result);
            } else {
              const configKey = String(validated.params.appConfigId);
              if (RESERVED_DASHBOARD_APP_CONFIG_KEYS.includes(configKey)) {
                res.status(410).json({ message: 'Retired configuration key' });
                return;
              }
              if (['__proto__', 'prototype', 'constructor'].includes(configKey) ||
                  !(input.settings.hasConfigModel?.(configKey) ?? defaults?.getModelInfo(configKey))) {
                res.status(400).json({ message: 'Invalid settings request' });
                return;
              }
              const reset = await input.settings.resetConfig(Object.assign(new BrandingModel(), brand), configKey);
              await input.audit(actor, route.action, { brandId: brand.id, configKey });
              res.json(reset);
            }
            return;
          }
          const key = validated.params.configKey as string | undefined;
          let data: unknown;
          if (route.action === 'getAppConfig')
            data = input.settings.getMaskedAppConfigurationForBrand(brand.name ?? '', key);
          else {
            if (route.action === 'refreshCachedResources') {
              await input.reloadTranslations();
              input.invalidateAssets();
            } else
              await input.settings.createOrUpdateConfig(
                Object.assign(new BrandingModel(), brand),
                key!,
                validated.body as Record<string, unknown>
              );
            await input.audit(
              actor,
              route.action === 'refreshCachedResources' ? 'refresh-cached-resources' : 'set-app-config',
              { brandId: brand.id, ...(key ? { configKey: key } : {}) }
            );
            data = {
              message:
                route.action === 'setAppConfig'
                  ? 'App configuration updated successfully'
                  : 'Request processed successfully',
              details: '',
            };
          }
          sendApiData(req, res, data);
        } catch (error) {
          if (route !== testIntegrationConnectionRoute) input.log.error('Administration operation failed');
          const status = error && typeof error === 'object' && Reflect.get(error, 'status') === 410 ? 410 : 500;
          if (browser) {
            const code = error instanceof Error ? Reflect.get(error, 'status') : undefined;
            res.status(code === 400 || code === 409 ? code : 500).json({ message: 'Settings operation failed' });
            return;
          }
          sendApiErrors(req, res, status, [
            { detail: 'Administration operation failed. Review current state before retrying.' },
          ]);
        }
      })
    );
  }
}
