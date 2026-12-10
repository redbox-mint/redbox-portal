import { firstValueFrom } from 'rxjs';
import type { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { reportingPrincipal, recordRoleNames } from './authorization';
import { resolveReportingRegistry, type ReportingRegistry } from './registry';
import { configuredReadContractsForType, isFormInBrand } from '../record-catalogue/candidates';
import { SharedReadCatalogueCache } from '../record-catalogue/compiler-cache';
import { configuredRecordSchemaContributorRegistry } from '../record-catalogue/contributor-state';
import { formatRecordFormCatalogueFingerprint, formatRecordFormFingerprint } from '../RecordFormFingerprint';
import { variantKey } from './field-path';
import { deriveReportingFieldsFromCatalogue } from './catalogue';
import { StaticViewVisibilityCache, stripInactiveQuestionAnswers, type ViewVisibility } from './visibility';
import { ReportingError, type ReportingPrincipal } from './types';

/** Refreshed persisted identity, including linked-account and disabled-account rules. */
export async function resolveReportingPrincipal(
  brandName: string,
  authenticatedUserId: string
): Promise<ReportingPrincipal> {
  if (!authenticatedUserId) throw new ReportingError('AUTHENTICATION_REQUIRED');
  const brand = BrandingService.getBrand(brandName);
  const stored = await User.findOne({ id: authenticatedUserId }).populate('roles');
  if (
    !stored ||
    typeof stored !== 'object' ||
    Reflect.get(stored, 'loginDisabled') ||
    Reflect.get(stored, 'effectiveLoginDisabled')
  )
    throw new ReportingError('AUTHENTICATION_REQUIRED');
  const user = await firstValueFrom(UsersService.getEffectiveUser(stored));
  if (!brand || !user) throw new ReportingError('AUTHENTICATION_REQUIRED');
  return reportingPrincipal(brand, user);
}
const catalogueCache = new SharedReadCatalogueCache();
const visibilityCache = new StaticViewVisibilityCache();

/** Resolve the live catalogue independently for service and storage callers. */
export async function runtimeReportingRegistry(
  principal: ReportingPrincipal,
  recordType: string
): Promise<ReportingRegistry> {
  try {
    return await resolveReportingRegistry(
      principal,
      recordType,
      sails.config.reporting,
      sails.config.recordtype,
      async (actor, forms) => {
        const reusableFormDefs = sails.config.reusableFormDefinitions;
        const variants = [];
        for (const name of forms) {
          const form = await firstValueFrom(FormsService.getFormByName(name, false, actor.brand.id));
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
            else if (visible === 'record-conditional' || status === 'record-conditional')
              intersection.set(path, 'record-conditional');
          }
        }
        return intersection ?? new Map();
      },
      async (config, roleNames) => {
        const registry = configuredRecordSchemaContributorRegistry();
        if (!registry) throw new ReportingError('UNAVAILABLE');
        const allCandidates = await configuredReadContractsForType(principal.brand, recordType);
        const stages = config.workflowStages;
        if (stages?.some(stage => !allCandidates.some(candidate => candidate.workflowStep === stage)))
          throw new ReportingError('FORBIDDEN');
        const candidates = allCandidates.filter(candidate => !stages || stages.includes(candidate.workflowStep));
        const variants = candidates.map(candidate => ({ workflowStage: candidate.workflowStep, form: candidate.form }));
        if (!variants.length || new Set(variants.map(variantKey)).size !== variants.length)
          throw new ReportingError('UNAVAILABLE');
        const reusableFormDefinitions = sails.config.reusableFormDefinitions;
        const { fingerprint, catalogue } = catalogueCache.get({
          brand: principal.brand,
          portal: sails.config.auth.defaultPortal,
          recordType,
          candidates,
          reusableFormDefinitions,
          registry,
          recordTypeLabel: sails.config.recordtype[recordType]?.labels?.name,
        });
        const shared = await catalogue;
        const visibility = await visibilityCache.get(
          principal.brand.id,
          recordType,
          fingerprint,
          roleNames,
          candidates.map((candidate, index) => ({ variant: variants[index], configuration: candidate.configuration })),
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
    throw new ReportingError('UNAVAILABLE');
  }
}
/** Returns the same caller-effective view projection, never a raw fallback. */
export async function projectReportingMetadata(
  principal: ReportingPrincipal,
  record: { metadata: Record<string, unknown>; metaMetadata: { form: string } }
): Promise<Record<string, unknown>> {
  const form = await firstValueFrom(FormsService.getFormByName(record.metaMetadata.form, false, principal.brand.id));
  if (!form?.configuration || !isFormInBrand(form, principal.brand)) throw new ReportingError('UNAVAILABLE');
  const client: FormConfigFrame = await FormsService.buildClientFormConfig(
    form.configuration,
    'view',
    recordRoleNames(principal.brand, principal.roles),
    record.metadata,
    sails.config.reusableFormDefinitions,
    principal.brand.name,
    {},
    { user: principal.user as import('../model').UserModel, brand: principal.brand }
  );
  const projected = FormRecordConsistencyService.metadataForViewForm(record.metadata, client);
  stripInactiveQuestionAnswers(projected, record.metadata, client);
  return projected;
}
