import { firstValueFrom } from 'rxjs';
import type { FormConfigFrame, ILogger, ReusableFormDefinitions } from '@researchdatabox/sails-ng-common';
import { reportingPrincipal, recordRoleNames } from './authorization';
import { resolveReportingRegistry, type ReportingRegistry } from './registry';
import {
  configuredReadContractsForType,
  isFormInBrand,
  UnknownReadWorkflowStageError,
} from '../record-catalogue/candidates';
import { SharedReadCatalogueCache } from '../record-catalogue/compiler-cache';
import type { RecordContractContributorRegistry } from '../record-contract';
import { formatRecordFormCatalogueFingerprint, formatRecordFormFingerprint } from '../RecordFormFingerprint';
import { variantKey } from './field-path';
import { deriveReportingFieldsFromCatalogue } from './catalogue';
import {
  mergeVisibility,
  StaticViewVisibilityCache,
  stripInactiveQuestionAnswers,
  type ViewVisibility,
} from './visibility';
import { ReportingError, type ReportingPrincipal } from './types';

import type { ReportingReadSources } from '../record-catalogue/candidates';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type { ReportingUser } from './types';

export interface ReportingRuntimeInput extends ReportingReadSources {
  readonly log: ILogger;
  /** The direct comparison API historically propagates repository failures to its caller. */
  readonly identityErrors?: 'propagate';
  readonly reporting: import('../config/reporting.config').ReportingConfig;
  readonly recordtype: import('../config/recordtype.config').RecordTypeConfig;
  readonly portal: string;
  readonly reusable: ReusableFormDefinitions;
  readonly limits?: import('../config/recordSchema.config').RecordSchemaLimitsConfig;
  readonly forms: Pick<import('../forms/Forms').Forms, 'getFormByName' | 'buildClientFormConfig'>;
  readonly projection: Pick<import('../forms/FormProjection').FormProjection, 'metadataForViewForm'>;
  contributors(): RecordContractContributorRegistry | undefined;
  brand(name: string): BrandingModel | undefined;
  stored(id: string): Promise<unknown>;
  effective(row: Record<string, unknown>): Promise<unknown>;
}

function checkedUser(row: unknown, id: string): Record<string, unknown> {
  if (!row || typeof row !== 'object' || Reflect.get(row, 'id') !== id ||
      Reflect.get(row, 'disabled') || Reflect.get(row, 'loginDisabled') || Reflect.get(row, 'effectiveLoginDisabled'))
    throw new ReportingError('AUTHENTICATION_REQUIRED');
  return row as Record<string, unknown>;
}

