import { brandRoleNames } from '../BrandRoleAuthorization.js';
import { FormProjection } from '../forms/FormProjection.js';
import type { Forms } from '../forms/Forms.js';
import type { RecordTypes } from '../recordTypes/RecordTypes.js';
import { firstValueFrom } from 'rxjs';
import lodash from 'lodash';
const { get } = lodash;
import type { RecordModel } from '../model/storage/RecordModel.js';
import type { RelatedRecordReadContext } from './types.js';
import { compileRelatedDisplayContract } from './display-descriptors.js';
import { normalizeRelatedReferences } from './references.js';
import { projectionTokens } from './projection.js';
import { UnsupportedCalculatedSource } from './resolver.js';

const GENERATED_VIEW_ONLY_FORM = 'generated-view-only';

/** No construction visitor or expression evaluation runs here for backend audiences. */
export async function projectRelatedSource(
  record: RecordModel,
  fields: readonly string[],
  context: RelatedRecordReadContext,
  input: {
    forms: Pick<Forms, 'getFormByName'> & Partial<Pick<Forms, 'buildClientFormConfig'>>;
    types: Pick<RecordTypes, 'get'>;
    canEdit?: () => boolean;
    log?: import('@researchdatabox/sails-ng-common').ILogger;
    reusableFormDefinitions: Parameters<Forms['buildClientFormConfig']>[4];
  }
): Promise<unknown> {
  const formName = String(record.metaMetadata?.form ?? '').trim();
  // Existing imported/no-form read semantics, still intersected with declared fields.
  // `generated-view-only` is the placeholder core assigns to workflows without a
  // configured form (e.g. imported activities); its view renders every metadata key,
  // so projecting through its few model fields would hide data it already shows.
  if (!formName || formName === GENERATED_VIEW_ONLY_FORM) return record.metadata;
  const form = await firstValueFrom(input.forms.getFormByName(formName, true, String(context.brand.id)));
  if (!form?.configuration) throw new Error('Source form unavailable');
  const type = await firstValueFrom(input.types.get(context.brand, String(record.metaMetadata.type)));
  if (!type) throw new Error('Source type unavailable');
  const contract = compileRelatedDisplayContract(
    form.configuration,
    input.reusableFormDefinitions ?? {},
    type.relatedTo ?? []
  );
  for (const target of contract?.displayTargets ?? []) {
    const relation = contract!.relations.find(item => item.id === target.relationId)!;
    const references = normalizeRelatedReferences(get(record, relation.localField!), relation.oidProperty);
    if (!references.values.length && !references.invalidIndices.length) continue;
    const targetTokens = projectionTokens(target.metadataPointer);
    if (
      fields.some(field => {
        const tokens = projectionTokens(field);
        return (
          tokens.every((token, index) => targetTokens[index] === token) ||
          targetTokens.every((token, index) => tokens[index] === token)
        );
      })
    )
      throw new UnsupportedCalculatedSource();
  }
  if (context.audience !== 'browser') return record.metadata;
  if (!input.forms.buildClientFormConfig || !input.log) throw new Error('Source projection unavailable');
  const editable = input.canEdit?.() === true;
  const mode = editable ? 'edit' : 'view';
  const visible = editable
    ? form
    : await firstValueFrom(input.forms.getFormByName(formName, false, String(context.brand.id)));
  if (!visible?.configuration) throw new Error('Source projection unavailable');
  const roles = brandRoleNames(context.brand, context.user);
  const clientForm = await input.forms.buildClientFormConfig(
    visible.configuration,
    mode,
    roles,
    record.metadata,
    input.reusableFormDefinitions,
    context.brand.name,
    undefined,
    { brand: context.brand, user: context.user as unknown as import('../forms/Forms.js').FormRecordAccessUser, record },
    false,
    { suppressRelatedResolution: true }
  );
  return new FormProjection(input.log).projectMetadataClientFormConfig(
    record.metadata,
    clientForm,
    mode,
    input.reusableFormDefinitions
  );
}
