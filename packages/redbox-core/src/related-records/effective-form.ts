import { firstValueFrom } from 'rxjs';
import type { FormConfigFrame, FormModesConfig } from '@researchdatabox/sails-ng-common';
import type { BrandingModel, UserModel, RecordModel } from '../model';
import type { RelatedRecordFormsInput } from './providers';
import { brandRoleNames } from '../BrandRoleAuthorization';
type AnyRecord = Record<string, unknown>;

/** Shared with RecordController: preserves its lookup/edit-mode pairing and caller context. */
export async function getEffectiveRelatedClientForm(
  req: Parameters<RelatedRecordFormsInput['evaluateContextVariables']>[0],
  brand: BrandingModel,
  record: { metaMetadata?: unknown; metadata: Record<string, unknown> },
  formName: string,
  formLookupEditMode: boolean,
  formMode: FormModesConfig,
  projectionOnly: boolean,
  input: RelatedRecordFormsInput
): Promise<FormConfigFrame | undefined> {
  return buildRelatedClientForm(req, brand, record, formName, formLookupEditMode, formMode, projectionOnly, input);
}

/** A projection already captured its definitions when compiling the canonical form. */
export async function buildRelatedClientForm(
  req: Parameters<RelatedRecordFormsInput['evaluateContextVariables']>[0],
  brand: BrandingModel,
  record: { metaMetadata?: unknown; metadata: Record<string, unknown> },
  formName: string,
  formLookupEditMode: boolean,
  formMode: FormModesConfig,
  projectionOnly: boolean,
  input: RelatedRecordFormsInput,
  snapshot?: Pick<RelatedRecordFormsInput['config'], 'reusableFormDefinitions'>
): Promise<FormConfigFrame | undefined> {
  const metaMetadata = record.metaMetadata as AnyRecord | undefined;
  const brandId = String(metaMetadata?.['brandId'] ?? brand.id);
  const formRecord = await firstValueFrom(input.forms.getFormByName(formName, formLookupEditMode, brandId));
  const formConfig = formRecord?.configuration;
  if (!formConfig) {
    return undefined;
  }

  const userRoles = brandRoleNames(brand, req.user as { roles?: unknown } | undefined);
  const reusableFormDefs = (snapshot ?? input.config).reusableFormDefinitions;
  const contextVariablesMap = input.evaluateContextVariables(req, record);
  return input.forms.buildClientFormConfig(
    formConfig,
    formMode,
    userRoles,
    record.metadata,
    reusableFormDefs,
    String(brand?.name ?? ''),
    contextVariablesMap,
    { user: req.user as UserModel, brand, record: record as RecordModel },
    false,
    projectionOnly
  );
}
