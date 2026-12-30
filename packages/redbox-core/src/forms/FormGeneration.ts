import type { FormRuntimeMeta } from '@researchdatabox/sails-ng-common';
import type { GenerationBindingService } from '../generation/GenerationBindingService.js';
import { GenerationError, type GenerationActorContext } from '../model/generation/index.js';
import type { RecordModel } from '../model/storage/RecordModel.js';
import type { FormDeliveryRequest } from './FormDelivery.js';

export interface FormGenerationInput {
  bindings(): Pick<GenerationBindingService, 'resolveActions' | 'resolveTargetSession' | 'resolveCreateLaunches'>;
  warn(event: string): void;
}

/** Only the authorized record and resolved form can determine available actions. */
export async function formGenerationMeta(
  input: FormGenerationInput | undefined,
  request: FormDeliveryRequest,
  record: RecordModel | null,
  recordType: string,
  formName: string,
  roles: string[]
): Promise<FormRuntimeMeta> {
  if (!input) return { generationEnabled: false };
  const { brand, user, edit } = request;
  const runId = request.generationRunId?.trim();
  try {
    if (!user?.id || !brand.id) {
      throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'An authenticated brand session is required');
    }
    const actor: GenerationActorContext = {
      brandId: brand.id,
      branding: brand.name,
      portal: request.portal ?? '',
      userId: user.id,
      username: user.username,
      roles,
    };
    const bindings = input.bindings();
    const meta: FormRuntimeMeta = { generationEnabled: true };
    if (record) {
      meta.runtimeActions = await bindings.resolveActions({
        actor,
        brand,
        user,
        record,
        formName,
        mode: edit ? 'edit' : 'view',
      });
    } else {
      if (runId) meta.generationSession = await bindings.resolveTargetSession(actor, runId, recordType, formName);
      if (edit) meta.generationLaunches = await bindings.resolveCreateLaunches(actor, recordType, formName);
    }
    return meta;
  } catch (error) {
    // An explicit run must be authorized before disclosing a draft or any launch metadata.
    if (runId) throw error;
    input.warn('record_generation_metadata_unavailable');
    return { generationEnabled: false };
  }
}
