import lodash from 'lodash';
import type { RecordPipelineInput } from '../records/Records.js';
import { firstValueFrom } from 'rxjs';
import { relatedDisplayPointerTokens, type RelatedFormDescriptors } from '@researchdatabox/sails-ng-common';
import type { RecordRelation } from '../config/recordtype.config.js';
import { formatRecordFormFingerprint } from '../RecordFormFingerprint.js';
import {
  cachedRelatedDisplayDeclarations,
  bindRelatedDisplayContract,
  relatedFormDescriptors,
} from './display-descriptors.js';
import { normalizeRelatedReferences } from './references.js';
import { RBValidationError } from '../model/RBValidationError.js';
import type { FormAttributes } from '../persistence/rows/index.js';
import type { BrandingModel } from '../model/storage/BrandingModel.js';

export class RelatedDisplayWriteError extends RBValidationError {
  constructor(public readonly code = 'related-display-field-not-writable') {
    super({
      message: code,
      problemKind: code === 'related-display-contract-invalid' ? 'system' : 'validation',
      displayErrors: [{ code, title: `@record-save-${code}` }],
    });
  }
}

function selected(metadata: unknown, contract: RelatedFormDescriptors, relationId: string, validate = true): boolean {
  const relation = contract.relations.find(item => item.relationId === relationId);
  if (!relation) throw new RelatedDisplayWriteError('related-display-contract-invalid');
  const references = normalizeRelatedReferences(lodash.get(metadata, relation.referenceTokens), relation.oidTokens);
  if (validate && references.invalidIndices.length) throw new RelatedDisplayWriteError('related-reference-invalid');
  return references.values.length > 0 || references.invalidIndices.length > 0;
}

/** Mutates only the detached persistence candidate and optional detached submission.
 * Presence in input is deliberate local input; presence in a merged candidate is not.
 */
export function normalizeDisplayWrites(options: {
  metadata: Record<string, unknown>;
  stored?: Record<string, unknown>;
  input: Record<string, unknown>;
  contract?: RelatedFormDescriptors;
  additionalSourceContracts?: RelatedFormDescriptors[];
  targetContract?: RelatedFormDescriptors;
  transitioning?: boolean;
  localInput?: Record<string, unknown>;
}): void {
  const { metadata, stored, input, contract, targetContract, transitioning } = options;
  const sourceContracts = [contract, ...(options.additionalSourceContracts ?? [])].filter(
    (item): item is RelatedFormDescriptors => !!item
  );
  const contracts = [...sourceContracts, targetContract].filter((item): item is RelatedFormDescriptors => !!item);
  // Validate every opted-in reference, including sources without display targets.
  for (const current of contracts)
    for (const relation of current.relations) selected(metadata, current, relation.relationId);
  if (transitioning) {
    for (const source of sourceContracts)
      for (const target of source.displayTargets) {
        if (
          selected(metadata, source, target.relationId) &&
          !targetContract?.displayTargets.some(
            other => other.metadataPointer === target.metadataPointer && other.relationId === target.relationId
          )
        ) {
          throw new RelatedDisplayWriteError('related-display-contract-invalid');
        }
      }
  }
  // Evaluate activation before changing any metadata (including overlapping targets).
  const targets = new Map<string, { active: boolean; wasActive: boolean }>();
  for (const current of contracts)
    for (const target of current.displayTargets) {
      const previous = targets.get(target.metadataPointer);
      targets.set(target.metadataPointer, {
        active: Boolean(previous?.active || selected(metadata, current, target.relationId)),
        wasActive: Boolean(previous?.wasActive || (stored && selected(stored, current, target.relationId, false))),
      });
    }
  for (const [pointer, state] of targets) {
    const path = relatedDisplayPointerTokens(pointer);
    if (state.active) {
      if (
        lodash.has(input, path) &&
        (!lodash.has(stored, path) || !lodash.isEqual(lodash.get(input, path), lodash.get(stored, path)))
      )
        throw new RelatedDisplayWriteError();
      lodash.unset(input, path);
      if (lodash.has(stored, path)) lodash.set(metadata, path, lodash.cloneDeep(lodash.get(stored, path)));
      else lodash.unset(metadata, path);
    } else if (state.wasActive && !lodash.has(options.localInput ?? input, path)) {
      lodash.unset(metadata, path);
    }
  }
}

/** Request-local authoritative forms and declarations, including cached absence.
 * The source identity is captured before workflow hooks and never derived from their output.
 */