/** Each application owns its caches. Both registry passes re-read the selected forms. */
export function createReportingRuntime(input: ReportingRuntimeInput) {
  async function resolveReportingPrincipal(brandName: string, authenticatedUserId: string): Promise<ReportingPrincipal> {
    try {
      if (!brandName || !authenticatedUserId) throw new ReportingError('AUTHENTICATION_REQUIRED');
      const brand = input.brand(brandName);
      if (!brand?.id || brand.name !== brandName) throw new ReportingError('AUTHENTICATION_REQUIRED');
      const stored = checkedUser(await input.stored(authenticatedUserId), authenticatedUserId);
      const primary = stored.linkedPrimaryUserId;
      const linked = primary != null && primary !== '';
      if (linked ? typeof primary !== 'string' || !primary.trim() || primary === authenticatedUserId
        : stored.accountLinkState === 'linked-alias') throw new ReportingError('AUTHENTICATION_REQUIRED');
      const user = checkedUser(await input.effective(stored), linked ? String(primary) : authenticatedUserId);
      if (user.linkedPrimaryUserId || user.accountLinkState === 'linked-alias')
        throw new ReportingError('AUTHENTICATION_REQUIRED');
      const principal = reportingPrincipal(brand, user as ReportingUser);
      const roles = principal.roles.filter(role => {
        const owner = typeof role.branding === 'object' ? role.branding?.id : role.branding;
        return (owner == null || owner === brand.id) && brand.roles.some(local => local.id === role.id);
      });
      return roles.length === principal.roles.length ? principal : reportingPrincipal(brand, { ...principal.user, roles });
    } catch (error) {
      if (error instanceof ReportingError || input.identityErrors === 'propagate') throw error;
      throw new ReportingError('UNAVAILABLE');
    }
  }

  const catalogueCache = new SharedReadCatalogueCache(input.limits);
  const visibilityCache = new StaticViewVisibilityCache();

  /** Resolve the live catalogue independently for service and storage callers. */
  async function runtimeReportingRegistry(
    principal: ReportingPrincipal,
    recordType: string
  ): Promise<ReportingRegistry> {
    try {
      return await resolveReportingRegistry(
        principal,
        recordType,
        input.reporting,
        input.recordtype,
        async (actor, forms) => {
          const reusableFormDefs = input.reusable;
          const variants = [];
          for (const name of forms) {
            const form = await firstValueFrom(input.forms.getFormByName(name, false, actor.brand.id));
            if (!form?.configuration || !isFormInBrand(form, actor.brand)) return new Map();
            variants.push({ variant: { workflowStage: '', form: name }, configuration: form.configuration });
          }
          const fingerprint = formatRecordFormCatalogueFingerprint(variants, reusableFormDefs);
          if (!fingerprint) return new Map();
          const visibility = await visibilityCache.get(
            actor.brand.id,
            recordType,
            fingerprint,
            recordRoleNames(actor.brand, actor.roles),
            variants,
            reusableFormDefs,
            input.log
          );
          let intersection: Map<string, ViewVisibility> | undefined;
          for (const paths of visibility.values()) {
            if (!intersection) {
              intersection = new Map(paths);
              continue;
            }
            for (const [path, status] of intersection) {
              const visible = paths.get(path);
              if (!visible) intersection.delete(path);
              else intersection.set(path, mergeVisibility(status, visible));
            }
          }
          return intersection ?? new Map();
        },
        async (config, roleNames) => {
          const registry = input.contributors();
          if (!registry) throw new ReportingError('UNAVAILABLE');
          const candidates = await configuredReadContractsForType(principal.brand, recordType, config.workflowStages, input);
          const variants = candidates.map(candidate => ({ workflowStage: candidate.workflowStep, form: candidate.form }));
          if (!variants.length || new Set(variants.map(variantKey)).size !== variants.length)
            throw new ReportingError('UNAVAILABLE');
          const reusableFormDefinitions = input.reusable;
          const { fingerprint, catalogue } = catalogueCache.get({
            brand: principal.brand,
            portal: input.portal,
            recordType,
            candidates,
            reusableFormDefinitions,
            registry,
            recordTypeLabel: input.recordtype[recordType]?.labels?.name,
          });
          const shared = await catalogue;
          const visibility = await visibilityCache.get(
            principal.brand.id,
            recordType,
            fingerprint,
            roleNames,
            candidates.map((candidate, index) => ({ variant: variants[index], configuration: candidate.configuration })),
            reusableFormDefinitions,
            input.log
          );
          const fields = deriveReportingFieldsFromCatalogue(shared, visibility, config, roleNames);
          const publicIds = new Map(fields.map(field => [field.catalogueId, field.id]));
          const readVariants = new Map<string, ReadonlySet<string>>();
          for (const field of shared.fields) {
            const id = publicIds.get(field.canonicalId);
            if (id && !field.availableInAllVariants)
              readVariants.set(id, new Set(field.presentInVariants.map(variantKey)));
          }
          const schemaRevision = formatRecordFormFingerprint([shared.revision, fields]);
          if (!schemaRevision) throw new ReportingError('LIMIT_EXCEEDED');
          return {
            fields: new Map(fields.map(field => [field.id, field])),
            forms: [...new Set(variants.map(variant => variant.form))],
            variants,
            schemaRevision,
            readVariants,
          };
        }
      );
    } catch (error) {
      if (error instanceof ReportingError) throw error;
      if (error instanceof UnknownReadWorkflowStageError) throw new ReportingError('FORBIDDEN');
      throw new ReportingError('UNAVAILABLE');
    }
  }
  /** Returns the same caller-effective view projection, never a raw fallback. */
  async function projectReportingMetadata(
    principal: ReportingPrincipal,
    record: { metadata: Record<string, unknown>; metaMetadata: { form: string } }
  ): Promise<Record<string, unknown>> {
    const form = await firstValueFrom(input.forms.getFormByName(record.metaMetadata.form, false, principal.brand.id));
    if (!form?.configuration || !isFormInBrand(form, principal.brand)) throw new ReportingError('UNAVAILABLE');
    const client: FormConfigFrame = await input.forms.buildClientFormConfig(
      form.configuration,
      'view',
      recordRoleNames(principal.brand, principal.roles),
      record.metadata,
      input.reusable,
      principal.brand.name,
      {},
      { user: principal.user as import('../model/storage/UserModel').UserModel, brand: principal.brand }
    );
    const projected = input.projection.metadataForViewForm(record.metadata, client);
    stripInactiveQuestionAnswers(projected, record.metadata, client);
    return projected;
  }

  return { resolveReportingPrincipal, runtimeReportingRegistry, projectReportingMetadata };
}
