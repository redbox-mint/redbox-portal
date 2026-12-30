import { firstValueFrom } from 'rxjs';
import type { FormConfigFrame, ILogger, ReusableFormDefinitions } from '@researchdatabox/sails-ng-common';
import { reportingPrincipal, recordRoleNames } from './authorization.js';
import { resolveReportingRegistry, type ReportingRegistry } from './registry.js';
import {
  type ReadCatalogueSources,
  configuredReadContractsForType,
  isFormInBrand,
  UnknownReadWorkflowStageError,
} from '../record-catalogue/candidates.js';
import { SharedReadCatalogueCache } from '../record-catalogue/compiler-cache.js';
import type { RecordContractContributorRegistry } from '../record-contract/index.js';
import type { Forms } from '../forms/Forms.js';
import { FormProjection } from '../forms/FormProjection.js';
import type { BrandingModel, UserModel, RecordModel } from '../model/storage/index.js';
import type { ReportingConfig } from '../config/reporting.config.js';
import type { RecordTypeConfig } from '../config/recordtype.config.js';
import { formatRecordFormCatalogueFingerprint, formatRecordFormFingerprint } from '../RecordFormFingerprint.js';
import { variantKey } from './field-path.js';
import { deriveReportingFieldsFromCatalogue } from './catalogue.js';
import {
  mergeVisibility,
  StaticViewVisibilityCache,
  stripInactiveQuestionAnswers,
  type ViewVisibility,
} from './visibility.js';
import { ReportingError, type ReportingPrincipal } from './types.js';

export interface ReportingIdentitySource {
  brand(name: string): BrandingModel | undefined;
  find(criteria: { id: string } | { username: string; type: 'oidc' }): Promise<Record<string, unknown> | null>;
  effective(user: Record<string, unknown>): Promise<UserModel | null>;
}

/** Re-read persisted grants and check the sign-in identity before resolving its linked primary. */
export async function resolveReportingIdentity(
  source: ReportingIdentitySource,
  brandName: string,
  criteria: { id: string } | { username: string; type: 'oidc' }
): Promise<ReportingPrincipal> {
  const brand = source.brand(brandName);
  if (!brand || brand.name !== brandName || !('id' in criteria ? criteria.id : criteria.username))
    throw new ReportingError('AUTHENTICATION_REQUIRED');
  const stored = await source.find(criteria);
  if (
    !stored ||
    stored.loginDisabled ||
    stored.effectiveLoginDisabled ||
    typeof stored.id !== 'string' ||
    !stored.id ||
    ('id' in criteria ? stored.id !== criteria.id : stored.username !== criteria.username || stored.type !== 'oidc')
  )
    throw new ReportingError('AUTHENTICATION_REQUIRED');
  const user = await source.effective(stored);
  if (!user) throw new ReportingError('AUTHENTICATION_REQUIRED');
  return reportingPrincipal(brand, user);
}

export interface ReportingRuntimeInput {
  log: ILogger;
  config: {
    reporting: ReportingConfig;
    recordtype: RecordTypeConfig;
    reusableFormDefinitions: ReusableFormDefinitions;
    auth?: { defaultPortal: string };
  };
  sources: {
    forms: ReadCatalogueSources['forms'] & Pick<Forms, 'buildClientFormConfig'>;
    types: ReadCatalogueSources['types'];
    workflows: ReadCatalogueSources['workflows'];
  };
  registry: RecordContractContributorRegistry;
}

/** Each portal shares only its own compiled contracts and role-specific visibility maps. */
export function createReportingRuntime(input: ReportingRuntimeInput) {
  const catalogueCache = new SharedReadCatalogueCache();
  const visibilityCache = new StaticViewVisibilityCache(input.log);
  const projection = new FormProjection(input.log);

  /** Resolve the live catalogue independently for service and storage callers. */
  async function registryFor(principal: ReportingPrincipal, recordType: string): Promise<ReportingRegistry> {
    try {
      return await resolveReportingRegistry(
        principal,
        recordType,
        input.config.reporting,
        input.config.recordtype,
        async (actor, forms) => {
          const reusableFormDefs = input.config.reusableFormDefinitions;
          const variants = [];
          for (const name of forms) {
            const form = await firstValueFrom(input.sources.forms.getFormByName(name, false, actor.brand.id));
            if (!form?.configuration || form.name !== name || !isFormInBrand(form, actor.brand)) return new Map();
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
            reusableFormDefs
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
          const registry = input.registry;
          if (!registry) throw new ReportingError('UNAVAILABLE');
          const candidates = await configuredReadContractsForType(
            input.sources,
            principal.brand,
            recordType,
            config.workflowStages
          );
          const variants = candidates.map(candidate => ({
            workflowStage: candidate.workflowStep,
            form: candidate.form,
          }));
          if (!variants.length || new Set(variants.map(variantKey)).size !== variants.length)
            throw new ReportingError('UNAVAILABLE');
          const reusableFormDefinitions = input.config.reusableFormDefinitions;
          const { fingerprint, catalogue } = catalogueCache.get({
            brand: principal.brand,
            portal: input.config.auth?.defaultPortal ?? 'default',
            recordType,
            candidates,
            reusableFormDefinitions,
            registry,
            recordTypeLabel: input.config.recordtype[recordType]?.labels?.name,
          });
          const shared = await catalogue;
          const visibility = await visibilityCache.get(
            principal.brand.id,
            recordType,
            fingerprint,
            roleNames,
            candidates.map((candidate, index) => ({
              variant: variants[index],
              configuration: candidate.configuration,
            })),
            reusableFormDefinitions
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
  async function project(principal: ReportingPrincipal, record: RecordModel): Promise<Record<string, unknown>> {
    const form = await firstValueFrom(
      input.sources.forms.getFormByName(record.metaMetadata.form, false, principal.brand.id)
    );
    if (!form?.configuration || form.name !== record.metaMetadata.form || !isFormInBrand(form, principal.brand))
      throw new ReportingError('UNAVAILABLE');
    const client: FormConfigFrame = await input.sources.forms.buildClientFormConfig(
      form.configuration,
      'view',
      recordRoleNames(principal.brand, principal.roles),
      record.metadata,
      input.config.reusableFormDefinitions,
      principal.brand.name,
      {},
      { user: principal.user as UserModel, brand: principal.brand, record }
    );
    const projected = projection.metadataForViewForm(record.metadata, client);
    stripInactiveQuestionAnswers(projected, record.metadata, client);
    return projected;
  }
  return { registry: registryFor, project };
}