export interface RelatedDisplayWriteContext {
  sourceForm?: string;
  /** Validated alternate browser source; supplements the stored form contract. */
  routeSourceForm?: string;
  hasDeclarations?: boolean;
  forms: Map<string, Promise<FormAttributes | null>>;
  contracts: Map<string, Promise<RelatedFormDescriptors | undefined>>;
  attachmentReads: Set<string>;
}

export function createRelatedDisplayWriteContext(): RelatedDisplayWriteContext {
  return { forms: new Map(), contracts: new Map(), attachmentReads: new Set() };
}

export interface DisplayRecordType {
  name?: string;
  relatedTo?: RecordRelation[];
}
/** Uses RR-08's bounded configuration-digest cache; never expands forms per row/save. */
export async function loadRelatedDisplayContract(
  recordType: DisplayRecordType | null | undefined,
  brandId: string,
  formName: string,
  input: RecordPipelineInput,
  sourceForm?: FormAttributes | null
): Promise<RelatedFormDescriptors | undefined> {
  if (!recordType?.relatedTo?.some(relation => relation.resolution)) return undefined;
  // These records have no configured form and therefore no transient display targets.
  if (!formName || formName === 'generated-view-only') return undefined;
  if (!brandId) throw new RelatedDisplayWriteError('related-display-contract-invalid');
  const form =
    sourceForm === undefined ? await firstValueFrom(input.forms.getFormByName(formName, true, brandId)) : sourceForm;
  if (!form) throw new RelatedDisplayWriteError('related-display-contract-invalid');
  const reusable = input.config.reusableFormDefinitions ?? {};
  const digest = formatRecordFormFingerprint({ form: form.configuration, reusable });
  if (!digest) throw new RelatedDisplayWriteError('related-display-contract-invalid');
  const declarations = cachedRelatedDisplayDeclarations(digest, form.configuration!, reusable);
  if (!declarations) return undefined;
  return relatedFormDescriptors(
    bindRelatedDisplayContract(declarations, recordType.name ?? '', recordType.relatedTo ?? [])
  );
}

/** Preflight the complete batch, before audit, identity claims or insertions.
 * Batch has no form-validation pipeline: active declarations cannot use that bypass.
 */
export async function assertRelatedDisplayBatchAllowed(
  input: RecordPipelineInput,
  type: unknown,
  data?: unknown
): Promise<void> {
  const rows = Array.isArray(type) ? type : Array.isArray(data) ? data : [];
  const contracts = new Map<string, RelatedFormDescriptors[]>();
  for (const row of rows) {
    const recordTypeName = typeof type === 'string' ? type : lodash.get(row, 'metaMetadata.type');
    if (!recordTypeName) continue;
    const brandId = String(lodash.get(row, 'metaMetadata.brandId') ?? input.branding.getDefault()?.id ?? '');
    const key = JSON.stringify([brandId, recordTypeName]);
    let forms = contracts.get(key);
    if (!forms) {
      const recordType = await firstValueFrom(input.recordTypes.get({ id: brandId } as BrandingModel, recordTypeName));
      if (!recordType && input.config.recordtype?.[recordTypeName]?.relatedTo?.some(relation => relation.resolution)) {
        throw new RelatedDisplayWriteError('related-display-contract-invalid');
      }
      if (!recordType?.relatedTo?.some(relation => relation.resolution)) {
        contracts.set(key, []);
        continue;
      }
      const steps = await firstValueFrom(input.workflows.getAllForRecordType(recordType));
      const names = new Set(steps.map(step => String(lodash.get(step, 'config.form', ''))));
      for (const candidate of rows) {
        const candidateType = typeof type === 'string' ? type : lodash.get(candidate, 'metaMetadata.type');
        const candidateBrand = String(
          lodash.get(candidate, 'metaMetadata.brandId') ?? input.branding.getDefault()?.id ?? ''
        );
        if (
          candidateType === recordTypeName &&
          candidateBrand === brandId &&
          lodash.get(candidate, 'metaMetadata.form')
        ) {
          names.add(lodash.get(candidate, 'metaMetadata.form'));
        }
      }
      if (!names.size) throw new RelatedDisplayWriteError('related-display-contract-invalid');
      forms = [];
      for (const name of names) {
        const contract = await loadRelatedDisplayContract(recordType, brandId, name, input);
        if (contract) forms.push(contract);
      }
      contracts.set(key, forms);
    }
    for (const contract of forms)
      for (const target of contract.displayTargets) {
        if (selected(lodash.get(row, 'metadata', {}), contract, target.relationId))
          throw new RelatedDisplayWriteError('related-display-batch-not-supported');
      }
  }
}
