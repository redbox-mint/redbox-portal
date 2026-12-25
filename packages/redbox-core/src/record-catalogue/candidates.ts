import type { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { sortBy } from 'lodash';
import { firstValueFrom } from 'rxjs';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type { RecordTypeModel } from '../model/storage/RecordTypeModel';
import type { FormAttributes } from '../persistence/rows';
import type { ReadContractCandidate } from './types';

interface ConfiguredReadContractCandidate extends ReadContractCandidate {
  readonly configuration: FormConfigFrame;
}

export class UnknownReadWorkflowStageError extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isFormInBrand(form: FormAttributes, brand: BrandingModel): boolean {
  const formBrand = isObject(form.branding) ? form.branding.id : form.branding;
  return String(formBrand) === String(brand.id);
}

/** Read configured forms directly: UI edit filtering is not a metadata read ACL.
 * The catalogue scan is bounded by types, forms and steps. The compilation limit
 * applies after the editor scope selects its variants.
 */
export async function configuredReadContracts(
  brand: BrandingModel,
  sources?: {
    forms: Pick<typeof FormsService, 'listForms'>;
    types: Pick<typeof RecordTypesService, 'getAll'>;
    workflows: Pick<typeof WorkflowStepsService, 'getAllForRecordTypeIncludingHidden'>;
  }
): Promise<readonly ConfiguredReadContractCandidate[]> {
  const [forms, types] = await Promise.all([
    firstValueFrom((sources?.forms ?? FormsService).listForms(brand.id)),
    firstValueFrom((sources?.types ?? RecordTypesService).getAll(brand)),
  ]);
  if (types.length > 100 || forms.length > 1_000) throw new Error('Read catalogue exceeds its bound.');
  const byName = new Map(forms.map(form => [form.name, form]));
  if (byName.size !== forms.length) throw new Error('Ambiguous read form names.');
  return loadCandidates(types, brand, async name => byName.get(name), {}, sources?.workflows);
}

export interface ReportingReadSources {
  forms: Pick<import('../forms/Forms').Forms, 'getFormByName'>;
  types: Pick<import('../recordTypes').RecordTypes, 'get'>;
  workflows: Pick<import('../workflows/WorkflowSteps').Services.WorkflowSteps, 'getAllForRecordTypeIncludingHidden'>;
}

/** Reporting covers one configured type, including workflow steps hidden from dashboards. */
export async function configuredReadContractsForType(
  brand: BrandingModel,
  recordType: string,
  workflowStages?: readonly string[],
  sources: ReportingReadSources = { forms: FormsService, types: RecordTypesService, workflows: WorkflowStepsService }
): Promise<readonly ConfiguredReadContractCandidate[]> {
  const type = await firstValueFrom(sources.types.get(brand, recordType));
  if (!type || Reflect.get(type, 'name') !== recordType) {
    if (workflowStages?.length) throw new UnknownReadWorkflowStageError();
    return [];
  }
  const forms = new Map<string, Promise<FormAttributes | null>>();
  const candidates = await loadCandidates(
    [type],
    brand,
    name => {
      const form = forms.get(name) ?? firstValueFrom(sources.forms.getFormByName(name, false, brand.id));
      forms.set(name, form);
      return form;
    },
    { requireForms: true, workflowStages },
    sources.workflows
  );
  return sortBy(candidates, ['recordType', 'workflowStep', 'form']);
}

async function loadCandidates(
  types: readonly RecordTypeModel[],
  brand: BrandingModel,
  getForm: (name: string) => Promise<FormAttributes | undefined | null>,
  { requireForms = false, workflowStages }: { requireForms?: boolean; workflowStages?: readonly string[] } = {},
  workflows: Pick<typeof WorkflowStepsService, 'getAllForRecordTypeIncludingHidden'> = WorkflowStepsService
): Promise<readonly ConfiguredReadContractCandidate[]> {
  const candidates: ConfiguredReadContractCandidate[] = [];
  for (const type of types) {
    const name: unknown = Reflect.get(type, 'name');
    if (typeof name !== 'string' || !name) throw new Error('Invalid configured record type.');
    const steps = await firstValueFrom(workflows.getAllForRecordTypeIncludingHidden(type));
    if (steps.length > 100) throw new Error('Read workflows exceed their bound.');
    const variants = steps.map(step => {
      const config = isObject(step.config) ? step.config : {};
      const stage = isObject(config.workflow) ? config.workflow.stage : undefined;
      return { workflowStep: typeof stage === 'string' && stage ? stage : step.name, formName: config.form };
    });
    if (workflowStages?.some(stage => !variants.some(variant => variant.workflowStep === stage)))
      throw new UnknownReadWorkflowStageError();
    for (const { workflowStep, formName } of variants) {
      if (workflowStages && !workflowStages.includes(workflowStep)) continue;
      if (typeof formName !== 'string' || !formName) {
        if (requireForms) throw new Error('Configured workflow has no read form.');
        continue;
      }
      const form = await getForm(formName);
      if (!form?.configuration) {
        if (requireForms) throw new Error('Configured read form is unavailable.');
        continue;
      }
      if (form.name !== formName || !isFormInBrand(form, brand)) throw new Error('Read form scope mismatch.');
      candidates.push({
        recordType: name,
        workflowStep,
        form: form.name,
        configuration: form.configuration,
      });
    }
  }
  return candidates;
}
