import { evaluateAuthorizedEmail } from '../../utilities/AuthorizedEmailAccess';
import { authorizedEmailTestBody, integrationConnectionBody, integrationKeySchema } from '../../api-routes/groups/appconfig';
import { ConfigModelRegistry } from '../../configuration/ConfigModelRegistry';
import { RESERVED_DASHBOARD_APP_CONFIG_KEYS } from '../../configuration/dashboardKeys';
import { jsonResult } from './reference';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { AppConfigs } from '../../configuration/AppConfigs';
import type { Services as Forwarding } from '../../integrations/SiemForwarding';
import {
  assertTestDestinationAllowed,
  resolveMaskedTestDestinationSecrets,
} from '../../integrations/SiemDestinationTests';
import { sanitizeSiemTestResponse } from '../../services/siem/SiemConfigSecrets';
import {
  normalizeSiemConfiguration,
  normalizeSiemDestination,
  normalizeSiemRedaction,
  SiemConfigurationError,
} from '../../configmodels/SiemConfiguration';
import { BrandingModel } from '../../model/storage/BrandingModel';
import type { ApiRouteDefinition } from '../../api-routes/types';
import { validateApiRouteRequest, type ValidatedApiRouteRequest } from '../../api-routes/validation';
import { administratorRefusal } from '../actors';
import {
  referenceData,
  referenceErrors,
  referenceValidationErrors,
  type ReferenceRequest,
  type ReferenceResult,
} from './reference';
interface AdministrationAuditInput {
  audit(
    actor: { id: string; username: string },
    action: string,
    context: { brandId: string; configKey?: string }
  ): Promise<unknown>;
  readonly log: ILogger;
}
export interface AdminOperationsInput extends AdministrationAuditInput {
  readonly settings: Pick<AppConfigs, 'createOrUpdateConfig' | 'getMaskedAppConfigurationForBrand'>;
  reloadTranslations(): Promise<unknown>;
  invalidateAssets(): void;
}
export interface SiemWritesInput extends AdministrationAuditInput {
  readonly forwarding: Pick<Forwarding.SiemForwardingService, 'testDestination'>;
  readonly settings: Pick<
    AppConfigs,
    'createOrUpdateConfig' | 'getAppConfigByBrandAndKey' | 'getAppConfigurationForBrand'
  >;
}
/** HEAD denial intentionally precedes actor/context validation for the three admin GET declarations. */
export function administrationPrelude(request: ReferenceRequest, admin = false): ReferenceResult | undefined {
  if (admin && request.method === 'HEAD')
    return { kind: 'empty', status: 405, headers: { Allow: 'GET' }, body: undefined };
  const refusal = administratorRefusal(request.context.actor, request.context.brand.id);
  if (refusal) return referenceErrors(request, refusal.status, [{ detail: refusal.detail }]);
}
function objectBody(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
type Contract = Pick<ApiRouteDefinition, 'request'>;
async function administer(
  request: ReferenceRequest,
  contract: Contract,
  admin: boolean,
  action: (valid: ValidatedApiRouteRequest) => Promise<ReferenceResult>
) {
  const refusal = administrationPrelude(request, admin);
  if (refusal) return refusal;
  const valid = validateApiRouteRequest(request, contract);
  if (!valid.valid) return referenceValidationErrors(request, valid.issues);
  return action(valid);
}
export function adminOperationFailure(
  input: Pick<AdminOperationsInput, 'log'>,
  request: ReferenceRequest,
  error: unknown
) {
  input.log.error('Administration operation failed');
  const status = error && typeof error === 'object' && Reflect.get(error, 'status') === 410 ? 410 : 500;
  return referenceErrors(request, status, [
    { detail: 'Administration operation failed. Review current state before retrying.' },
  ]);
}
export function getAppConfig(input: AdminOperationsInput, request: ReferenceRequest, contract: Contract) {
  return administer(request, contract, true, async valid =>
    referenceData(
      request,
      input.settings.getMaskedAppConfigurationForBrand(
        request.context.brand.name ?? '',
        typeof valid.params.configKey === 'string' ? valid.params.configKey : undefined
      )
    )
  );
}
export function refreshCachedResources(input: AdminOperationsInput, request: ReferenceRequest, contract: Contract) {
  return administer(request, contract, true, async () => {
    const actor = request.context.actor;
    if (!actor) return referenceErrors(request, 403, [{ detail: 'Access denied' }]);
    await input.reloadTranslations();
    input.invalidateAssets();
    await input.audit(actor, 'refresh-cached-resources', { brandId: request.context.brand.id });
    return referenceData(request, { message: 'Request processed successfully', details: '' });
  });
}
export function setAppConfig(input: AdminOperationsInput, request: ReferenceRequest, contract: Contract) {
  return administer(request, contract, true, async valid => {
    const actor = request.context.actor;
    if (!actor) return referenceErrors(request, 403, [{ detail: 'Access denied' }]);
    const key = valid.params.configKey;
    if (typeof key !== 'string' || !objectBody(valid.body))
      return referenceErrors(request, 400, [{ detail: 'Invalid settings request' }]);
    await input.settings.createOrUpdateConfig(
      Object.assign(new BrandingModel(), request.context.brand),
      key,
      valid.body
    );
    await input.audit(actor, 'set-app-config', {
      brandId: request.context.brand.id,
      ...(key ? { configKey: key } : {}),
    });
    return referenceData(request, { message: 'App configuration updated successfully', details: '' });
  });
}
export function siemWriteFailure(
  input: Pick<SiemWritesInput, 'log'>,
  request: ReferenceRequest,
  error: unknown,
  test = false
) {
  input.log.error('SIEM administration request failed');
  const status = test || error instanceof SiemConfigurationError ? 400 : 500;
  return referenceErrors(request, status, [
    {
      detail:
        status === 500
          ? 'Internal server error'
          : error instanceof SiemConfigurationError
            ? error.message
            : 'SIEM operation failed. Review configuration and delivery state before retrying.',
    },
  ]);
}
export function saveConfig(input: SiemWritesInput, request: ReferenceRequest, contract: Contract) {
  return administer(request, contract, false, async valid => {
    const { brand, actor } = request.context;
    if (!actor) return referenceErrors(request, 403, [{ detail: 'Access denied' }]);
    await input.settings.createOrUpdateConfig(Object.assign(new BrandingModel(), brand), 'siem', {
      ...normalizeSiemConfiguration(valid.body),
    });
    const result = normalizeSiemConfiguration((await input.settings.getAppConfigByBrandAndKey(brand.id, 'siem')) ?? {});
    await input.audit(actor, 'siem-config', { brandId: brand.id });
    return referenceData(request, result);
  });
}
export function testDestination(input: SiemWritesInput, request: ReferenceRequest, contract: Contract) {
  return administer(request, contract, false, async valid => {
    const { brand, actor } = request.context,
      body = valid.body;
    if (!actor) return referenceErrors(request, 403, [{ detail: 'Access denied' }]);
    if (!objectBody(body)) return referenceErrors(request, 400, [{ detail: 'Invalid SIEM request' }]);
    const configuration = normalizeSiemConfiguration(
      (await input.settings.getAppConfigByBrandAndKey(brand.id, 'siem')) ?? {}
    );
    const destination = normalizeSiemDestination(body.destination);
    assertTestDestinationAllowed(destination, configuration);
    const resolved = resolveMaskedTestDestinationSecrets(
      { destination, redaction: normalizeSiemRedaction(body.redaction ?? {}) },
      normalizeSiemConfiguration(
        Reflect.get(input.settings.getAppConfigurationForBrand(brand.name ?? ''), 'siem') ?? {}
      )
    );
    const result = sanitizeSiemTestResponse(await input.forwarding.testDestination(resolved), resolved.destination);
    await input.audit(actor, 'siem-test', { brandId: brand.id });
    return referenceData(request, result);
  });
}

export interface BrowserSettingsInput extends AdministrationAuditInput {
  readonly settings: Pick<AppConfigs, 'getAppConfigurationForBrand' | 'resetConfig' | 'testConnection'>
    & Partial<Pick<AppConfigs, 'hasConfigModel'>>;
}
export async function browserSettings(input: BrowserSettingsInput, req: ReferenceRequest, contract: Contract, action: string) {
  const refused = administrationPrelude(req, true);
  if (refused) return refused;
  const valid = validateApiRouteRequest(req, contract);
  if (!valid.valid) return jsonResult({ message: 'Invalid settings request' }, 400);
  const { actor, brand } = req.context;
  if (!actor || !brand.name) return referenceErrors(req, 403, [{ detail: 'Access denied' }]);
  const headers = { 'Cache-Control': 'no-store' };
  try {
    if (action === 'testAuthorizedEmail') {
      const { email, provider, draft } = authorizedEmailTestBody.parse(valid.body);
      const config = draft ? { ...draft, enabled: draft.enabled === true || draft.enabled === 'true' }
        : input.settings.getAppConfigurationForBrand(brand.name).authorizedDomainsEmails;
      if (!config) throw new Error('Missing email configuration');
      return jsonResult(evaluateAuthorizedEmail(email.toLowerCase(), config, provider), 200, headers);
    }
    if (action === 'testConnection') {
      const key = integrationKeySchema.parse(valid.params.integration);
      const { draft } = integrationConnectionBody.parse(valid.body);
      const { result, retryAfter } = await input.settings.testConnection(brand.name, actor.id, key, draft);
      return retryAfter ? jsonResult(result, 429, { ...headers, 'Retry-After': String(retryAfter) })
        : jsonResult(result, 200, headers);
    }
    const configKey = String(valid.params.appConfigId);
    if (RESERVED_DASHBOARD_APP_CONFIG_KEYS.includes(configKey))
      return jsonResult({ message: 'Retired configuration key' }, 410, headers);
    if (action !== 'resetAppConfig' || ['__proto__', 'prototype', 'constructor'].includes(configKey) ||
        !(input.settings.hasConfigModel ? input.settings.hasConfigModel(configKey) : new ConfigModelRegistry().getModelInfo(configKey)))
      return jsonResult({ message: 'Invalid settings request' }, 400, headers);
    const result = await input.settings.resetConfig(Object.assign(new BrandingModel(), brand), configKey);
    await input.audit(actor, action, { brandId: brand.id, configKey });
    return jsonResult(result, 200, headers);
  } catch (error) {
    if (action !== 'testConnection') input.log.error('Administration operation failed');
    const status = error instanceof Error && 'status' in error ? error.status : undefined;
    return jsonResult({ message: 'Settings operation failed' }, status === 400 || status === 409 ? status : 500, headers);
  }
}
